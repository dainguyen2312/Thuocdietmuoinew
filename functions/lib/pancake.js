import {PRICES,isMarkedTest} from './order-core.js';
import {safeResponseShape,classifyTransportError} from './pos-diagnostics.js';
// Legacy website's verified-in-source mapping (not a verified live API read).
// Each combo maps to a single Pancake variation, quantity=1, not 3/6/9 units.
export const COMBO_MAP=Object.freeze({
  1:{label:'1 Chai Xịt Muỗi PestShield',productId:'cdeeafa7-c5a1-4528-9855-5473d857d981',variationId:'35b2c4b9-7de5-4c38-9f7d-54256bbca1f3'},
  2:{label:'Combo 2 Chai Xịt Muỗi PestShield',productId:'c385ca3a-7e80-46dd-af31-2812fe3d77ca',variationId:'ccb5c226-6346-4e72-8fc0-14701ef33570'},
  3:{label:'Combo 3 Chai Xịt Muỗi PestShield',productId:'29c7dcb6-b773-4c37-a93f-8ab873f73e80',variationId:'e70e92a1-37ac-4385-ba51-1d4b7440154c'}
});
export function customId(order,mode){return (mode==='test'?'PEST-AB-TEST-':'PEST-AB-')+order.id.toLowerCase();}
function clean(s){return typeof s==='string'?s.replace(/[\r\n\u0000-\u001f]/g,' ').slice(0,100):'';}
export function buildPayload(env,order,mode,{status=null,finalHash=null}={}){
  const combo=COMBO_MAP[order.pack];
  const test=mode==='test';
  const cid=customId(order,mode);
  const tracking=Object.entries(order.attribution)
    .filter(([k,v])=>k.startsWith('utm_')||k==='advertised_pack')
    .map(([k,v])=>k+'='+clean(v)).filter(x=>x.length>0).join(' | ');
  const name=test?'[TEST] '+order.name:order.name;
  const payload={
    shop_id:Number(env.PANCAKE_SHOP_ID),status:status??(test?17:0),
    custom_id:cid,merge_order:false,is_abandoned_order:false,
    bill_full_name:name,bill_phone_number:order.phone,warehouse_id:env.PANCAKE_WAREHOUSE_ID,
    received_at_shop:false,is_free_shipping:true,shipping_fee:0,cash:0,cod:PRICES[order.pack],
    note:(test||isMarkedTest(order)?'[TEST - KHÔNG GIAO HÀNG] ':'[PESTSHIELD A/B] ')+combo.label+' | '+cid+(!order.address?' | CHƯA CÓ ĐỊA CHỈ - GỌI XÁC NHẬN TRƯỚC KHI GIAO':'')+(tracking?' | '+tracking:'')+(finalHash?' | FINAL:'+finalHash:''),
    shipping_address:{full_name:name,phone_number:order.phone,address:order.address||null,full_address:order.address||null,country_code:'84'},
    items:[{product_id:combo.productId,variation_id:combo.variationId,quantity:1,variation_info:{name:combo.label,retail_price:PRICES[order.pack]},discount_each_product:0,is_bonus_product:false,is_discount_percent:false}],
  };
  // p_utm_* are documented order fields; also keep human-readable note + exact values in D1.
  for(const k of ['utm_source','utm_medium','utm_campaign','utm_term','utm_content']){
    if(order.attribution[k])payload['p_'+k]=order.attribution[k];
  }
  if(env.PANCAKE_ORDER_SOURCE_ID)payload.order_sources=String(env.PANCAKE_ORDER_SOURCE_ID);
  return payload;
}
function endpoint(env,orderId){
  const path='/api/v1/shops/'+encodeURIComponent(env.PANCAKE_SHOP_ID)+'/orders'+(orderId?'/'+encodeURIComponent(orderId):'');
  const url=new URL(path,'https://pos.pages.fm');
  url.searchParams.set('api_key',env.PANCAKE_API_KEY);
  return url;
}
export function safePosId(x){
  if(typeof x==='number')return Number.isSafeInteger(x)&&x>0?String(x):null;
  if(typeof x!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(x)||/^(?:0+|na|n_a|n-a|none|null|undefined|unknown|invalid|false|true|error|success)$/i.test(x))return null;
  return x;
}
export const posResult=body=>body?.data?.order??body?.data??body?.order??body;
export function markerMatches(row,cid){
  if(!row||typeof row!=='object')return false;
  if(row.custom_id!=null)return row.custom_id===cid;
  return typeof row.note==='string'&&row.note.split('|').some(token=>token.trim()===cid);
}
function samePosIdentity(a,b){
  return ['id','display_id'].some(k=>safePosId(a?.[k])!==null&&safePosId(a[k])===safePosId(b?.[k]));
}
function noteHas(row,token){return typeof row?.note==='string'&&row.note.split('|').some(x=>x.trim()===token);}
export function exactListMatch(body,result,cid,finalHash=null){
  if(!body||body.success===false||body.ok===false)return false;
  const data=body.data??body;
  const rows=Array.isArray(data)?data:Array.isArray(data?.orders)?data.orders:[];
  return rows.slice(0,1).some(row=>markerMatches(row,cid)&&samePosIdentity(result,row)&&(!finalHash||noteHas(row,'FINAL:'+finalHash)));
}
function matchesCompleteFields(result,env,order){
  const item=Array.isArray(result.items)&&result.items.length===1?result.items[0]:null;
  const combo=COMBO_MAP[order.pack];
  return result.cod!=null&&result.cod!==''&&Number(result.cod)===order.total&&result.shipping_fee!=null&&result.shipping_fee!==''&&Number(result.shipping_fee)===0&&
    result.warehouse_id!=null&&String(result.warehouse_id)===env.PANCAKE_WAREHOUSE_ID&&item&&
    String(item.product_id)===combo.productId&&String(item.variation_id)===combo.variationId&&Number(item.quantity)===1;
}
export function parsePosAcceptance(body,env,order,mode,{lookup=false,listBody=null,expectedStatus=null,expectedId=null,finalHash=null}={}){
  if(!body||typeof body!=='object'||Array.isArray(body)||('success' in body&&body.success!==true)||body.ok===false||Boolean(body.error))return null;
  const result=posResult(body);
  if(!result||typeof result!=='object'||('success' in result&&result.success!==true)||result.ok===false||Boolean(result.error)||result.is_removed===true)return null;
  // Pancake's actual v1 returned opaque ids. Accept only a bounded safe identifier and exact shop/status.
  // Never use internal order_id alone, generic success, placeholders or arbitrary strings.
  const candidateId=safePosId(result.display_id)??safePosId(result.id);
  const id=expectedId&&[safePosId(result.id),safePosId(result.display_id)].includes(expectedId)?expectedId:expectedId?null:candidateId;
  if(!id||String(result.shop_id)!==String(env.PANCAKE_SHOP_ID))return null;
  const status=Number(result.status);
  if(result.status===null||result.status===undefined||result.status===''||(expectedStatus===null?!(status===0||status===17):status!==expectedStatus))return null;
  if(expectedStatus===null&&mode==='test'&&status!==17)return null;
  if(expectedStatus!==null&&!matchesCompleteFields(result,env,order))return null;
  const expected=customId(order,mode);
  if(result.custom_id!=null&&result.custom_id!==expected)return null;
  // Lookup may omit custom_id and note, as observed in live test. Require exact marker in response
  // or exact marker + same safe id from its narrow, separately authenticated search response.
  // With no explicit custom_id, also require all complete order fields, not just a bare id.
  if(lookup&&finalHash&&!(noteHas(result,'FINAL:'+finalHash)||exactListMatch(listBody,result,expected,finalHash)))return null;
  if(lookup&&result.custom_id!==expected){
    if(!matchesCompleteFields(result,env,order)||!(markerMatches(result,expected)||exactListMatch(listBody,result,expected)))return null;
  }
  if(result.cod!=null&&Number(result.cod)!==order.total)return null;
  if(result.shipping_fee!=null&&Number(result.shipping_fee)!==0)return null;
  if(result.warehouse_id!=null&&String(result.warehouse_id)!==env.PANCAKE_WAREHOUSE_ID)return null;
  if(expectedStatus===1){
    const phoneValue=result.bill_phone_number??result.shipping_address?.phone_number;
    if(phoneValue!=null){
      const normalize=v=>String(v).replace(/[+\s.()-]/g,'').replace(/^84(?=\d{9}$)/,'0');
      if(normalize(phoneValue)!==normalize(order.phone))return null;
    }
  }
  const combo=COMBO_MAP[order.pack];
  if(Array.isArray(result.items)&&
    (result.items.length!==1||String(result.items[0].variation_id)!==combo.variationId||Number(result.items[0].quantity)!==1||
      (result.items[0].product_id!=null&&String(result.items[0].product_id)!==combo.productId)))return null;
  return {id,status,customId:expected};
}
export async function createPosOrder(env,order,mode,fetcher=fetch,onTestDiagnostic=null,{expectedStatus=null}={}){
  let res,data;
  try{
    // Manual never follows a redirect; status check rejects all 3xx. Compatible with older Workers.
    res=await fetcher(endpoint(env),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(buildPayload(env,order,mode,{status:expectedStatus})),signal:AbortSignal.timeout(10000),redirect:'manual'});
    data=await res.json().catch(()=>null);
  }catch(e){
    if(mode==='test'&&onTestDiagnostic)onTestDiagnostic({...safeResponseShape(null,null),...classifyTransportError(e)});
    throw e;
  }
  const accepted=res.ok?parsePosAcceptance(data,env,order,mode,{expectedStatus}):null;
  if(mode==='test'&&onTestDiagnostic){
    const shape=safeResponseShape(data,res.status);
    const result=data?.data?.order??data?.data??data?.order??data;
    shape.resultKeys=safeResponseShape(result,res.status).topKeys;
    shape.parserAccepted=Boolean(accepted);
    shape.responseStatus=typeof result?.status==='number'?result.status:null;
    shape.customIdMatches=result?.custom_id==null?null:result.custom_id===customId(order,mode);
    shape.shopMatches=result?.shop_id==null?null:String(result.shop_id)===String(env.PANCAKE_SHOP_ID);
    shape.codMatches=result?.cod==null?null:Number(result.cod)===order.total;
    onTestDiagnostic(shape);
  }
  return accepted;
}
export async function lookupPosOrder(env,order,mode,fetcher=fetch,{expectedStatus=null,expectedId=null,finalHash=null}={}){
  const res=await fetcher(endpoint(env,customId(order,mode)),{method:'GET',signal:AbortSignal.timeout(5000),redirect:'manual'});
  if(!res.ok)return null;
  const body=await res.json().catch(()=>null);
  const direct=parsePosAcceptance(body,env,order,mode,{lookup:true,expectedStatus,expectedId,finalHash});
  if(direct)return direct;
  const result=posResult(body);
  // A missing custom_id may be disambiguated only with a valid complete GET candidate + exact list marker.
  if(!parsePosAcceptance(body,env,order,mode,{expectedStatus,expectedId})||(result.custom_id!=null&&!finalHash)||!matchesCompleteFields(result,env,order))return null;
  const search=endpoint(env);
  search.searchParams.set('search',customId(order,mode));search.searchParams.set('page_size','1');search.searchParams.set('page_number','1');
  const list=await fetcher(search,{method:'GET',signal:AbortSignal.timeout(5000),redirect:'manual'});
  if(!list.ok)return null;
  return parsePosAcceptance(body,env,order,mode,{lookup:true,listBody:await list.json().catch(()=>null),expectedStatus,expectedId,finalHash});
}

