const fs=require('fs'),vm=require('vm'),assert=require('assert');
const store=new Map();
const stub={addEventListener(){},querySelector(){return null},classList:{toggle(){}}};
const sandbox={console,Intl,Date,JSON,Map,Set,Math,Number,String,Array,Object,Error,URL,Blob, setInterval(){},setTimeout(){},clearTimeout(){},
 document:{getElementById(){return stub},addEventListener(){},hidden:false},window:{AVITO_CONFIG:{supabaseUrl:"",supabaseKey:""},addEventListener(){}},
 localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}};
let code=fs.readFileSync(require('path').join(__dirname,'../js/app.js'),'utf8').replace(/\ninit\(\);\s*$/,'');
vm.createContext(sandbox);vm.runInContext(code,sandbox);
const result=vm.runInContext(`
(function(){
 let s=getDemo();
 if(s.urgent.length!==1||s.stock.length!==2)throw Error('initial derivation');
 data=s;
 if(stats(s.operations).profit!==600)throw Error('FIFO profit');
 const payload={deal_date:today(),kind:'sell',actor_id:2,owner_id:2,partner_id:null,condition:'used',game_code:'CUSA00411',price:1600,method:'meeting',status:'done'};
 demoWrite('operations','insert',payload,null,null);
 let blocked=false;
 try{demoWrite('operations','insert',payload,null,null)}catch(e){blocked=e.message.includes('Недостаточно')}
 if(!blocked)throw Error('duplicate sale not blocked');
 s=getDemo();let sold=s.operations.find(x=>x.game_code===payload.game_code&&x.kind==='sell');
 if(s.allocations.find(x=>x.sale_id===sold.id).cost!==950)throw Error('FIFO incorrect');
 let stale=false;try{demoWrite('operations','update',payload,sold.id,0)}catch(e){stale=true}
 if(!stale)throw Error('stale version');
 let historical=false;try{demoWrite('opening_stock','delete',{},2,1)}catch(e){historical=e.message.includes('Недостаточно')}
 if(!historical)throw Error('history invalidation');
 demoWrite('operations','update',{...payload,status:'cancelled'},sold.id,1);
 s=getDemo();if(!s.stock.find(x=>x.game_code===payload.game_code))throw Error('cancellation not restored');
 const reservation={...payload,game_code:'PCSF00004',condition:'new',status:'reserved'};
 demoWrite('operations','insert',reservation,null,null);
 s=getDemo();if(s.urgent.filter(x=>x.game_code==='PCSF00004').length!==2)throw Error('urgent queue');
 // Receive one missing copy, one of two reservations becomes fulfilled.
 demoWrite('operations','insert',{...reservation,kind:'buy',status:'done',price:1200},null,null);
 s=getDemo();if(s.urgent.filter(x=>x.game_code==='PCSF00004').length!==1)throw Error('urgent after receiving stock');
 const booked=s.operations.filter(x=>x.game_code==='PCSF00004'&&x.kind==='sell'&&x.status==='reserved').sort(byDate)[0];
 demoWrite('operations','update',{...booked,status:'done'},booked.id,booked.version);
 s=getDemo();if(!s.allocations.find(x=>x.sale_id===booked.id&&Number(x.cost)===1200))throw Error('same-day booking before purchase');
 data=s;let html=[];
 for(const p of Object.keys(renderers)){page=p;filters={};html.push(renderers[p]());}
 if(!html.every(x=>x.includes('<h1>')))throw Error('renderers');
 
 return {tests:'passed',pages:html.length,stock:s.stock.length,urgent:s.urgent.length};
})()
`,sandbox);
console.log(result);
vm.runInContext(`
data.allocations=[{sale_id:99,cost:600}];
const soldOther={id:99,price:1200,kind:"sell",status:"done",actor_id:1,owner_id:2};
if(share(soldOther,1)!==300||share(soldOther,2)!==300||share(soldOther,3)!==0) throw Error("split");
if(share({...soldOther,owner_id:1},1)!==600)throw Error("own");
if(share({...soldOther,price:500},2)!==-50)throw Error("loss");
`,sandbox);
console.log("Profit tests passed");
vm.runInContext(`
const buy={kind:'buy',actor_id:1,owner_id:1,partner_id:null,game_code:'BLES01807',deal_date:today(),condition:'used',method:'meeting',price:333,status:'reserved',contact:'София Авито'};
data=getDemo();const spentBefore=stats(data.operations).spent;
demoWrite('operations','insert',buy,null,null);data=getDemo();
const pending=data.operations.find(o=>o.contact===buy.contact);
if(!pending||stats(data.operations).spent!==spentBefore)throw Error('pending');
demoWrite('operations','update',{...buy,status:'done'},pending.id,1);data=getDemo();
if(stats(data.operations).spent!==spentBefore+333)throw Error('paid');
const testCopy=data.copies.find(c=>c.id===pending.id&&c.source==='purchase');
if(!testCopy)throw Error('copy');
const db2=JSON.parse(JSON.stringify(data));
applyEvent(db2,{type:'returned',op:pending.id,version:2,day:today()});
if(db2.copies.some(c=>c.id===pending.id&&c.source==='purchase'))throw Error('refund');
applyEvent(data,{type:'loss',source:'purchase',copy:pending.id,amount:333,person:1,code:buy.game_code,state:'used',day:today()});
if(data.copies.some(c=>c.id===pending.id&&c.source==='purchase'))throw Error('loss');
const db3=initialDemo();
applyEvent(db3,{type:'returned',op:2,version:1,day:today()});
if(!db3.copies.some(c=>c.source==='opening'&&c.id===1))throw Error('return');
`,sandbox);
console.log("Purchase reservation, receipt, loss and returns passed");
vm.runInContext(`
const paydb=initialDemo();
paydb.operations[1].actor_id=2;
applyEvent(paydb,{type:"pay",person:2,other:1,amount:300});
if(balances(paydb)[0].value!==600)throw Error('partial');
let rejected=false;
try{applyEvent(paydb,{type:"pay",person:2,other:1,amount:601})}catch(e){rejected=true}
if(!rejected)throw Error('advance');
applyEvent(paydb,{type:"returned",op:2,version:1,day:today()});
if(balances(paydb)[0].from!==1||balances(paydb)[0].value!==300)throw Error('reverse');
`,sandbox);
console.log("Payments passed");
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'../js/entry.js'),'utf8'),sandbox);
sandbox.example=JSON.parse(fs.readFileSync(require('path').join(__dirname,'../examples/games_example.json'),'utf8'));
vm.runInContext(`
const parsed=parseGames(example,[]);
if(parsed.length!==2||parsed[1].avg_buy!==null)throw Error('catalog');
for(const input of [[example[0],example[0]],[{...example[0],max_buy:-1}],[{}]]){
 let caught=false;try{parseGames(input,[])}catch{caught=true}if(!caught)throw Error("validation");
}
data=initialDemo();filters={};stockTab="2";
if(renderStock().includes("UCES01264")||!renderStock().includes("CUSA00411"))throw Error("owner tabs");
if(!renderers.employees().includes("Текущие задолженности"))throw Error("accounts");
`,sandbox);
console.log("Catalog and owner tabs passed");
vm.runInContext(`
data=initialDemo();filters={};
data.operations.push({...data.operations[1],id:99,price:1500});
data.allocations.push({sale_id:99,cost:900});
const report=stats(data.operations);
if(report.avgSoldCost!==750||report.profit!==1200||stats([]).avgSoldCost!==null)throw Error("average");
if(!platformReport(data.operations).includes(money(750))||!renderAnalytics().includes(money(750)))throw Error("display");
`,sandbox);
console.log("Average cost passed");
