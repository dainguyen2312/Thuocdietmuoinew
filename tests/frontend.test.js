import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
import {captureAttribution,readConfig,pendingOrderId,forgetOrder,acceptResult,acceptDraftResult,orderFingerprint,getDraft,saveDraft,clearDraft,getInitialAttempt,saveInitialAttempt,clearInitialAttempt,emitOrderSuccess,getMeasurementConsent,setMeasurementConsent} from '../public/order-client.js';
const legacyConfig={mode:'live',sitekey:'valid',gtmEnabled:true,trackingMode:'gtm'};
const directConfig={mode:'live',sitekey:'valid',gtmEnabled:true,trackingMode:'direct',adsId:'AW-11539899883',adsLabel:'QPZ5CPme86MaEOvL0_4q',ga4Id:'G-CNLZVR41XD'};
const memoryStorage=()=>{const data=new Map();return {data,getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}};
test('GTM never enabled in disabled/test/malformed mode',()=>{
  assert.deepEqual(readConfig({mode:'test',sitekey:'unsafe',gtmEnabled:true}),{mode:'test',sitekey:'',gtmEnabled:false,trackingMode:null});
  for(const config of [{},{mode:'live',gtmEnabled:true},{mode:'live',sitekey:'',gtmEnabled:true},null]){
    assert.equal(readConfig(config).gtmEnabled,false);assert.equal(readConfig(config).mode,'disabled');
  }
  assert.equal(readConfig({mode:'live',sitekey:'valid',gtmEnabled:true}).gtmEnabled,false);
  assert.equal(readConfig(legacyConfig).gtmEnabled,false);
  assert.deepEqual(readConfig(directConfig),directConfig);
  assert.equal(readConfig({...directConfig,adsId:'AW-927140666'}).gtmEnabled,false);
  assert.equal(readConfig({...directConfig,ga4Id:'G-OTHER'}).gtmEnabled,false);
});
test('session attribution persists without combining separate tagged campaigns or collecting other parameters',()=>{
  const storage=memoryStorage();
  assert.deepEqual(captureAttribution('?utm_source=google&gclid=click1&phone=0912345678&goi=1',storage),{utm_source:'google',gclid:'click1'});
  assert.deepEqual(captureAttribution('',storage),{utm_source:'google',gclid:'click1'});
  assert.deepEqual(captureAttribution('?utm_source=fb&utm_campaign=other',storage),{utm_source:'fb',utm_campaign:'other'});
  assert.deepEqual(captureAttribution('?gclid=click2',storage,{optOut:true}),{});
  assert.deepEqual(captureAttribution('',storage),{});
});
test('pending ID survives matching retries with no PII stored; changed order distinct',async()=>{
  const storage=memoryStorage();
  const order={name:'Sample name',phone:'0900000000',address:'Sample address',pack:2,attribution:{utm_source:'google'}};
  const first=await pendingOrderId(order,storage,webcrypto);
  assert.match(first,/^[a-f0-9-]{36}$/);
  assert.equal(await pendingOrderId(order,storage,webcrypto),first);
  const changed=await pendingOrderId({...order,pack:1},storage,webcrypto);
  assert.notEqual(changed,first);
  assert.equal(await pendingOrderId(order,storage,webcrypto),first);
  assert.doesNotMatch(JSON.stringify([...storage.data.values()]),/Sample name|Sample address|0900000000/);
  forgetOrder(first,storage);
  assert.notEqual(await pendingOrderId(order,storage,webcrypto),first);
});
test('pending or malformed response cannot become success; accepted result checked against actual order',()=>{
  const accepted={ok:true,state:'pos_accepted',orderId:123,transactionId:'TX-123',pack:2,total:298000,adsEligible:true};
  assert.deepEqual(acceptResult(accepted,2),{orderId:'123',transactionId:'TX-123',pack:2,total:298000,adsEligible:true});
  for(const result of [{...accepted,state:'pending_pos'},{...accepted,orderId:''},{...accepted,transactionId:''},{...accepted,total:209000},{...accepted,pack:1},{...accepted,ok:false},null]){
    assert.equal(acceptResult(result,2),null);
  }
});
test('only one eligible live event per transaction; no PII or test event',()=>{
  const accepted={orderId:'123',transactionId:'TX-unique',pack:1,total:209000,adsEligible:true};
  const dataLayer=[],storage=memoryStorage();
  assert.equal(emitOrderSuccess(accepted,{enabled:false,dataLayer,storage,config:legacyConfig}),false);
  assert.equal(emitOrderSuccess({...accepted,adsEligible:false},{enabled:true,dataLayer,storage,config:legacyConfig}),false);
  assert.equal(emitOrderSuccess(accepted,{enabled:true,dataLayer,storage,config:legacyConfig}),false);
  assert.equal(emitOrderSuccess(accepted,{enabled:true,dataLayer,storage,config:legacyConfig}),false);
  assert.deepEqual(dataLayer,[]);
});
test('V17 checkout layout, default and pack offer, consent defaults, no static tracking tag or test submission',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const js=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  assert.match(html,/name="pack" value="2" checked/);
  assert.match(html,/id="heroAmount">209\.000đ/);
  assert.match(html,/id="total">298\.000đ/);
  assert.match(html,/id="submitBtn" disabled/);
  assert.match(html,/id="submitBtn" disabled>TIẾP TỤC ĐẶT HÀNG/);
  const addressTag=html.match(/<textarea id="address"[^>]*>/)?.[0];
  assert.ok(addressTag);assert.doesNotMatch(addressTag,/\brequired\b|\bminlength=/);
  assert.match(html,/<label for="address">Địa chỉ nhận hàng<\/label>/);
  assert.match(addressTag,/placeholder="Số nhà, đường, phường\/xã, tỉnh\/thành phố"/);
  assert.doesNotMatch(html,/Địa chỉ nhận hàng \(không bắt buộc\)/);

  assert.match(html,/id="confirmOrder" type="button" disabled>XÁC NHẬN ĐẶT HÀNG/);
  assert.match(html,/<div hidden aria-hidden="true"><input type="text" name="checkout_reference" tabindex="-1" autocomplete="off"/);
  assert.match(html,/Nhân viên sẽ gọi tư vấn và xác nhận đơn trong vòng 24 giờ/);
  assert.doesNotMatch(html,/Không cần tạo tài khoản hay nhập thông tin thẻ/);
  assert.match(js,/appearance:'interaction-only'/);
  assert.doesNotMatch(html,/googletagmanager\.com|X-PestShield-Test/);
  assert.match(js,/config\.mode!=='live'\|\|!config\.gtmEnabled\|\|trackingOptOut/);
  assert.doesNotMatch(js,/GTM-NXJS5BGR|GTM-5Q2396HW/);
  assert.match(js,/ad_user_data:'denied'/);
  assert.match(js,/acceptResult\(raw,data\.pack\)/);
  assert.match(js,/acceptDraftResult\(raw,data\.pack\)/);
  assert.match(js,/isOperator\(\)\?\{[^}]*X-PestShield-Test/);
  assert.doesNotMatch(js,/\buser_data\s*:/);
});