// Update the persisted custom ID, never an order identifier supplied by the client.
// No carrier/dispatch API. Reconciliation is read-only, no blind PUT retry.
export async function confirmPosOrder(env,order,mode,expectedId,finalHash,fetcher=fetch){
  if(!safePosId(expectedId)||!/^([a-f0-9]{64})$/.test(finalHash))return null;
  const res=await fetcher(endpoint(env,customId(order,mode)),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(buildPayload(env,order,mode,{status:1,finalHash})),signal:AbortSignal.timeout(10000),redirect:'manual'});
  const data=await res.json().catch(()=>null);
  return res.ok?parsePosAcceptance(data,env,order,mode,{expectedStatus:1,expectedId}):null;
}

// Read just the exact waiting POS record (or exact search evidence) before PUT. A staff/automation
// transition away from status17 blocks our update. Existing status1 is accepted only if final marker
// and complete reviewed fields are proven. Do not downgrade another POS state.
export async function preflightPosOrder(env,order,mode,expectedId,finalHash,fetcher=fetch){
  if(!safePosId(expectedId))return {state:'unknown'};
  const cid=customId(order,mode);
  const res=await fetcher(endpoint(env,cid),{method:'GET',signal:AbortSignal.timeout(5000),redirect:'manual'});
  if(!res.ok)return {state:'unknown'};
  const body=await res.json().catch(()=>null),result=posResult(body);
  if(!body||('success' in body&&body.success!==true)||body.ok===false||body.error||!result||('success' in result&&result.success!==true)||result.ok===false||result.error||result.is_removed===true||
    String(result.shop_id)!==String(env.PANCAKE_SHOP_ID)||![safePosId(result.id),safePosId(result.display_id)].includes(expectedId)||
    (result.custom_id!=null&&result.custom_id!==cid))return {state:'unknown'};
  const status=Number(result.status);
  if(result.status==null||result.status===''||![17,1].includes(status))return {state:'not_waiting'};
  let listBody=null;
  if(!markerMatches(result,cid)||(status===1&&!noteHas(result,'FINAL:'+finalHash))){
    const search=endpoint(env);
    search.searchParams.set('search',cid);search.searchParams.set('page_size','1');search.searchParams.set('page_number','1');
    const list=await fetcher(search,{method:'GET',signal:AbortSignal.timeout(5000),redirect:'manual'});
    if(!list.ok)return {state:'unknown'};
    listBody=await list.json().catch(()=>null);
  }
  if(!markerMatches(result,cid)&&!exactListMatch(listBody,result,cid))return {state:'unknown'};
  if(status===17)return {state:'waiting'};
  const accepted=parsePosAcceptance(body,env,order,mode,{expectedStatus:1,expectedId,finalHash,lookup:true,listBody});
  return accepted?{state:'confirmed',accepted}:{state:'not_waiting'};
}
