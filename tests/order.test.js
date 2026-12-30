import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {parseOrder,formatNotice,notifyTelegram,verifyTurnstile} from '../functions/lib/order-core.js';
import {buildPayload,parsePosAcceptance,customId,COMBO_MAP,lookupPosOrder,safePosId} from '../functions/lib/pancake.js';
import {onRequest} from '../functions/api/order.js';
import {onRequest as confirmRequest} from '../functions/api/order/confirm.js';
import {onRequest as measurementRequest} from '../functions/api/order/measurement.js';
import {onRequest as configRequest} from '../functions/api/config.js';

const raw={submissionId:'c728adcd-1234-4321-8abc-550a0ab34567',name:'Khách mẫu',phone:'0900000000',address:'Địa chỉ mẫu Việt Nam',pack:2,total:1,attribution:{utm_source:'google',utm_campaign:'winter',private:'discard'}};
const testRaw={...raw,name:'TEST A/B - KHÔNG GIAO/KHÔNG GỌI',phone:'0000000000',address:'TEST A/B - KHÔNG GIAO/KHÔNG GỌI'};
const secret='mock-operator-12345678';
const accepted={id:'1418',status:0,customId:customId(parseOrder(raw),'live')};
const commonEnv={ORDER_MODE:'pos-live',ORDER_CONFIRM_SECRET:'mock-confirm-secret-at-least-32-characters',TURNSTILE_SITEKEY:'mock-sitekey',TURNSTILE_SECRET:'mock',ORDER_HOSTNAME:'example.com',TELEGRAM_BOT_TOKEN:'mock',TELEGRAM_CHAT_ID:'mock',PANCAKE_API_KEY:'mock',PANCAKE_SHOP_ID:'1234',PANCAKE_WAREHOUSE_ID:'warehouse',GTM_ENABLED:'true',TRACKING_MODE:'direct',ADS_CONVERSION_ID:'AW-11539899883',ADS_CONVERSION_LABEL:'QPZ5CPme86MaEOvL0_4q'};
function mockDb(){
 const sql=new DatabaseSync(':memory:');
 for(const f of readdirSync(new URL('../migrations/',import.meta.url)).sort())sql.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
 const db={prepare(query){let args=[];return {bind(...a){args=a;return this;},async first(){return sql.prepare(query).get(...args)??null;},async run(){return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}};}}}};
 const rows={get(id){return sql.prepare('SELECT * FROM orders WHERE submission_id=?').get(id)},get size(){return Number(sql.prepare('SELECT COUNT(*) n FROM orders').get().n)}};
 return {db,rows,sql};
}
function harness(t,{mode='live',failPost=false,uncertain=false,uncertainPut=false,failPut=false,failTele=false,changeStatus=false,preflightFailOnce=false}={}){
 const {db,rows,sql}=mockDb(),settled=[];
 const env={...commonEnv,DB:db,ORDER_MODE:'pos-'+mode,PESTSHIELD_TEST_SECRET:secret,PESTSHIELD_TEST_ALLOWED_ID:raw.submissionId};
 const sent={post:0,put:0,get:0,telegram:0,turnstile:0,payloads:[]};
 const opaque='order-a123-b456';
 let posOrder;
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
   const u=new URL(url),str=String(url);
   if(str.includes('siteverify')){sent.turnstile++;return new Response('{"success":true,"hostname":"example.com","action":"pestshield_order"}');}
   if(str.includes('pos.pages.fm')){
     assert.equal(rows.size,1,'orders persisted before POS');
     if(opts.method==='POST'){
       assert.equal(opts.redirect,'manual');assert.equal(rows.get(raw.submissionId).state,'draft_sending');
       sent.post++;const p=JSON.parse(opts.body);sent.payloads.push(p);
       assert.equal(p.status,17);
       if(failPost)return Response.json({success:false,id:'N/A'});
       posOrder={id:opaque,status:changeStatus?1:p.status,shop_id:p.shop_id,custom_id:p.custom_id,cod:p.cod,warehouse_id:p.warehouse_id,shipping_fee:0,items:p.items,note:p.note};
       if(uncertain)throw new Error('connection lost after possible commit');
       return Response.json({success:true,data:posOrder});
     }
     if(opts.method==='PUT'){
       assert.equal(opts.redirect,'manual');assert.equal(rows.get(raw.submissionId).state,'confirm_sending');
       sent.put++;const p=JSON.parse(opts.body);sent.payloads.push(p);assert.equal(p.status,1);
       assert.ok(u.pathname.endsWith('/'+posOrder.custom_id));
       if(failPut)return Response.json({success:false});
       posOrder={...posOrder,status:1,cod:p.cod,items:p.items,note:p.note};
       if(uncertainPut)throw new Error('connection lost after possible update');
       return Response.json({success:true,data:posOrder});
     }
     assert.equal(opts.method,'GET');sent.get++;
     if(preflightFailOnce&&rows.get(raw.submissionId).state==='confirm_preflight'){preflightFailOnce=false;throw new Error('temporary preflight timeout');}
     return posOrder?Response.json(posOrder):new Response('',{status:404});
   }
   if(str.includes('api.telegram.org')){
      const row=rows.get(raw.submissionId);assert.equal(row.state,'pos_accepted');assert.equal(row.pos_status,1);
      sent.telegram++;return Response.json({ok:!failTele});
   }
   throw new Error('unexpected url');
 });
 const request=(route,data,headers={})=>new Request('https://example.com/api/order'+route,{method:'POST',headers:{Origin:'https://example.com','Content-Type':'application/json',...headers},body:JSON.stringify({...data,turnstileToken:'mock'})});
 const context=(route,data,headers)=>({env,request:request(route,data,headers),waitUntil:p=>settled.push(p)});
 const run=(data,headers={})=>onRequest(context('',data,headers));
 const confirm=(data,headers={})=>confirmRequest(context('/confirm',data,headers));
 return {rows,sql,env,sent,run,confirm,settled,setPosStatus(status){posOrder.status=status}};
}
test('server owns prices and validates pack/phone',()=>{let o=parseOrder(raw);assert.equal(o.total,298000);assert.deepEqual(o.attribution,{utm_source:'google',utm_campaign:'winter'});assert.equal(parseOrder({...raw,pack:4}),null);assert.equal(parseOrder({...raw,phone:'123'}),null);});
test('notification includes only requested name and phone; no IDs, address or order value',async()=>{
 const o=parseOrder(raw),msg=formatNotice(o,accepted);
 assert.equal(msg,'Đơn PestShield mới\nTên: '+o.name+'\nSĐT: '+o.phone);
 for(const value of [o.id,o.address,accepted.id,accepted.customId,'2 chai','298.000'])if(value)assert.ok(!msg.includes(String(value)));
 assert.ok(formatNotice(o,accepted,'test').startsWith('[TEST - KHÔNG GIAO HÀNG] '));
 assert.equal(formatNotice({...o,name:'Tên\nMã giả'},accepted),'Đơn PestShield mới\nTên: Tên Mã giả\nSĐT: '+o.phone);
 await notifyTelegram({TELEGRAM_BOT_TOKEN:'test',TELEGRAM_CHAT_ID:'123'},o,accepted,'live',async(url,opt)=>{
   assert.ok(url.endsWith('/sendMessage'));const b=JSON.parse(opt.body);
   assert.equal(b.chat_id,'123');assert.equal(b.text,msg);assert.equal(b.parse_mode,undefined);
   return new Response('{"ok":true}');
 });assert.throws(()=>formatNotice(o,null));
});
test('Telegram false response rejected',async()=>{await assert.rejects(()=>notifyTelegram({TELEGRAM_BOT_TOKEN:'test',TELEGRAM_CHAT_ID:'123'},parseOrder(raw),accepted,'live',async()=>new Response('{"ok":false}')));});
test('Turnstile response checks action and host',async()=>{const e={TURNSTILE_SECRET:'test',ORDER_HOSTNAME:'example.com'};assert.equal(await verifyTurnstile(e,'token','',async()=>new Response('{"success":true,"hostname":"example.com","action":"pestshield_order"}')),true);assert.equal(await verifyTurnstile(e,'token','',async()=>new Response('{"success":true,"hostname":"other.com","action":"pestshield_order"}')),false);});
test('API disabled by default',async()=>{const r=await onRequest({request:new Request('https://example.com/api/order',{method:'POST'}),env:{}});assert.equal(r.status,503);});
test('config never reveals secrets, validates hostname, disables Ads in test',async()=>{
  const env={...commonEnv,DB:{},TRACKING_MODE:'gtm'};const call=(host)=>configRequest({request:new Request('https://'+host+'/api/config'),env});
  assert.deepEqual(await call('example.com').json(),{mode:'live',sitekey:'mock-sitekey',gtmEnabled:false});
  env.TRACKING_MODE='direct';env.ADS_CONVERSION_ID='AW-11539899883';env.ADS_CONVERSION_LABEL='QPZ5CPme86MaEOvL0_4q';
  assert.deepEqual(await call('example.com').json(),{mode:'live',sitekey:'mock-sitekey',gtmEnabled:true,trackingMode:'direct',adsId:'AW-11539899883',adsLabel:'QPZ5CPme86MaEOvL0_4q',ga4Id:'G-CNLZVR41XD'});
  env.ADS_CONVERSION_LABEL='kio1CJqD6M0bELqWjLoD';assert.deepEqual(await call('example.com').json(),{mode:'live',sitekey:'mock-sitekey',gtmEnabled:false});
  delete env.TRACKING_MODE;assert.deepEqual(await call('example.com').json(),{mode:'live',sitekey:'mock-sitekey',gtmEnabled:false});
  assert.deepEqual(await call('evil.com').json(),{mode:'disabled',sitekey:'',gtmEnabled:false});
  env.ORDER_MODE='pos-test';env.PESTSHIELD_TEST_SECRET=secret;delete env.TURNSTILE_SECRET;delete env.TURNSTILE_SITEKEY;
  assert.deepEqual(await call('example.com').json(),{mode:'test',sitekey:'',gtmEnabled:false});
});
test('all three combos are mapped as one variation, COD exact, UTM note',()=>{
 for(const pack of [1,2,3]){
   const o=parseOrder({...raw,pack,attribution:{utm_source:'google',utm_campaign:'winter',gclid:'click-123',advertised_pack:'1'}});
   const p=buildPayload({...commonEnv,PANCAKE_ORDER_SOURCE_ID:'-1'},o,'live');
   assert.equal(p.cod,o.total);assert.equal(p.items[0].quantity,1);assert.equal(p.items[0].variation_id,COMBO_MAP[pack].variationId);
   assert.equal(p.status,0);assert.equal(p.cash,0);assert.equal(p.shipping_fee,0);
   assert.equal(p.p_utm_source,'google');assert.equal(p.order_sources,'-1');
   assert.ok(p.note.includes('utm_campaign=winter'));assert.ok(p.note.includes('advertised_pack=1'));
   assert.ok(!p.note.includes('click-123'));
 }
});
test('only valid bare/nested documented POS response counts; malformed, mismatch or unsafe status rejected',()=>{
 const o=parseOrder(raw),body={id:1418,shop_id:1234,status:0,cod:298000};
 assert.equal(parsePosAcceptance(body,commonEnv,o,'live').id,'1418');
 assert.ok(parsePosAcceptance({success:true,data:{display_id:1418,shop_id:1234,status:0}},commonEnv,o,'live'));
 for(const b of [{success:false,...body},{...body,id:'N/A'},{...body,shop_id:5},{...body,status:1},{...body,status:null},{...body,cod:209000},{success:true},{...body,custom_id:'wrong'}]){
   assert.equal(parsePosAcceptance(b,commonEnv,o,'live'),null);
 }
 assert.equal(parsePosAcceptance(body,commonEnv,o,'live',{lookup:true}),null);
 assert.ok(parsePosAcceptance({...body,custom_id:customId(o,'live')},commonEnv,o,'live',{lookup:true}));
 assert.equal(parsePosAcceptance(body,commonEnv,o,'test'),null);
});
test('draft creates exactly one status17 order, stable HMAC, no Ads/Telegram; final edit updates same order status1',async t=>{
 const h=harness(t);const first=await h.run(raw);assert.equal(first.status,201);
 const a=await first.json();assert.equal(a.state,'awaiting_confirmation');assert.equal(a.adsEligible,false);assert.match(a.confirmationToken,/^[a-f0-9]{64}$/);
 assert.equal(h.sent.post,1);assert.equal(h.sent.put,0);assert.equal(h.sent.telegram,0);assert.equal(h.rows.get(raw.submissionId).pos_status,17);
 const retry=await h.run({...raw,attribution:{utm_source:'changed'}});assert.equal(retry.status,200);assert.deepEqual(await retry.json(),a);assert.equal(h.sent.post,1);
 const bad=await h.confirm({...raw,confirmationToken:'f'.repeat(64)});assert.equal(bad.status,403);assert.equal(h.sent.put,0);
 const final={...raw,pack:1,address:'Địa chỉ đã sửa Việt Nam',confirmationToken:a.confirmationToken,orderId:'forged-pos-id'};
 const r=await h.confirm(final);assert.equal(r.status,200);
 const out=await r.json();assert.deepEqual(out,{ok:true,state:'pos_accepted',orderId:'order-a123-b456',transactionId:accepted.customId,total:209000,pack:1,adsEligible:true});
 await Promise.all(h.settled);assert.equal(h.sent.post,1);assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,1);
 assert.equal(h.sent.payloads[1].shipping_address.address,final.address);assert.equal(h.sent.payloads[1].cod,209000);
 const again=await h.confirm({...final,attribution:{}});assert.equal(again.status,200);assert.deepEqual(await again.json(),out);
 await Promise.all(h.settled);assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,1);
 assert.equal((await h.confirm({...final,pack:3})).status,409);assert.equal((await h.run(raw)).status,409);
});
test('customer can omit address completely, POS gets nullable address plus staff-call note',async t=>{
  const h=harness(t);const {address,...withoutAddress}=raw;
  assert.equal(parseOrder(withoutAddress).address,'');
  assert.equal(parseOrder({...raw,address:'  '}).address,'');
  assert.equal(parseOrder({...raw,address:'Hà Nội'}).address,'Hà Nội');
  assert.equal(parseOrder({...raw,address:123}),null);
  const first=await h.run(withoutAddress);assert.equal(first.status,201);
  const a=await first.json();assert.equal(a.state,'awaiting_confirmation');assert.equal(a.adsEligible,false);
  assert.equal(h.sent.payloads[0].shipping_address.address,null);
  assert.equal(h.sent.payloads[0].shipping_address.full_address,null);
  assert.match(h.sent.payloads[0].note,/CHƯA CÓ ĐỊA CHỈ/);
  assert.equal(h.rows.get(raw.submissionId).address,'');
  const final={...withoutAddress,address:'',confirmationToken:a.confirmationToken};
  const res=await h.confirm(final);assert.equal(res.status,200);
  const result=await res.json();assert.equal(result.state,'pos_accepted');assert.equal(result.adsEligible,true);
  await Promise.all(h.settled);
  assert.equal(h.sent.payloads[1].shipping_address.address,null);
  assert.equal(h.sent.payloads[1].shipping_address.full_address,null);
  assert.match(h.sent.payloads[1].note,/GỌI XÁC NHẬN TRƯỚC KHI GIAO/);
  assert.equal(h.rows.get(raw.submissionId).pos_status,1);
  assert.equal((await h.confirm(final)).status,200);
  await Promise.all(h.settled);
  assert.equal(h.sent.post,1);assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,1);
});
test('malformed first POS result remains draft_reconcile; no success nor notification, no repeated POST',async t=>{
 const h=harness(t,{failPost:true});const r=await h.run(raw);assert.equal(r.status,202);
 const out=await r.json();assert.equal(out.ok,false);assert.equal(out.adsEligible,false);assert.equal(out.confirmationToken,undefined);
 assert.equal(h.rows.get(raw.submissionId).state,'draft_reconcile');assert.equal(h.sent.telegram,0);
 const again=await h.run(raw);assert.equal(again.status,202);assert.equal(h.sent.post,1);assert.equal(h.sent.get,1);
});
test('lost POST response reconciles status17 via GET, no notification until final',async t=>{
 const h=harness(t,{uncertain:true});assert.equal((await h.run(raw)).status,202);
 const replay=await h.run(raw);assert.equal(replay.status,200);assert.equal((await replay.json()).state,'awaiting_confirmation');
 await Promise.all(h.settled);assert.equal(h.sent.post,1);assert.equal(h.sent.get,1);assert.equal(h.sent.telegram,0);assert.equal(h.sent.put,0);
});
test('lost PUT response reconciles status1 and final marker by GET; no second PUT; one Telegram',async t=>{
 const h=harness(t,{uncertainPut:true});const a=await (await h.run(raw)).json();
 const final={...raw,confirmationToken:a.confirmationToken};
 const r=await h.confirm(final);assert.equal(r.status,202);assert.equal((await r.json()).adsEligible,false);
 assert.equal(h.sent.telegram,0);assert.equal(h.rows.get(raw.submissionId).state,'confirm_reconcile');
 assert.equal((await h.confirm({...final,pack:1})).status,409);
 const retry=await h.confirm(final);assert.equal(retry.status,200);assert.equal((await retry.json()).state,'pos_accepted');
 await Promise.all(h.settled);assert.equal(h.sent.post,1);assert.equal(h.sent.put,1);assert.equal(h.sent.get,2);assert.equal(h.sent.telegram,1);
});
test('failed PUT remaining status17 is never accepted; no repeated PUT or Telegram',async t=>{
 const h=harness(t,{failPut:true});const a=await (await h.run(raw)).json();const final={...raw,confirmationToken:a.confirmationToken};
 assert.equal((await h.confirm(final)).status,202);assert.equal((await h.confirm(final)).status,202);
 assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,0);assert.equal(h.rows.get(raw.submissionId).pos_status,17);
});
test('Telegram failure after confirmed POS leaves review; same final retry never resends',async t=>{
 const h=harness(t,{failTele:true});const a=await (await h.run(raw)).json();const final={...raw,confirmationToken:a.confirmationToken};
 assert.equal((await h.confirm(final)).status,200);await Promise.all(h.settled);
 assert.equal(h.rows.get(raw.submissionId).notify_state,'review_required');
 assert.equal((await h.confirm(final)).status,200);await Promise.all(h.settled);
 assert.equal(h.sent.telegram,1);assert.equal(h.sent.put,1);
});
test('test guards, status17 then status1, no Ads, one marked Telegram',async t=>{
 const h=harness(t,{mode:'test'});const hdr={'X-PestShield-Test':secret};
 assert.equal((await h.run(testRaw)).status,403);assert.equal((await h.run(raw,hdr)).status,400);
 assert.equal((await h.run({...testRaw,submissionId:'b728adcd-1234-4321-8abc-550a0ab34567'},hdr)).status,403);
 assert.equal(h.rows.size,0);const r=await h.run(testRaw,hdr);assert.equal(r.status,201);
 const a=await r.json();assert.equal(a.adsEligible,false);assert.ok(a.transactionId.startsWith('PEST-AB-TEST-'));
 assert.equal(h.sent.telegram,0);assert.equal(h.sent.turnstile,0);
 const final=await h.confirm({...testRaw,confirmationToken:a.confirmationToken},hdr);assert.equal(final.status,200);assert.equal((await final.json()).adsEligible,false);
 await Promise.all(h.settled);assert.equal(h.sent.post,1);assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,1);
 assert.ok(h.sent.payloads[0].note.includes('TEST - KHÔNG GIAO HÀNG'));assert.equal(h.sent.payloads[0].status,17);assert.equal(h.sent.payloads[1].status,1);
});
test('legacy accepted row cannot obtain a new capability or confirmation',async t=>{
 const h=harness(t);h.sql.prepare("INSERT INTO orders (submission_id,payload_hash,name,phone,address,pack,total,state,order_mode,pos_custom_id,pos_id,pos_status) VALUES (?,?,?,?,?,?,?,'pos_accepted','live',?,'old',0)").run(raw.submissionId,'oldhash',raw.name,raw.phone,raw.address,2,298000,accepted.customId);
 assert.equal((await h.run(raw)).status,409);assert.equal((await h.confirm({...raw,confirmationToken:'a'.repeat(64)})).status,403);
 assert.equal(h.sent.post,0);assert.equal(h.sent.put,0);assert.equal(h.sent.telegram,0);
});
test('advertised pack is separate from final order and server price',()=>{const o=parseOrder({...raw,pack:1,attribution:{utm_source:'google',advertised_pack:'2'}});assert.equal(o.pack,1);assert.equal(o.total,209000);assert.equal(o.attribution.advertised_pack,'2');assert.equal(parseOrder({...raw,attribution:{advertised_pack:'99'}}).attribution.advertised_pack,undefined);});

