import {parseOrder,hashOrder,verifyTurnstile,notifyTelegram,isMarkedTest} from './order-core.js';
import {orderConfig,testAuthorized} from './order-config.js';
import {createPosOrder,lookupPosOrder,confirmPosOrder,preflightPosOrder,customId,safePosId} from './pancake.js';
export const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const pending=(state,diag=null)=>json({ok:false,error:'order_pending',state,adsEligible:false,...(diag?{testDiagnostic:diag}:{})},202);
const conflict=()=>json({ok:false,error:'id_conflict',adsEligible:false},409);
// Attribution additions/changes on a retry must never replace first-confirm attribution.
// Only keep exact persisted values still supplied by this browser (absence can mean consent withdrawal).
function retainedAttribution(stored,current){
  let original={};try{const x=JSON.parse(stored);if(x&&typeof x==='object'&&!Array.isArray(x))original=x;}catch{}
  return Object.fromEntries(Object.entries(current??{}).filter(([k,v])=>Object.hasOwn(original,k)&&original[k]===v));
}
const getRow=(db,id)=>db.prepare('SELECT payload_hash,state,order_mode,pos_id,pos_status,pos_custom_id,notify_state,workflow,final_payload_hash,attribution FROM orders WHERE submission_id=?').bind(id).first();
const validRow=(row,order,config)=>row?.workflow==='two_step'&&row.order_mode===config.mode&&row.pos_custom_id===customId(order,config.mode);
const enc=new TextEncoder();
async function capability(env,row,order,config){
  const key=await crypto.subtle.importKey('raw',enc.encode(env.ORDER_CONFIRM_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const msg=['pestshield-confirm-v1',env.ORDER_HOSTNAME,config.mode,order.id,row.payload_hash,row.pos_custom_id].join('|');
  const buf=await crypto.subtle.sign('HMAC',key,enc.encode(msg));
  return Array.from(new Uint8Array(buf),v=>v.toString(16).padStart(2,'0')).join('');
}
async function tokenMatches(env,row,order,config,token){
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return false;
  const expected=await capability(env,row,order,config);
  let mismatch=0;for(let i=0;i<expected.length;i++)mismatch|=expected.charCodeAt(i)^token.charCodeAt(i);
  return mismatch===0;
}
async function waiting(env,row,order,config,http=200){
  return json({ok:true,state:'awaiting_confirmation',orderId:row.pos_id,transactionId:row.pos_custom_id,total:order.total,pack:order.pack,confirmationToken:await capability(env,row,order,config),adsEligible:false},http);
}
function confirmed(order,accepted,config,http=200){
  return json({ok:true,state:'pos_accepted',orderId:accepted.id,transactionId:accepted.customId,total:order.total,pack:order.pack,adsEligible:config.mode==='live'&&config.gtmEnabled&&!isMarkedTest(order)},http);
}
async function readBoundedBody(request,max=8192){
  const reader=request.body?.getReader();
  if(!reader)return {text:''};
  let size=0;
  const chunks=[];
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>max){try{await reader.cancel()}catch{}return {tooLarge:true};}
      chunks.push(value);
    }
    const bytes=new Uint8Array(size);let i=0;for(const chunk of chunks){bytes.set(chunk,i);i+=chunk.byteLength;}
    return {text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)};
  }catch{return {invalid:true};}
  finally{try{reader.releaseLock()}catch{}}
}
async function readOrder(context){
  const {request,env}=context;
  if(request.method!=='POST')return {error:json({ok:false,error:'method_not_allowed'},405)};
  const url=new URL(request.url),config=orderConfig(env,url.hostname);
  if(config.mode==='disabled')return {error:json({ok:false,error:'orders_disabled'},503)};
  if(request.headers.get('Origin')!==url.origin)return {error:json({ok:false,error:'origin'},403)};
  if(config.mode==='test'&&!await testAuthorized(env.PESTSHIELD_TEST_SECRET,request.headers.get('X-PestShield-Test')))return {error:json({ok:false,error:'test_unauthorized'},403)};
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||''))return {error:json({ok:false,error:'content_type'},415)};
  if(Number(request.headers.get('Content-Length')||0)>8192)return {error:json({ok:false,error:'too_large'},413)};
  const body=await readBoundedBody(request);
  if(body.tooLarge)return {error:json({ok:false,error:'too_large'},413)};
  if(body.invalid)return {error:json({ok:false,error:'invalid_json'},400)};
  let raw;try{raw=JSON.parse(body.text)}catch{return {error:json({ok:false,error:'invalid_json'},400)}}
  const order=parseOrder(raw);
  if(!order)return {error:json({ok:false,error:'invalid_order'},400)};
  const mark='TEST A/B - KHÔNG GIAO/KHÔNG GỌI';
  if(config.mode==='live'&&(order.phone==='0000000000'||order.name.startsWith(mark)))return {error:json({ok:false,error:'invalid_order'},400)};
  if(config.mode==='test'&&(order.phone!==(env.PESTSHIELD_TEST_PHONE||'0000000000')||!order.name.startsWith(mark)||!order.address.startsWith(mark)))return {error:json({ok:false,error:'test_data_required'},400)};
  return {config,raw,order};
}
async function storeTestDiag(env,order,diag,mode){
  if(mode==='test'&&diag)try{await env.DB.prepare("UPDATE orders SET pos_test_diagnostic=? WHERE submission_id=? AND order_mode='test' AND pos_custom_id=?").bind(JSON.stringify(diag),order.id,customId(order,mode)).run()}catch{}
}
async function recordWaiting(context,order,accepted,config,http){
  const {env}=context;
  const updated=await env.DB.prepare("UPDATE orders SET state='awaiting_confirmation',pos_id=?,pos_status=17,draft_at=CURRENT_TIMESTAMP WHERE submission_id=? AND order_mode=? AND workflow='two_step' AND state IN ('draft_sending','draft_reconcile')").bind(accepted.id,order.id,config.mode).run();
  const row=await getRow(env.DB,order.id);
  if(!validRow(row,order,config)||row?.state!=='awaiting_confirmation'||row.pos_id!==accepted.id)return pending('draft_reconcile');
  return waiting(env,row,order,config,updated.meta?.changes?http:200);
}
async function replayDraft(context,order,hash,row,config){
  if(!validRow(row,order,config)||row.payload_hash!==hash)return conflict();
  if(row.state==='awaiting_confirmation'&&safePosId(row.pos_id)&&row.pos_status===17)return waiting(context.env,row,order,config);
  if(['confirm_preflight','confirm_sending','confirm_reconcile','pos_accepted'].includes(row.state))return json({ok:false,error:'already_confirming_or_confirmed',adsEligible:false},409);
  if(['draft_sending','draft_reconcile'].includes(row.state)){
    let accepted=null;try{accepted=await lookupPosOrder(context.env,order,config.mode,fetch,{expectedStatus:17})}catch{}
    if(accepted)return recordWaiting(context,order,accepted,config,200);
  }
  return pending('draft_reconcile');
}
export async function createDraft(context){
  const {request,env}=context;
  try{
    const input=await readOrder(context);if(input.error)return input.error;
    const {config,raw,order}=input;
    const hash=await hashOrder({...order,attribution:{}}),existing=await getRow(env.DB,order.id);
    if(existing)return await replayDraft(context,order,hash,existing,config);
    if(config.mode==='test'&&env.PESTSHIELD_TEST_ALLOWED_ID!==order.id)return json({ok:false,error:'test_id_not_armed'},403);
    if(config.mode==='live'&&!await verifyTurnstile(env,raw.turnstileToken,request.headers.get('CF-Connecting-IP')))return json({ok:false,error:'challenge_failed'},403);
    // Atomically cap bursts of NEW drafts for one normalized phone. Exact UUID
    // retries and final confirmations are unaffected; operator TEST is excluded.
    const inserted=await env.DB.prepare("INSERT INTO orders (submission_id,payload_hash,name,phone,address,pack,total,attribution,state,order_mode,pos_custom_id,workflow) SELECT ?,?,?,?,?,?,?,?,'draft_sending',?,?,'two_step' WHERE ?<>'live' OR (SELECT COUNT(*) FROM orders WHERE phone=? AND order_mode='live' AND workflow='two_step' AND created_at>=datetime('now','-10 minutes'))<3 ON CONFLICT(submission_id) DO NOTHING").bind(order.id,hash,order.name,order.phone,order.address,order.pack,order.total,JSON.stringify(order.attribution),config.mode,customId(order,config.mode),config.mode,order.phone).run();
    if(!inserted.meta?.changes){
      const row=await getRow(env.DB,order.id);
      if(row)return await replayDraft(context,order,hash,row,config);
      return json({ok:false,error:'too_many_attempts',adsEligible:false},429);
    }
    let accepted=null,diag=null;
    try{accepted=await createPosOrder(env,order,config.mode,fetch,x=>{diag=x},{expectedStatus:17})}catch{}
    await storeTestDiag(env,order,diag,config.mode);
    if(!accepted){
      await env.DB.prepare("UPDATE orders SET state='draft_reconcile' WHERE submission_id=? AND workflow='two_step' AND state='draft_sending'").bind(order.id).run();
      return pending('draft_reconcile',config.mode==='test'?diag:null);
    }
    return await recordWaiting(context,order,accepted,config,201);
  }catch{return json({ok:false,error:'temporarily_unavailable',adsEligible:false},503)}
}
async function scheduleNotice(context,order,accepted,config){
  const task=(async()=>{
    try{
      const claim=await context.env.DB.prepare("UPDATE orders SET notify_state='sending' WHERE submission_id=? AND workflow='two_step' AND state='pos_accepted' AND pos_status=1 AND notify_state='pending'").bind(order.id).run();
      if(!claim.meta?.changes)return;
      try{await notifyTelegram(context.env,order,accepted,config.mode);await context.env.DB.prepare("UPDATE orders SET notify_state='sent' WHERE submission_id=? AND notify_state='sending'").bind(order.id).run()}
      catch{await context.env.DB.prepare("UPDATE orders SET notify_state='review_required' WHERE submission_id=? AND notify_state='sending'").bind(order.id).run()}
    }catch{}
  })();
  if(typeof context.waitUntil==='function')context.waitUntil(task);else await task;
}
async function recordConfirmed(context,order,accepted,config,hash,http){
  const {env}=context;
  const updated=await env.DB.prepare("UPDATE orders SET state='pos_accepted',pos_status=1,accepted_at=CURRENT_TIMESTAMP WHERE submission_id=? AND order_mode=? AND workflow='two_step' AND pos_id=? AND final_payload_hash=? AND state IN ('confirm_preflight','confirm_sending','confirm_reconcile')").bind(order.id,config.mode,accepted.id,hash).run();
  const row=await getRow(env.DB,order.id);
  if(!validRow(row,order,config)||row.state!=='pos_accepted'||row.pos_status!==1||row.pos_id!==accepted.id||row.final_payload_hash!==hash)return pending('confirm_reconcile');
  await scheduleNotice(context,order,accepted,config);
  return confirmed(order,accepted,config,updated.meta?.changes?http:200);
}
async function advancePreflight(context,order,hash,row,config){
  const {env}=context;
  if(!safePosId(row.pos_id)||row.pos_status!==17)return pending('confirm_reconcile');
  let preflight;
  try{preflight=await preflightPosOrder(env,order,config.mode,row.pos_id,hash)}catch{return pending('confirm_preflight')}
  // Nothing has been sent to POS yet. Temporary transport/identity uncertainty remains retriable read-only.
  if(preflight.state==='unknown')return pending('confirm_preflight');
  if(preflight.state==='confirmed')return recordConfirmed(context,order,preflight.accepted,config,hash,200);
  if(preflight.state!=='waiting'){
    await env.DB.prepare("UPDATE orders SET state='confirm_reconcile' WHERE submission_id=? AND workflow='two_step' AND state='confirm_preflight' AND final_payload_hash=?").bind(order.id,hash).run();
    return pending('confirm_reconcile');
  }
  // The sole claimant moves to the ambiguous-write state BEFORE the network PUT. Even another
  // concurrent successful preflight cannot send a second mutation, and any later replay is GET-only.
  const persisted=await getRow(env.DB,order.id);
  if(!validRow(persisted,order,config)||persisted.final_payload_hash!==hash)return conflict();
  if(persisted.state!=='confirm_preflight')return replayConfirm(context,order,hash,persisted,config);
  const attribution=retainedAttribution(persisted.attribution,order.attribution);
  const outboundOrder={...order,attribution};
  // Persist exactly the (possibly reduced) outbound attribution as part of the sole PUT claim.
  // A concurrent claimant cannot add identifiers or override the chosen subset.
  const claim=await env.DB.prepare("UPDATE orders SET state='confirm_sending',attribution=? WHERE submission_id=? AND workflow='two_step' AND state='confirm_preflight' AND final_payload_hash=? AND pos_id=? AND attribution=?").bind(JSON.stringify(attribution),order.id,hash,row.pos_id,persisted.attribution).run();
  if(!claim.meta?.changes){
    const current=await getRow(env.DB,order.id);
    return validRow(current,order,config)&&current.state!=='confirm_preflight'?await replayConfirm(context,order,hash,current,config):pending('confirm_preflight');
  }
  let accepted=null;
  try{accepted=await confirmPosOrder(env,outboundOrder,config.mode,row.pos_id,hash)}catch{}
  if(!accepted){
    await env.DB.prepare("UPDATE orders SET state='confirm_reconcile' WHERE submission_id=? AND workflow='two_step' AND state='confirm_sending'").bind(order.id).run();
    return pending('confirm_reconcile');
  }
  return recordConfirmed(context,order,accepted,config,hash,200);
}
async function replayConfirm(context,order,hash,row,config){
  if(row.final_payload_hash!==hash)return conflict();
  if(row.state==='confirm_preflight')return advancePreflight(context,order,hash,row,config);
  if(row.state==='pos_accepted'&&row.pos_status===1&&safePosId(row.pos_id)){
    const accepted={id:row.pos_id,status:1,customId:row.pos_custom_id};
    await scheduleNotice(context,order,accepted,config);return confirmed(order,accepted,config);
  }
  if(['confirm_sending','confirm_reconcile'].includes(row.state)&&safePosId(row.pos_id)){
    let accepted=null;try{accepted=await lookupPosOrder(context.env,order,config.mode,fetch,{expectedStatus:1,expectedId:row.pos_id,finalHash:hash})}catch{}
    if(accepted)return recordConfirmed(context,order,accepted,config,hash,200);
  }
  return pending('confirm_reconcile');
}
export async function confirmDraft(context){
  const {env}=context;
  try{
    const input=await readOrder(context);if(input.error)return input.error;
    const {config,raw,order}=input;
    const row=await getRow(env.DB,order.id);
    if(!validRow(row,order,config)||!await tokenMatches(env,row,order,config,raw.confirmationToken))return json({ok:false,error:'confirmation_unauthorized',adsEligible:false},403);
    // Tracking-only consent/UTM changes on retry do not turn the same reviewed order into a conflict.
    // The first claimant's persisted attribution is authoritative; before PUT a retry may only reduce it. After mutation starts it is frozen.
    const hash=await hashOrder({...order,attribution:{}});
    if(row.state!=='awaiting_confirmation')return ['confirm_preflight','confirm_sending','confirm_reconcile','pos_accepted'].includes(row.state)?await replayConfirm(context,order,hash,row,config):pending('draft_reconcile');
    if(row.pos_status!==17||!safePosId(row.pos_id)||row.final_payload_hash!=null)return conflict();
    // Final data can differ from valid draft, but first atomic claimant fixes the reviewed final payload.
    const claimed=await env.DB.prepare("UPDATE orders SET state='confirm_preflight',final_payload_hash=?,name=?,phone=?,address=?,pack=?,total=?,attribution=?,confirm_started_at=CURRENT_TIMESTAMP WHERE submission_id=? AND workflow='two_step' AND state='awaiting_confirmation' AND final_payload_hash IS NULL").bind(hash,order.name,order.phone,order.address,order.pack,order.total,JSON.stringify(order.attribution),order.id).run();
    if(!claimed.meta?.changes){const current=await getRow(env.DB,order.id);return validRow(current,order,config)?await replayConfirm(context,order,hash,current,config):conflict();}
    return await advancePreflight(context,order,hash,row,config);
  }catch{return json({ok:false,error:'temporarily_unavailable',adsEligible:false},503)}
}

