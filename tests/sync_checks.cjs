const vm=require("vm"),fs=require("fs"),assert=require("assert");
const code=fs.readFileSync(__dirname+"/../js/app.js","utf8").replace(/\ninit\(\);\s*$/,"");
const subs=[],els={},delay=n=>new Promise(r=>setTimeout(r,n));
let version=1;
function make(){
 const nodes={};
 const el=id=>nodes[id]??={hidden:true,addEventListener(){},classList:{toggle(){}},append(){},replaceChildren(){}};
 const box={document:{getElementById:el,addEventListener(){}},window:{AVITO_CONFIG:{supabaseUrl:"a"},addEventListener(){}},setInterval(){},setTimeout,clearTimeout,AbortController,api:{
 channel(){const c={on(a,b,cb){c.notice=cb;return c},subscribe(fn){fn("SUBSCRIBED")}};subs.push(c);return c},
 removeChannel:async()=>{},rpc(){const v=version;return{abortSignal:async()=>{await delay(15);return {data:{v}}}}}
 }};
 vm.createContext(box);vm.runInContext(code+'\nclient=api;render=()=>{};showApp();',box);
 return x=>vm.runInContext(x,box);
}
(async()=>{
 const a=make(),b=make();
 assert(b('$("app").hidden'));
 version=2;subs.forEach(s=>s.notice());await delay(180);
 assert.equal(a("data.v"),2);assert.equal(b("data.v"),2);
 version=3;subs.forEach(s=>s.notice());b("showLogin()");await delay(50);
 assert.equal(a("data.v"),3);assert(b('$("app").hidden && !data.v'));
 console.log("Simulated two clients and late response passed");
})().catch(err=>{console.error(err);process.exitCode=1});