test('actual opaque POS response accepted; lookup requires exact marker and complete fields',async()=>{
 const o=parseOrder(testRaw),cid=customId(o,'test'),opaque='aa123bc4-4321-1234-a123-ff1234567890';
 const full={id:opaque,shop_id:1234,status:17,cod:o.total,warehouse_id:commonEnv.PANCAKE_WAREHOUSE_ID,shipping_fee:0,items:[{variation_id:COMBO_MAP[2].variationId,product_id:COMBO_MAP[2].productId,quantity:1}]};
 const body={success:true,data:full};
 assert.equal(parsePosAcceptance(body,commonEnv,o,'test').id,opaque);
 assert.equal(parsePosAcceptance(body,commonEnv,o,'test',{lookup:true}),null);
 const matchingList={success:true,data:[{id:opaque,note:'[TEST] | '+cid+' | google'}]};
 assert.equal(parsePosAcceptance(body,commonEnv,o,'test',{lookup:true,listBody:matchingList}).id,opaque);
 const wrongList={success:true,data:[{id:'wrong',note:'[TEST] | '+cid}]};
 assert.equal(parsePosAcceptance(body,commonEnv,o,'test',{lookup:true,listBody:wrongList}),null);
 assert.equal(parsePosAcceptance({success:true,data:{...full,shipping_fee:null}},commonEnv,o,'test',{lookup:true,listBody:matchingList}),null);
 assert.equal(parsePosAcceptance({success:true,data:{...full,custom_id:'wrong'}},commonEnv,o,'test',{lookup:true,listBody:matchingList}),null);
 assert.equal(safePosId('N/A'),null);assert.equal(safePosId('unknown'),null);assert.equal(safePosId('https://bad'),null);
 let count=0;
 const found=await lookupPosOrder(commonEnv,o,'test',async(url,opts)=>{
   assert.equal(opts.method,'GET');assert.equal(opts.redirect,'manual');count++;
   const u=new URL(url);
   if(count===1){assert.ok(u.pathname.endsWith('/'+cid));return Response.json(body);}
   assert.equal(u.searchParams.get('search'),cid);assert.equal(u.searchParams.get('page_size'),'1');return Response.json(matchingList);
 });
 assert.equal(found.id,opaque);assert.equal(count,2);
});

