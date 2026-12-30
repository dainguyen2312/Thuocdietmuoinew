import {ATTRIBUTION_KEYS,captureAttribution,getMeasurementConsent} from './order-client.js?v=20261230-pest1';
const q=new URLSearchParams(location.search);
let session=null,local=null;try{session=window.sessionStorage;local=window.localStorage;}catch{}
const optOut=navigator.globalPrivacyControl===true||navigator.doNotTrack==='1';
const campaign=captureAttribution(location.search,session,{optOut:optOut||getMeasurementConsent(local,optOut)!=='granted'});
const goi=['1','2','3'].includes(q.get('goi'))?q.get('goi'):null;
document.querySelectorAll('a[href]').forEach(a=>{
 const url=new URL(a.getAttribute('href'),location.href);
 if(url.origin!==location.origin || !url.pathname.endsWith('.html'))return;
 if(goi)url.searchParams.set('goi',goi);
 for(const k of ATTRIBUTION_KEYS)if(campaign[k])url.searchParams.set(k,campaign[k]);
 a.href=url.href;
});
