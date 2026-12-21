// Ввод новой записи в первой строке таблицы.
function mountEntry(previous){
  const tableNode=$("page").querySelector("table");
  const t=page;
  const cell=document.createElement("div");
  cell.className="quick";
  tableNode.closest(".table-wrap").before(cell);
  if(t==="opening_stock")$("importer").onchange=importStock;
  if(t==="games")$("importer").onchange=importGames;
  if(previous?.dataset.entity===t){cell.append(previous);return;}
  const form=document.createElement("form");
  form.id="entry";form.dataset.entity=t;
  cell.append(form);
  const employees=employeeOptions(null);
  const sel=(key,opts,def,label)=>dropdown(key,opts,def,'required aria-label="'+label+'"',label);
  const box=(key,label,required=false)=>input(key,"","text",`placeholder="${label}" aria-label="${label}" ${required?"required":""}`);
  const amount=(key,label)=>input(key,"","number",`step="0.01" min="0" max="9999999999.99" placeholder="${label}" aria-label="${label}" ${key==="price"?"required":""}`);
  const picker='<div class="picker">'+box("lookup","Код или название",true)+'<input type="hidden" name="game_code"><div class="choices" hidden></div></div>';
  const state=sel("condition",choices(conditions),"used","Состояние");
  const person=sel("owner_id",employees,"","Владелец");
  let fields;
  if(t==="games")fields=sel("platform",platformChoices,"PS3","Платформа")+box("code","Код",true)+box("name_en","Название EN",true)+box("name_ru","Название RU")+dropdown("localization",choices(localization),"","","Локализация")+amount("max_buy","Макс. покупка")+amount("avg_buy","Ср. покупка")+amount("min_sell","Мин. продажа")+amount("avg_sell","Ср. продажа");
  if(t==="employees")fields=box("name","Имя сотрудника",true)+sel("active",[[true,"Активен"],[false,"Неактивен"]],true,"Статус");
  if(t==="opening_stock")fields=picker+amount("price","Цена покупки")+state+person;
  if(t==="operations")fields=input("deal_date",today(),"date",`required max="${today()}"`)+sel("kind",choices(kinds),"sell","Операция")+sel("actor_id",employees,"","Исполнитель")+person+box("contact","Покупатель")+state+picker+amount("price","Цена ₽")+sel("method",choices(methods),"meeting","Способ")+'<select name="status" required></select>';
  form.innerHTML=fields+'<button class="primary" type="submit">Подтвердить</button>';
  const f=form.elements;
  if(f.lookup){
    const list=form.querySelector(".choices");
    function choose(g){f.game_code.value=g.code;f.lookup.value=[g.code,g.name_en,g.platform].join(" · ");list.hidden=true;}
    function show(){
      const q=f.game_code.value?"":f.lookup.value.toLowerCase().trim();
      const found=data.games.filter(g=>[g.code,g.name_en,g.name_ru].some(x=>(x||"").toLowerCase().includes(q)));
      list.innerHTML=found.slice(0,40).map(g=>`<button type="button" class="game-choice" data-code="${esc(g.code)}">${esc(g.name_en)} · ${esc(g.code)} · ${esc(g.platform)}</button>`).join("")||"Нет совпадений";
      list.hidden=false;
    }
    f.lookup.onfocus=()=>{f.lookup.select();show();};
    f.lookup.oninput=()=>{f.game_code.value="";show();};
    list.onclick=e=>{if(e.target.dataset.code)choose(game(e.target.dataset.code));};
    list.onmousedown=e=>e.preventDefault();
    f.lookup.onblur=()=>{list.hidden=true;const g=game(f.lookup.value.trim().toUpperCase());if(g.code)choose(g);};
    f.lookup.onkeydown=e=>{if(e.key==="Enter"&&!list.hidden){e.preventDefault();const exact=game(f.lookup.value.trim().toUpperCase());if(exact.code)choose(exact);else if(list.children.length===1)list.firstElementChild.click();}if(e.key==="Escape")list.hidden=true;};
  }
  if(t==="operations"){
    function update(){
      const buy=f.kind.value==="buy",old=f.status.value;
      f.contact.placeholder=buy?"Продавец":"Покупатель";
      f.contact.setAttribute("aria-label",f.contact.placeholder);
      f.owner_id.disabled=buy;
      if(buy)f.owner_id.value=f.actor_id.value;
      f.status.innerHTML=choices(statusNames).filter(([k])=>k!=="delivery"||f.method.value==="delivery").map(([k,l])=>option(k,k==="done"?(buy?"Куплено":"Продано"):l,old)).join("");
    }
    f.kind.onchange=f.actor_id.onchange=f.method.onchange=update;update();
  }
  form.onsubmit=async e=>{
    e.preventDefault();if(saving)return;
    const p=Object.fromEntries(new FormData(form));delete p.lookup;
    if(f.lookup&&!p.game_code)return msg("Выберите игру из списка по коду или названию.",true);
    for(const k of ["price","actor_id","owner_id","max_buy","avg_buy","min_sell","avg_sell"])if(k in p)p[k]=p[k]===""?null:Number(p[k]);
    if(t==="employees")p.active=p.active==="true";
    if(t==="operations"){
      if(p.kind==="buy")p.owner_id=p.actor_id;
      p.partner_id=p.actor_id===p.owner_id?null:p.owner_id;
    }
    saving=true;
    try{await write(t,"insert",p,null,null);form.remove();filters={};msg("Запись добавлена");await refresh(true);if(!$("entry"))render();}
    catch(err){msg(errorText(err),true);}
    finally{saving=false;}
  };
  if(t==="opening_stock")$("importer").onchange=importStock;
}
async function importStock(event){
  const file=event.target.files[0];event.target.value="";
  if(!file||saving)return;
  try{
    const raw=JSON.parse((await file.text()).replace(/^\uFEFF/,""));
    const rows=Array.isArray(raw)?raw:raw.opening_stock;
    if(!Array.isArray(rows)||!rows.length)throw Error("Нужен непустой массив JSON.");
    const batch=rows.map((r,i)=>{
      const code=String(r?.game_code||"").trim().toUpperCase();
      const employee=data.employees.find(e=>e.active&&(r.owner?e.name===r.owner:same(e.id,r.owner_id)));
      if(!game(code).code||!employee||!["new","used"].includes(r.condition)||typeof r.price!=="number"||!Number.isFinite(r.price)||r.price<0||r.price>9999999999.99||Math.abs(r.price*100-Math.round(r.price*100))>0.001)throw Error("Строка "+(i+1)+". Проверьте код, владельца, состояние и цену.");
      return {game_code:code,owner_id:employee.id,condition:r.condition,price:r.price};
    });
    if(!confirm("Добавить дисков: "+batch.length+"? Повторный импорт создаст дополнительные экземпляры."))return;
    saving=true;
    if(demo){
      const db=getDemo();
      for(const r of batch)db.opening_stock.push({...r,id:db.nextIds.opening_stock++,version:1});
      localStorage.setItem(demoKey,JSON.stringify(deriveDemo(db)));
    }else{
      const {error}=await client.rpc("import_opening",{items:batch});if(error)throw error;
    }
    msg("Добавлено дисков: "+batch.length);await refresh(true);
  }catch(e){msg(errorText(e),true);}finally{saving=false;}
}

