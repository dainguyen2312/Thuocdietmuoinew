// Approximate, anonymous page-level counts, not user-level or Ads attribution.
// No cookie/storage/session ID and no page URLs, referrers or form values.
const EVENTS=new Set(['page_open','scroll_25','scroll_50','scroll_75','scroll_90','cta_click','order_view','form_start','review_open','confirm_click','receipt_shown']);
export function createFunnelTracker({allowed,send,delay=1200,setTimer=setTimeout,clearTimer=clearTimeout}){
  const seen=new Set(),pending=new Set();let timer=null;
  function clear(){if(timer!==null)clearTimer(timer);timer=null;pending.clear();}
  function flush(){
    if(timer!==null)clearTimer(timer);timer=null;
    if(!allowed()){pending.clear();return;}
    const events=[...pending];pending.clear();
    if(events.length)try{void Promise.resolve(send(events)).catch(()=>{});}catch{}
  }
  function mark(event,immediate=false){
    if(!EVENTS.has(event)||seen.has(event)||!allowed())return false;
    seen.add(event);pending.add(event);
    if(immediate)flush();
    else if(timer===null)timer=setTimer(flush,delay);
    return true;
  }
  return {mark,flush,clear};
}
