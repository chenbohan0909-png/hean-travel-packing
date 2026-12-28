import rules from "./references/rules.json"
export const skillVersion="travel-packing-1.0"
type Context={trip:{activities:string[],constraints:string[]};items?:{name:string;state:string}[]}
export function retrieve(s:Context){
  const clauses=[...s.trip.activities,...s.trip.constraints].flatMap(t=>t.normalize("NFKC").split(/[，,。；;！!\n]/))
    .filter(t=>!/(取消|不去|不再|没有|不参加|不打算|不用|不需要|未定|待定|可能|如果|不安排|不游|不滑|不潜|不露营|改为|不泡)/.test(t))
  const names=(s.items??[]).filter(i=>i.state!=="declined").map(i=>i.name.normalize("NFKC"))
  return rules.filter(r=>r.tags.some(tag=>clauses.some(t=>t.includes(tag))) ||
    r.items.some(item=>names.some(n=>n.includes(item))))
}
export function guidance(mode:"G"|"C",hits:ReturnType<typeof retrieve>){
  return [skillVersion,mode==="G"?
    "先考虑证件、通讯供电、换洗与洗护，再按实际活动和天气补充。结合天数、可洗衣条件和已提供物品调整，避免重复。":
    "独立检查所有类别。通用行李清单不能作为漏带证据。明确条件满足才提示，已装、替代、有效忽略优先。",
    "下面是本地核对线索，不能作为用户事实。逐项对照原始输入，已取消、未确认、否定或不适用的活动不使用。用户的明确限制优先。",
    ...hits.map(r=>r.hint)].join("\n")
}
