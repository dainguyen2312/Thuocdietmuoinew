// Local-only mocked DOM and network: no browser, POS, Turnstile or Google endpoint is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=()=>{const m=new Map();return {getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}};
function makeElement(){
  const events={};
  const element={hidden:true,disabled:false,value:'',textContent:'',innerHTML:'',open:false,clientWidth:260,dataset:{},
    classList:{toggle(){}},closest:()=>({classList:{toggle(){}}}),
    addEventListener(name,fn){(events[name]||=[]).push(fn);},
    async fire(name){for(const fn of events[name]||[])await fn({preventDefault(){}});},
    showModal(){this.open=true;},close(){this.open=false;void this.fire('close');},
    querySelector(){return makeElement();},scrollIntoView(){},remove(){}
  };return element;
}
const waitFor=async predicate=>{for(let i=0;i<200;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,2));}throw new Error('timed out waiting for mocked state');};
for(const scenario of ['granted','unset','denied','gpc','revoke','footer-grant','early','early-failure','warm-ready','warm-expired','warm-pending','warm-rejected','early-no-address'])test('live flow: '+scenario+'; draft, retry, consent and receipt',async()=>{
  const nodes=new Map();const get=key=>{if(!nodes.has(key))nodes.set(key,makeElement());return nodes.get(key);};
  const radios=['2','1','3'].map(value=>Object.assign(makeElement(),{value,checked:value==='2'}));
  const form=get('#orderForm');
  form.elements={name:makeElement(),phone:makeElement(),address:makeElement(),checkout_reference:makeElement()};
  form.reportValidity=()=>true;form.reset=()=>{for(const input of Object.values(form.elements))input.value='';};
  const session=mem(),local=mem();
  if(['granted','revoke','gpc','denied'].includes(scenario))local.setItem('pestshield-b:measurement:v1',JSON.stringify(scenario==='denied'?'denied':'granted'));
  const wantsInitial=['granted','revoke'].includes(scenario);
  const warm=scenario.startsWith('warm');
  const early=scenario.startsWith('early')||warm;
  const loadsTag=warm||['granted','revoke','unset','footer-grant','early','early-failure','early-no-address'].includes(scenario);
  const eventId='PEST-mock-'+scenario;
  const scripts=[],widgets=[],removed=[],requests=[],diagnostics=[],funnelBatches=[],docEvents={};
  globalThis.document={querySelector:get,querySelectorAll:selector=>selector.startsWith('input[name')?radios:[],
    createElement:()=>makeElement(),head:{append:tag=>scripts.push(tag.src)}};
  globalThis.window={sessionStorage:session,localStorage:local,turnstile:{
    render(selector,options){widgets.push({...options,selector});return 'widget-'+widgets.length;},remove(id){removed.push(id);}
  }};
  if(scenario==='warm-ready'){
    document.addEventListener=(event,fn)=>{docEvents[event]=fn;};
    document.documentElement={scrollHeight:2000};
    window.addEventListener=()=>{};
    window.requestAnimationFrame=fn=>fn();
    window.innerHeight=500;window.scrollY=0;
  }
  globalThis.location={search:'?goi=2&utm_source=google&gclid=mock-only',href:'https://pestshield.invalid/?goi=2',origin:'https://pestshield.invalid'};
  Object.defineProperty(globalThis,'navigator',{value:{doNotTrack:'0',globalPrivacyControl:scenario==='gpc'},configurable:true});
  const token='a'.repeat(64);
  let confirmAttempts=0,draftAttempts=0;let releaseDraft;const draftBarrier=new Promise(resolve=>{releaseDraft=resolve;});
  globalThis.fetch=async(url,options={})=>{
    if(url==='/api/config')return new Response(JSON.stringify({mode:'live',sitekey:'mock',gtmEnabled:true,trackingMode:'direct',adsId:'AW-11539899883',adsLabel:'QPZ5CPme86MaEOvL0_4q',ga4Id:'G-CNLZVR41XD'}));
    if(url==='/api/funnel'){funnelBatches.push(JSON.parse(options.body).events);return new Response(null,{status:204});}
    if(url==='/api/order/measurement'){diagnostics.push(JSON.parse(options.body));return Response.json({ok:true});}
    assert.ok(['/api/order','/api/order/confirm'].includes(url),'must never call external network');
    const body=JSON.parse(options.body);requests.push({url,body});
    const transactionId=eventId;
    if(url==='/api/order'){if(scenario==='warm-rejected'&&body.turnstileToken==='warm-token')return Response.json({ok:false,error:'challenge_failed'},{status:403});await draftBarrier;if(++draftAttempts===1&&scenario==='early-failure')return Response.json({ok:false,state:'draft_reconcile'},{status:202});return new Response(JSON.stringify({ok:true,state:'awaiting_confirmation',orderId:'123',transactionId,total:298000,pack:2,confirmationToken:token,adsEligible:false}),{status:201});}
    if(++confirmAttempts===1)return new Response(JSON.stringify({ok:false,state:'confirm_reconcile',adsEligible:false}),{status:202});
    return new Response(JSON.stringify({ok:true,state:'pos_accepted',orderId:'123',transactionId,total:early?298000:209000,pack:early?2:1,adsEligible:true}),{status:200});
  };
  await import('../public/app.js?case='+scenario);
  await waitFor(()=>!get('#submitBtn').disabled);
  assert.equal(scripts.length,loadsTag?1:0);
  assert.equal(get('#measurementChoice').hidden,true);
  if(scenario==='footer-grant'){await get('#measurementChange').fire('click');assert.equal(get('#measurementChoice').hidden,false);await get('#measurementYes').fire('click');}
  if(loadsTag)assert.match(scripts[0],/gtag\/js\?id=AW-11539899883/);
  assert.equal(get('#operatorPanel').hidden,true);
  form.elements.name.value='Mock customer';form.elements.phone.value='0900000000';form.elements.address.value=scenario==='early-no-address'?'':'Mock initial address';
  if(warm){
    if(scenario==='warm-ready'){await waitFor(()=>typeof docEvents.click==='function');docEvents.click({target:{closest:()=>true}});}
    await form.fire('focusin');await form.fire('input');await waitFor(()=>widgets.length===1);
    assert.equal(widgets[0].selector,'#preChallenge');assert.equal(widgets[0].appearance,'interaction-only');
    assert.equal(requests.length,0);
    if(scenario!=='warm-pending')widgets[0].callback('warm-token');
    if(scenario==='warm-expired')widgets[0]['expired-callback']();
    assert.equal(requests.length,0);assert.equal(get('#reviewOrder').open,false);
    await form.fire('submit');
    assert.equal(get('#reviewOrder').open,true);assert.equal(get('#confirmOrder').disabled,false);
    if(scenario==='warm-ready'){
      await waitFor(()=>requests.length===1);
      assert.equal(widgets.length,1);assert.equal(requests[0].body.turnstileToken,'warm-token');
    }else{
      await waitFor(()=>widgets.length===2);
      assert.equal(widgets[1].selector,'#challenge');
      assert.equal(requests.length,scenario==='warm-rejected'?1:0);
      widgets[0].callback('late-warm-token');
      assert.equal(requests.length,scenario==='warm-rejected'?1:0);
      widgets[1].callback('fresh-token');widgets[1].callback('fresh-token');
      await waitFor(()=>requests.length===(scenario==='warm-rejected'?2:1));
      assert.equal(requests.at(-1).body.turnstileToken,'fresh-token');
      if(scenario==='warm-rejected')assert.equal(requests[0].body.submissionId,requests[1].body.submissionId);
    }
    await get('#confirmOrder').fire('click');await get('#confirmOrder').fire('click');
    assert.equal(requests.filter(r=>r.url==='/api/order/confirm').length,0);
    releaseDraft();await waitFor(()=>confirmAttempts===1);await waitFor(()=>!get('#confirmOrder').disabled);
    assert.equal(get('#receipt').open,false);
    await get('#confirmOrder').fire('click');assert.equal(get('#receipt').open,true);
    const confirms=requests.filter(r=>r.url==='/api/order/confirm');
    assert.equal(confirms.length,2);assert.deepEqual(confirms[0],confirms[1]);
    assert.equal(confirms[0].body.submissionId,requests[0].body.submissionId);
    const conversions=(window.dataLayer||[]).filter(e=>e?.[0]==='event'&&e?.[1]==='conversion');
    assert.equal(conversions.length,1);assert.equal(conversions[0][2].value,298000);
    if(scenario==='warm-ready'){
      const events=funnelBatches.flat();
      for(const e of ['page_open','scroll_25','cta_click','form_start','review_open','confirm_click','receipt_shown'])assert.equal(events.filter(x=>x===e).length,1,e);
      assert.doesNotMatch(JSON.stringify(funnelBatches),/Mock customer|0900000000|mock-only/);
    }
    return;
  }
  // Show the confirmation summary before even the managed challenge resolves.
  await form.fire('submit');await waitFor(()=>widgets.length===1);
  assert.equal(widgets[0].size,'compact');assert.equal(widgets[0].language,'vi');
  assert.equal(requests.length,0);assert.equal(get('#reviewOrder').open,true);
  assert.equal(get('#confirmOrder').disabled,false);assert.equal(get('#orderStatus').hidden,true);
  if(early){
    if(scenario==='early-no-address')assert.equal(get('#reviewAddress').textContent,'Bổ sung khi gọi xác nhận');
    // A fast buyer can click even before Turnstile or the POS draft responds.
    await get('#confirmOrder').fire('click');await get('#confirmOrder').fire('click');
    assert.equal(get('#confirmOrder').disabled,true);assert.equal(requests.length,0);
    widgets[0].callback('early-token');widgets[0].callback('early-token');
    await waitFor(()=>requests.length===1);
    assert.equal(get('#receipt').open,false);
    assert.equal(requests[0].url,'/api/order');
    assert.equal((window.dataLayer||[]).filter(e=>e?.[0]==='event'&&e?.[1]==='conversion').length,0);
    releaseDraft();
    if(scenario==='early-failure'){
      await waitFor(()=>!get('#confirmOrder').disabled);
      assert.equal(requests.length,1);assert.match(get('#orderStatus').textContent,/bấm xác nhận lại/);
      await get('#confirmOrder').fire('click');await waitFor(()=>widgets.length===2);
      widgets[1].callback('retry-token');await waitFor(()=>confirmAttempts===1);
      assert.equal(requests[1].url,'/api/order');assert.equal(requests[1].body.submissionId,requests[0].body.submissionId);
    }else await waitFor(()=>confirmAttempts===1);
    await waitFor(()=>!get('#confirmOrder').disabled);
    assert.equal(get('#receipt').open,false);assert.equal(get('#editOrder').disabled,true);
    assert.equal(requests.filter(x=>x.url==='/api/order/confirm').length,1);
    await get('#confirmOrder').fire('click');
    assert.equal(get('#receipt').open,true);
    const confirms=requests.filter(x=>x.url==='/api/order/confirm');
    assert.equal(confirms.length,2);assert.deepEqual(confirms[0],confirms[1]);
    assert.equal(confirms[0].body.submissionId,requests[0].body.submissionId);
    const conversions=(window.dataLayer||[]).filter(e=>e?.[0]==='event'&&e?.[1]==='conversion');
    assert.equal(conversions.length,1);assert.equal(conversions[0][2].value,298000);
    assert.equal(get('#receiptName').textContent,'Mock customer');assert.equal(get('#receiptPack').textContent,'2 chai');assert.equal(get('#receiptTotal').textContent,'298.000đ');
    assert.equal(get('#receiptAddress').textContent,scenario==='early-no-address'?'Bổ sung khi gọi xác nhận':'Mock initial address');assert.equal(get('#receiptText').textContent,'');
    if(scenario==='early-no-address'){assert.equal(requests[0].body.address,'');assert.equal(confirms[0].body.address,'');}
    return;
  }
  // Cancellation before any draft request remains safe; late widget callback is ignored.
  await get('#editOrder').fire('click');
  assert.equal(get('#reviewOrder').open,false);assert.equal(get('#challenge').hidden,true);
  widgets[0].callback('stale-token');
  assert.equal(requests.length,0);
  await form.fire('submit');await waitFor(()=>widgets.length===2);
  widgets[1].callback('mock-token');widgets[1].callback('mock-token');
  await waitFor(()=>requests.length===1);
  assert.equal(get('#reviewOrder').open,true);assert.equal(get('#confirmOrder').disabled,false);
  assert.equal(requests[0].url,'/api/order');
  assert.equal(requests[0].body.checkout_reference,'');assert.equal(requests[0].body.turnstileToken,'mock-token');assert.equal(requests[0].body.attribution.utm_source,wantsInitial||scenario==='footer-grant'?'google':undefined);
  releaseDraft();await waitFor(()=>!get('#editOrder').disabled);
  const conversions=()=>(window.dataLayer||[]).filter(e=>e?.[0]==='event'&&e?.[1]==='conversion');
  assert.equal(conversions().length,0);
  await get('#editOrder').fire('click');
  form.elements.address.value='Mock edited address';
  radios[0].checked=false;radios[1].checked=true;await radios[1].fire('change');
  await form.fire('submit');
  assert.equal(get('#reviewOrder').open,true);assert.equal(requests.length,1);assert.equal(get('#reviewTotal').textContent,'209.000đ');
  if(scenario==='revoke')local.setItem('pestshield-b:measurement:v1',JSON.stringify('denied'));
  await get('#confirmOrder').fire('click');
  assert.equal(requests.length,2);assert.equal(get('#receipt').open,false);assert.equal(get('#editOrder').disabled,true);assert.equal(conversions().length,0);
  await get('#confirmOrder').fire('click');
  assert.equal(requests.length,3);assert.equal(get('#receipt').open,true);
  assert.deepEqual(requests[1],requests[2]);
  assert.equal(requests[1].body.submissionId,requests[0].body.submissionId);
  assert.equal(requests[1].body.confirmationToken,token);assert.equal(requests[1].body.address,'Mock edited address');assert.equal(requests[1].body.pack,1);
  const shouldSend=['granted','unset','footer-grant'].includes(scenario);
  if(scenario==='unset'){const commands=window.dataLayer;assert.ok(commands.some(x=>x[0]==='set'&&x[1]==='ads_data_redaction'&&x[2]===true));assert.ok(commands.some(x=>x[0]==='consent'&&x[1]==='default'&&x[2].ad_storage==='denied'));assert.ok(!commands.some(x=>x[0]==='consent'&&x[1]==='update'&&x[2].ad_storage==='granted'));assert.ok(!commands.some(x=>x[0]==='config'&&x[1]==='G-CNLZVR41XD'));assert.equal(local.getItem('pestshield-b:tracked:v1'),null);assert.equal(session.getItem('pestshield-b:attribution:v1'),null);}
  assert.equal(conversions().length,shouldSend?1:0);assert.match(get('#receiptNotice').textContent,/24 giờ/);assert.match(get('#receiptNotice').textContent,/để ý điện thoại/);assert.equal(requests[1].body.checkout_reference,'');
  if(shouldSend){const {event_callback,...payload}=conversions()[0][2];assert.equal(typeof event_callback,'function');assert.deepEqual(payload,{send_to:'AW-11539899883/QPZ5CPme86MaEOvL0_4q',value:209000,currency:'VND',transaction_id:eventId});event_callback();assert.equal(diagnostics.at(-1).status,'tag_callback');assert.ok(diagnostics.some(d=>d.status==='queued'));}
  else {assert.equal(diagnostics.at(-1).status,'not_granted');assert.equal(scripts.length,scenario==='revoke'?1:0);if(scenario==='revoke')assert.equal(requests[2].body.attribution.gclid,undefined);}
  assert.equal(get('#receiptName').textContent,'Mock customer');
  assert.equal(get('#receiptPhone').textContent,'0900000000');
  assert.equal(get('#receiptAddress').textContent,'Mock edited address');
  assert.equal(get('#receiptPack').textContent,'1 chai');assert.equal(get('#receiptTotal').textContent,'209.000đ');
  assert.equal(get('#receiptText').textContent,'');
  await get('#closeReceipt').fire('click');
  assert.equal(get('#receipt').open,false);
  for(const field of ['receiptName','receiptPhone','receiptAddress','receiptPack','receiptTotal'])assert.equal(get('#'+field).textContent,'');
  assert.doesNotMatch(JSON.stringify(diagnostics),/Mock customer|Mock edited address|0900000000|mock-only/);
  assert.doesNotMatch(JSON.stringify(window.dataLayer||[]),/Mock customer|Mock edited address|0900000000/);
});
