export const PRICES = Object.freeze({1:209000,2:298000,3:397000});
export const ATTRIBUTION_KEYS = Object.freeze(['utm_source','utm_medium','utm_campaign','utm_content','utm_term','gclid','gbraid','wbraid','fbclid']);
const ATTR_STORAGE = 'pestshield-b:attribution:v1';
const PENDING_STORAGE = 'pestshield-b:pending:v1';
const TRACKED_STORAGE = 'pestshield-b:tracked:v1';
const CONSENT_STORAGE = 'pestshield-b:measurement:v1';
const DRAFT_STORAGE='pestshield-b:draft:v1';
const ATTEMPT_STORAGE='pestshield-b:attempt:v1';
let attemptMemory=null;
let draftMemory=null;
const ADS_PAIRS=Object.freeze({'AW-11539899883':'QPZ5CPme86MaEOvL0_4q'});
const GA4_ID='G-CNLZVR41XD';
const safeId = /^[a-zA-Z0-9_-]{1,128}$/;
let pendingMemory = [];
const trackedMemory = new Set();
function getJSON(storage,key,fallback){
  try {const raw=storage?.getItem(key);return raw?JSON.parse(raw):fallback;}catch{return fallback;}
}
function setJSON(storage,key,value){
  try{storage?.setItem(key,JSON.stringify(value));}catch{/* optional persistence */}
}
export function getMeasurementConsent(storage,optOut=false){
  if(optOut)return 'denied';
  const choice=getJSON(storage,CONSENT_STORAGE,null);
  return choice==='granted'||choice==='denied'?choice:'unset';
}
export function setMeasurementConsent(storage,choice,optOut=false){
  const value=!optOut&&choice==='granted'?'granted':'denied';
  setJSON(storage,CONSENT_STORAGE,value);return value;
}
function validAttribution(input){
  const output={};
  for(const key of ATTRIBUTION_KEYS){
    const value=input?.[key];
    if(typeof value==='string'&&value&&value.length<=250)output[key]=value;
  }
  return output;
}
export function captureAttribution(search,storage,{optOut=false}={}){
  const q=new URLSearchParams(search);
  if(optOut){
    try{storage?.removeItem(ATTR_STORAGE);}catch{}
    return {};
  }
  const current=validAttribution(Object.fromEntries(ATTRIBUTION_KEYS.map(key=>[key,q.get(key)])));
  // A new tagged visit supersedes the whole previous attribution, avoiding stale click IDs.
  if(Object.keys(current).length){setJSON(storage,ATTR_STORAGE,current);return current;}
  return validAttribution(getJSON(storage,ATTR_STORAGE,{}));
}
export function readConfig(data){
  const disabled={mode:'disabled',sitekey:'',gtmEnabled:false,trackingMode:null};
  if(data?.mode==='test')return {...disabled,mode:'test'};
  if(data?.mode==='live'&&typeof data.sitekey==='string'&&data.sitekey.length>0&&data.sitekey.length<=160){
    const ready={...disabled,mode:'live',sitekey:data.sitekey};
    // Explicit mode selection and verified destination pair; never accidentally load two Ads accounts.
    if(data.gtmEnabled===true&&data.trackingMode==='direct'&&
       Object.hasOwn(ADS_PAIRS,data.adsId)&&ADS_PAIRS[data.adsId]===data.adsLabel&&data.ga4Id===GA4_ID){
      return {...ready,gtmEnabled:true,trackingMode:'direct',adsId:data.adsId,adsLabel:data.adsLabel,ga4Id:GA4_ID};
    }
    return ready;
  }
  return disabled;
}
export async function orderFingerprint(data,cryptoApi=globalThis.crypto){
  // No raw contact details retained. Bind resume to reviewed customer fields and pack.
  const fields=[data.name,data.phone,data.address,data.pack];
  return Array.from(new Uint8Array(await cryptoApi.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(fields))))).map(b=>b.toString(16).padStart(2,'0')).join('');
}
function validDraft(d){
  return !!d&&typeof d.submissionId==='string'&&safeId.test(d.submissionId)&&
    typeof d.confirmationToken==='string'&&/^[A-Za-z0-9._-]{16,512}$/.test(d.confirmationToken)&&
    typeof d.fingerprint==='string'&&/^[a-f0-9]{64}$/.test(d.fingerprint)&&typeof d.confirming==='boolean';
}
export function getDraft(storage){
  const d=getJSON(storage,DRAFT_STORAGE,draftMemory);
  return validDraft(d)?d:null;
}
export function saveDraft(draft,storage){
  const d={submissionId:draft.submissionId,confirmationToken:draft.confirmationToken,
    fingerprint:draft.fingerprint,confirming:draft.confirming===true};
  if(!validDraft(d))throw new Error('invalid_draft');
  draftMemory=d;setJSON(storage,DRAFT_STORAGE,d);return d;
}
export function getInitialAttempt(storage){
  const d=getJSON(storage,ATTEMPT_STORAGE,attemptMemory);
  return d&&typeof d.submissionId==='string'&&safeId.test(d.submissionId)&&typeof d.fingerprint==='string'&&/^[a-f0-9]{64}$/.test(d.fingerprint)?d:null;
}
export function saveInitialAttempt(attempt,storage){
  const d={submissionId:attempt.submissionId,fingerprint:attempt.fingerprint};
  if(!safeId.test(d.submissionId)||!/^[a-f0-9]{64}$/.test(d.fingerprint))throw new Error('invalid_attempt');
  attemptMemory=d;setJSON(storage,ATTEMPT_STORAGE,d);return d;
}
export function clearInitialAttempt(storage){
  attemptMemory=null;try{storage?.removeItem(ATTEMPT_STORAGE);}catch{}
}
export function clearDraft(storage){
  draftMemory=null;
  try{storage?.removeItem(DRAFT_STORAGE);}catch{}
}
export function acceptDraftResult(result,pack){
  const orderId=asPosId(result?.orderId),transactionId=asId(result?.transactionId);
  const token=result?.confirmationToken;
  if(result?.ok!==true||result?.state!=='awaiting_confirmation'||!orderId||!transactionId||
      result.pack!==pack||!Object.hasOwn(PRICES,pack)||result.total!==PRICES[pack]||
      typeof token!=='string'||!/^[A-Za-z0-9._-]{16,512}$/.test(token)||result.adsEligible!==false)return null;
  return {confirmationToken:token,orderId,transactionId};
}
export async function pendingOrderId(order,storage,cryptoApi=globalThis.crypto){
  // No customer details are stored; only an SHA-256 fingerprint and random submission ID.
  // One session can retry a pending order even after a network error/reload.
  const fingerprint=Array.from(new Uint8Array(await cryptoApi.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(order))))).map(b=>b.toString(16).padStart(2,'0')).join('');
  const cutoff=Date.now()-24*60*60*1000;
  const stored=getJSON(storage,PENDING_STORAGE,[]);
  const pending=[...(Array.isArray(stored)?stored:[]),...pendingMemory].filter(x=>x&&typeof x.fingerprint==='string'&&safeId.test(x.id)&&x.created>=cutoff);
  let record=pending.find(x=>x.fingerprint===fingerprint);
  if(!record){
    const id=typeof cryptoApi.randomUUID==='function'?cryptoApi.randomUUID():(()=>{
      const bytes=cryptoApi.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
      const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
      return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
    })();
    record={fingerprint,id,created:Date.now()};
  }
  const next=[record,...pending.filter(x=>x.fingerprint!==fingerprint)].slice(0,12);
  pendingMemory=next;
  setJSON(storage,PENDING_STORAGE,next);
  return record.id;
}
export function forgetOrder(id,storage){
  const stored=getJSON(storage,PENDING_STORAGE,[]);
  const remaining=(Array.isArray(stored)?stored:pendingMemory).filter(x=>x?.id!==id);
  pendingMemory=pendingMemory.filter(x=>x?.id!==id);
  setJSON(storage,PENDING_STORAGE,remaining);
}
function asId(value){
  if(typeof value!=='string'&&typeof value!=='number')return null;
  const id=String(value);
  return safeId.test(id)?id:null;
}
function asPosId(value){
  if(typeof value!=='string'&&typeof value!=='number')return null;
  const id=String(value);
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id)&&!/^(?:0+|na|n_a|n-a|none|null|undefined|unknown|invalid|false|true|error|success)$/i.test(id)?id:null;
}
export function acceptResult(result,pack){
  const orderId=asPosId(result?.orderId),transactionId=asId(result?.transactionId);
  if(result?.ok!==true||result?.state!=='pos_accepted'||!orderId||!transactionId||
      result.pack!==pack||!Object.hasOwn(PRICES,pack)||result.total!==PRICES[pack])return null;
  return {orderId,transactionId,pack,total:PRICES[pack],adsEligible:result.adsEligible===true};
}
export function emitOrderSuccess(result,{enabled,dataLayer,storage,config,gtag,onDispatch,cookieless=false}){
  if(!enabled||!result?.adsEligible||!asId(result.transactionId)||!Object.hasOwn(PRICES,result.pack)||result.total!==PRICES[result.pack])return false;
  const tracking=readConfig(config);
  if(!tracking.gtmEnabled||(cookieless&&tracking.trackingMode!=='direct'))return false;
  if(tracking.trackingMode==='gtm'&&!Array.isArray(dataLayer))return false;
  if(tracking.trackingMode==='direct'&&typeof gtag!=='function')return false;
  const id=String(result.transactionId);
  const stored=getJSON(storage,TRACKED_STORAGE,[]);
  const tracked=Array.isArray(stored)?stored:[];
  if(tracked.includes(id)||trackedMemory.has(id))return false;
  // Send no customer data. Repeated transaction ID deduplicates the selected Ads action.
  const fields={order_status:'success',transaction_id:id,value:result.total,currency:'VND',pack:result.pack};
  if(tracking.trackingMode==='direct'){
    // Exactly one Ads destination, no legacy container/Meta or unscoped purchase event.
    gtag('event','conversion',{send_to:tracking.adsId+'/'+tracking.adsLabel,value:fields.value,currency:'VND',transaction_id:id,...(typeof onDispatch==='function'?{event_callback:onDispatch}:{})});
    // Diagnostic GA4 event. Do not import this as a second Primary Ads action.
    if(!cookieless)try{gtag('event','order_success',{send_to:tracking.ga4Id,...fields});}catch{}
  }
  trackedMemory.add(id);
  setJSON(storage,TRACKED_STORAGE,[id,...tracked].slice(0,200));
  return true;
}
