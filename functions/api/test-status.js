import {orderConfig,testAuthorized} from '../lib/order-config.js';
import {COMBO_MAP,parsePosAcceptance,exactListMatch,markerMatches,safePosId,posResult} from '../lib/pancake.js';
import {safeResponseShape,classifyPosMessage,classifyTransportError} from '../lib/pos-diagnostics.js';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const MARK='TEST A/B - KHÔNG GIAO/KHÔNG GỌI';
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const KNOWN=['success','ok','error','errors','message','code','data','order','id','display_id','order_id','custom_id','shop_id','status','status_name','cod','total_price','money_to_collect','cash','warehouse_id','shipping_fee','is_removed','items','variations','products','total_entries','page_number','page_size','total_pages','result','variation_id','product_id','quantity','variation_info','is_bot','type'];
const keys=(o)=>o&&typeof o==='object'&&!Array.isArray(o)?KNOWN.filter(k=>Object.hasOwn(o,k)):[];
const asNum=(x)=>typeof x==='number'&&Number.isFinite(x)?x:typeof x==='string'&&/^-?\d{1,20}$/.test(x)?Number(x):null;
async function read(url,fetcher=fetch){
  try{
    const r=await fetcher(url,{method:'GET',signal:AbortSignal.timeout(6000),redirect:'manual'});
    const b=await r.json().catch(()=>null);
    return {status:r.status,ok:r.ok,body:b};
  }catch{return {status:null,ok:false,body:null};}
}
// Telegram Bot API supports POST getMe; it tests auth/transport and cannot send a message.
// Compare strict redirect initialization behavior to older compatibility mode manual fail-closed.
async function getMeTransport(url,redirect,fetcher=fetch){
  try{
    const r=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(6000),redirect});
    const data=await r.json().catch(()=>null);
    return {http:r.status,ok:r.ok&&data?.ok===true,isBot:data?.result?.is_bot===true,errorName:null,errorClass:r.status>=300&&r.status<400?'redirect_response':null};
  }catch(e){return {http:null,ok:false,isBot:false,...classifyTransportError(e)};}
}
function base(env,host,path,query={}){
  const u=new URL('/api/v1/shops/'+encodeURIComponent(env.PANCAKE_SHOP_ID)+path,host);
  u.searchParams.set('api_key',env.PANCAKE_API_KEY);
  for(const [k,v] of Object.entries(query))u.searchParams.set(k,v);
  return u;
}
function orderDiagnostic(resp,env,order,listResp=null,workflowRow=null){
  const b=resp.body,o=b?.data?.order??b?.data??b?.order??b;
  const match=(v,expected)=>v==null?null:String(v)===String(expected);
  const expected=COMBO_MAP[order.pack];
  const item=Array.isArray(o?.items)&&o.items.length===1?o.items[0]:null;
  const cid='PEST-AB-TEST-'+order.id.toLowerCase();
  const listBody=listResp?.ok?listResp.body:null;
  const isTwoStep=workflowRow?.workflow==='two_step';
  const isConfirm=isTwoStep&&['confirm_preflight','confirm_sending','confirm_reconcile','pos_accepted'].includes(workflowRow.state);
  const options={lookup:true,listBody,...(isTwoStep?{expectedStatus:isConfirm?1:17,expectedId:workflowRow.pos_id||null,finalHash:isConfirm?workflowRow.final_payload_hash:null}:{})};
  const accepted=resp.ok?parsePosAcceptance(b,env,order,'test',options):null;
  const matchExact=markerMatches(o,cid)||exactListMatch(listBody,o,cid);
  return {http:resp.status,ok:resp.ok,topKeys:keys(b),orderKeys:keys(o),apiSuccess:typeof b?.success==='boolean'?b.success:null,messageClass:classifyPosMessage(b,resp.status),
    numericErrorCode:asNum(b?.error?.code??b?.code),numericDisplayId:matchExact?asNum(o?.display_id??o?.id):null,posDisplayId:matchExact?(safePosId(o?.display_id)??safePosId(o?.id)):null,
    status:asNum(o?.status),shopMatches:match(o?.shop_id,env.PANCAKE_SHOP_ID),customIdMatches:match(o?.custom_id,'PEST-AB-TEST-'+order.id.toLowerCase()),
    codMatches:match(o?.cod,order.total),shippingZero:match(o?.shipping_fee,0),warehouseMatches:match(o?.warehouse_id,env.PANCAKE_WAREHOUSE_ID),
    itemCount:Array.isArray(o?.items)?o.items.length:null,variationMatches:match(item?.variation_id,expected.variationId),productMatches:match(item?.product_id,expected.productId),quantityMatches:match(item?.quantity,1),
    parserAccepted:Boolean(accepted),exactListIdentityMatched:exactListMatch(listBody,o,cid)};
}
function productDiagnostic(resp){
  const root=resp.body;
  const found=Object.fromEntries([1,2,3].map(n=>[n,{product:false,variation:false,pair:false}]));
  function walk(o,inherited=null,depth=0){
    if(!o||typeof o!=='object'||depth>9)return;
    if(Array.isArray(o)){for(const item of o.slice(0,100))walk(item,inherited,depth+1);return;}
    const current=o.product_id??o.product?.id??inherited;
    for(const n of [1,2,3]){
      const x=COMBO_MAP[n],f=found[n];
      if(current===x.productId||o.id===x.productId)f.product=true;
      if(o.variation_id===x.variationId||o.id===x.variationId){f.variation=true;if(current===x.productId||inherited===x.productId)f.pair=true;}
    }
    const inheritedProduct=Object.values(COMBO_MAP).some(x=>o.id===x.productId)?o.id:current;
    for(const k of ['data','products','variations','variation','variation_info','product','items','result'])if(o[k])walk(o[k],inheritedProduct,depth+1);
  }
  walk(root);
  return {http:resp.status,ok:resp.ok,topKeys:keys(root),dataKeys:keys(root?.data),apiSuccess:typeof root?.success==='boolean'?root.success:null,matchedCombos:found};
}
// Search by the exact synthetic custom ID, which was also written as a standalone note token.
// A list success indicates read access, but absence in one returned page is not proof of nonexistence.
function listDiagnostic(resp,cid){
  const b=resp.body,data=b?.data??b;
  const rows=Array.isArray(data)?data:Array.isArray(data?.orders)?data.orders:null;
  const recognized=Array.isArray(rows);
  const readSucceeded=resp.ok&&b?.success!==false&&b?.ok!==false&&recognized;
  const matches=readSucceeded?rows.slice(0,1).filter(o=>o&&(
    o.custom_id===cid||(typeof o.note==='string'&&o.note.split('|').some(token=>token.trim()===cid))
  )).length:null;
  return {http:resp.status,apiSuccess:typeof b?.success==='boolean'?b.success:null,messageClass:classifyPosMessage(b,resp.status),readSucceeded,exactMatch:matches===null?null:matches>0,exactMatchCount:matches};
}
// Only disclose numeric IDs of sources whose names contain website/PestShield. Fixed labels avoid echoing
// arbitrary user-supplied source names that might contain extraneous information.
function sourceDiagnostic(resp){
  const b=resp.body,sources=[];
  function walk(o,depth=0){
    if(!o||typeof o!=='object'||depth>8||sources.length>=20)return;
    if(Array.isArray(o)){for(const item of o.slice(0,100))walk(item,depth+1);return;}
    if(typeof o.name==='string'){
      const website=/website|landing page|trang web/i.test(o.name),pestshield=/pestshield/i.test(o.name);
      const id=asNum(o.id??o.order_source_id);
      if((website||pestshield)&&Number.isSafeInteger(id)&&!sources.some(x=>x.id===id)){
        sources.push({id,name:website&&pestshield?'Website PestShield':website?'Website':'PestShield'});
      }
    }
    for(const k of ['data','nodes','children','order_sources','sources','result'])if(o[k])walk(o[k],depth+1);
  }
  if(resp.ok&&b?.success!==false)walk(b);
  return {http:resp.status,apiSuccess:typeof b?.success==='boolean'?b.success:null,messageClass:classifyPosMessage(b,resp.status),sources};
}
function telegramDiagnostic(resp,env,chat=false){
 const data=resp.body;
 return {http:resp.status,ok:resp.ok&&data?.ok===true,topKeys:keys(data),resultKeys:keys(data?.result),
 ...(chat?{chatMatches:data?.result?.id!=null?String(data.result.id)===String(env.TELEGRAM_CHAT_ID):null}:{isBot:typeof data?.result?.is_bot==='boolean'?data.result.is_bot:null})};
}
export async function onRequest({request,env}){
  const url=new URL(request.url);
  if(request.method!=='GET')return json({ok:false,error:'method_not_allowed'},405);
  if(orderConfig(env,url.hostname).mode!=='test')return json({ok:false,error:'disabled'},404);
  if(request.headers.get('Origin')!==url.origin||!await testAuthorized(env.PESTSHIELD_TEST_SECRET,request.headers.get('X-PestShield-Test')))return json({ok:false,error:'unauthorized'},403);
  const ids=url.searchParams.getAll('id');
  if(ids.length!==1||!ID.test(ids[0]))return json({ok:false,error:'invalid_id'},400);
  try{
    const row=await env.DB.prepare("SELECT submission_id,name,phone,address,pack,total,order_mode,pos_custom_id,state,notify_state,pos_test_diagnostic,workflow,pos_id,pos_status,final_payload_hash FROM orders WHERE submission_id=?").bind(ids[0]).first();
    if(!row||row.order_mode!=='test'||!['0000000000',env.PESTSHIELD_TEST_PHONE].includes(row.phone)||!row.name?.startsWith(MARK)||!row.address?.startsWith(MARK)||row.pos_custom_id!=='PEST-AB-TEST-'+ids[0].toLowerCase()||!COMBO_MAP[row.pack])return json({ok:false,error:'not_marked_test'},404);
    const order={id:ids[0],pack:Number(row.pack),total:Number(row.total)};
    const host='https://pos.pages.fm';
    const [lookup,orderList,products,warehouses,sources,me,chat]=await Promise.all([
      read(base(env,host,'/orders/'+encodeURIComponent(row.pos_custom_id))),
      read(base(env,host,'/orders',{search:row.pos_custom_id,page_size:'1',page_number:'1'})),
      read(base(env,host,'/products/variations',{search:'PestShield',page_size:'30'})),
      read(base(env,host,'/warehouses')),
      read(base(env,host,'/order_source')),
      read(new URL('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/getMe')),
      read(new URL('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/getChat?'+new URLSearchParams({chat_id:env.TELEGRAM_CHAT_ID})))
    ]);
    const telegramMeUrl=new URL('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/getMe');
    const strictPost=await getMeTransport(telegramMeUrl,'error');
    let manualPost=null;
    if(['redirect_init_unsupported','redirect_error'].includes(strictPost.errorClass))manualPost=await getMeTransport(telegramMeUrl,'manual');
    // Only follow the documented legacy host as a new explicit readonly request if canonical transport/route fails;
    // don't retry permission/rate-limit responses (401/403/429).
    let legacy=null;
    if(lookup.status===null||lookup.status===404||(lookup.status>=300&&lookup.status<400)){
      legacy=await read(base(env,'https://pos.pancake.vn','/orders/'+encodeURIComponent(row.pos_custom_id)));
    }
    let stored=null;
    try{const x=JSON.parse(row.pos_test_diagnostic);if(x&&typeof x==='object')stored={http:asNum(x.http),topKeys:keys(Object.fromEntries((x.topKeys||[]).filter(k=>KNOWN.includes(k)).map(k=>[k,true]))),messageClass:typeof x.messageClass==='string'&&/^[a-z_]{1,40}$/.test(x.messageClass)?x.messageClass:null,apiSuccess:typeof x.apiSuccess==='boolean'?x.apiSuccess:null,numericErrorCode:asNum(x.numericErrorCode),parserAccepted:x.parserAccepted===true,errorName:['TypeError','TimeoutError','AbortError','NetworkError','SecurityError','Error','RangeError','OtherError'].includes(x.errorName)?x.errorName:null,errorClass:['transport_unknown','timeout_or_abort','redirect_init_unsupported','redirect_error','policy_or_blocked','invalid_init','network_error'].includes(x.errorClass)?x.errorClass:null,responseStatus:asNum(x.responseStatus),customIdMatches:typeof x.customIdMatches==='boolean'?x.customIdMatches:null,shopMatches:typeof x.shopMatches==='boolean'?x.shopMatches:null,codMatches:typeof x.codMatches==='boolean'?x.codMatches:null};}catch{}
    const warehouseData=warehouses.body?.data??warehouses.body;
    const warehouseRows=Array.isArray(warehouseData)?warehouseData:Array.isArray(warehouseData?.warehouses)?warehouseData.warehouses:[];
    const warehouse={...safeResponseShape(warehouses.body,warehouses.status),warehouseMatches:warehouseRows.some(x=>String(x?.id??x?.warehouse_id)===env.PANCAKE_WAREHOUSE_ID),count:warehouseRows.length};
    return json({ok:true,createDiagnostic:stored,warehouse,d1:{state:row.state,notifyState:row.notify_state,pack:order.pack,total:order.total,workflow:row.workflow??'legacy',posStatus:asNum(row.pos_status)},
      pos:orderDiagnostic(lookup,env,order,orderList,row),orderList:listDiagnostic(orderList,row.pos_custom_id),orderSources:sourceDiagnostic(sources),legacyPos:legacy?orderDiagnostic(legacy,env,order):null,
      products:productDiagnostic(products),telegram:{bot:telegramDiagnostic(me,env),chat:telegramDiagnostic(chat,env,true),readOnlyPostTransport:{strictPost,manualPost}}});
  }catch{return json({ok:false,error:'diagnostic_failed'},503);}
}