test('measurement consent persists only explicit preference; GPC/DNT override',()=>{
  const storage=memoryStorage();
  assert.equal(getMeasurementConsent(storage),'unset');
  assert.equal(setMeasurementConsent(storage,'granted'),'granted');
  assert.equal(getMeasurementConsent(storage),'granted');
  assert.equal(getMeasurementConsent(storage,true),'denied');
  assert.equal(setMeasurementConsent(storage,'granted',true),'denied');
  assert.equal(getMeasurementConsent(storage),'denied');
  assert.equal(setMeasurementConsent(storage,'denied'),'denied');
});

test('direct mode sends one selected AW conversion and separate GA4 diagnostic, never legacy dataLayer event',()=>{
  const result={orderId:'123',transactionId:'TX-direct-unique',pack:2,total:298000,adsEligible:true};
  const dataLayer=[],calls=[],storage=memoryStorage(),gtag=(...args)=>calls.push(args);
  const config=directConfig;
  const params={enabled:true,dataLayer,storage,config,gtag};
  assert.equal(emitOrderSuccess(result,{...params,enabled:false}),false);
  assert.equal(emitOrderSuccess(result,{...params,config:{...config,adsLabel:'invalid'}}),false);
  assert.equal(emitOrderSuccess({...result,adsEligible:false},params),false);
  assert.equal(emitOrderSuccess(result,params),true);
  assert.equal(emitOrderSuccess(result,params),false);
  assert.deepEqual(dataLayer,[]);
  assert.deepEqual(calls,[
    ['event','conversion',{send_to:'AW-11539899883/QPZ5CPme86MaEOvL0_4q',value:298000,currency:'VND',transaction_id:'TX-direct-unique'}],
    ['event','order_success',{send_to:'G-CNLZVR41XD',order_status:'success',transaction_id:'TX-direct-unique',value:298000,currency:'VND',pack:2}]
  ]);
});

