"use strict";
const backupTables=["employees","games","opening_stock","operations","sale_allocations","disc_events","audit_log","disc_sync"];
const backupSeq=["employees_id_seq","opening_stock_id_seq","operations_id_seq","disc_events_id_seq","audit_log_id_seq","stock_event_seq"];
let lastBackup=null;
function restoreScript(snapshot){
 const lines=["-- Avito Discs V6. Только для пустого проекта Supabase.",databaseSchema,
 "begin;","set local standard_conforming_strings=on;",
 "alter table public.audit_log disable trigger disc_sync_after_write;"];
 for(const t of backupTables){
   const raw=snapshot.tables[t];
   if(typeof raw!=="string"||!Array.isArray(JSON.parse(raw)))throw Error("Некорректная выгрузка "+t);
   const json="'"+raw.replaceAll("'","''")+"'::jsonb";
   if(t==="disc_sync"){
     lines.push("update public.disc_sync set revision=("+json+"->0->>'revision')::bigint where id=1;");
   }else{
     lines.push("insert into public."+t+" overriding system value select * from jsonb_populate_recordset(null::public."+t+", "+json+");");
   }
 }
 for(const seq of backupSeq){
   const [value,called]=snapshot.sequences[seq];
   if(!/^[0-9]+$/.test(value)||typeof called!=="boolean")throw Error("Некорректный счётчик");
   lines.push("select setval('public."+seq+"',"+value+","+called+");");
 }
 lines.push("alter table public.audit_log enable trigger disc_sync_after_write;","commit;");
 return lines.join("\n");
}
function backupBusy(busy){
 saving=busy;$("backup").disabled=busy;$("wipe").disabled=busy;
}
async function exportDatabase(){
 if(!ready||!loaded||saving||editorState)return;
 const epoch=generation;lastBackup=null;backupBusy(true);
 try{
   let body,stamp;
   if(demo){
     const db=getDemo();stamp=JSON.stringify(db);
     body=JSON.stringify({mode:"demo",schema:databaseSchema,data:db},null,2);
   }else{
     const {data:snapshot,error}=await client.rpc("disc_backup");
     if(error)throw error;
     body=restoreScript(snapshot);stamp=snapshot.stamp;
   }
   if(epoch!==generation)return;
   const name="Avito_"+new Date().toISOString().replace(/[:.]/g,"-")+(demo?"_demo.json":".sql");
   const url=URL.createObjectURL(new Blob([body],{type:"application/octet-stream"}));
   const link=document.createElement("a");link.href=url;link.download=name;
   document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
   lastBackup={stamp,epoch,name};msg("Проверьте файл в загрузках: "+name);
 }catch(e){msg(errorText(e),true);}finally{backupBusy(false);}
}
async function resetDatabase(){
 if(!ready||!loaded||saving||editorState)return;
 const copy=lastBackup;
 if(!copy||copy.epoch!==generation)return msg("Сначала нажмите Export и проверьте скачанный файл.",true);
 const target=demo?"локальное демо":new URL(window.AVITO_CONFIG.supabaseUrl).hostname;
 const confirmation=prompt("Проверьте, что файл "+copy.name+" сохранён.\n\n"+target+"\nУдалятся все игры, сотрудники, остатки, операции, выплаты и журнал. Счётчики начнутся с 1. Восстановление только из копии.\n\nДля подтверждения введите DELETE ALL");
 if(confirmation!=="DELETE ALL")return;
 backupBusy(true);
 try{
   if(demo){
     if(JSON.stringify(getDemo())!==copy.stamp)throw Error("Данные изменились. Повторите Export.");
     localStorage.setItem(demoKey,JSON.stringify({...empty(),events:[],copies:[],nextIds:{employees:1,opening_stock:1,operations:1},nextStockOrder:1}));
   }else{
     const {error}=await client.rpc("disc_reset",{expected_stamp:copy.stamp,confirmation});
     if(error)throw error;
   }
   if(copy.epoch!==generation)return;
   lastBackup=null;filters={};page="operations";opsTab="all";stockTab="all";
   $("entry")?.remove();data=empty();render();await refresh(true);msg("Данные очищены");
 }catch(e){msg(errorText(e),true);}finally{backupBusy(false);}
}
$("backup").addEventListener("click",exportDatabase);
$("wipe").addEventListener("click",resetDatabase);