test('concurrent final confirmation is one atomic PUT and one Telegram',async t=>{
 const h=harness(t);const a=await (await h.run(raw)).json();const final={...raw,confirmationToken:a.confirmationToken};
 const responses=await Promise.all([h.confirm(final),h.confirm(final)]);
 assert.ok(responses.some(r=>r.status===200));assert.ok(responses.every(r=>[200,202].includes(r.status)));
 await Promise.all(h.settled);assert.equal(h.sent.post,1);assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,1);
});

test('status changed by staff before confirmation is not downgraded; no PUT or Telegram',async t=>{
 const h=harness(t);const a=await (await h.run(raw)).json();h.setPosStatus(2);
 assert.equal((await h.confirm({...raw,confirmationToken:a.confirmationToken})).status,202);
 assert.equal(h.sent.put,0);assert.equal(h.sent.telegram,0);assert.equal(h.sent.get,1);
});

test('temporary preflight read failure is recoverable without a premature or duplicate PUT',async t=>{
 const h=harness(t,{preflightFailOnce:true});
 const draft=await (await h.run(raw)).json(),final={...raw,confirmationToken:draft.confirmationToken};
 const first=await h.confirm(final);assert.equal(first.status,202);assert.equal((await first.json()).state,'confirm_preflight');
 assert.equal(h.rows.get(raw.submissionId).state,'confirm_preflight');assert.equal(h.sent.put,0);assert.equal(h.sent.telegram,0);
 const second=await h.confirm(final);assert.equal(second.status,200);await Promise.all(h.settled);
 assert.equal(h.sent.post,1);assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,1);
});
test('UUID case variants map to one canonical draft and same capability',async t=>{
 const h=harness(t);
 const one=await (await h.run({...raw,submissionId:raw.submissionId.toUpperCase()})).json();
 const two=await (await h.run(raw)).json();assert.deepEqual(one,two);assert.equal(h.sent.post,1);assert.equal(h.rows.size,1);
});
test('oversized chunked body is rejected before parse/DB/Turnstile',async t=>{
 const h=harness(t);let sends=0,cancelled=false;
 const stream=new ReadableStream({pull(controller){sends++;controller.enqueue(new Uint8Array(4096));},cancel(){cancelled=true;}});
 const req=new Request('https://example.com/api/order',{method:'POST',headers:{Origin:'https://example.com','Content-Type':'application/json'},body:stream,duplex:'half'});
 const r=await onRequest({request:req,env:h.env});assert.equal(r.status,413);assert.ok(cancelled);assert.ok(sends<8);assert.equal(h.rows.size,0);assert.equal(h.sent.turnstile,0);
});
test('preflight retry never adds changed attribution, D1 stores exact reduced outbound subset',async t=>{
 const h=harness(t,{preflightFailOnce:true});
 const draft=await (await h.run(raw)).json();
 const final={...raw,attribution:{utm_source:'google',utm_campaign:'winter',gclid:'old-click',advertised_pack:'2'},confirmationToken:draft.confirmationToken};
 assert.equal((await h.confirm(final)).status,202);
 assert.equal(h.sent.put,0);
 const retry={...final,attribution:{utm_source:'google',utm_campaign:'new-campaign',gclid:'new-click',advertised_pack:'2',fbclid:'new-facebook'}};
 assert.equal((await h.confirm(retry)).status,200);await Promise.all(h.settled);
 assert.equal(h.sent.put,1);
 const payload=h.sent.payloads[1];
 assert.equal(payload.p_utm_source,'google');assert.equal(payload.p_utm_campaign,undefined);
 assert.ok(!payload.note.includes('new-campaign'));assert.ok(!payload.note.includes('new-click'));
 assert.deepEqual(JSON.parse(h.rows.get(raw.submissionId).attribution),{utm_source:'google',advertised_pack:'2'});
});
test('consent withdrawal before deferred PUT removes unshipped attribution; no identifiers sent anew',async t=>{
 const h=harness(t,{preflightFailOnce:true});
 const draft=await (await h.run(raw)).json();
 const final={...raw,attribution:{utm_source:'google',gclid:'initial-click',advertised_pack:'2'},confirmationToken:draft.confirmationToken};
 assert.equal((await h.confirm(final)).status,202);
 assert.equal((await h.confirm({...final,attribution:{advertised_pack:'2'}})).status,200);
 await Promise.all(h.settled);
 assert.equal(h.sent.put,1);
 const payload=h.sent.payloads[1];
 assert.equal(payload.p_utm_source,undefined);assert.ok(!payload.note.includes('utm_source='));
 assert.deepEqual(JSON.parse(h.rows.get(raw.submissionId).attribution),{advertised_pack:'2'});
});


