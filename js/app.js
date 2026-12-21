"use strict";

// Справочники и состояние страницы.
const platforms = ["PS2","PS3","PS4","PSP","PS Vita"];
const conditions = {used:"Б/у",new:"Новый"};
const localization = {ru:"Полностью на русском",sub:"Русские субтитры и интерфейс",en:"На английском"};
const kinds = {buy:"Покупка",sell:"Продажа"};
const methods = {delivery:"Доставка",meeting:"Личная встреча"};
const statusNames = {reserved:"Бронь",delivery:"В доставке",done:"Завершено",cancelled:"Отменено"};
const titles = {games:"Каталог игр",opening_stock:"Начальные остатки",operations:"Движение денежных средств",stock:"Активы",analytics:"Показатели и аналитика",employees:"Сотрудники"};
const descriptions = {
  games:"Справочник всех версий игр и ориентировочных цен.",
  opening_stock:"Физические экземпляры, купленные до начала ведения учёта. Одна строка — один диск.",
  operations:"Покупки, продажи, бронирования и отправления.",
  stock:"Автоматический остаток: начальные диски + завершённые покупки − отправленные и проданные диски.",
  analytics:"Итоги по завершённым сделкам, сотрудникам и товарам.",
  employees:"Общий список работников. У всех вошедших пользователей одинаковые права."
};
const $ = id => document.getElementById(id);
const fmt = new Intl.NumberFormat("ru-RU",{maximumFractionDigits:2});
const money = v => v == null ? "—" : fmt.format(Number(v)) + " ₽";
const num = v => fmt.format(Number(v)||0);
const esc = v => String(v ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const today = () => { const d = new Date(); return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-"); };
const dateText = v => v ? String(v).split("-").reverse().join(".") : "—";
const same = (a,b) => String(a)===String(b);
const empty = () => ({games:[],employees:[],opening_stock:[],operations:[],allocations:[],stock:[],urgent:[]});
let data = empty(), page = "operations", opsTab = "all", stockTab = "all";
let filters = {}, editorState = null, client = null, ready = false, loading = false, saving = false, refreshAgain = false;
let demo = !window.AVITO_CONFIG?.supabaseUrl && !window.AVITO_CONFIG?.supabaseKey;
let toastTimer;
const demoKey = "avito-discs-demo-v1";
const game = code => data.games.find(g=>g.code===code) || {};
const owner = id => data.employees.find(e=>same(e.id,id))?.name || "—";
const cost = id => data.allocations.find(a=>same(a.sale_id,id))?.cost;
const saleProfit = o => o.kind==="sell" && o.status==="done" && cost(o.id)!=null ? Number(o.price)-Number(cost(o.id)) : null;
const statusLabel = o => o.status==="returned"?"Возвращено":o.status==="returning"?"Возвращается": o.status==="done" ? (o.kind==="buy"?"Куплено":"Продано") : statusNames[o.status];
const byDate = (a,b) => String(a.deal_date).localeCompare(String(b.deal_date)) || Number(a.id)-Number(b.id);
const effective = o => (o.kind==="buy"&&o.status==="done")||(o.kind==="sell"&&["delivery","done"].includes(o.status));
const stockOrder = o => Number(o.stock_order??o.id);
const byStockDate = (a,b) => String(a.deal_date).localeCompare(String(b.deal_date)) || stockOrder(a)-stockOrder(b);
const stockKey = o => JSON.stringify([o.game_code,o.condition,String(o.owner_id)]);
const msg = (s,bad=false) => { $("toast").textContent=s; $("toast").hidden=false; $("toast").classList.toggle("bad",bad); clearTimeout(toastTimer); toastTimer=setTimeout(()=>$("toast").hidden=true,5000); };
function syncStatus(text,offline=false){$("sync").textContent=text;$("sync").classList.toggle("offline",offline);}

// Демонстрационная база. Для реального учёта все правила исполняются в PostgreSQL.
function deriveDemo(s) {
  const sources = s.opening_stock.map(x=>({...x,source:"opening",source_id:x.id,acquired:"0001-01-01",event_order:x.id}))
    .concat(s.operations.filter(x=>x.kind==="buy"&&x.status==="done").map(x=>({...x,source:"purchase",source_id:x.id,acquired:x.deal_date,event_order:stockOrder(x)})));
  sources.sort((a,b)=>a.acquired.localeCompare(b.acquired)||a.event_order-b.event_order);
  s.events??=[];
  const used = new Set(), allocations=[];
  for(const e of s.events.filter(e=>e.type==="loss"||e.type==="refund")){
    const key=e.source+":"+e.copy;
    if(!sources.some(x=>x.source+":"+x.id===key&&x.price==e.amount&&x.owner_id==e.person&&x.game_code===e.code&&x.condition===e.state))throw Error("Этот экземпляр уже связан со списанием или возвратом.");
    used.add(key);
  }
  for(const sale of s.operations.filter(x=>x.kind==="sell"&&["delivery","done","returning"].includes(x.status)).sort(byStockDate)){
    const c=sources.find(x=>stockKey(x)===stockKey(sale)&&!s.events.some(e=>e.type==="returned"&&e.source===x.source&&e.copy===x.id&&(sale.deal_date<e.day||(sale.deal_date===e.day&&stockOrder(sale)<e.order)))&&!used.has(x.source+":"+x.source_id)&&
      (x.source==="opening"||x.acquired<sale.deal_date||(x.acquired===sale.deal_date&&stockOrder(x)<stockOrder(sale))));
    if(!c) throw Error(`Недостаточно дисков ${sale.game_code} на дату ${sale.deal_date} для операции №${sale.id}. Проверьте владельца, состояние и дату покупки.`);
    used.add(c.source+":"+c.source_id);
    allocations.push({sale_id:sale.id,opening_id:c.source==="opening"?c.id:null,purchase_id:c.source==="purchase"?c.id:null,cost:Number(c.price)});
  }
  s.copies=sources.filter(x=>!used.has(x.source+":"+x.id));
  const grouped=new Map();
  for(const c of sources.filter(x=>!used.has(x.source+":"+x.source_id))){
    const k=stockKey(c), row=grouped.get(k)||{game_code:c.game_code,condition:c.condition,owner_id:c.owner_id,quantity:0,value:0};
    row.quantity++;row.value+=Number(c.price);grouped.set(k,row);
  }
  const queue=new Map(),urgent=[];
  for(const r of s.operations.filter(x=>x.kind==="sell"&&x.status==="reserved").sort(byDate)){
    const k=stockKey(r),n=(queue.get(k)||0)+1;queue.set(k,n);
    if(n>(grouped.get(k)?.quantity||0))urgent.push({operation_id:r.id,game_code:r.game_code,condition:r.condition,owner_id:r.owner_id,deal_date:r.deal_date});
  }
  s.allocations=allocations;s.stock=[...grouped.values()];s.urgent=urgent;
  return s;
}
function initialDemo(){
  const s=empty();
  s.employees=[{id:1,name:"Алексей",active:true,version:1},{id:2,name:"Иван",active:true,version:1}];
  s.games=[
    {code:"BLES01807",platform:"PS3",name_en:"Grand Theft Auto V",name_ru:"GTA V",localization:"sub",max_buy:500,avg_buy:650,min_sell:1000,avg_sell:1200,version:1},
    {code:"CUSA00411",platform:"PS4",name_en:"Grand Theft Auto V",name_ru:"GTA V",localization:"sub",max_buy:800,avg_buy:1000,min_sell:1400,avg_sell:1600,version:1},
    {code:"UCES01264",platform:"PSP",name_en:"Gran Turismo",name_ru:"Гран Туризмо",localization:"en",max_buy:700,avg_buy:850,min_sell:1200,avg_sell:1400,version:1},
    {code:"PCSF00004",platform:"PS Vita",name_en:"Uncharted: Golden Abyss",name_ru:"Uncharted: Золотая бездна",localization:"ru",max_buy:1200,avg_buy:1500,min_sell:2200,avg_sell:2500,version:1}
  ];
  s.opening_stock=[{id:1,game_code:"BLES01807",condition:"used",owner_id:1,price:600,version:1},{id:2,game_code:"CUSA00411",condition:"used",owner_id:2,price:950,version:1}];
  const d=today();
  s.operations=[
    {id:1,deal_date:d,kind:"buy",actor_id:1,owner_id:1,partner_id:null,condition:"used",game_code:"UCES01264",price:800,method:"meeting",status:"done",version:1},
    {id:2,deal_date:d,kind:"sell",actor_id:1,owner_id:1,partner_id:null,condition:"used",game_code:"BLES01807",price:1200,method:"meeting",status:"done",version:1},
    {id:3,deal_date:d,kind:"sell",actor_id:2,owner_id:2,partner_id:null,condition:"new",game_code:"PCSF00004",price:2500,method:"delivery",status:"reserved",version:1}
  ];
  s.nextIds={employees:3,opening_stock:3,operations:4};
  s.nextStockOrder=4;
  s.operations.forEach(o=>o.stock_order=o.id);
  return deriveDemo(s);
}
function getDemo(){
  const raw=localStorage.getItem(demoKey);
  if(raw) {
    try {return deriveDemo(JSON.parse(raw));}
    catch(e){throw Error("Локальные демо-данные повреждены. Нажмите «Сбросить демо».");}
  }
  const s=initialDemo();localStorage.setItem(demoKey,JSON.stringify(s));return s;
}
function demoWrite(table,action,p,id,version){
  const s=getDemo(), rows=s[table], key=table==="games"?"code":"id";
  const idx=rows.findIndex(x=>same(x[key],id));
  if(table==="employees"&&action==="delete"&&s.events.some(e=>e.person==id||e.other==id))throw Error("Есть связанные записи.");
  if(table==="operations"&&action!=="insert"&&s.events.some(e=>same(e.op,id)))throw Error("Операция связана с возвратом.");
  if(action!=="insert"&&(idx<0||rows[idx].version!==version))throw Error("Запись уже изменена. Обновите данные.");
  if(table==="games"){
    if(action!=="delete"){
      p.code=p.code.trim().toUpperCase();p.name_en=p.name_en.trim();
      if(!p.code||!p.name_en||!platforms.includes(p.platform))throw Error("Заполните код, платформу и английское название.");
      if(rows.some((x,i)=>x.code===p.code&&(action==="insert"||i!==idx)))throw Error("Такой код уже существует.");
      if(action==="update"&&p.code!==id){
        s.events.filter(e=>e.code===id).forEach(e=>e.code=p.code);
        [...s.opening_stock,...s.operations].forEach(x=>{if(x.game_code===id)x.game_code=p.code;});
      }
    }else if([...s.opening_stock,...s.operations].some(x=>x.game_code===id))throw Error("Игра используется в истории учёта. Удаление невозможно.");
  }
  if(table==="employees"){
    if(action!=="delete"){
      p.name=p.name.trim();if(!p.name)throw Error("Укажите имя.");
      if(rows.some((x,i)=>x.name===p.name&&(action==="insert"||i!==idx)))throw Error("Сотрудник с таким именем уже есть.");
    } else if(s.opening_stock.some(x=>same(x.owner_id,id))||s.operations.some(x=>[x.owner_id,x.actor_id,x.partner_id].some(v=>same(v,id))))throw Error("Сотрудник используется в истории учёта. Отключите его вместо удаления.");
  }
  if(action!=="delete"&&["opening_stock","operations"].includes(table)){
    if(!s.games.some(x=>x.code===p.game_code))throw Error("Выберите игру из справочника.");
    if(!s.employees.some(x=>same(x.id,p.owner_id)))throw Error("Выберите владельца.");
    if(p.price==null||Number(p.price)<0||!Number.isFinite(Number(p.price)))throw Error("Укажите корректную цену.");
    if(!conditions[p.condition])throw Error("Выберите состояние.");
    if(table==="operations"){
      if(!s.employees.some(x=>same(x.id,p.actor_id)))throw Error("Выберите сотрудника.");
      if(p.deal_date>today()||!p.deal_date)throw Error("Дата не может быть в будущем.");
      if(p.method!=="delivery"&&p.status==="delivery")throw Error("Неверный этап сделки.");
      if(p.kind==="sell"&&!same(p.actor_id,p.owner_id)&&(!same(p.partner_id,p.owner_id)||same(p.partner_id,p.actor_id)||!s.employees.some(x=>same(x.id,p.partner_id))))throw Error("Выберите, с кем делится прибыль.");
    }
  }
  if(table==="operations"&&action!=="delete"){
    s.nextStockOrder??=Math.max(0,...rows.map(stockOrder))+1;
    if(action==="insert"||(effective(p)&&(!effective(rows[idx])||rows[idx].kind!==p.kind)))p.stock_order=s.nextStockOrder++;
  }
  if(action==="delete") rows.splice(idx,1);
  else if(action==="update")rows[idx]={...rows[idx],...p,version:rows[idx].version+1};
  else rows.push({...p,...(table==="games"?{}:{id:s.nextIds[table]++}),version:1});
  deriveDemo(s);
  localStorage.setItem(demoKey,JSON.stringify(s));
}

let generation=0, channel=null, live=false, lastRead=0, retryAt=0, loaded=false, exiting=false, request=null;
function scheduleRead(){
 if(!ready)return;
 if(loading){refreshAgain=true;return;}
 refresh();
}
function connectLive(){
 if(demo||!ready||channel)return;
 const epoch=generation;
 const sub=client.channel("disc-updates");
 channel=sub;
 sub.on("postgres_changes",{event:"UPDATE",schema:"public",table:"disc_sync"},()=>{
   if(epoch===generation&&channel===sub)scheduleRead();
 }).subscribe(status=>{
   if(epoch!==generation||channel!==sub)return;
   live=status==="SUBSCRIBED";
   if(live)scheduleRead();
   else if(["CLOSED","CHANNEL_ERROR","TIMED_OUT"].includes(status)){
     retryAt=Date.now()+15000;channel=null;
     client.removeChannel(sub).catch(()=>{});
     syncStatus("Резервная синхронизация",true);scheduleRead();
   }
 });
}
async function refresh(force=false){
 if(!ready)return;
 if(loading){refreshAgain=true;return;}
 loading=true;refreshAgain=false;
 const epoch=generation;
 let timer;
 try{
   let next;
   if(demo)next=getDemo();
   else{
     const ctrl=new AbortController();request=ctrl;
     const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{
       reject(Error("База не ответила за 12 секунд. Повторяем запрос…"));ctrl.abort();
     },12000);});
     const response=await Promise.race([client.rpc("ledger_snapshot").abortSignal(ctrl.signal),timeout]);
     if(epoch!==generation)return;
     if(response.error)throw response.error;
     if(!response.data)throw Error("Нет доступа к базе.");
     next=response.data;
   }
   if(epoch!==generation)return;
   const changed=!loaded||JSON.stringify(data)!==JSON.stringify(next);
   data=next;lastRead=Date.now();
   if((changed||force)&&!editorState)render();
   loaded=true;$("app").hidden=false;$("waiting").hidden=true;
   syncStatus(demo?"Демо · локально":(live?"Realtime":"Резервный опрос")+" · "+new Date().toLocaleTimeString("ru-RU")+(editorState?" · редактирование":""));
 }catch(e){
   if(epoch!==generation)return;
   const reason=e.message||"Не удалось загрузить данные";
   syncStatus("Нет обновления · повтор через 5 с",true);
   if(!loaded){$("waiting").hidden=false;$("waiting").textContent=reason+" Нажмите ↻ для повтора.";}
   else if(force)msg(reason,true);
 }finally{
   clearTimeout(timer);
   if(epoch===generation){
     request=null;loading=false;
     if(refreshAgain){refreshAgain=false;setTimeout(()=>{if(epoch===generation)refresh(true);},80);}
   }
 }
}
async function write(table,action,p,id,version){
  if(demo){demoWrite(table,action,p,id,version);return;}
  const {error}=await client.rpc("ledger_write",{p_table:table,p_action:action,p_data:p||{},p_id:id==null?null:String(id),p_version:version??null});
  if(error)throw error;
}
function errorText(e){
  if(e.code==="23505")return "Такая запись уже существует: проверьте уникальный код или имя.";
  if(e.code==="23503")return "Запись связана с другими данными. Удаление запрещено, либо связанную запись уже изменили.";
  if(e.code==="23514"||e.code==="23502")return "Нарушено ограничение базы: проверьте обязательные поля, дату, цены и этап сделки.";
  return e.message||"Ошибка сохранения.";
}

