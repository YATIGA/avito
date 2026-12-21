const fs=require("fs"),vm=require("vm"),assert=require("assert");
const read=file=>fs.readFileSync(__dirname+"/../"+file,"utf8");
let db={games:[{code:"AB"}]},answer="";
const el={addEventListener(){},remove(){}};
const ctx={assert,expected:read("sql/schema.sql"),$:()=>el,ready:true,loaded:true,saving:false,editorState:null,generation:1,demo:true,empty:()=>({games:[]}),getDemo:()=>db,localStorage:{setItem(k,v){db=JSON.parse(v)}},demoKey:"test",prompt:()=>answer,msg(){},errorText:e=>e.message,render(){},refresh(){},page:"",filters:{},opsTab:"",stockTab:""};
vm.createContext(ctx);
vm.runInContext(read("js/schema.js")+"\n"+read("js/backup.js")+`
assert.equal(databaseSchema,expected);
const testData={tables:{},sequences:{}};
for(const t of backupTables)testData.tables[t]="[]";
for(const seq of backupSeq)testData.sequences[seq]=["1",false];
testData.tables.games=JSON.stringify([{name_en:"O'Brien"}]);
const sql=restoreScript(testData);
assert(sql.includes("O''Brien"));assert(sql.endsWith("commit;"));
assert.equal(sql.match(/select setval/g).length,6);
assert.equal(sql.match(/overriding system value/g).length,7);
function mark(){lastBackup={epoch:1,stamp:JSON.stringify(getDemo()),name:'test'}}
`,ctx);
(async()=>{
ctx.mark();await ctx.resetDatabase();assert.equal(db.games.length,1);
answer="DELETE ALL";db.games.push({code:"CD"});await ctx.resetDatabase();assert.equal(db.games.length,2);
ctx.mark();await ctx.resetDatabase();assert.equal(db.games.length,0);assert.equal(db.nextIds.operations,1);console.log("Backup, cancellation, stale backup and demo reset passed");
})().catch(e=>{console.error(e);process.exitCode=1});