// Operational telemetry is separate from ordering. Never create/update a POS order,
// never send information to Ads, and never accept status for an unconfirmed draft.
export async function recordMeasurement({request,env}) {
  try {
    const url=new URL(request.url),config=orderConfig(env,url.hostname);
    if(request.method!=='POST')return json({ok:false},405);
    if(config.mode!=='live'||!config.gtmEnabled||request.headers.get('Origin')!==url.origin)return json({ok:false},403);
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||''))return json({ok:false},415);
    const body=await readBoundedBody(request,1024);
    if(body.tooLarge)return json({ok:false},413);
    if(body.invalid)return json({ok:false},400);
    let raw;try{raw=JSON.parse(body.text)}catch{return json({ok:false},400);}
    const rank={not_granted:1,queued:2,tag_callback:3};
    if(!raw||typeof raw.submissionId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(raw.submissionId)||typeof raw.status!=='string'||!Object.hasOwn(rank,raw.status))return json({ok:false},400);
    const order={id:raw.submissionId};
    const row=await getRow(env.DB,order.id);
    if(!validRow(row,order,config)||row.state!=='pos_accepted'||row.pos_status!==1||!safePosId(row.pos_id)||!await tokenMatches(env,row,order,config,raw.confirmationToken))return json({ok:false},403);
    await env.DB.prepare("INSERT INTO order_measurement_diagnostics (submission_id,status,rank) VALUES (?,?,?) ON CONFLICT(submission_id) DO UPDATE SET status=excluded.status,rank=excluded.rank,updated_at=CURRENT_TIMESTAMP WHERE excluded.rank>order_measurement_diagnostics.rank").bind(order.id,raw.status,rank[raw.status]).run();
    return json({ok:true});
  }catch{return json({ok:false},503);}
}
