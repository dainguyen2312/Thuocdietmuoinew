// Do not emit upstream text or arbitrary object keys: POS may echo credentials, URLs, addresses or phones.
// Classify bounded strings into fixed labels instead, even in marked test mode.
const KNOWN=['success','ok','error','errors','message','code','data','order','id','display_id','order_id','custom_id','shop_id','status','status_name','cod','total_price','money_to_collect','cash','warehouse_id','shipping_fee','is_removed','items','variations','products','warehouses','total_entries','page_number','page_size','total_pages','result','variation_id','product_id','quantity','variation_info','is_bot','type'];
export const knownKeys=o=>o&&typeof o==='object'&&!Array.isArray(o)?KNOWN.filter(k=>Object.hasOwn(o,k)):[];
export const asNum=x=>typeof x==='number'&&Number.isFinite(x)?x:typeof x==='string'&&/^-?\d{1,20}$/.test(x)?Number(x):null;
export function classifyPosMessage(body,http){
  const strings=[];
  function visit(node,depth=0){
    if(depth>4||strings.length>20)return;
    if(typeof node==='string'){strings.push(node.slice(0,500));return;}
    if(Array.isArray(node)){for(const item of node.slice(0,15))visit(item,depth+1);return;}
    if(node&&typeof node==='object')for(const [k,v] of Object.entries(node).slice(0,30)){
      if(['message','error','errors','detail','reason','phone','phone_number','bill_phone_number','address','shipping_address','warehouse_id','items','status','custom_id'].includes(k)){strings.push(k);visit(v,depth+1);}
    }
  }
  if(body&&typeof body==='object')for(const k of ['message','error','errors','detail','reason'])if(body[k])visit(body[k]);
  if(typeof body==='string')visit(body);
  const s=strings.join(' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d');
  if(http===401||http===403||/unauthori|forbidden|permission|api.?key|access denied|khong co quyen|khong du quyen|xac thuc|khong hop le.*token|token.*khong hop le/.test(s))return 'auth_or_permission';
  if(http===429||/rate limit|too many request/.test(s))return 'rate_limited';
  if(/not found|no order|does not exist|khong tim thay|khong ton tai|khong co don|don hang.*khong co/.test(s)||http===404)return 'not_found';
  if(/phone|so dien thoai|sdt|dien thoai/.test(s))return 'phone_validation';
  if(/address|dia chi|province|district|commune|tinh thanh|quan huyen|xa phuong|ward/.test(s))return 'address_validation';
  if(/warehouse|kho hang|kho chua/.test(s))return 'warehouse_validation';
  if(/variation|product|san pham|sku|hang hoa|ton kho|stock/.test(s))return 'product_validation';
  if(/custom.?id|duplicate|duplicated|da ton tai|trung lap/.test(s))return 'duplicate_or_custom_id';
  if(/status|trang thai/.test(s))return 'status_validation';
  if(/invalid|validation|required|missing|khong hop le|thieu|bat buoc|loi du lieu/.test(s)||http===400||http===422)return 'validation_unspecified';
  if(http==null)return 'transport_unknown';
  if(http>=300&&http<400)return 'redirect';
  if(http>=500)return 'server_error';
  if(body?.success===false||body?.ok===false)return 'api_rejected_unspecified';
  return 'no_classified_error';
}
export function safeResponseShape(body,http){
  return {http,topKeys:knownKeys(body),dataKeys:knownKeys(body?.data),apiSuccess:typeof body?.success==='boolean'?body.success:null,numericErrorCode:asNum(body?.error?.code??body?.code),messageClass:classifyPosMessage(body,http)};
}

// Fixed transport taxonomy; never return arbitrary error names/messages or URLs.
export function classifyTransportError(error){
  const rawName=typeof error?.name==='string'?error.name:'';
  const errorName=['TypeError','TimeoutError','AbortError','NetworkError','SecurityError','Error','RangeError'].includes(rawName)?rawName:'OtherError';
  const s=String(error?.message??'').slice(0,1000).toLowerCase();
  let errorClass='transport_unknown';
  if(rawName==='TimeoutError'||rawName==='AbortError'||/time.?out|aborted|deadline/.test(s))errorClass='timeout_or_abort';
  else if(/redirect/.test(s))errorClass=/unsupported|not supported|invalid|compatib|not enabled|illegal|unrecognized|one of|must be|not a valid|cannot be|not implement/.test(s)?'redirect_init_unsupported':'redirect_error';
  else if(rawName==='SecurityError'||/blocked|forbidden|policy|disallowed|denied|not permitted|outbound.*prohibit|prohibit/.test(s))errorClass='policy_or_blocked';
  else if(/invalid|unsupported|not supported|init|argument|request mode|header value/.test(s))errorClass='invalid_init';
  else if(rawName==='NetworkError'||/network|fetch failed|failed to fetch|connection|dns|ssl|tls|socket|econn|connect/.test(s))errorClass='network_error';
  return {errorName,errorClass};
}
