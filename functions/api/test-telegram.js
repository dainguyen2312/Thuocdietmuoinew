import {orderConfig,testAuthorized} from '../lib/order-config.js';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const MARK='TEST A/B - KHÔNG GIAO/KHÔNG GỌI';
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export async function onRequest({request,env}){
 const url=new URL(request.url);
 if(request.method!=='POST')return json({ok:false,error:'method_not_allowed'},405);
 if(orderConfig(env,url.hostname).mode!=='test')return json({ok:false,error:'disabled'},404);
 if(request.headers.get('Origin')!==url.origin||!await testAuthorized(env.PESTSHIELD_TEST_SECRET,request.headers.get('X-PestShield-Test')))return json({ok:false,error:'unauthorized'},403);
 const ids=url.searchParams.getAll('id');
 if(ids.length!==1||!ID.test(ids[0]))return json({ok:false,error:'invalid_id'},400);
 try{
   const row=await env.DB.prepare('SELECT name,phone,address,order_mode,pos_custom_id FROM orders WHERE submission_id=?').bind(ids[0]).first();
   if(!row||row.order_mode!=='test'||!['0000000000',env.PESTSHIELD_TEST_PHONE].includes(row.phone)||!row.name?.startsWith(MARK)||!row.address?.startsWith(MARK)||row.pos_custom_id!=='PEST-AB-TEST-'+ids[0].toLowerCase())return json({ok:false,error:'not_marked_test'},404);
   // Singleton claim for the isolated DB (also blocks a repeat using a different UUID).
   const claim=await env.DB.prepare("INSERT INTO integration_probes (probe_key,submission_id,state) VALUES ('telegram_connection',?,'sending') ON CONFLICT(probe_key) DO NOTHING").bind(ids[0]).run();
   if(!claim.meta?.changes){
     const current=await env.DB.prepare("SELECT state FROM integration_probes WHERE probe_key='telegram_connection'").first();
     const state=['sending','sent','review_required'].includes(current?.state)?current.state:'review_required';
     return json({ok:state==='sent',state,replayed:true},state==='sent'?200:409);
   }
   let sent=false,status=null;
   try{
     const response=await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendMessage',{
       method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:'PESTSHIELD A/B – TEST KẾT NỐI TELEGRAM. Không có đơn hàng, không giao hàng.',disable_web_page_preview:true}),
       redirect:'manual',signal:AbortSignal.timeout(8000)
     });
     status=response.status;
     const body=await response.json().catch(()=>null);
     sent=response.ok&&body?.ok===true;
   }catch{/* a request may have reached Telegram; do not resend */}
   const state=sent?'sent':'review_required';
   try{await env.DB.prepare("UPDATE integration_probes SET state=?,updated_at=CURRENT_TIMESTAMP WHERE probe_key='telegram_connection' AND state='sending'").bind(state).run()}catch{return json({ok:false,state:'review_required',telegramHttp:status},503)}
   return json({ok:sent,state,telegramHttp:status},sent?201:502);
 }catch{return json({ok:false,state:'review_required'},503);}
}
