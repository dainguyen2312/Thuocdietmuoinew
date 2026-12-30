'use strict';
import {PRICES as prices,ATTRIBUTION_KEYS,captureAttribution,readConfig,pendingOrderId,forgetOrder,acceptResult,acceptDraftResult,orderFingerprint,getDraft,saveDraft,clearDraft,getInitialAttempt,saveInitialAttempt,clearInitialAttempt,emitOrderSuccess,getMeasurementConsent,setMeasurementConsent} from './order-client.js?v=20261230-pest1';
const $=selector=>document.querySelector(selector);
const initialOffer=new URLSearchParams(location.search).get('goi');
const advertisedPack=['1','2','3'].includes(initialOffer)?initialOffer:null;
const fmt=n=>new Intl.NumberFormat('vi-VN').format(n)+'đ';
const radios=[...document.querySelectorAll('input[name="pack"]')];
const form=$('#orderForm'),dialog=$('#receipt'),review=$('#reviewOrder'),confirmBtn=$('#confirmOrder'),statusBox=$('#orderStatus'),submitBtn=$('#submitBtn'),editBtn=$('#editOrder');
const stageForm=$('#stageFormNotice'),stageReview=$('#stageReviewNotice');
let config=readConfig(null);
let selected=2,widgetId=null,turnstilePromise=null,busy=false,reviewData=null,challengeSequence=0,challengeActive=false,gtmStarted=false;
const storage=name=>{try{return window[name];}catch{return null;}};
const session=storage('sessionStorage'), local=storage('localStorage');
let draft=getDraft(session),draftOpenedHere=false,initialAttempt=getInitialAttempt(session);
let draftPending=false,draftSending=false,queuedConfirm=false,reviewFingerprint=null;
let warmAttempted=false,warmWidgetId=null,warmSequence=0,warmToken=null,warmAt=0;
let operatorSecret='',operatorId='';
const operatorRequested=new URLSearchParams(location.search).get('operator')==='1';
const isOperator=()=>config.mode==='test'&&operatorRequested&&!!operatorSecret&&!!operatorId;
const canCheckout=()=>config.mode==='live'||isOperator();
const draftStorage=()=>config.mode==='test'?null:session;
function orderHeaders(){return isOperator()?{'Content-Type':'application/json','X-PestShield-Test':operatorSecret}:{'Content-Type':'application/json'};}
function validOperatorData(data){const mark='TEST A/B - KHÔNG GIAO/KHÔNG GỌI';return data.name.startsWith(mark)&&data.address.startsWith(mark)&&data.phone==='0000000000';}
const trackingOptOut=navigator.globalPrivacyControl===true||navigator.doNotTrack==='1';
let measurementConsent=getMeasurementConsent(local,trackingOptOut);
let consentWasStored=measurementConsent!=='unset'&&!trackingOptOut;
let analyticsStarted=false;
let funnel=null;
let campaign=captureAttribution(location.search,session,{optOut:trackingOptOut||measurementConsent!=='granted'});
function allowFunnel(){
  return config.mode==='live'&&!operatorRequested&&!trackingOptOut&&measurementConsent!=='denied'&&getMeasurementConsent(local,trackingOptOut)!=='denied';
}
function markFunnel(event,immediate=false){try{funnel?.mark(event,immediate);}catch{}}
async function startFunnel(){
  if(funnel||typeof document.addEventListener!=='function'||typeof window.addEventListener!=='function')return;
  const {createFunnelTracker}=await import('./funnel.js?v=20261230-pest1');
  if(funnel||config.mode!=='live')return;
  funnel=createFunnelTracker({allowed:allowFunnel,send:events=>fetch('/api/funnel',{
    method:'POST',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',keepalive:true,redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({events})
  })});
  funnel.mark('page_open');
  let framePending=false,orderSeen=false;const depths=new Set([25,50,75,90]);
  const scrollDepth=()=>{
    framePending=false;
    const height=document.documentElement?.scrollHeight||0;if(height<=0)return;
    const percent=100*((window.scrollY||0)+(window.innerHeight||0))/height;
    for(const n of depths)if(percent>=n&&funnel.mark('scroll_'+n))depths.delete(n);
    if(!orderSeen){const rect=$('#order')?.getBoundingClientRect?.();
      if(rect&&rect.bottom>0&&rect.top<(window.innerHeight||0))orderSeen=funnel.mark('order_view')===true;}
  };
  const scheduleDepth=()=>{if(framePending||(!depths.size&&orderSeen))return;framePending=true;if(typeof window.requestAnimationFrame==='function')window.requestAnimationFrame(scrollDepth);else scrollDepth();};
  window.addEventListener('scroll',scheduleDepth,{passive:true});
  window.addEventListener('resize',scheduleDepth,{passive:true});
  document.addEventListener('click',e=>{if(e.target?.closest?.('a[href="#order"]'))funnel.mark('cta_click');});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)funnel.flush();});
  window.addEventListener('pagehide',()=>funnel.flush());
  if(typeof window.requestAnimationFrame==='function')scheduleDepth();
}
function update(){
  selected=Number(radios.find(r=>r.checked).value);
  $('#total').textContent=fmt(prices[selected]);
  radios.forEach(r=>r.closest('.pack').classList.toggle('selected',r.checked));
}
function setStatus(text){statusBox.textContent=text;statusBox.hidden=!text;}
async function fetchTimed(url,options,timeout){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeout);
  try{const response=await fetch(url,{...options,signal:controller.signal});return {response,raw:await response.json().catch(()=>null)};}
  finally{clearTimeout(timer);}
}
function consentCommand(){window.dataLayer.push(arguments);}
function updateGoogleConsent(choice){
  if(!gtmStarted)return;
  consentCommand('consent','update',{ad_storage:choice,analytics_storage:choice,ad_user_data:'denied',ad_personalization:'denied'});
}
function canMeasure(){return !trackingOptOut&&(measurementConsent==='granted'||(measurementConsent==='unset'&&config.trackingMode==='direct'));}
function configureAnalytics(){
  if(analyticsStarted||measurementConsent!=='granted'||config.trackingMode!=='direct')return;
  analyticsStarted=true;consentCommand('config',config.ga4Id,{allow_ad_personalization_signals:false,allow_google_signals:false});
}
function loadGtm(){
  if(gtmStarted||config.mode!=='live'||!config.gtmEnabled||trackingOptOut||!canMeasure())return;
  gtmStarted=true;
  window.dataLayer=window.dataLayer||[];
  // Start with denied advertising/analytics cookies and user-data sharing. A verified
  // consent management tag in the owner's existing GTM may update these choices.
  consentCommand('consent','default',{ad_storage:'denied',analytics_storage:'denied',
    ad_user_data:'denied',ad_personalization:'denied',wait_for_update:500});
  consentCommand('set','ads_data_redaction',true);
  if(measurementConsent==='granted')updateGoogleConsent('granted');
  const tag=document.createElement('script');
  tag.async=true;
  if(config.trackingMode==='direct'){
    // Do not load the legacy container in direct mode: it routes order_success to multiple platforms.
    consentCommand('js',new Date());
    // Unset remains denied: no advertising/analytics cookies, no PII, no click IDs.
    // Only the official Ads cookieless measurement signal, with redaction enabled.
    const privacy=measurementConsent==='granted'?{}:{page_location:location.origin+'/',page_referrer:''};
    consentCommand('config',config.adsId,{allow_ad_personalization_signals:false,allow_google_signals:false,...privacy});
    configureAnalytics();
    tag.src='https://www.googletagmanager.com/gtag/js?id='+encodeURIComponent(config.adsId);
  }
  // One bounded retry for a transient tag script error. Keep queued commands;
  // do not repeat config/events or try to bypass an ad blocker.
  const addTag=(attempt)=>{
    const loading=document.createElement('script');
    loading.async=true;loading.src=tag.src;
    loading.onerror=()=>{loading.remove();if(attempt===0&&canMeasure())setTimeout(()=>{if(canMeasure())addTag(1);},1500);};
    document.head.append(loading);
  };
  addTag(0);
}
function loadTurnstile(){
  if(window.turnstile)return Promise.resolve(window.turnstile);
  if(turnstilePromise)return turnstilePromise;
  turnstilePromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async=true;
    let settled=false;
    const timer=setTimeout(fail,12000);
    function fail(){if(settled)return;settled=true;clearTimeout(timer);script.remove();turnstilePromise=null;reject(new Error('challenge_unavailable'));}
    script.onload=()=>{if(settled)return;if(!window.turnstile){fail();return;}settled=true;clearTimeout(timer);resolve(window.turnstile);};
    script.onerror=fail;
    document.head.append(script);
  });
  return turnstilePromise;
}
function setFormStatus(text){const el=$('#formStatus');el.textContent=text;el.hidden=!text;}
function setFormBusy(value){
  busy=value;submitBtn.disabled=value||!canCheckout();
  for(const element of [form.elements.name,form.elements.phone,form.elements.address,...radios])element.disabled=value;
}
function resetChallenge(){
  ++challengeSequence;challengeActive=false;
  $('#cancelChallenge').hidden=true;
  if(widgetId!==null){try{window.turnstile?.remove(widgetId);}catch{}widgetId=null;}
  $('#challenge').hidden=true;
}
// Start optional verification while the buyer fills the form. The token stays
// in memory and is used only after Continue; no order or customer fields are sent here.
function resetWarmChallenge(){
  ++warmSequence;warmToken=null;warmAt=0;
  if(warmWidgetId!==null){try{window.turnstile?.remove(warmWidgetId);}catch{}warmWidgetId=null;}
  $('#preChallenge').hidden=true;
}
async function warmChallenge(){
  if(config.mode!=='live'||warmAttempted||draft||initialAttempt||busy||draftPending||review.open||dialog.open)return;
  warmAttempted=true;const sequence=++warmSequence;
  const fail=()=>{if(sequence===warmSequence)resetWarmChallenge();};
  try{
    const ts=await loadTurnstile();
    if(sequence!==warmSequence||review.open||draftPending)return;
    const challenge=$('#preChallenge');challenge.hidden=false;
    const id=ts.render('#preChallenge',{sitekey:config.sitekey,action:'pestshield_order',
      size:challenge.clientWidth<300?'compact':'normal',language:'vi',appearance:'interaction-only',
      retry:'never','refresh-expired':'manual','refresh-timeout':'manual',
      callback:token=>{if(sequence!==warmSequence)return;warmToken=token;warmAt=Date.now();},
      'error-callback':fail,'expired-callback':fail,'timeout-callback':fail});
    if(sequence===warmSequence)warmWidgetId=id;else try{ts.remove(id);}catch{}
  }catch{fail();}
}
function takeWarmToken(){
  // 240 seconds leaves headroom below Turnstile's 300-second, single-use limit.
  const token=warmToken&&Date.now()-warmAt<240000?warmToken:null;
  resetWarmChallenge();return token;
}
function currentAttribution(){
  const attribution=isOperator()?{}:{...campaign};
  if(advertisedPack&&!isOperator())attribution.advertised_pack=advertisedPack;
  return attribution;
}
function formData(){
  return {name:form.elements.name.value.trim(),phone:form.elements.phone.value.trim(),
    address:form.elements.address.value.trim(),pack:selected,attribution:currentAttribution(),checkout_reference:form.elements.checkout_reference?.value||''};
}
function openReview(data,fingerprint){
  reviewData=data;reviewFingerprint=fingerprint;
  $('#reviewPack').textContent=data.pack+' chai';
  $('#reviewName').textContent=data.name;
  $('#reviewPhone').textContent=data.phone;
  $('#reviewAddress').textContent=data.address||'Bổ sung khi gọi xác nhận';
  $('#reviewTotal').textContent=fmt(prices[data.pack]);
  setStatus(draft?.confirming?'Đơn chưa được xác nhận chắc chắn. Vui lòng xác nhận lại với thông tin này.':'');
  confirmBtn.disabled=false;editBtn.disabled=draft?.confirming===true;
  review.showModal();
  markFunnel('review_open');
}
function draftFailed(message){
  resetChallenge();draftPending=false;draftSending=false;queuedConfirm=false;
  if(review.open){setStatus(message);confirmBtn.disabled=false;editBtn.disabled=!!draft?.confirming;}
  else setFormStatus(message);
}
async function createDraft(data,fingerprint,token,prewarmed=false){
  resetChallenge();draftSending=true;editBtn.disabled=true;
  try{
    const submissionId=isOperator()?operatorId:initialAttempt?.submissionId||await pendingOrderId(data,session);
    initialAttempt=saveInitialAttempt({submissionId,fingerprint},draftStorage());
    const {response:res,raw}=await fetchTimed('/api/order',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:orderHeaders(),body:JSON.stringify({...data,submissionId,turnstileToken:token})},35000);
    const result=res.ok?acceptDraftResult(raw,data.pack):null;
    if(!result){
      // A prefetched token may expire or be rejected in transit. A definitive
      // challenge_failed has not created a draft; obtain one fresh challenge
      // automatically, preserving the same submission ID and queued final click.
      if(prewarmed&&res.status===403&&raw?.error==='challenge_failed'){
        draftSending=false;editBtn.disabled=queuedConfirm;
        await prepareChallenge(data,fingerprint);return;
      }
      if(res.status===429&&raw?.error==='too_many_attempts'){
        draftFailed('Anh/chị vừa gửi nhiều đơn. Vui lòng thử lại sau ít phút.');return;
      }
      // Only a definitive validation rejection permits an unrelated retry.
      if(res.status===400&&raw?.error==='invalid_order'){
        forgetOrder(submissionId,draftStorage());clearInitialAttempt(draftStorage());initialAttempt=null;
      }
      throw new Error('draft_not_accepted');
    }
    draft=saveDraft({submissionId,confirmationToken:result.confirmationToken,fingerprint,confirming:false},draftStorage());
    clearInitialAttempt(draftStorage());initialAttempt=null;
    draftOpenedHere=true;draftPending=false;draftSending=false;
    if(queuedConfirm&&review.open){queuedConfirm=false;await confirmReviewed();return;}
    if(review.open){setStatus('');confirmBtn.disabled=false;editBtn.disabled=false;}
  }catch{draftFailed('Chưa gửi được đơn. Anh/chị bấm xác nhận lại với cùng thông tin.');}
}
async function prepareChallenge(data,fingerprint){
  resetChallenge();
  const sequence=challengeSequence;challengeActive=true;
  $('#cancelChallenge').hidden=!queuedConfirm;
  const fail=message=>{
    if(sequence!==challengeSequence)return;
    draftFailed(message);
  };
  try{
    const ts=await loadTurnstile();
    if(sequence!==challengeSequence||!draftPending)return;
    const challenge=$('#challenge');challenge.hidden=false;
    const renderedId=ts.render('#challenge',{sitekey:config.sitekey,action:'pestshield_order',
      size:challenge.clientWidth<300?'compact':'normal',language:'vi',appearance:'interaction-only',
      callback:token=>{if(sequence!==challengeSequence||!draftPending)return;void createDraft(data,fingerprint,token);},
      'error-callback':()=>fail('Chưa gửi được đơn. Anh/chị bấm xác nhận lại.'),
      'expired-callback':()=>fail('Anh/chị vui lòng bấm xác nhận lại.'),
      'timeout-callback':()=>fail('Gửi đơn mất quá lâu. Anh/chị bấm xác nhận lại.')
    });
    // If a callback resolved immediately, do not retain its stale widget ID.
    if(sequence===challengeSequence)widgetId=renderedId;else try{ts.remove(renderedId);}catch{}
  }catch{fail('Chưa gửi được đơn. Anh/chị bấm xác nhận lại.');}
}
async function beginDraft(data,fingerprint){
  if(draftPending||draft)return;
  draftPending=true;
  if(isOperator()){await createDraft(data,fingerprint,null);return;}
  const token=takeWarmToken();
  if(token){await createDraft(data,fingerprint,token,true);return;}
  await prepareChallenge(data,fingerprint);
}
radios.forEach(r=>r.addEventListener('change',update));
// Prepare verification on real form interaction, not on every visit.
form.addEventListener('focusin',()=>{void warmChallenge();});
form.addEventListener('input',()=>{void warmChallenge();markFunnel('form_start');});
form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(!canCheckout()||busy||draftPending||!form.reportValidity())return;
  const data=formData();
  if(data.name.length<2||!/^0[0-9]{9}$/.test(data.phone)){setFormStatus('Vui lòng nhập họ tên và số điện thoại đúng 10 số.');return;}
  $('#startDifferentOrder').hidden=true;
  if(isOperator()&&!validOperatorData(data)){setFormStatus('Chỉ dùng tên và địa chỉ bắt đầu bằng TEST A/B - KHÔNG GIAO/KHÔNG GỌI, số điện thoại 0000000000.');return;}
  setFormBusy(true);setFormStatus('');
  try{
    const fingerprint=await orderFingerprint(data);
    if(draft){
      // Reloads can resume only the exact reviewed fields; on this page,
      // edits retain the same draft capability instead of creating a second POS order.
      if((!draftOpenedHere||draft.confirming)&&draft.fingerprint!==fingerprint){
        setFormStatus(draft.confirming?'Có đơn đang được xác nhận. Vui lòng nhập lại đúng thông tin đã kiểm tra để tiếp tục.':'Có đơn đang chờ xác nhận. Nhập lại thông tin đã kiểm tra, hoặc bắt đầu đơn khác.');
        $('#startDifferentOrder').hidden=draft.confirming||isOperator();
        return;
      }
      draft=saveDraft({...draft,fingerprint},draftStorage());draftOpenedHere=true;
      openReview(data,fingerprint);return;
    }
    if(initialAttempt&&initialAttempt.fingerprint!==fingerprint){
      setFormStatus('Đơn trước chưa gửi xong. Nhập lại thông tin ban đầu để thử lại, hoặc bắt đầu đơn khác.');
      $('#startDifferentOrder').hidden=isOperator();return;
    }
    // Show the summary first; no remote request blocks this step.
    openReview(data,fingerprint);
    setFormBusy(false);
    void beginDraft(data,fingerprint);
  }catch{setFormStatus('Chưa mở được đơn. Vui lòng thử lại.');}
  finally{setFormBusy(false);}
});
$('#cancelChallenge').addEventListener('click',()=>{if(challengeActive&&!draftSending)draftFailed('Anh/chị có thể bấm xác nhận lại.');});
$('#startDifferentOrder').addEventListener('click',()=>{
  // Explicit abandonment only of a draft that has NEVER been confirmed. The
  // store may still see its awaiting-confirmation record; no dispatch is promised.
  if(!canCheckout()||busy||isOperator()||draft?.confirming)return;
  for(const id of [draft?.submissionId,initialAttempt?.submissionId])if(id)forgetOrder(id,session);
  clearDraft(session);clearInitialAttempt(session);draft=null;initialAttempt=null;draftOpenedHere=false;resetWarmChallenge();warmAttempted=false;
  $('#startDifferentOrder').hidden=true;setFormStatus('Bạn có thể kiểm tra đơn mới. Đơn trước chưa được xác nhận.');
});
function canEditReview(){return !busy&&!draftSending&&!queuedConfirm&&!draft?.confirming;}
function cancelUnsentDraft(){if(draftPending&&!draftSending){resetChallenge();draftPending=false;queuedConfirm=false;}}
editBtn.addEventListener('click',()=>{if(canEditReview()){cancelUnsentDraft();review.close();}});
review.addEventListener('cancel',e=>{if(!canEditReview())e.preventDefault();else cancelUnsentDraft();});
review.addEventListener('close',()=>{
  reviewData=null;reviewFingerprint=null;
  for(const id of ['reviewName','reviewPhone','reviewAddress'])$('#'+id).textContent='';
});
function finish(result,data){
  // The opaque POS/transaction identifiers stay internal. Show only the
  // accepted customer details and actual server-validated pack and total.
  $('#receiptName').textContent=data.name;
  $('#receiptPhone').textContent=data.phone;
  $('#receiptAddress').textContent=data.address||'Bổ sung khi gọi xác nhận';
  $('#receiptPack').textContent=result.pack+' chai';
  $('#receiptTotal').textContent=fmt(result.total);
  dialog.querySelector('h2').textContent=isOperator()?'Đã xác nhận đơn TEST':'Đã tiếp nhận đơn hàng';
  $('#receiptNotice').textContent=isOperator()?'Đơn TEST – không giao hàng, không liên hệ khách hàng.':'Nhân viên sẽ gọi tư vấn và xác nhận đơn trong vòng 24 giờ. Anh/chị vui lòng để ý điện thoại. Kiểm tra hàng rồi mới thanh toán.';
  resetWarmChallenge();warmAttempted=false;
  form.reset();
  const resetRadio=radios.find(r=>r.value===(advertisedPack||'2'));
  if(resetRadio)resetRadio.checked=true;
  update();
  review.close();
  dialog.showModal();
  markFunnel('receipt_shown',true);
}
async function confirmReviewed(){
  if(!canCheckout()||!review.open||busy||!reviewData||!draft)return;
  busy=true;confirmBtn.disabled=true;editBtn.disabled=true;setStatus('Đang gửi đơn hàng…');
  try{syncMeasurement();}catch{measurementConsent='denied';campaign={};}
  const data={...reviewData,attribution:currentAttribution()};
  try{
    // Store no personal data: after an uncertain response, only the exact previously
    // reviewed fields may be retried against this draft.
    draft=saveDraft({...draft,fingerprint:await orderFingerprint(data),confirming:true},draftStorage());
    const {response:res,raw}=await fetchTimed('/api/order/confirm',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:orderHeaders(),body:JSON.stringify({...data,submissionId:draft.submissionId,confirmationToken:draft.confirmationToken})},35000);
    const result=res.ok?acceptResult(raw,data.pack):null;
    if(!result){
      if(res.status===400&&raw?.error==='invalid_order')draft=saveDraft({...draft,confirming:false},draftStorage());
      throw new Error('not_accepted');
    }
    // Success remains controlled exclusively by POS. An opted-out buyer never sends.
    try{
      syncMeasurement();
      if(result.adsEligible){
        const tracking={result,submissionId:draft.submissionId,confirmationToken:draft.confirmationToken};
        if(canMeasure())dispatchConfirmedTracking(tracking);
        else reportMeasurement(tracking,'not_granted');
      }
    }catch{/* measurement must never affect an accepted order */}
    forgetOrder(draft.submissionId,draftStorage());clearDraft(draftStorage());
    draft=null;draftOpenedHere=false;
    finish(result,data);
    if(isOperator()){operatorSecret='';operatorId='';submitBtn.disabled=true;$('#operatorStatus').textContent='Đã xác nhận đơn TEST. Không giao hàng/không gọi.';}
  }catch{setStatus('Chưa xác nhận được đơn. Vui lòng xác nhận lại với cùng thông tin để tránh tạo trùng đơn.');}
  finally{
    busy=false;
    // An uncertain confirmation might already be accepted at POS. Do not permit
    // editing until exact replay resolves it, so receipt cannot claim changed data.
    editBtn.disabled=!!draft?.confirming;
    confirmBtn.disabled=!draft;
  }
}
confirmBtn.addEventListener('click',async()=>{
  if(!canCheckout()||!review.open||busy||queuedConfirm||!reviewData)return;
  markFunnel('confirm_click',true);
  if(draft){await confirmReviewed();return;}
  // Accept the final click now, then send it exactly once after the draft is ready.
  queuedConfirm=true;confirmBtn.disabled=true;editBtn.disabled=true;setStatus('Đang gửi đơn hàng…');
  if(challengeActive)$('#cancelChallenge').hidden=false;
  if(!draftPending)await beginDraft(reviewData,reviewFingerprint);
});
$('#closeReceipt').addEventListener('click',()=>dialog.close());
dialog.addEventListener('close',()=>{for(const id of ['receiptName','receiptPhone','receiptAddress','receiptPack','receiptTotal'])$('#'+id).textContent='';});
const photoDialog=$('#photoDialog');
$('#zoomPackage').addEventListener('click',()=>{photoDialog.showModal();const im=$('#zoomImage');if(im.dataset.fullSrc)im.src=im.dataset.fullSrc;});
$('#closePhoto').addEventListener('click',()=>photoDialog.close());
const sticky=$('#sticky');
if('IntersectionObserver' in window){let heroVisible=true,orderVisible=false;const refresh=()=>sticky.classList.toggle('hidden',heroVisible||orderVisible);new IntersectionObserver(entries=>{heroVisible=entries[0].isIntersecting;refresh()},{threshold:0.1}).observe($('.hero-btn'));new IntersectionObserver(entries=>{orderVisible=entries[0].isIntersecting;refresh()},{threshold:0}).observe($('#order'));}
const initialRadio=radios.find(r=>r.value===advertisedPack);
if(initialRadio)initialRadio.checked=true;
update();
// Explicit ad offers retain their advertised price; checkout always displays actual selected pack.
if(initialRadio){
  const pack=Number(initialRadio.value);
  if(pack!==1){
    $('#heroPack').textContent='Gói '+pack+' chai';
    $('#heroAmount').textContent=fmt(prices[pack]);
    $('#heroValue').innerHTML=pack===2?'<strong>Thêm 89.000đ, được thêm 1 chai</strong> so với gói 1 chai':'<strong>Gói 3 chai PestShield</strong> · Miễn phí giao hàng';
    $('#stickyPack').textContent='Gói '+pack+' chai';
    $('#stickyPrice').textContent=fmt(prices[pack]);
  }
}
// Preserve approved campaign context, not PII or test keys, across own policy pages.
const policyKeys=['goi',...ATTRIBUTION_KEYS];
function refreshPolicyLinks(){document.querySelectorAll('a[href]').forEach(a=>{
  const url=new URL(a.getAttribute('href'),location.href);
  if(url.origin!==location.origin||!url.pathname.endsWith('.html'))return;
  for(const k of policyKeys){
    const v=k==='goi'?advertisedPack:campaign[k];
    if(v&&v.length<=250)url.searchParams.set(k,v);else url.searchParams.delete(k);
  }
  a.href=url.href;
});}
refreshPolicyLinks();
// A same-origin diagnostic records client state, not Ads attribution or conversion credit.
function reportMeasurement(tracking,status){
  if(!tracking?.result?.adsEligible||config.mode!=='live')return;
  try{void fetch('/api/order/measurement',{method:'POST',credentials:'same-origin',cache:'no-store',keepalive:true,redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({submissionId:tracking.submissionId,confirmationToken:tracking.confirmationToken,status})}).catch(()=>{});}catch{}
}
function dispatchConfirmedTracking(tracking){
  if(!tracking||!gtmStarted||!canMeasure())return;
  try{
    const sent=emitOrderSuccess(tracking.result,{enabled:config.mode==='live'&&config.gtmEnabled,dataLayer:window.dataLayer,storage:measurementConsent==='granted'?local:null,config,gtag:consentCommand,cookieless:measurementConsent!=='granted',
      onDispatch:()=>reportMeasurement(tracking,'tag_callback')});
    if(sent)reportMeasurement(tracking,'queued');
  }catch{ /* no measurement error can affect the order */ }
}
function syncMeasurement(){
  const stored=getMeasurementConsent(local,trackingOptOut);
  if(stored===measurementConsent)return;
  // In-memory explicit choice still works if storage is unavailable. A cleared previously
  // saved choice means no further tracking until the buyer makes a new choice.
  if(stored==='unset'&&!consentWasStored&&!trackingOptOut)return;
  consentWasStored=stored!=='unset'&&!trackingOptOut;
  measurementConsent=stored;
  if(stored==='denied')funnel?.clear();
  campaign=captureAttribution(location.search,session,{optOut:stored!=='granted'});
  refreshPolicyLinks();
  if(stored==='granted'){loadGtm();updateGoogleConsent('granted');configureAnalytics();}
  else updateGoogleConsent('denied');
  $('#measurementChoice').hidden=true;
}
function changeMeasurement(choice){
  measurementConsent=setMeasurementConsent(local,choice,trackingOptOut);
  if(measurementConsent==='denied')funnel?.clear();else markFunnel('page_open');
  consentWasStored=getMeasurementConsent(local,trackingOptOut)===measurementConsent&&!trackingOptOut;
  campaign=captureAttribution(location.search,session,{optOut:measurementConsent!=='granted'});
  refreshPolicyLinks();
  if(measurementConsent==='granted'){loadGtm();updateGoogleConsent('granted');configureAnalytics();}
  else updateGoogleConsent('denied');
  $('#measurementChoice').hidden=true;
  $('#measurementChange').hidden=false;
}
$('#measurementYes').addEventListener('click',()=>changeMeasurement('granted'));
$('#measurementNo').addEventListener('click',()=>changeMeasurement('denied'));
window.addEventListener?.('storage',e=>{if(e.key==='pestshield-b:measurement:v1'||e.key===null)syncMeasurement();});
$('#measurementChange').addEventListener('click',()=>{if(config.mode==='live'&&!trackingOptOut){const choice=$('#measurementChoice');choice.hidden=false;choice.scrollIntoView({block:'nearest'});}});
$('#operatorUnlock').addEventListener('click',()=>{
  if(config.mode!=='test'||!operatorRequested||busy||operatorSecret)return;
  const password=$('#operatorPassword'),id=$('#operatorOrderId');
  const candidate=password.value, candidateId=id.value.trim();
  password.value='';id.value='';
  if(!candidate||candidate.length>256||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(candidateId)){
    $('#operatorStatus').textContent='Kiểm tra mật khẩu và mã TEST đã cấp.';return;
  }
  operatorSecret=candidate;operatorId=candidateId;
  password.disabled=true;id.disabled=true;$('#operatorUnlock').disabled=true;
  $('#operatorStatus').textContent='Form TEST đã mở. Chỉ dùng tên/địa chỉ bắt đầu bằng TEST A/B - KHÔNG GIAO/KHÔNG GỌI, điện thoại 0000000000.';
  stageForm.hidden=true;stageReview.hidden=true;submitBtn.disabled=false;
});
async function initialize(){
  try{
    const {response:res,raw}=await fetchTimed('/api/config',{credentials:'same-origin',cache:'no-store',redirect:'error'},8000);
    if(res.ok)config=readConfig(raw);
  }catch{/* fail closed */}
  if(config.mode==='live'){
    stageForm.hidden=true;stageReview.hidden=true;submitBtn.disabled=false;
    void startFunnel().catch(()=>{}); // Optional counters cannot affect orders.
    // Prevent configuration-only readiness from becoming a false order confirmation.
    // GTM script never loads on test, disabled or hostname-mismatch config.
    if(!trackingOptOut){
      $('#measurementChoice').hidden=true;
      $('#measurementChange').hidden=false;
      loadGtm();
    }
  }else{
    submitBtn.disabled=true;confirmBtn.disabled=true;
    stageForm.hidden=false;
    if(config.mode==='test'){draft=null;draftOpenedHere=false;initialAttempt=null;if(operatorRequested)$('#operatorPanel').hidden=false;}
    stageForm.textContent=config.mode==='test'?'Bản kiểm tra nội bộ. Trang chưa nhận đơn hàng.':'Hệ thống đặt hàng chưa mở. Vui lòng quay lại sau.';
  }
}
initialize();