// Таблицы, фильтры, показатели.
const tdCode = code=>`<td class="code">${esc(code)}</td>`;
const textTd = v=>`<td>${esc(v??"—")}</td>`;
const moneyTd = v=>`<td class="num">${esc(money(v))}</td>`;
const badge = (value,label)=>`<span class="badge ${esc(value)}">${esc(label)}</span>`;
const actions = (table,row)=>table==="operations"&&row.status==="returned"?textTd("Возвращено"):table==="operations"&&row.status==="returning"?`<td>${returnButton(row)}</td>`:`<td><div class="actions">${table==="operations"?returnButton(row):""}<button class="secondary" data-edit="${esc(table)}" data-id="${esc(row.code??row.id)}">Изменить</button><button class="danger" data-delete="${esc(table)}" data-id="${esc(row.code??row.id)}">Удалить</button></div></td>`;
const metric=(label,value,extra="",cls="")=>`<div class="metric"><span>${esc(label)}</span><strong class="${cls}">${esc(value)}</strong>${extra?`<small>${esc(extra)}</small>`:""}</div>`;
const head=(p,button="")=>`<div class="page-head"><div><h1>${titles[p]}</h1><p class="subtitle">${descriptions[p]}</p></div>${button}</div>`;
const addBtn=t=>["games","opening_stock"].includes(t)?'<label class="secondary">Импорт JSON<input type="file" accept=".json" id="importer" hidden></label>':"";
function table(headers,rows,count=rows.length){
  return `<div class="table-wrap"><table><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.length?rows.join(""):`<tr><td class="empty" colspan="${headers.length}">Нет записей по заданным условиям.</td></tr>`}</tbody></table></div><div class="table-footer">Записей: ${num(count)}</div>`;
}
const choices = obj=>Object.entries(obj);
const platformChoices=platforms.map(x=>[x,x]);
const employeeChoices=()=>data.employees.map(e=>[e.id,e.name+(e.active?"":" (неактивен)")]);
const option=(v,label,selected)=>`<option value="${esc(v)}" ${same(v,selected)?"selected":""}>${esc(label)}</option>`;
const selectFilter=(key,opts,placeholder)=>`<select data-filter="${key}" aria-label="${esc(placeholder)}">${option("",placeholder,filters[key]??"")}${opts.map(([v,l])=>option(v,l,filters[key])).join("")}</select>`;
const searchFilter=(placeholder="Поиск по коду / названию")=>`<input class="search" data-filter="q" value="${esc(filters.q||"")}" placeholder="${esc(placeholder)}" aria-label="Поиск">`;
const dateFilter=()=>`<span class="label-mini">С</span><input type="date" class="date" data-filter="from" aria-label="Дата с" value="${esc(filters.from||"")}"><span class="label-mini">по</span><input type="date" class="date" data-filter="to" aria-label="Дата по" value="${esc(filters.to||"")}">`;
const filterbar=content=>`<div class="filters">${content}<button class="secondary" data-clear>Сбросить</button></div>`;
function matches(row,g=game(row.game_code)){
  const q=(filters.q||"").trim().toLocaleLowerCase("ru");
  if(q&&![row.game_code,row.code,g.code,g.name_en,g.name_ru,row.name,row.contact,row.id].some(x=>String(x??"").toLocaleLowerCase("ru").includes(q)))return false;
  if(filters.platform&&g.platform!==filters.platform)return false;
  if(filters.condition&&row.condition!==filters.condition)return false;
  if(filters.owner&&!same(row.owner_id,filters.owner))return false;
  if(filters.actor&&!same(row.actor_id,filters.actor))return false;
  if(filters.kind&&row.kind!==filters.kind)return false;
  if(filters.status&&row.status!==filters.status)return false;
  if(filters.method&&row.method!==filters.method)return false;
  if(filters.localization&&g.localization!==filters.localization)return false;
  if(filters.from&&row.deal_date<filters.from)return false;
  if(filters.to&&row.deal_date>filters.to)return false;
  return true;
}
function stats(ops){
  const done=ops.filter(o=>o.status==="done");
  const purchases=done.filter(o=>o.kind==="buy"),sales=done.filter(o=>o.kind==="sell");
  const sum=(arr,key)=>arr.reduce((v,o)=>v+Number(o[key]||0),0);
  const revenue=sum(sales,"price"),spent=sum(purchases,"price"),cogs=sales.reduce((v,o)=>v+Number(cost(o.id)||0),0);
  return {purchases:purchases.length,sales:sales.length,revenue,spent,cogs,avgSoldCost:sales.length?cogs/sales.length:null,profit:revenue-cogs,cash:revenue-spent,transit:ops.filter(o=>o.status==="delivery"&&o.kind==="sell").length};
}
function renderGames(){
  const rows=data.games.filter(g=>matches(g,g));
  return head("games",addBtn("games","Добавить игру"))+`<div class="panel">`+filterbar(searchFilter()+selectFilter("platform",platformChoices,"Все платформы")+selectFilter("localization",choices(localization),"Все локализации"))+
  table(["Платформа","Код","Название EN","Название RU","Локализация","Макс. покупка","Ср. покупка","Мин. продажа","Ср. продажа","Действия"],rows.map(g=>`<tr>${textTd(g.platform)}${tdCode(g.code)}${textTd(g.name_en)}${textTd(g.name_ru||"—")}${textTd(localization[g.localization]||"—")}${moneyTd(g.max_buy)}${moneyTd(g.avg_buy)}${moneyTd(g.min_sell)}${moneyTd(g.avg_sell)}${actions("games",g)}</tr>`))+"</div>";
}
function renderOpening(){
  const rows=data.opening_stock.filter(o=>matches(o));
  return head("opening_stock",addBtn("opening_stock","Добавить диск"))+`<div class="cards">${metric("Первоначально внесено",num(rows.length),"экземпляров по фильтру")}${metric("Стоимость при покупке",money(rows.reduce((s,o)=>s+Number(o.price),0)))}</div><div class="panel">`+
  filterbar(searchFilter()+selectFilter("platform",platformChoices,"Все платформы")+selectFilter("condition",choices(conditions),"Любое состояние"))+
  table(["ID","Платформа","Код","Название EN","Цена покупки","Состояние","Владелец","Действия"],rows.map(o=>`<tr>${textTd(o.id)}${textTd(game(o.game_code).platform)}${tdCode(o.game_code)}${textTd(game(o.game_code).name_en)}${moneyTd(o.price)}<td>${badge(o.condition,conditions[o.condition])}</td>${textTd(owner(o.owner_id))}${actions("opening_stock",o)}</tr>`))+"</div>";
}
function renderOperations(){
  const rows=data.operations.filter(o=>matches(o)).sort((a,b)=>byDate(b,a));
  const s=stats(rows);
  const urgentRows=data.urgent.filter(u=>matches({...u,...data.operations.find(x=>same(x.id,u.operation_id))}));
  const sumCards=`<div class="cards">${metric("Валовая прибыль",money(s.profit),"Выручка − себестоимость",s.profit>=0?"positive":"negative")}${metric("Выручка / оборот",money(s.revenue),"Завершённые продажи")}${metric("Закупки",money(s.spent),"Завершённые покупки")}${metric("Куплено",num(s.purchases),"дисков")}${metric("Продано",num(s.sales),"дисков")}${metric("Денежный поток",money(s.cash),"Выручка − закупки")}</div>`;
  const tabs=`<div class="tabs"><button class="${opsTab==="all"?"active":""}" data-ops-tab="all">Все операции</button><button class="${opsTab==="urgent"?"active":""}" data-ops-tab="urgent">Надо срочно купить! <span class="count-badge">${data.urgent.length}</span></button></div>`;
  let content;
  if(opsTab==="urgent"){
    content=filterbar(searchFilter()+selectFilter("platform",platformChoices,"Все платформы")+selectFilter("condition",choices(conditions),"Все состояния"))+
    `<p class="hint" style="padding:8px 14px">Брони, которым не хватает свободного остатка нужного владельца и состояния.</p>`+
    table(["ID операции","Дата","Платформа","Код","Название EN","Состояние","Владелец","Действие"],urgentRows.map(u=>`<tr>${textTd(u.operation_id)}${textTd(dateText(u.deal_date))}${textTd(game(u.game_code).platform)}${tdCode(u.game_code)}${textTd(game(u.game_code).name_en)}${textTd(conditions[u.condition])}${textTd(owner(u.owner_id))}<td><button class="secondary" data-edit="operations" data-id="${u.operation_id}">Изменить бронь</button></td></tr>`));
  }else{
    content=filterbar(searchFilter()+selectFilter("kind",choices(kinds),"Все операции")+selectFilter("status",choices({...statusNames,returning:"Возвращается",returned:"Возвращено"}),"Все этапы")+selectFilter("platform",platformChoices,"Все платформы")+selectFilter("condition",choices(conditions),"Все состояния")+selectFilter("actor",employeeChoices(),"Все исполнители")+selectFilter("method",choices(methods),"Все способы")+dateFilter())+
    table(["ID","Дата","Операция","Исполнитель","Владелец","Покупатель / продавец","Состояние","Платформа","Код","Название EN","Цена","Способ","Этап","Себест.","Прибыль","Действия"],rows.map(o=>`<tr>${textTd(o.id)}${textTd(dateText(o.deal_date))}<td>${badge(o.kind,kinds[o.kind])}</td>${textTd(owner(o.actor_id))}${textTd(owner(o.owner_id))}${textTd(o.contact||"—")}<td>${badge(o.condition,conditions[o.condition])}</td>${textTd(game(o.game_code).platform)}${tdCode(o.game_code)}${textTd(game(o.game_code).name_en)}${moneyTd(o.price)}${textTd(methods[o.method])}<td>${badge(o.status,statusLabel(o))}</td>${moneyTd(o.kind==="sell"?cost(o.id):null)}<td class="num ${saleProfit(o)<0?"negative":"positive"}">${esc(money(saleProfit(o)))}</td>${actions("operations",o)}</tr>`));
  }
  return head("operations",addBtn("operations","Добавить операцию"))+sumCards+`<div class="panel">${tabs}${content}</div>`;
}
function getStockRows(group){
  const input=data.stock.filter(o=>matches(o));
  if(group==="owners")return input.map(o=>({...o,bookings:data.operations.filter(r=>r.kind==="sell"&&r.status==="reserved"&&stockKey(o)===stockKey(r)).length}));
  const m=new Map();
  for(const o of input){
    const k=JSON.stringify([o.game_code,o.condition]),r=m.get(k)||{game_code:o.game_code,condition:o.condition,quantity:0,value:0,bookings:0};
    r.quantity+=Number(o.quantity);r.value+=Number(o.value);r.bookings+=data.operations.filter(b=>b.kind==="sell"&&b.status==="reserved"&&stockKey(o)===stockKey(b)).length;m.set(k,r);
  }
  return [...m.values()];
}
function renderStock(){
  const person=data.employees.find(e=>same(e.id,stockTab));
  if(!person)stockTab="all";
  const rows=person?getStockRows("owners").filter(o=>same(o.owner_id,person.id)):getStockRows("all");
  const tabs='<div class="tabs people">'+[["all","Общая"],...data.employees.map(e=>[e.id,e.name])].map(([id,label])=>`<button data-stock-tab="${id}" class="${same(stockTab,id)?"active":""}">${esc(label)}</button>`).join("")+'</div>';
  const totals=rows.reduce((s,o)=>({qty:s.qty+Number(o.quantity),value:s.value+Number(o.value)}),{qty:0,value:0});
  const stockTable = items=>table(["Платформа","Код","Название EN","Состояние","Количество","Брони"],items.map(o=>`<tr>${textTd(game(o.game_code).platform)}${tdCode(o.game_code)}${textTd(game(o.game_code).name_en)}${textTd(conditions[o.condition])}${textTd(o.quantity)}${textTd(o.bookings)}</tr>`));
  return head("stock")+`<div class="cards">${metric("На складе",totals.qty)}${metric("Стоимость активов",money(totals.value))}${metric("В доставке",data.operations.filter(o=>matches(o)&&(!person||same(person.id,o.owner_id))&&o.kind==="sell"&&o.status==="delivery").length)}</div>
  <div class="panel">${tabs}${filterbar(searchFilter()+selectFilter("platform",platformChoices,"Все платформы")+selectFilter("condition",choices(conditions),"Все состояния"))}${stockTable(rows)}${person?inventory(person):""}</div>`+lossTable(false,person);

}
function share(o,id){
 const cents=Math.round(saleProfit(o)*100);
 const seller=same(o.actor_id,o.owner_id)?cents:Math.trunc(cents/2);
 return (same(id,o.actor_id)?seller:same(id,o.owner_id)?cents-seller:0)/100;
}
function platformReport(ops){
 return '<section class="panel personal"><h3>Показатели по платформам</h3>'+table(["Платформа","Куплено","Закупки","Продано","Выручка","Средняя себестоимость проданных дисков","Валовая прибыль","Маржа","Средний чек","Средняя закупка"],platforms.map(platform=>{
  const r=stats(ops.filter(o=>game(o.game_code).platform===platform));
  return `<tr>${textTd(platform)}${textTd(r.purchases)}${moneyTd(r.spent)}${textTd(r.sales)}${moneyTd(r.revenue)}${moneyTd(r.avgSoldCost)}${moneyTd(r.profit)}${textTd(r.revenue?num(100*r.profit/r.revenue)+" %":"—")}${moneyTd(r.sales?r.revenue/r.sales:null)}${moneyTd(r.purchases?r.spent/r.purchases:null)}</tr>`;
 }).filter((_,i)=>!filters.platform||platforms[i]===filters.platform))+'</section>';
}
function renderEmployees(){
  const rows=data.employees.filter(e=>matches(e,{}));
  return head("employees",addBtn("employees","Добавить сотрудника"))+`<div class="panel">`+filterbar(searchFilter("Поиск по имени"))+
  table(["ID","Имя","Статус","Действия"],rows.map(e=>`<tr>${textTd(e.id)}${textTd(e.name)}<td>${badge(e.active?"done":"cancelled",e.active?"Активен":"Неактивен")}</td>${actions("employees",e)}</tr>`))+"</div>";
}
function renderAnalytics(){
  const ops=data.operations.filter(o=>matches(o)),s=stats(ops),sales=ops.filter(o=>o.kind==="sell"&&o.status==="done");
  const topGames=new Map();
  for(const o of sales){
    const r=topGames.get(o.game_code)||{code:o.game_code,count:0,revenue:0,profit:0};
    r.count++;r.revenue+=Number(o.price);r.profit+=saleProfit(o)||0;topGames.set(o.game_code,r);
  }
  const gp=[...topGames.values()].sort((a,b)=>b.count-a.count);
  const byEmployee=data.employees.map(e=>{
    const executed=stats(ops.filter(o=>same(o.actor_id,e.id)));
    const owned=stats(ops.filter(o=>same(o.owner_id,e.id)));
    const stock=data.stock.filter(o=>same(o.owner_id,e.id)&&(!filters.platform||game(o.game_code).platform===filters.platform)&&(!filters.owner||same(o.owner_id,filters.owner)));
    return {income:sales.reduce((v,o)=>v+share(o,e.id),0),name:e.name,executed,owned,stock:stock.reduce((a,r)=>a+Number(r.quantity),0),value:stock.reduce((a,r)=>a+Number(r.value),0)};
  });
  const monthly=new Map();
  for(const o of sales){const k=o.deal_date.slice(0,7); monthly.set(k,(monthly.get(k)||0)+Number(o.price));}
  const months=[...monthly].sort((a,b)=>a[0].localeCompare(b[0]));
  const max=Math.max(1,...months.map(x=>x[1]));
  return head("analytics")+`<div class="panel" style="margin-bottom:16px">${filterbar(dateFilter()+selectFilter("platform",platformChoices,"Все платформы"))}</div><div class="cards">${metric("Выручка",money(s.revenue))}${metric("Средняя себестоимость проданных дисков",money(s.avgSoldCost),"На один проданный диск по FIFO")}${metric("Валовая прибыль",money(s.profit),"Без расходов вне цены диска",s.profit>=0?"positive":"negative")}${metric("Маржинальность",s.revenue?num(s.profit/s.revenue*100)+" %":"—")}${metric("Продано",num(s.sales))}${metric("Средний чек",s.sales?money(s.revenue/s.sales):"—")}</div>
  ${lossTable(true)}${platformReport(ops)}<div class="panel analytics-block"><h3>Выручка по месяцам</h3>${months.length?months.map(([m,v])=>`<div class="bar-line"><span>${esc(m)}</span><div class="bar-track"><div class="bar-fill" style="width:${v/max*100}%"></div></div><b style="text-align:right">${esc(money(v))}</b></div>`).join(""):`<p class="empty">Нет завершённых продаж.</p>`}</div>
  <div class="analytics-grid"><section class="panel analytics-block"><h3>Продажи по играм</h3>${table(["Код","Игра","Продано","Выручка","Прибыль"],gp.map(r=>`<tr>${tdCode(r.code)}${textTd(game(r.code).name_en)}${textTd(r.count)}${moneyTd(r.revenue)}${moneyTd(r.profit)}</tr>`))}</section><section class="panel analytics-block"><h3>Сотрудники</h3><p class="hint">Продажи по исполнителю; прибыль после раздела 50/50. Остаток — на текущий момент, без учёта фильтра периода.</p>${table(["Сотрудник","Купил","Продал","Выручка (исп.)","Доля прибыли","Диски","Активы"],byEmployee.map(r=>`<tr>${textTd(r.name)}${textTd(r.executed.purchases)}${textTd(r.executed.sales)}${moneyTd(r.executed.revenue)}${moneyTd(r.income)}${textTd(r.stock)}${moneyTd(r.value)}</tr>`))}</section></div>`;
}
titles.accounts="Взаиморасчёты";descriptions.accounts="Долги между сотрудниками после взаимозачёта";
function returnButton(o){
 if(!["delivery","done","returning"].includes(o.status))return "";
 return `<button class="secondary" data-return="${o.id}">${o.status==="returning"?"Завершить возврат":"Возврат"}</button>`;
}
const copyLabel=(source,id)=>(source==="opening"?"Н-":"П-")+id;
function inventory(e){
 const items=(data.copies||[]).filter(c=>same(c.owner_id,e.id)&&matches(c));
 return `<details><summary>Экземпляры и списание · ${items.length}</summary>${table(["ID","Код","Игра","Состояние","Поступление","Цена",""],items.map(c=>`<tr>${textTd(copyLabel(c.source,c.source_id))}${tdCode(c.game_code)}${textTd(game(c.game_code).name_en)}${textTd(conditions[c.condition])}${textTd(c.source==="opening"?"Начальный остаток":dateText(c.deal_date))}${moneyTd(c.price)}<td><button class="danger" data-loss="${c.source}:${c.source_id}">Списать</button></td></tr>`))}</details>`;
}
function lossTable(analytics=false,person=null){
 const rows=(data.events||[]).filter(e=>e.type==="loss"&&(!person||same(person.id,e.person))&&matches({game_code:e.code,condition:e.state,deal_date:e.day}));
 const total=rows.reduce((v,r)=>v+Number(r.amount),0);
 const profit=stats(data.operations.filter(o=>matches(o))).profit;
 return `<section class="panel personal"><h3>Списания неисправных дисков · ${money(total)}</h3>${analytics?`<div class="quick">Результат после списаний · <b>${money(profit-total)}</b></div>`:""}${table(["Дата","ID","Код","Владелец","Потеря"],rows.map(e=>`<tr>${textTd(dateText(e.day))}${textTd(copyLabel(e.source,e.copy))}${tdCode(e.code)}${textTd(owner(e.person))}${moneyTd(e.amount)}</tr>`))}</section>`;
}
function balances(db){
 const pairs=new Map();
 function post(a,b,cents,payment){
   const key=[Math.min(a,b),Math.max(a,b)].join("/");
   const r=pairs.get(key)||{a:Math.min(a,b),b:Math.max(a,b),net:0,left:0,right:0};
   const sign=a==r.a?1:-1;
   r.net+=sign*cents*(payment?-1:1);
   if(!payment)r[sign===1?"left":"right"]+=cents;
   pairs.set(key,r);
 }
 for(const o of db.operations.filter(o=>o.kind==="sell"&&o.status==="done"&&o.actor_id!=o.owner_id)){
   const price=Math.round(o.price*100),cost=Math.round(db.allocations.find(x=>x.sale_id==o.id).cost*100);
   post(o.actor_id,o.owner_id,price-Math.trunc((price-cost)/2),false);
 }
 for(const e of db.events||[])if(e.type==="pay")post(e.person,e.other,Math.round(e.amount*100),true);
 return [...pairs.values()].map(r=>({...r,from:r.net>0?r.a:r.b,to:r.net>0?r.b:r.a,value:Math.abs(r.net)/100,offset:Math.min(r.left,r.right)/100}));
}
function accounts(){
 const pairs=balances(data);
 return head("accounts")+'<section class="panel"><h3>Текущие задолженности</h3>'+table(["Кто должен","Кому","Остаток",""],pairs.filter(r=>r.value).map(r=>`<tr>${textTd(owner(r.from))}${textTd(owner(r.to))}${moneyTd(r.value)}<td><button class="primary" data-pay="${r.from}:${r.to}">Внести выплату</button></td></tr>`))+'</section><section class="panel personal"><h3>Встречные начисления по действующим продажам</h3>'+table(["Сотрудник","Сотрудник","Зачтено","Способ"],pairs.filter(r=>r.offset).map(r=>`<tr>${textTd(owner(r.a))}${textTd(owner(r.b))}${moneyTd(r.offset)}${textTd("Автоматически")}</tr>`))+'</section><section class="panel personal"><h3>История выплат</h3>'+table(["Дата","От кого","Кому","Сумма","Способ"],(data.events||[]).filter(e=>e.type==="pay").map(e=>`<tr>${textTd(dateText(e.day))}${textTd(owner(e.person))}${textTd(owner(e.other))}${moneyTd(e.amount)}${textTd("Вручную")}</tr>`))+'</section>';
}
function applyEvent(db,e){
 db.nextStockOrder??=Math.max(0,...db.operations.map(stockOrder))+1;
 if(e.type==="pay"){
   const pair=balances(db).find(r=>r.from==e.person&&r.to==e.other);
   if(!pair||!(e.amount>0&&e.amount<=pair.value))throw Error("Выплата превышает долг");
 }else if(e.type==="loss"){
   if(!db.copies.some(c=>c.source===e.source&&c.id==e.copy&&c.price==e.amount&&c.owner_id==e.person))throw Error("Экземпляр недоступен");
 }else{
   const o=db.operations.find(x=>x.id==e.op);
   if(!o||o.version!==e.version||!["done","delivery","returning"].includes(o.status))throw Error("Обновите операцию");
   if(o.kind==="buy"&&o.status==="done"&&!db.copies.some(c=>c.source==="purchase"&&c.id===o.id))throw Error("Диск уже выбыл");
   if(o.kind==="sell"&&e.type==="returned"){
     const a=db.allocations.find(r=>r.sale_id===o.id);
     e.source=a.opening_id?"opening":"purchase";e.copy=a.opening_id||a.purchase_id;
     e.order=db.nextStockOrder++;
   }
   o.status=e.type;o.version++;
 }
 db.events.push(e);return deriveDemo(db);
}
async function eventClick(b){
 if(saving)return;
 let e={day:today()};
 if(b.dataset.loss){
   const c=data.copies.find(c=>c.source+":"+c.source_id===b.dataset.loss);
   if(!c||!confirm("Списать неисправный диск "+copyLabel(c.source,c.source_id)+" · "+game(c.game_code).name_en+"? Потеря "+money(c.price)+". Отмена через сайт недоступна."))return;
   Object.assign(e,{type:"loss",source:c.source,copy:c.source_id,amount:c.price,person:c.owner_id,code:c.game_code,state:c.condition});
 }else if(b.dataset.pay){
   const [person,other]=b.dataset.pay.split(":").map(Number);
   const v=balances(data).find(r=>r.from===person&&r.to===other).value;
   const answer=prompt("Сумма выплаты в рублях, максимум "+money(v),String(v));if(!answer)return;
   const amount=Number(answer.replace(",","."));
   if(!(amount>0&&amount<=v)||Math.abs(amount*100-Math.round(amount*100))>0.00001)return msg("Проверьте сумму выплаты",true);
   Object.assign(e,{type:"pay",person,other,amount});
 }else{
   const o=data.operations.find(x=>x.id==b.dataset.return);
   const type=o.method==="delivery"&&o.status!=="returning"?"returning":"returned";
   if(!confirm((type==="returning"?"Начать полный возврат? Денежный результат будет отменён сейчас.":"Подтвердить полный возврат диска?")+" Операция №"+o.id))return;
   Object.assign(e,{type,op:o.id,version:o.version});
 }
 saving=true;
 try{
   if(demo)localStorage.setItem(demoKey,JSON.stringify(applyEvent(getDemo(),e)));
   else{const {error}=await client.rpc("disc_event",{item:e});if(error)throw error;}
   await refresh(true);msg("Сохранено");
 }catch(err){msg(errorText(err),true);}finally{saving=false;}
}

