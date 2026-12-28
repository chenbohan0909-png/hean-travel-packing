// Vercel's CJS loader cannot require the synchronous ESM cookie entry points.
// Compile just those files during the isolated cloud build.
const fs = require("node:fs");
const ts = require("./backend/node_modules/typescript");
for (const [pkg, entry] of [["cookie","dist/index.js"],["set-cookie-parser","lib/set-cookie.js"]]) {
  const root = "./backend/node_modules/"+pkg+"/";
  const file = root + entry;
  const meta = JSON.parse(fs.readFileSync(root+"package.json","utf8"));
  if(meta.type!=="module") continue;
  const result = ts.transpileModule(fs.readFileSync(file,"utf8"),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
  });
  fs.writeFileSync(file,result.outputText);
  fs.writeFileSync(root+"package.json",JSON.stringify({...meta,type:"commonjs"}));
}
