import {guidance,retrieve,skillVersion} from "../skills/travel-packing"
import Ajv from "ajv"
import input from "./input.json"
import output from "./output.json"
import {checkPrompt, normalizeItemName, reconcileDuplicates, version} from "./checks"
import type {Pair, Policy, Snapshot, Suggestion} from "./checks"
const ajv=new Ajv({strict:false})
const validInput=ajv.compile(input), validOutput=ajv.compile(output)
export const model="deepseek-v4.1-flash-1214"
export type Request={action:"check";request_id:string;tripId:string;revision:number;actor:string;now:string;timezone:string}
type Demand={id:string;target:number;unit:string;basis:string}
type Profile={use:string;spec:string;group:string}
export type Facts={revision:number; snapshot:Omit<Snapshot,"weather"|"gaps">; demands:Demand[];
  profiles:Record<string,Profile>; exclusions:Policy["exclusions"]}
export type Tools={
  readChecklist:(r:Request)=>Promise<Facts> // authenticated read or throw
  getWeather:(r:Request)=>Promise<Snapshot["weather"]>
  stillAuthorized:(r:Request)=>Promise<boolean> // permission AND revision
  knowledge?:typeof retrieve
  complete:(model:string,system:string,user:string)=>Promise<string>
}
export function computeGaps(f:Facts, mode:"demo"|"frozen-r2"="demo"){
  const rows=new Map(f.snapshot.items.map(r=>[r.id,r]))
  if(new Set(f.demands.map(x=>x.id)).size!==f.demands.length)throw Error("INVALID_DEMAND")
  return f.demands.flatMap(d=>{
    const r=rows.get(d.id)
    if(!r||r.scope!=="shared"||r.unit!==d.unit||!Number.isFinite(d.target)||d.target<=0)throw Error("INVALID_DEMAND")
    // quantity on a shared row is the confirmed planned share, never add self rows.
    // The live API stores NUMERIC(12,3). Subtract integer thousandths, including near the upper bound.
    const missing=mode==="frozen-r2"?Number((d.target-r.quantity).toPrecision(12)):
      (Math.round(d.target*1000)-Math.round(r.quantity*1000))/1000
    return missing>0?[{item_id:r.id,missing,unit:r.unit,basis:d.basis}]:[]
  })
}
// Profiles come from trusted structured metadata, never from model answers or notes.
export function pairPolicy(f:Facts,mode:"demo"|"frozen-r2"="demo"):Policy{
  const groups=new Map<string,typeof f.snapshot.items>()
  const pairs:Policy["pairs"]=[]
  for(const b of f.snapshot.items){
    const profile=(id:string)=>Object.hasOwn(f.profiles,id)?f.profiles[id]:undefined
    const y=profile(b.id)
    const k=normalizeItemName(b.name)
    const group=groups.get(k)??[]
    for(const a of group){
      if(!a.member||!b.member)continue
      const x=profile(a.id)
      const compatible=!!(x&&y&&x.use.trim()&&x.group.trim()&&x.spec.trim()&&x.use===y.use&&x.spec===y.spec&&x.group===y.group)
      const condition=JSON.stringify([k,...[a,b].sort((u,v)=>u.id.localeCompare(v.id)).map(r=>{
        const z=profile(r.id)
        return [z?.use,z?.spec,z?.group,r.unit,r.scope,r.state,r.sharing_preference,r.quantity,r.note]
      })])
      // The group key already establishes exact or known-alias equality.
      // Missing profiles allow a review prompt only. Incompatible profiles still veto it.
      pairs.push({rows:[a.id,b.id],members:[a.member,b.member],condition,compatible,
        ...(mode==="demo" ? {equivalent:!!k,needsProfile:!x||!y} : {})})
    }
    group.push(b);groups.set(k,group)
  }
  return {pairs,exclusions:f.exclusions}
}
function references(s:Snapshot,items:Suggestion[]){
  const ids=new Set(s.items.map(x=>x.id))
  const people=new Set(s.members.filter(m=>m.participating).map(m=>m.id))
  for(const v of items){
    if(v.item_ids.some(id=>!ids.has(id))||v.member!==null&&!people.has(v.member))throw Error("BAD_REFERENCE")
    if(v.kind==="quantity"&&(v.item_ids.length!==1||!s.gaps.some(g=>g.item_id===v.item_ids[0]&&g.unit===v.unit&&g.missing===v.quantity)))throw Error("BAD_GAP")
  }
}
export async function route(r:Request,tools:Tools, mode:"demo"|"frozen-r2"="demo"){
  const base={version:"v1.3",module:"C",request_id:r.request_id,revision:r.revision}
  const trace:{skill:string;retrieved?:string[];raw?:string;weather?:string;rules?:ReturnType<typeof reconcileDuplicates>["audit"]}={skill:version}
  let stage="route"
  try{
    if(r.action!=="check"||!r.actor||!r.tripId||!r.request_id||!Number.isInteger(r.revision)||r.revision<0)throw Error()
    stage="readChecklist"
    const f=await tools.readChecklist(r)
    if(f.revision!==r.revision)throw Error()
    let weather:Snapshot["weather"]
    try{weather=await tools.getWeather(r)}
    catch{weather={status:"unavailable",source:null,detail:null}}
    trace.weather=weather.status
    stage="computeGaps"
    const s:Snapshot={...f.snapshot,weather,gaps:computeGaps(f,mode)}
    stage="input"
    if(!validInput(s)||new Set(s.items.map(x=>x.id)).size!==s.items.length||
      new Set(s.members.map(x=>x.id)).size!==s.members.length||
      s.items.some(i=>i.member!==null&&!s.members.some(m=>m.id===i.member&&m.participating)))throw Error()
    const policy=pairPolicy(f,mode)
    stage="model"
    let prompt=checkPrompt(r.now,r.timezone)
    if(mode==="demo"){
      const hits=(tools.knowledge??retrieve)(s)
      trace.skill=version+"+"+skillVersion
      trace.retrieved=hits.map(h=>h.id)
      prompt=guidance("C",hits)+"\n"+prompt
    }
    trace.raw=await tools.complete(model,prompt,JSON.stringify(s))
    stage="output"
    const parsed=JSON.parse(trace.raw) as {suggestions:Suggestion[]}
    if(!validOutput(parsed))throw Error()
    references(s,parsed.suggestions)
    stage="reconcile"
    const {suggestions,audit}=reconcileDuplicates(s,parsed.suggestions,policy)
    trace.rules=audit
    const data={suggestions}
    if(!validOutput(data))throw Error()
    references(s,suggestions)
    stage="revision"
    if(!await tools.stillAuthorized(r))throw Error()
    return {response:{...base,status:"ok",data,error:null},trace}
  }catch{
    return {response:{...base,status:"error",data:null,error:{code:stage,message:"检查未完成，请刷新清单后再试",retryable:["model","revision"].includes(stage)}},trace}
  }
}
