import test from 'node:test';
import assert from 'node:assert/strict';
import {onRequest} from '../functions/api/test-telegram.js';
const id='c728adcd-1234-4321-8abc-550a0ab34567',secret='test-secret-at-least-16';
const marker='TEST A/B - KHÔNG GIAO/KHÔNG GỌI';
const row={name:marker,address:marker,phone:'0000000000',order_mode:'test',pos_custom_id:'PEST-AB-TEST-'+id};
function dbMock(){
 let state=null;return {get state(){return state;},prepare(sql){let args=[];return {bind(...a){args=a;return this;},async first(){if(sql.includes('FROM orders'))return row;if(sql.includes('FROM integration_probes'))return state?{state}:null;throw Error('unknown select')},async run(){if(sql.startsWith('INSERT')&&sql.includes('integration_probes')){if(state)return {meta:{changes:0}};state='sending';return {meta:{changes:1}};}if(sql.startsWith('UPDATE integration_probes')){state=args[0];return {meta:{changes:1}};}throw Error('order modified unexpectedly')}}}};
}
function env(){return {ORDER_MODE:'pos-test',ORDER_CONFIRM_SECRET:'mock-confirm-secret-at-least-32-characters',ORDER_HOSTNAME:'example.com',PANCAKE_API_KEY:'fake',PANCAKE_SHOP_ID:'42',PANCAKE_WAREHOUSE_ID:'warehouse',TELEGRAM_BOT_TOKEN:'bot-secret',TELEGRAM_CHAT_ID:'1234',PESTSHIELD_TEST_SECRET:secret,DB:dbMock()};}
const request=(headers={Origin:'https://example.com','X-PestShield-Test':secret},method='POST')=>new Request('https://example.com/api/test-telegram?id='+id,{method,headers});
test('Telegram probe gated and singleton; only exact label to configured chat',async t=>{
 const e=env();let sent=0;
 t.mock.method(globalThis,'fetch',async(url,opt)=>{
   assert.ok(String(url).endsWith('/sendMessage'));assert.equal(opt.method,'POST');assert.equal(opt.redirect,'manual');sent++;
   assert.equal(e.DB.state,'sending');
   const b=JSON.parse(opt.body);assert.equal(b.chat_id,'1234');assert.equal(b.text,'PESTSHIELD A/B – TEST KẾT NỐI TELEGRAM. Không có đơn hàng, không giao hàng.');
   return Response.json({ok:true,result:{message_id:7,chat:{title:'PRIVATE'}}});
 });
 assert.equal((await onRequest({request:request({Origin:'https://example.com','X-PestShield-Test':'wrong'}),env:e})).status,403);
 assert.equal((await onRequest({request:request(undefined,'GET'),env:e})).status,405);
 assert.equal((await onRequest({request:request(),env:{...e,ORDER_MODE:'pos-live'}})).status,404);
 const r=await onRequest({request:request(),env:e});assert.equal(r.status,201);assert.deepEqual(await r.json(),{ok:true,state:'sent',telegramHttp:200});
 const again=await onRequest({request:request(),env:e});assert.deepEqual(await again.json(),{ok:true,state:'sent',replayed:true});assert.equal(sent,1);
});
test('Telegram transport ambiguity cannot cause repeat send',async t=>{
 const e=env();let sends=0;
 t.mock.method(globalThis,'fetch',async()=>{sends++;throw Error('transport lost')});
 const r=await onRequest({request:request(),env:e});assert.equal(r.status,502);assert.equal((await r.json()).state,'review_required');
 const again=await onRequest({request:request(),env:e});assert.equal(again.status,409);assert.equal(sends,1);
});