test('initial stage must return awaiting confirmation, capability and no Ads eligibility',()=>{
 const raw={ok:true,state:'awaiting_confirmation',orderId:'123',transactionId:'PEST-AB-1',pack:2,total:298000,confirmationToken:'a'.repeat(64),adsEligible:false};
 assert.deepEqual(acceptDraftResult(raw,2),{orderId:'123',transactionId:'PEST-AB-1',confirmationToken:'a'.repeat(64)});
 for(const x of [{...raw,adsEligible:true},{...raw,state:'pos_accepted'},{...raw,total:209000},{...raw,confirmationToken:''},{...raw,pack:1},null]){
   assert.equal(acceptDraftResult(x,2),null);
 }
 assert.equal(acceptResult(raw,2),null);
});
test('draft allows edit persistence with capability/id only; no raw customer information',async()=>{
 const storage=memoryStorage();
 const order={name:'Sample customer',phone:'0900000000',address:'Sample address',pack:2,attribution:{gclid:'x'}};
 const fingerprint=await orderFingerprint(order,webcrypto);
 assert.equal(await orderFingerprint({...order,attribution:{}},webcrypto),fingerprint);
 const changed=await orderFingerprint({...order,address:'Edited address',pack:1},webcrypto);
 assert.notEqual(changed,fingerprint);
 const initial=saveInitialAttempt({submissionId:'UUID-initial',fingerprint,rawOrder:order},storage);
 assert.deepEqual(getInitialAttempt(storage),{submissionId:'UUID-initial',fingerprint});
 clearInitialAttempt(storage);assert.equal(getInitialAttempt(storage),null);
 let draft=saveDraft({...initial,confirmationToken:'a'.repeat(64),confirming:false,rawOrder:order},storage);
 draft=saveDraft({...draft,fingerprint:changed,confirming:true},storage);
 assert.deepEqual(getDraft(storage),{submissionId:'UUID-initial',confirmationToken:'a'.repeat(64),fingerprint:changed,confirming:true});
 assert.doesNotMatch(JSON.stringify([...storage.data.values()]),/Sample customer|Sample address|0900000000|Edited address/);
 clearDraft(storage);assert.equal(getDraft(storage),null);
});
test('operator UI gated to test mode, real checkout draft then confirm only',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const js=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 assert.match(html,/id="operatorPanel"[^>]*hidden/);
 assert.match(html,/id="operatorPassword" type="password"/);
 assert.match(js,/config\.mode==='test'\&\&operatorRequested\&\&!!operatorSecret/);
 assert.match(js,/password\.value='';id\.value=''/);
 assert.match(js,/fetchTimed\('\/api\/order',/);
 assert.match(js,/fetchTimed\('\/api\/order\/confirm',/);
 assert.match(js,/submissionId:draft\.submissionId,confirmationToken:draft\.confirmationToken/);
 assert.match(js,/if\(isOperator\(\)\)\{await createDraft/);
 const draftCode=js.split('async function createDraft')[1].split('async function prepareChallenge')[0];
 assert.doesNotMatch(draftCode,/emitOrderSuccess|finish\(/);
});

test('PestShield CRO keeps exact offer, buyer protection, optional address and early mobile CTA',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const css=await readFile(new URL('../public/style.css',import.meta.url),'utf8');
 assert.match(html,/2 chai 298\.000đ/);
 assert.match(html,/Tiết kiệm 120\.000đ/);
 assert.match(html,/Kiến, gián, ruồi, muỗi quanh nhà<\/h2><p class="section-lead">Kiến đi thành hàng/);
 assert.match(html,/trả ngay cho nhân viên giao hàng, không mất phí/);
 assert.match(html,/Ảnh minh họa gói 2 chai · 298\.000đ/);
 assert.ok(html.indexOf('id="order"')<html.indexOf('id="usage"'));
 assert.ok(css.lastIndexOf('.hero-btn{grid-row:5}')>css.lastIndexOf('.hero-btn{grid-row:6}'));
 assert.doesNotMatch(html,/id="zoomPackage"|id="photoDialog"/);
});

test('PestShield public policies and contact match new website, no old email or visible test status',async()=>{
 for(const path of ['index.html','bao-mat.html','dieu-khoan.html','doi-tra.html','van-chuyen.html']){
   const html=await readFile(new URL('../public/'+path,import.meta.url),'utf8');
   assert.doesNotMatch(html,/thuocxitmuoi\.com|thuocdietmoinhatban\.com|Samurai/i,path);
   assert.match(html,/mailto:lienhe@binhxitcontrung\.com/,path);
   assert.match(html,/<span class="footer-phone">0819 838 068<\/span>/,path);
   assert.doesNotMatch(html,/href="tel:/,path);
   assert.match(html,/https:\/\/binhxitcontrung\.com\//,path);
   for(const policy of ['bao-mat.html','dieu-khoan.html','doi-tra.html','van-chuyen.html'])assert.ok(html.includes('href="'+policy+'"'),path+' '+policy);
 }
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(html,/id="stageFormNotice" hidden/);
 assert.match(html,/id="stageReviewNotice" hidden/);
 assert.match(html,/id="operatorPanel"[^>]*hidden/);
});

test('PestShield SEO metadata and visible product facts agree; preserve honest offer',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const title=html.match(/<title>([^<]+)<\/title>/)?.[1];
  const meta=html.match(/<meta name="description" content="([^"]+)"/)?.[1];
  const schema=JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  const page=schema['@graph'].find(x=>x['@type']==='WebPage');
  const product=schema['@graph'].find(x=>x['@type']==='Product');
  assert.equal(page.name,title);
  assert.equal(page.description,meta);
  assert.equal(title,"Bình Xịt Côn Trùng PestShield – Ruồi, Muỗi, Kiến, Gián Tại Nhà");
  assert.match(html,/Kiến, gián, ruồi, muỗi quanh nhà/);
  assert.equal(product.offers.lowPrice,'209000');
  assert.equal(product.offers.highPrice,'397000');
  assert.equal(product.offers.offerCount,3);
  assert.match(html,/<link rel="canonical" href="https:\/\/binhxitcontrung\.com\/"\s*>/);
  assert.equal((html.match(/<h1\b/g)||[]).length,1);
  assert.doesNotMatch(html,/chungnhan\.webp|100% thiên nhiên|hoàn toàn an toàn|bảo vệ 24\/7|hiệu lực 6 tháng/i);
});

test('AI search metadata matches website, public prices and robots restrictions',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const schema=JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
 const product=schema['@graph'].find(x=>x['@type']==='Product');
 const seller=schema['@graph'].find(x=>x['@type']==='OnlineStore');
 assert.equal(seller.url,'https://binhxitcontrung.com/');
 assert.deepEqual(product.offers.offers.map(o=>Number(o.price)),[209000, 298000, 397000]);
 for (const o of product.offers.offers){assert.equal(o.priceCurrency,'VND');assert.equal(o.shippingDetails.shippingRate.value,0);}
 const robots=await readFile(new URL('../public/robots.txt',import.meta.url),'utf8');
 for (const bot of ['OAI-SearchBot','PerplexityBot','Claude-SearchBot','Googlebot','bingbot'])assert.ok(robots.includes('User-agent: '+bot));
 assert.equal((robots.match(/Disallow: \/api\//g)||[]).length,2);
 const sitemap=await readFile(new URL('../public/sitemap.xml',import.meta.url),'utf8');
 assert.ok(sitemap.includes('<loc>https://binhxitcontrung.com/</loc>'));assert.ok(sitemap.includes(product.image[0]));
 assert.equal(await readFile(new URL('../public/2d8a933a17c7917ab381ddc6b5b5c03c.txt',import.meta.url),'utf8'),'2d8a933a17c7917ab381ddc6b5b5c03c');
});

test('PestShield first screen explains residual spray and all pack choices without unverified coverage',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(html,/Phun tồn lưu, không phải đuổi theo từng con/);
 assert.match(html,/Nhà nhỏ dưới 50m²/);
 assert.match(html,/Nhà khoảng 100m² trở lên, nhiều phòng/);
 assert.match(html,/Nhà rộng hơn · Nhiều tầng/);
 assert.match(html,/name="pack" value="2" checked/);
 assert.match(html,/Tiết kiệm 230\.000đ so với mua lẻ/);
 assert.match(html,/chân tường, khe cửa hoặc khu vực gầm tủ/);
 assert.doesNotMatch(html,/xịt cách 20cm|30 phút.*sinh hoạt bình thường|bảo vệ đủ nhà/i);
});

test('PestShield original feedback photos are lazy-loaded below checkout without fabricated reviews',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.ok(html.indexOf('id="order"')<html.indexOf('id="received-photos"'));
 assert.ok(html.indexOf('id="received-photos"')<html.indexOf('id="usage"'));
 for (const asset of ['received-bottle.webp','received-pack.webp']){
   const blob=await readFile(new URL('../public/assets-pest/'+asset,import.meta.url));
   assert.ok(blob.length>1000&&blob.length<60000);
   assert.ok(html.match(new RegExp('<img src="assets-pest/'+asset+'[^>]+loading="lazy"')));
 }
 assert.doesNotMatch(html,/"aggregateRating"|"reviewRating"|khách đã mua/i);
});

test('Customer review excerpts show original individual ratings without fake aggregate score',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(html,/Giao hàng nhanh, đóng gói cẩn thận/);
 assert.match(html,/Mua về dùng thấy hiệu quả nên đặt thêm biếu hàng xóm/);
 assert.match(html,/Giờ tự làm được, tiết kiệm hơn nhiều/);
 assert.equal((html.match(/class="customer-review"/g)||[]).length,3);
 assert.equal((html.match(/aria-label="5 trên 5 sao"/g)||[]).length,2);
 assert.match(html,/aria-label="4 trên 5 sao"/);
 assert.doesNotMatch(html,/"aggregateRating"|"reviewRating"/);
});

test('Original customer review avatars are optimized and paired with names',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const pairs=[['review-avatar-tuan.webp','Anh Tuấn'],['review-avatar-mai.webp','Cô Mai'],['review-avatar-thanh.webp','Chú Thành']];
 for(const [asset,name] of pairs){
    const bytes=await readFile(new URL('../public/assets-pest/'+asset,import.meta.url));
    assert.ok(bytes.length>1000&&bytes.length<12000);
    const card=[...html.matchAll(/<article class="customer-review">[\s\S]*?<\/article>/g)].map(x=>x[0]).find(x=>x.includes('src="assets-pest/'+asset+'"')&&x.includes('loading="lazy"'));
    assert.ok(card&&card.includes('<strong>'+name+'</strong>'));
 }
});