test('hidden spam field rejects both endpoints before any upstream side effect; empty and old clients allowed',async t=>{
 const h=harness(t);
 for(const checkout_reference of ['spam.example',' ',null,42,{}]){
   const r=await h.run({...raw,checkout_reference});assert.equal(r.status,400);assert.equal((await r.json()).error,'invalid_order');
 }
 assert.equal(h.rows.size,0);assert.equal(h.sent.turnstile,0);assert.equal(h.sent.post,0);assert.equal(h.sent.telegram,0);
 const draft=await (await h.run({...raw,checkout_reference:''})).json();assert.equal(draft.state,'awaiting_confirmation');
 assert.equal(h.sent.post,1);assert.equal(h.sent.turnstile,1);
 const r=await h.confirm({...raw,confirmationToken:draft.confirmationToken,checkout_reference:'bot'});assert.equal(r.status,400);
 assert.equal(h.rows.get(raw.submissionId).pos_status,17);assert.equal(h.sent.put,0);assert.equal(h.sent.telegram,0);
 assert.equal((await h.confirm({...raw,confirmationToken:draft.confirmationToken,checkout_reference:''})).status,200);
 await Promise.all(h.settled);assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,1);
 assert.ok(h.sent.payloads.every(p=>!Object.hasOwn(p,'checkout_reference')));
 assert.ok(parseOrder(raw));
});