function parseGames(raw,existing){
  const list=Array.isArray(raw)?raw:raw?.games;
  if(!Array.isArray(list)||!list.length)throw Error("Нужен массив игр или объект с полем games.");
  const seen=new Set(existing.map(g=>g.code.trim().toUpperCase()));
  return list.map((r,i)=>{
    const fail=reason=>{throw Error("Строка "+(i+1)+". "+reason);};
    const str=k=>{if(r?.[k]!=null&&typeof r[k]!=="string")fail("Поле "+k+" должно быть текстом.");return r?.[k]?.trim()||"";};
    const code=str("code").toUpperCase(),name_en=str("name_en");
    const platform=platforms.find(p=>p.toLowerCase()===str("platform").toLowerCase());
    if(!code||!name_en||!platform)fail("Проверьте code, name_en и platform.");
    if(seen.has(code))fail("Код "+code+" повторяется в файле или уже есть в каталоге.");
    seen.add(code);
    const loc=str("localization");
    if(loc&&!Object.hasOwn(localization,loc))fail("Локализация должна быть ru, sub или en.");
    const g={code,platform,name_en,name_ru:str("name_ru")||null,localization:loc||null};
    for(const key of ["max_buy","avg_buy","min_sell","avg_sell"]){
      const v=r[key]??null;
      if(v!==null&&(!Number.isFinite(v)||v<0||v>9999999999.99||Math.abs(v*100-Math.round(v*100))>.001))fail("Некорректная цена "+key);
      g[key]=v;
    }
    return g;
  });
}
async function importGames(ev){
  const file=ev.target.files[0];ev.target.value="";
  if(!file||saving||editorState)return;
  try{
    const raw=JSON.parse((await file.text()).replace(/^\uFEFF/,""));
    if(saving||editorState)return;
    const items=parseGames(raw,data.games);
    if(!confirm("Добавить игр в каталог: "+items.length+"?"))return;
    saving=true;
    try{
      if(demo){
        const db=getDemo();
        db.games.push(...parseGames(items,db.games).map(g=>({...g,version:1})));
        localStorage.setItem(demoKey,JSON.stringify(db));
      }else{
        const {error}=await client.rpc("import_games",{items});
        if(error)throw error;
      }
      filters={};await refresh(true);msg("Добавлено игр: "+items.length);
    }finally{saving=false;}
  }catch(e){msg(errorText(e),true);}
}