test('Illustrated usage timeline stays below checkout, includes three steps and lazy original image',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const use=html.match(/<section class="usage wrap" id="usage"[\s\S]*?<\/section>/)[0];
 assert.equal((use.match(/class="step-number"/g)||[]).length,3);
 assert.match(use,/Xác định điểm xịt/);
 assert.match(use,/Xịt đều vào điểm cần xử lý/);
 assert.match(use,/Để khô và thông thoáng/);
 assert.match(use,/usage-home.webp" width="1024" height="1024" loading="lazy"/);
 assert.match(use,/href="#order">CHỌN CHAI ĐẶT HÀNG/);
 assert.doesNotMatch(use,/20cm|30 phút|5 phút|6 tháng/i);
 const img=await readFile(new URL('../public/assets-pest/usage-home.webp',import.meta.url));
 assert.ok(img.length<80000);
});

test('CTA labels use chai and buying-size guidance without making a coverage guarantee',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.equal((html.match(/CHỌN CHAI ĐẶT HÀNG/g)||[]).length,4);
 assert.doesNotMatch(html,/CHỌN GÓI ĐẶT HÀNG/);
 assert.match(html,/Nhà nhỏ dưới 50m²/);
 assert.match(html,/Nhà khoảng 100m² trở lên/);
 assert.match(html,/Gợi ý chọn số chai theo diện tích nhà và số vị trí cần xử lý/);
 assert.match(html,/Sinh hoạt lại sau thời gian chờ theo hướng dẫn trên chai/);
});

test('Duration is attributed to the photographed front package, not an unqualified 24-hour efficacy claim',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(html,/Theo thông tin trên bao bì, thời gian bảo vệ được giới thiệu đến 6 tháng/);
 assert.match(html,/Nhãn trước ghi “Bảo vệ ngôi nhà khỏi côn trùng suốt 6 tháng”/);
 assert.doesNotMatch(html,/bảo vệ 24\/7|hiệu lực tuyệt đối|an toàn tuyệt đối/i);
});

test('Hero shows household pest needs and explains residual-contact mechanism',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const hero=html.match(/<section class="hero wrap"[\s\S]*?<\/section>/)[0];
 assert.match(hero,/KIẾN · GIÁN · RUỒI · MUỖI QUANH NHÀ/);
 assert.match(hero,/Khi côn trùng tiếp xúc bề mặt đã phun, chế phẩm tồn lưu có thể tiếp tục tác động/);
 assert.match(hero,/Theo thông tin trên bao bì, thời gian bảo vệ được giới thiệu đến 6 tháng/);
 assert.match(hero,/CHỌN CHAI ĐẶT HÀNG/);
});