const renderers={accounts:accounts,games:renderGames,opening_stock:renderOpening,operations:renderOperations,stock:renderStock,employees:()=>renderEmployees()+`<div class="account-section">${accounts()}</div>`,analytics:renderAnalytics};
function render(){
  if(editorState)return;
  const active=document.activeElement, key=active?.dataset?.filter, start=active?.selectionStart, end=active?.selectionEnd;
  const scroll=$("page").querySelector(".table-wrap")?.scrollLeft||0;
  const previous=$("entry");
  const focusEntry=previous?.contains(active);
  $("page").innerHTML=renderers[page]();
  if(["employees","games","opening_stock","operations"].includes(page)&&!(page==="operations"&&opsTab==="urgent")) mountEntry(previous);
  if(focusEntry&&active.isConnected)active.focus();
  if(key){const input=$("page").querySelector(`[data-filter="${key}"]`);if(input){input.focus();if(input.type==="text"&&start!=null)input.setSelectionRange(start,end);}}
  const wrap=$("page").querySelector(".table-wrap");if(wrap)wrap.scrollLeft=scroll;
  document.querySelectorAll("#nav button").forEach(b=>b.classList.toggle("active",b.dataset.page===page));
}

// Формы редактирования.
const field=(label,html,full=false)=>`<label class="${full?"full":""}">${esc(label)}${html}</label>`;
const input=(name,value,type="text",attrs="")=>`<input name="${name}" type="${type}" value="${esc(value??"")}" ${attrs}>`;
const dropdown=(name,opts,value,attrs="",placeholder="Выберите…")=>`<select name="${name}" ${attrs}>${value==null||value===""?`<option value="" disabled hidden selected>${esc(placeholder)}</option>`:""}${opts.map(([v,l])=>option(v,l,value)).join("")}</select>`;
function employeeOptions(selected,exclude=null){
  return data.employees.filter(e=>(e.active||same(e.id,selected))&&!same(e.id,exclude)).map(e=>[e.id,e.name+(e.active?"":" (неактивен)")]);
}
function gameFields(code){
  const g=game(code);
  return field("Код игры *",input("game_code_search",g.code,"text",'autocomplete="off" placeholder="Например, BLES01807"'))+
    field("Название игры EN *",input("game_name_search",g.name_en,"text",'autocomplete="off" placeholder="Поиск по названию"'))+
    `<div class="full" id="game-results" hidden></div><input type="hidden" name="game_code" value="${esc(code||"")}">`+
    field("Платформа",input("game_platform",g.platform,"text","readonly"))+
    `<p class="hint">Выберите точную версию игры из каталога. Платформа и название заполнятся автоматически.</p>`;
}
function attachGamePicker(form){
  const code=form.elements.game_code_search,name=form.elements.game_name_search,hidden=form.elements.game_code,platform=form.elements.game_platform,results=$("game-results");
  function choose(g){hidden.value=g.code;code.value=g.code;name.value=g.name_en;platform.value=g.platform;results.hidden=true;}
  function show(query){
    const q=query.trim().toLowerCase();
    const games=data.games.filter(g=>!q||[g.code,g.name_en,g.name_ru].some(v=>String(v||"").toLowerCase().includes(q))).slice(0,40);
    results.hidden=false;
    results.innerHTML=games.length?games.map(g=>`<button type="button" class="game-choice" data-code="${esc(g.code)}"><strong>${esc(g.name_en)}</strong><span>${esc(g.code)} · ${esc(g.platform)}</span></button>`).join(""):`<p class="hint">Нет подходящих игр. Добавьте её в каталог.</p>`;
  }
  for(const el of [code,name]){
    el.addEventListener("focus",()=>show(el.value));
    el.addEventListener("input",()=>{
      hidden.value="";platform.value="";
      const exact=data.games.find(g=>g.code===el.value.trim().toUpperCase());
      if(exact){choose(exact);return;}
      if(el===code)name.value="";else code.value="";
      show(el.value);
    });
    el.addEventListener("keydown",ev=>{
      if(ev.key==="ArrowDown"){ev.preventDefault();results.querySelector("button")?.focus();}
      if(ev.key==="Escape")results.hidden=true;
      if(ev.key==="Enter"&&!results.hidden){const buttons=results.querySelectorAll("button");if(buttons.length===1){ev.preventDefault();buttons[0].click();}}
    });
  }
  results.addEventListener("click",ev=>{const btn=ev.target.closest("button[data-code]");if(btn)choose(game(btn.dataset.code));});
  results.addEventListener("keydown",ev=>{
    if(ev.key==="ArrowDown"){ev.preventDefault();ev.target.nextElementSibling?.focus();}
    if(ev.key==="ArrowUp"){ev.preventDefault();(ev.target.previousElementSibling||code).focus();}
  });
  form.onfocusin=ev=>{if(![code,name].includes(ev.target)&&!results.contains(ev.target))results.hidden=true;};
}
function openEditor(tableName,id,button){
  if(saving)return;
  const rows=data[tableName],key=tableName==="games"?"code":"id";
  const row=id==null?null:rows.find(x=>same(x[key],id));
  if(id!=null&&!row){msg("Запись не найдена. Обновите данные.",true);return;}
  if(["opening_stock","operations"].includes(tableName)&&(!data.games.length||!data.employees.some(e=>e.active)&&!row)){
    msg("Сначала добавьте игры в каталог и хотя бы одного активного сотрудника.",true);return;
  }
  editorState={table:tableName,id:row?row[key]:null,version:row?.version??null};
  const v=row||{};
  const priceAttrs='min="0" max="9999999999.99" step="0.01"';
  let fields="";
  if(tableName==="games"){
    fields=field("Платформа *",dropdown("platform",platformChoices,v.platform||"PS3","required"))+
      field("Код диска *",input("code",v.code,"text",'required autocomplete="off" placeholder="BLES…"'))+
      field("Название на английском *",input("name_en",v.name_en,"text","required"),true)+
      field("Название на русском",input("name_ru",v.name_ru),true)+
      field("Локализация",dropdown("localization",choices(localization),v.localization,"","Не указана"),true)+
      field("Максимальная цена покупки, ₽",input("max_buy",v.max_buy,"number",priceAttrs))+
      field("Средняя цена покупки, ₽",input("avg_buy",v.avg_buy,"number",priceAttrs))+
      field("Минимальная цена продажи, ₽",input("min_sell",v.min_sell,"number",priceAttrs))+
      field("Средняя цена продажи, ₽",input("avg_sell",v.avg_sell,"number",priceAttrs))+
      `<p class="hint full">Цены каталога — редактируемые ориентиры, не себестоимость экземпляра.</p>`;
  }else if(tableName==="employees"){
    fields=field("Имя сотрудника *",input("name",v.name,"text","required"),true)+
      field("Статус",dropdown("active",[[true,"Активен"],[false,"Неактивен"]],v.active??true,"required"),true)+
      `<p class="hint full">При увольнении можно отключить сотрудника, не удаляя его историю. Доступ к сайту отключается отдельно в Supabase Auth.</p>`;
  }else if(tableName==="opening_stock"){
    fields=gameFields(v.game_code)+field("Состояние *",dropdown("condition",choices(conditions),v.condition||"used","required"))+
      field("Владелец *",dropdown("owner_id",employeeOptions(v.owner_id),v.owner_id,"required"))+
      field("Цена покупки, ₽ *",input("price",v.price,"number",priceAttrs+" required"));
  }else{
    fields=field("Тип операции *",dropdown("kind",choices(kinds),v.kind||"sell","required"))+
      field("Дата операции *",input("deal_date",v.deal_date||today(),"date",`required max="${today()}"`))+
      gameFields(v.game_code)+
      field("Состояние *",dropdown("condition",choices(conditions),v.condition||"used","required"))+
      field("Исполнитель *",dropdown("actor_id",employeeOptions(v.actor_id),v.actor_id,"required"))+
      field("Владелец диска *",dropdown("owner_id",employeeOptions(v.owner_id),v.owner_id,"required"))+
      field("Покупатель / продавец",input("contact",v.contact))+field("Цена, ₽ *",input("price",v.price,"number",priceAttrs+" required"))+
      field("Способ *",dropdown("method",choices(methods),v.method||"meeting","required"))+
      field("Этап сделки *",dropdown("status",choices(statusNames),v.status||"reserved","required"))+
      `<p id="operation-hint" class="hint full"></p>`;
  }
  $("form-fields").innerHTML=`<div class="form-grid">${fields}</div>`;
  $("form-error").textContent="";
  const form=$("edit-form");
  form.onfocusin=null;
  if(["opening_stock","operations"].includes(tableName))attachGamePicker(form);
  if(tableName==="operations"){
    const f=form.elements;
    function update(){
      const buy=f.kind.value==="buy",saleOwner=f.owner_id.value;
      f.owner_id.disabled=buy;
      if(buy){
        if(!Array.from(f.owner_id.options).some(o=>o.value===f.actor_id.value)&&f.actor_id.value)f.owner_id.add(new Option(owner(f.actor_id.value),f.actor_id.value));
        f.owner_id.value=f.actor_id.value;
      }
      const oldStatus=f.status.value;
      const allowed=Object.entries(statusNames).filter(([k])=>f.method.value==="delivery"||k!=="delivery").map(([k,l])=>[k,k==="done"?(buy?"Куплено":"Продано"):l]);
      f.status.innerHTML=allowed.map(([k,l])=>option(k,l,oldStatus)).join("");
      if(!allowed.some(([k])=>k===oldStatus))f.status.value="reserved";
      $("operation-hint").textContent=buy?"Диск появится на складе только на этапе «Куплено». Владелец — исполнитель покупки.":"Бронь разрешена без остатка. Отправка и продажа требуют свободного диска нужного владельца и состояния; укажите дату фактической операции.";
    }
    ["kind","method","actor_id","owner_id"].forEach(n=>f[n].addEventListener("change",update));
    update();
  }
  const tr=button.closest("tr");
  const count=tr.closest("table").tHead.rows[0].cells.length;
  tr.replaceChildren();
  const cell=tr.insertCell();cell.colSpan=count;cell.className="inline-edit";
  cell.append(form);
  tr.closest(".table-wrap").scrollLeft=0;
  form.querySelector("input:not([type=hidden]),select")?.focus();
  document.querySelectorAll("#nav, #page .filters, #page .quick, #page .tabs, #page .page-head, #page tbody tr:not(:has(.inline-edit))").forEach(el=>el.inert=true);
}
function valuePayload(tableName){
  const f=$("edit-form").elements;
  const str=n=>f[n].value.trim(), n=n=>f[n].value===""?null:Number(f[n].value);
  if(tableName==="games")return {code:str("code").toUpperCase(),platform:str("platform"),name_en:str("name_en"),name_ru:str("name_ru")||null,localization:str("localization")||null,max_buy:n("max_buy"),avg_buy:n("avg_buy"),min_sell:n("min_sell"),avg_sell:n("avg_sell")};
  if(tableName==="employees")return {name:str("name"),active:str("active")==="true"};
  const game_code=str("game_code");
  if(!game_code||!data.games.some(g=>g.code===game_code))throw Error("Выберите игру из списка по коду или названию.");
  const base={game_code,condition:str("condition"),price:n("price"),owner_id:n("owner_id")};
  if(tableName==="opening_stock")return base;
  const kind=str("kind"),actor_id=n("actor_id");
  return {...base,contact:str("contact"),deal_date:str("deal_date"),kind,actor_id,owner_id:kind==="buy"?actor_id:base.owner_id,partner_id:kind==="sell"&&!same(actor_id,base.owner_id)?base.owner_id:null,method:str("method"),status:str("status")};
}
$("edit-form").addEventListener("submit",async ev=>{
  ev.preventDefault();if(saving||!editorState)return;
  const e=editorState;
  $("form-error").textContent="";saving=true;$("save-button").disabled=true;
  try{
    const p=valuePayload(e.table);
    await write(e.table,e.id==null?"insert":"update",p,e.id,e.version);
    parkEditor();render();msg("Данные сохранены.");
    await refresh(true);
  }catch(err){$("form-error").textContent=errorText(err);}
  finally{saving=false;$("save-button").disabled=false;if(refreshAgain){refreshAgain=false;refresh();}}
});
function parkEditor(){
  $("editor").append($("edit-form"));
  $("form-fields").replaceChildren();
  $("nav").inert=false;
  editorState=null;
}
function closeEditor(){if(!saving&&editorState){parkEditor();render();}}
$("cancel-editor").addEventListener("click",closeEditor);
$("edit-form").addEventListener("keydown",ev=>{if(ev.key==="Escape")closeEditor();});
async function removeRecord(name,id){
  if(saving)return;
  const row=data[name].find(r=>same(r.code??r.id,id));if(!row)return;
  if(!confirm("Удалить запись? Связанные остатки и прибыль будут пересчитаны. Если операция нужна для истории, лучше изменить этап на «Отменено»."))return;
  saving=true;
  try{await write(name,"delete",{},id,row.version);msg("Запись удалена.");await refresh(true);}
  catch(e){msg(errorText(e),true);}
  finally{saving=false;if(refreshAgain){refreshAgain=false;refresh();}}
}
$("nav").addEventListener("click",ev=>{
  const b=ev.target.closest("button[data-page]");if(!b)return;
  page=b.dataset.page;stockTab="all";filters={};render();
});
$("page").addEventListener("click",ev=>{
  const b=ev.target.closest("button");if(!b)return;
  if(b.dataset.loss||b.dataset.pay||b.dataset.return)return eventClick(b);
  if(b.dataset.edit)openEditor(b.dataset.edit,b.dataset.id,b);
  if(b.dataset.delete)removeRecord(b.dataset.delete,b.dataset.id);
  if(b.dataset.opsTab){opsTab=b.dataset.opsTab;filters={};render();}
  if(b.dataset.stockTab){stockTab=b.dataset.stockTab;filters={};render();}
  if("clear" in b.dataset){filters={};render();}

});
$("page").addEventListener("input",ev=>{
  const key=ev.target.dataset.filter;if(!key)return;
  filters[key]=ev.target.value;render();
});
$("demo-reset").addEventListener("click",()=>{
  if(confirm("Удалить все локальные демо-данные и восстановить примеры?")){localStorage.removeItem(demoKey);refresh(true);}
});
$("refresh").addEventListener("click",()=>refresh(true));
$("logout").addEventListener("click",async()=>{
 if(!client||exiting)return;
 exiting=true;showLogin();
 const btn=$("login-form").querySelector("button");
 btn.disabled=true;$("login-error").textContent="Завершаем сеанс…";
 try{
   const {error}=await client.auth.signOut({scope:"local"});
   if(error)throw error;
   $("login-error").textContent="";
 }catch(e){$("login-error").textContent="Выход не подтверждён. Проверьте сеть и повторите выход после обновления страницы. "+e.message;}
 finally{exiting=false;btn.disabled=false;}
});
function showLogin(){
 generation++;ready=false;loading=false;loaded=false;live=false;refreshAgain=false;
 request?.abort();request=null;
 const old=channel;channel=null;if(old)client.removeChannel(old).catch(()=>{});
 parkEditor();$("page").innerHTML="";$("waiting").hidden=true;
 data=empty();filters={};$("app").hidden=true;$("auth").hidden=false;$("logout").hidden=true;syncStatus("Требуется вход");
}
function showApp(){
 if(ready||exiting)return;
 generation++;ready=true;$("auth").hidden=true;$("app").hidden=true;$("logout").hidden=demo;$("demo-notice").hidden=!demo;
 $("waiting").textContent="Загружаем данные…";$("waiting").hidden=false;
 syncStatus("Загрузка…");refresh(true);connectLive();
}
$("login-form").addEventListener("submit",async ev=>{
  ev.preventDefault();$("login-error").textContent="";
  const f=new FormData(ev.target), btn=ev.target.querySelector("button");btn.disabled=true;
  try{const {error}=await client.auth.signInWithPassword({email:f.get("email"),password:f.get("password")});if(error)throw error;showApp();ev.target.reset();}
  catch(e){$("login-error").textContent=e.message||"Не удалось войти.";}
  finally{btn.disabled=false;}
});
async function init(){
  if(demo){showApp();return;}
  try{
    const {supabaseUrl,supabaseKey}=window.AVITO_CONFIG;
    if(!supabaseUrl||!supabaseKey)throw Error("Заполните URL и публичный ключ в config.js.");
    const {createClient}=await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    client=createClient(supabaseUrl,supabaseKey,{global:{fetch:(url,opts={})=>{
      if(!String(url).includes("/auth/v1/"))return fetch(url,opts);
      return fetch(url,{...opts,signal:opts.signal?AbortSignal.any([opts.signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000)});
    }}});
    const {data:sessionData,error}=await client.auth.getSession();if(error)throw error;
    if(sessionData.session)showApp();else showLogin();
    client.auth.onAuthStateChange((event,session)=>{
      if(event==="INITIAL_SESSION")return;
      setTimeout(()=>{if(session)showApp();else showLogin();},0);
    });
  }catch(e){$("waiting").hidden=true;syncStatus("Ошибка подключения",true);$("auth").hidden=false;$("login-error").textContent=e.message;$("login-form").querySelector("button").disabled=true;}
}
setInterval(()=>{
 if(!ready||document.hidden||loading)return;
 if(!demo&&!channel&&Date.now()>=retryAt)connectLive();
 if(Date.now()-lastRead>=(live?30000:4500))refresh();
},1000);
window.addEventListener("online",scheduleRead);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)scheduleRead();});
window.addEventListener("storage",ev=>{if(demo&&ev.key===demoKey)refresh();});
init();