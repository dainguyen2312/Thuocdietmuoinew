import test from 'node:test';
import assert from 'node:assert/strict';
import {onRequest} from '../functions/api/test-status.js';
import {COMBO_MAP} from '../functions/lib/pancake.js';
const id='c728adcd-1234-4321-8abc-550a0ab34567',cid='PEST-AB-TEST-'+id,secret='test-secret-at-least-16';
const marker='TEST A/B - KHÔNG GIAO/KHÔNG GỌI';
const opaque='aa123bc4-4321-1234-a123-ff1234567890';
const row={submission_id:id,name:marker,address:marker,phone:'0000000000',pack:2,total:298000,order_mode:'test',pos_custom_id:cid,state:'reconcile_required',notify_state:'pending'};
const env={ORDER_MODE:'pos-test',ORDER_CONFIRM_SECRET:'mock-confirm-secret-at-least-32-characters',ORDER_HOSTNAME:'example.com',PANCAKE_API_KEY:'secret-key',PANCAKE_SHOP_ID:'42',PANCAKE_WAREHOUSE_ID:'warehouse',TELEGRAM_BOT_TOKEN:'bot-secret',TELEGRAM_CHAT_ID:'1234',PESTSHIELD_TEST_SECRET:secret,DB:{prepare(){return {bind(){return this},first(){return row}}}}};
const request=(headers={Origin:'https://example.com','X-PestShield-Test':secret},method='GET')=>new Request('https://example.com/api/test-status?id='+id,{method,headers});
test('diagnostic gated to exact origin and secret, only GET/test',async()=>{
 assert.equal((await onRequest({request:request({Origin:'https://other.com','X-PestShield-Test':secret}),env})).status,403);
 assert.equal((await onRequest({request:request({Origin:'https://example.com','X-PestShield-Test':'wrong'}),env})).status,403);
 assert.equal((await onRequest({request:request(undefined,'POST'),env})).status,405);
 assert.equal((await onRequest({request:request(),env:{...env,ORDER_MODE:'pos-live'}})).status,404);
 assert.equal((await onRequest({request:request(),env:{...env,DB:{prepare(){return {bind(){return this},first(){return {...row,phone:'0987654321'}}}}}}})).status,404);
});
test('diagnostic reports sanitized readonly lookup, mapping, Telegram identity; no PII or credentials',async t=>{
 let paths=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
   const u=new URL(url);paths.push(u.pathname);
   if(options.method==='POST'){
     assert.ok(u.pathname.endsWith('/getMe'));
     assert.equal(options.headers['Content-Type'],'application/json');assert.equal(options.body,'{}');
     if(options.redirect==='error')throw new TypeError('Unsupported redirect mode: error; PRIVATE token SECRET');
     assert.equal(options.redirect,'manual');
     return Response.json({ok:true,result:{id:123,is_bot:true}});
   }
   assert.equal(options.method,'GET');
   if(u.pathname.includes('/orders/'))return Response.json({success:true,data:{id:opaque,status:17,shop_id:42,warehouse_id:'warehouse',cod:298000,shipping_fee:0,items:[{variation_id:COMBO_MAP[2].variationId,product_id:COMBO_MAP[2].productId,quantity:1}],bill_phone_number:'PRIVATE_PHONE',note:'PRIVATE_NOTE',unknown:'PRIVATE'}});
   if(u.pathname.endsWith('/orders')){
     assert.equal(u.searchParams.get('search'),cid);assert.equal(u.searchParams.get('page_size'),'1');
     return Response.json({success:true,data:[{id:opaque,custom_id:null,note:'[TEST] | '+cid+' | utm_source=test',bill_phone_number:'PRIVATE_PHONE',unknown:'PRIVATE'}]});
   }
   if(u.pathname.endsWith('/order_source'))return Response.json({success:true,data:[{id:7,name:'Website PestShield PRIVATE_SOURCE'},{id:8,name:'Private Staff'}]});
   if(u.pathname.endsWith('/warehouses'))return Response.json({success:true,data:[{id:'warehouse',name:'PRIVATE_WAREHOUSE'}]});
   if(u.pathname.includes('/products/variations'))return Response.json({data:[{id:COMBO_MAP[2].productId,variations:[{id:COMBO_MAP[2].variationId}]}]});
   if(u.pathname.endsWith('/getMe'))return Response.json({ok:true,result:{id:123,is_bot:true,username:'PRIVATE_BOT'}});
   if(u.pathname.endsWith('/getChat'))return Response.json({ok:true,result:{id:1234,title:'PRIVATE_CHAT'}});
   throw Error('unexpected GET');
 });
 const r=await onRequest({request:request(),env});assert.equal(r.status,200);
 const b=await r.json(),s=JSON.stringify(b);
 assert.ok(b.pos.parserAccepted);assert.equal(b.pos.numericDisplayId,null);assert.equal(b.pos.posDisplayId,opaque);assert.equal(b.pos.exactListIdentityMatched,true);
 assert.equal(b.products.matchedCombos[2].pair,true);assert.equal(b.telegram.chat.chatMatches,true);
 assert.equal(paths.length,9);assert.equal(b.telegram.readOnlyPostTransport.strictPost.errorClass,'redirect_init_unsupported');assert.equal(b.telegram.readOnlyPostTransport.manualPost.ok,true);assert.equal(b.orderList.exactMatch,true);assert.equal(b.orderList.exactMatchCount,1);assert.equal(b.orderList.readSucceeded,true);assert.deepEqual(b.orderSources.sources,[{id:7,name:'Website PestShield'}]);assert.equal(b.warehouse.warehouseMatches,true);assert.ok(!s.includes('PRIVATE'));assert.ok(!s.includes('secret'));assert.ok(!s.includes(cid));
});