test('burst limit is atomic for new live drafts by phone; prior review and confirm still work',async t=>{
 const h=harness(t);const a=await (await h.run(raw)).json();assert.equal(a.state,'awaiting_confirmation');
 // Two more distinct rows simulate the new three-draft limit.
 for(let i=0;i<2;i++){
   const id=(i+1)+'728adcd-1234-4321-8abc-550a0ab34567';
   h.sql.prepare("INSERT INTO orders (submission_id,payload_hash,name,phone,address,pack,total,attribution,state,order_mode,pos_custom_id,workflow) SELECT ?,payload_hash,name,phone,address,pack,total,attribution,state,order_mode,?,workflow FROM orders WHERE submission_id=?").run(id,'TEST-synthetic-'+i,raw.submissionId);
 }
 const blocked=await h.run({...raw,submissionId:'a728adcd-1234-4321-8abc-550a0ab34567'});
 assert.equal(blocked.status,429);assert.equal((await blocked.json()).error,'too_many_attempts');
 assert.equal(h.rows.size,3);assert.equal(h.sent.post,1);assert.equal(h.sent.telegram,0);
 assert.equal((await h.run(raw)).status,200);
 // Remove only synthetic rows from the isolated test DB before mocked POS GET/PUT.
 h.sql.exec("DELETE FROM orders WHERE pos_custom_id LIKE 'TEST-synthetic-%'");
 assert.equal((await h.run(raw)).status,200);
 assert.equal((await h.confirm({...raw,confirmationToken:a.confirmationToken})).status,200);
 await Promise.all(h.settled);assert.equal(h.sent.post,1);assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,1);
});

