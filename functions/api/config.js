import {orderConfig} from '../lib/order-config.js';
export function onRequest({request,env}){
  const result=request.method==='GET'?orderConfig(env,new URL(request.url).hostname):{mode:'disabled',sitekey:'',gtmEnabled:false};
  return new Response(JSON.stringify(result),{status:request.method==='GET'?200:405,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}
