const populated=(value)=>typeof value==='string'&&value.trim().length>0;
const positiveShop=(value)=>typeof value==='string'&&/^[1-9][0-9]{0,11}$/.test(value);
export function orderConfig(env,hostname){
  if(!env||hostname!==env.ORDER_HOSTNAME||!env.DB||
    !['pos-test','pos-live'].includes(env.ORDER_MODE)||
    !['PANCAKE_API_KEY','PANCAKE_WAREHOUSE_ID','TELEGRAM_BOT_TOKEN','TELEGRAM_CHAT_ID'].every(key=>populated(env[key]))||
    (env.ORDER_MODE==='pos-live'&&!['TURNSTILE_SITEKEY','TURNSTILE_SECRET'].every(key=>populated(env[key])))||
    !positiveShop(env.PANCAKE_SHOP_ID)||
    !populated(env.ORDER_CONFIRM_SECRET)||env.ORDER_CONFIRM_SECRET.length<32||
    (env.PANCAKE_ORDER_SOURCE_ID&&!/^-?[0-9]{1,10}$/.test(env.PANCAKE_ORDER_SOURCE_ID))||
    (env.ORDER_MODE==='pos-test'&&(!populated(env.PESTSHIELD_TEST_SECRET)||env.PESTSHIELD_TEST_SECRET.length<16)))return {mode:'disabled',sitekey:'',gtmEnabled:false};
  if(env.ORDER_MODE==='pos-test')return {mode:'test',sitekey:'',gtmEnabled:false};
  const base={mode:'live',sitekey:env.TURNSTILE_SITEKEY,gtmEnabled:false};
  if(env.GTM_ENABLED!=='true')return base;
  const pairs={'AW-11539899883':'QPZ5CPme86MaEOvL0_4q'};
  if(env.TRACKING_MODE==='direct'&&Object.hasOwn(pairs,env.ADS_CONVERSION_ID)&&pairs[env.ADS_CONVERSION_ID]===env.ADS_CONVERSION_LABEL){
    return {...base,gtmEnabled:true,trackingMode:'direct',adsId:env.ADS_CONVERSION_ID,adsLabel:env.ADS_CONVERSION_LABEL,ga4Id:'G-CNLZVR41XD'};
  }
  return base;
}
export async function testAuthorized(secret,provided){
  if(typeof provided!=='string'||provided.length>256||typeof secret!=='string')return false;
  const enc=new TextEncoder();
  const [a,b]=await Promise.all([secret,provided].map(x=>crypto.subtle.digest('SHA-256',enc.encode(x))));
  let n=0;for(let i=0;i<32;i++)n|=new Uint8Array(a)[i]^new Uint8Array(b)[i];
  return n===0;
}
