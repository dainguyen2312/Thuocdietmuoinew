export const PRICES = Object.freeze({1:209000,2:298000,3:397000});
const ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export function parseOrder(raw){
  if(!raw || typeof raw!=='object' || Array.isArray(raw)) return null;
  // Supplemental honeypot: ordinary browsers leave the hidden field empty.
  // Omission is accepted for a cached older client; Turnstile remains mandatory
  // for every new live draft, and this value is never persisted or forwarded.
  if(Object.hasOwn(raw,'checkout_reference')&&raw.checkout_reference!=='')return null;
  const id=typeof raw.submissionId==='string'?raw.submissionId.toLowerCase():'';
  const name=typeof raw.name==='string'?raw.name.trim():'';
  const phone=typeof raw.phone==='string'?raw.phone.replace(/[\s.-]/g,''):'';
  // Delivery address may be collected by staff on the confirmation call.
  if(raw.address!=null&&typeof raw.address!=='string')return null;
  const address=typeof raw.address==='string'?raw.address.trim():'';
  const pack=Number(raw.pack);
  if(!ID_PATTERN.test(id)||name.length<2||name.length>80||!/^0[0-9]{9}$/.test(phone)||address.length>250||!Object.hasOwn(PRICES,pack)) return null;
  const attribution={};
  for(const key of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','gclid','gbraid','wbraid','fbclid']){
    const value=raw.attribution?.[key];
    if(typeof value==='string'&&value.length<=250) attribution[key]=value;
  }
  const advertised=raw.attribution?.advertised_pack;
  if(typeof advertised==='string'&&['1','2','3'].includes(advertised))attribution.advertised_pack=advertised;
  return {id,name,phone,address,pack,total:PRICES[pack],attribution};
}
export async function hashOrder(o){
  const value=JSON.stringify([o.name,o.phone,o.address,o.pack,o.total,o.attribution]);
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
// A user-marked live smoke-test remains a real POS record, but never feeds bidding.
export function isMarkedTest(o){
  return typeof o?.name==='string'&&/^TEST(?: A\/B)? - KHÔNG GIAO(?:$|[ /:-])/i.test(o.name.normalize('NFC'));
}
export function formatNotice(o,accepted,mode='live'){
  if(!accepted?.id)throw new Error('pos_not_accepted');
  const name=o.name.replace(/[\r\n\t]+/g,' ');
  return (mode==='test'||isMarkedTest(o)?'[TEST - KHÔNG GIAO HÀNG] ':'')+'Đơn PestShield mới\nTên: '+name+'\nSĐT: '+o.phone;
}
export async function notifyTelegram(env,order,accepted,mode,fetcher=fetch){
  const res=await fetcher('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendMessage',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:formatNotice(order,accepted,mode),disable_web_page_preview:true}),
    signal:AbortSignal.timeout(8000),redirect:'manual'
  });
  const result=await res.json().catch(()=>null);
  if(!res.ok||result?.ok!==true)throw new Error('telegram_failed');
}
export async function verifyTurnstile(env,token,ip,fetcher=fetch){
  if(typeof token!=='string'||!token||token.length>2048)return false;
  const body=new URLSearchParams({secret:env.TURNSTILE_SECRET,response:token});
  if(ip)body.set('remoteip',ip);
  const res=await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body,signal:AbortSignal.timeout(8000),redirect:'manual'});
  const json=await res.json().catch(()=>null);
  // The configured hostname protects against tokens issued for an unintended hostname.
  return res.ok&&json?.success===true&&json.hostname===env.ORDER_HOSTNAME&&json.action==='pestshield_order';
}
