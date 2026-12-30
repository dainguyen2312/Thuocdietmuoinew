import {orderConfig} from '../lib/order-config.js';
const EVENTS=new Set(['page_open','scroll_25','scroll_50','scroll_75','scroll_90','cta_click','order_view','form_start','review_open','confirm_click','receipt_shown']);
const LIMIT=512;
const response=status=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
async function readBody(request){
  const reader=request.body?.getReader();if(!reader)return null;
  const buf=new Uint8Array(LIMIT);let size=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;
      if(size+value.byteLength>LIMIT){try{await reader.cancel();}catch{}return null;}
      buf.set(value,size);size+=value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,size)));
  }catch{return null;}finally{try{reader.releaseLock();}catch{}}
}
export async function onRequest({request,env}){
  try{
    if(request.method!=='POST')return response(405);
    const url=new URL(request.url);
    if(orderConfig(env,url.hostname).mode!=='live')return response(404);
    if(request.headers.get('Origin')!==url.origin||
       (request.headers.has('Sec-Fetch-Site')&&request.headers.get('Sec-Fetch-Site')!=='same-origin'))return response(403);
    if(request.headers.get('Sec-GPC')==='1'||request.headers.get('DNT')==='1')return response(204);
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||''))return response(415);
    if(Number(request.headers.get('Content-Length')||0)>LIMIT)return response(413);
    const body=await readBody(request);
    if(!body||Array.isArray(body)||Object.keys(body).length!==1||!Array.isArray(body.events)||
       !body.events.length||body.events.length>EVENTS.size||body.events.some(e=>typeof e!=='string'||!EVENTS.has(e)))return response(400);
    // One bounded, parameterized write per batch. Nothing links rows to a visitor.
    const unique=[...new Set(body.events)];
    const values=unique.map(()=>"(date('now','+7 hours'),?,1)").join(',');
    await env.DB.prepare("INSERT INTO funnel_daily(day_vn,event,count) VALUES "+values+
      " ON CONFLICT(day_vn,event) DO UPDATE SET count=funnel_daily.count+1 WHERE funnel_daily.count<5000").bind(...unique).run();
    return response(204);
  }catch{return response(503);}
}
