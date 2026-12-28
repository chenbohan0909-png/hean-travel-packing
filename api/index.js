const {Pool} = require("../backend/node_modules/pg");
const {config} = require("../backend/dist/config");
const {migrate} = require("../backend/dist/adapters/db");
const {buildApp} = require("../backend/dist/app");
const {runOnce} = require("../backend/dist/modules/operations/worker");
let boot;
async function init(){
  const opts = config({
    DATABASE_URL: process.env.DATABASE_URL, TOKEN_KEY: process.env.TOKEN_KEY,
    DEMO_GUEST:"true", NODE_ENV:"production", ALLOW_EXTERNAL:"true", FREE_WEATHER:"true",
    ALLOW_PAID:"true", MODEL_ENDPOINT:"https://aihubmix.com/v1/chat/completions",
    MODEL_API_KEY:process.env.MODEL_API_KEY, MODEL_TIMEOUT_MS:"85000",
    BUDGET_BATCH:"hean-public-1", BUDGET_MAX_CALLS:"24"
  });
  const pool=new Pool({connectionString:opts.url,max:3,connectionTimeoutMillis:10000});
  pool.on("error",()=>console.error("Postgres connection lost"));
  try{
    await migrate(pool);
    const app=await buildApp(pool,opts.key,opts.login,opts.providers,opts.settings);
    await app.ready();
    return {app,pool,providers:opts.providers};
  }catch(e){await pool.end();throw e}
}
module.exports=async(req,res)=>{
  res.setHeader("Cache-Control","private, no-store");
  try{
    const u=new URL(req.url,"http://localhost");
    const route=u.searchParams.get("route") || u.pathname.replace(/^\/v1\//,"");
    if(!/^[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_-]+)*$/.test(route))return res.status(404).end();
    for(const key of [...u.searchParams.keys()]) if(!["limit","cursor","mode"].includes(key)) u.searchParams.delete(key);
    const headers={};
    for(const k of ["authorization","content-type","idempotency-key","if-match"])
      if(req.headers[k])headers[k]=req.headers[k];
    if(!process.env.DATABASE_URL && process.env.HEAN_BRIDGE){
      const {url,key}=JSON.parse(process.env.HEAN_BRIDGE);
      const relay=await fetch(url+"/v1/"+route+u.search,{
        method:req.method, headers:{...headers,"X-Bridge":key},
        body:req.body===undefined ? undefined : JSON.stringify(req.body),
        signal:AbortSignal.timeout(125000),redirect:"error"
      });
      res.statusCode=relay.status;
      for(const k of ["content-type","x-packing-assistant","location","retry-after","x-request-id"])
        if(relay.headers.has(k))res.setHeader(k,relay.headers.get(k));
      return res.end(Buffer.from(await relay.arrayBuffer()));
    }
    const {app,pool,providers}=await (boot??=init().catch(e=>{boot=null;throw e}));
    const response=await app.inject({method:req.method,url:"/v1/"+route+u.search,headers,
      remoteAddress:req.headers["x-vercel-forwarded-for"]?.split(",")[0] || req.socket.remoteAddress,
      payload:req.body});
    if(response.statusCode===202 && response.headers.location){
      const id=response.headers.location.split("/").pop();
      await runOnce(pool,providers,id);
    }
    res.statusCode=response.statusCode;
    for(const k of ["content-type","x-packing-assistant","location","retry-after","x-request-id"])
      if(response.headers[k])res.setHeader(k,response.headers[k]);
    res.end(response.rawPayload);
  }catch(e){
    console.error("API error",e.name,e.code);
    res.statusCode=503;
    res.end(JSON.stringify({error:{code:"NETWORK"}}));
  }
};
