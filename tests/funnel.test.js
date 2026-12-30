import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {onRequest} from '../functions/api/funnel.js';
import {createFunnelTracker} from '../public/funnel.js';
const envBase={ORDER_MODE:'pos-live',ORDER_CONFIRM_SECRET:'mock-long-enough-secret-at-least-32',TURNSTILE_SITEKEY:'mock',TURNSTILE_SECRET:'mock',ORDER_HOSTNAME:'example.com',TELEGRAM_BOT_TOKEN:'mock',TELEGRAM_CHAT_ID:'mock',PANCAKE_API_KEY:'mock',PANCAKE_SHOP_ID:'123',PANCAKE_WAREHOUSE_ID:'mock'};
function harness(){
 const sql=new DatabaseSync(':memory:');
 sql.exec(readFileSync(new URL('../migrations/0007_funnel_daily.sql',import.meta.url),'utf8'));
 let writes=0;
 const env={...envBase,DB:{prepare(q){return {bind(...args){return {async run(){writes++;return sql.prepare(q).run(...args);}};}};}}};
 const send=(body,headers={},method='POST',url='https://example.com/api/funnel',override={})=>
  onRequest({env:{...env,...override},request:new Request(url,{method,headers:{Origin:'https://example.com','Content-Type':'application/json',...headers},...(method==='POST'?{body:typeof body==='string'?body:JSON.stringify(body)}:{})})});
 return {sql,send,get writes(){return writes;}};
}
test('daily counters only, one bound batch, deduplicate repeated events',async()=>{
 const h=harness();
 assert.equal((await h.send({events:['page_open','cta_click','confirm_click','confirm_click']})).status,204);
 assert.equal((await h.send({events:['confirm_click','receipt_shown']})).status,204);
 assert.equal(h.writes,2);
 const rows=h.sql.prepare('SELECT event,count FROM funnel_daily ORDER BY event').all().map(x=>({...x}));
 assert.deepEqual(rows,[{event:'confirm_click',count:2},{event:'cta_click',count:1},{event:'page_open',count:1},{event:'receipt_shown',count:1}]);
 assert.deepEqual(h.sql.prepare("PRAGMA table_info('funnel_daily')").all().map(x=>x.name),['day_vn','event','count']);
 const today=h.sql.prepare("SELECT date('now','+7 hours') AS d").get().d;
 assert.equal(h.sql.prepare('SELECT DISTINCT day_vn FROM funnel_daily').get().day_vn,today);
});
test('daily event saturation caps writes/counts to protect checkout budget',async()=>{
 const h=harness();
 h.sql.prepare("INSERT INTO funnel_daily VALUES(date('now','+7 hours'),'page_open',4999)").run();
 await h.send({events:['page_open']});await h.send({events:['page_open']});
 assert.equal(h.sql.prepare("SELECT count FROM funnel_daily WHERE event='page_open'").get().count,5000);
});
test('reject invalid source/body/event/extra contact field, disabled previews and no-track header',async()=>{
 const h=harness(),valid={events:['page_open']};
 assert.equal((await h.send(valid,{Origin:'https://bad.example'})).status,403);
 assert.equal((await h.send(valid,{'Sec-Fetch-Site':'cross-site'})).status,403);
 assert.equal((await h.send(valid,{'Sec-GPC':'1'})).status,204);
 assert.equal((await h.send(valid,{DNT:'1'})).status,204);
 assert.equal((await h.send(valid,{},'GET')).status,405);
 assert.equal((await h.send(valid,{},'POST','https://preview.example/api/funnel')).status,404);
 assert.equal((await h.send(valid,{},'POST','https://example.com/api/funnel',{ORDER_MODE:'pos-test'})).status,404);
 assert.equal((await h.send({events:['page_open'],phone:'0900000000'})).status,400);
 assert.equal((await h.send({events:['https://example.com/?gclid=some-id']})).status,400);
 assert.equal((await h.send(valid,{'Content-Type':'text/plain'})).status,415);
 assert.equal((await h.send('x'.repeat(513))).status,400);
 assert.equal((await h.send({events:[]})).status,400);
 assert.equal(h.writes,0);
});
test('nonblocking batch, one mark per page, click flushes, denial discards pending',()=>{
 let allowed=true,cb=null;const batches=[];
 const f=createFunnelTracker({allowed:()=>allowed,send:events=>batches.push(events),setTimer:fn=>{cb=fn;return 1;},clearTimer:()=>{cb=null;}});
 f.mark('page_open');f.mark('scroll_25');f.mark('scroll_25');
 assert.equal(batches.length,0);
 f.mark('confirm_click',true);
 assert.deepEqual(batches,[['page_open','scroll_25','confirm_click']]);
 f.mark('confirm_click',true);assert.equal(batches.length,1);
 f.mark('receipt_shown');assert.equal(typeof cb,'function');
 allowed=false;f.flush();assert.equal(batches.length,1);
 f.mark('form_start');assert.equal(batches.length,1);
});
test('telemetry failure cannot throw into the order flow',()=>{
 const f=createFunnelTracker({allowed:()=>true,send(){throw Error('network failed');}});
 assert.doesNotThrow(()=>f.mark('confirm_click',true));
});