test('marked live smoke test stays a POS record but cannot emit an Ads conversion',async t=>{
 const h=harness(t);
 const smoke={...raw,name:'TEST - KHÔNG GIAO',address:'Địa chỉ kiểm thử Việt Nam'};
 const draft=await h.run(smoke);assert.equal(draft.status,201);
 const a=await draft.json();assert.equal(a.adsEligible,false);
 const final=await h.confirm({...smoke,confirmationToken:a.confirmationToken});assert.equal(final.status,200);
 const out=await final.json();assert.equal(out.adsEligible,false);
 await Promise.all(h.settled);assert.equal(h.sent.post,1);assert.equal(h.sent.put,1);assert.equal(h.sent.telegram,1);
 assert.match(h.sent.payloads[0].note,/^\[TEST - KHÔNG GIAO HÀNG\]/);
 assert.match(h.sent.payloads[1].note,/^\[TEST - KHÔNG GIAO HÀNG\]/);
 assert.match(formatNotice(parseOrder(smoke),{id:'sample',customId:'sample'},'live'),/^\[TEST - KHÔNG GIAO HÀNG\]/);
});

test('measurement audit only after confirmed order, requires HMAC and monotonically upgrades, no external requests',async t=>{
 const h=harness(t);const initial=await (await h.run(raw)).json();
 const measure=(status,token=initial.confirmationToken,origin='https://example.com')=>measurementRequest({env:h.env,request:new Request('https://example.com/api/order/measurement',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({submissionId:raw.submissionId,confirmationToken:token,status})})});
 assert.equal((await measure('queued')).status,403);
 assert.equal((await h.confirm({...raw,confirmationToken:initial.confirmationToken})).status,200);
 await Promise.all(h.settled); const before=structuredClone(h.sent);
 assert.equal((await measure('queued','b'.repeat(64))).status,403);
 assert.equal((await measure('queued',initial.confirmationToken,'https://evil.invalid')).status,403);
 assert.equal((await measure('unknown')).status,400);
 assert.equal((await measure('not_granted')).status,200);
 assert.equal((await measure('tag_callback')).status,200);
 assert.equal((await measure('queued')).status,200);
 assert.equal(h.sql.prepare('SELECT status FROM order_measurement_diagnostics WHERE submission_id=?').get(raw.submissionId).status,'tag_callback');
 assert.equal(h.sql.prepare('SELECT count(*) n FROM order_measurement_diagnostics').get().n,1);
 assert.deepEqual(h.sent,before);
});
