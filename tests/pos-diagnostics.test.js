import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyPosMessage,safeResponseShape,classifyTransportError} from '../functions/lib/pos-diagnostics.js';
test('classify POS errors without returning upstream text',()=>{
 for(const [value,expected] of [['Đơn hàng không tìm thấy','not_found'],['Số điện thoại không hợp lệ','phone_validation'],['Địa chỉ không hợp lệ','address_validation'],['warehouse invalid','warehouse_validation'],['Product unavailable','product_validation'],['Custom ID duplicate','duplicate_or_custom_id']]){
  assert.equal(classifyPosMessage({success:false,message:value},200),expected);
 }
 const s=JSON.stringify(safeResponseShape({success:false,message:'Phone invalid 0000000000, https://example.com?api_key=SECRET'},200));
 assert.ok(!s.includes('0000000000'));assert.ok(!s.includes('SECRET'));assert.ok(!s.includes('https://'));
});

test('transport errors classified without returning raw exception text',()=>{
  assert.deepEqual(classifyTransportError(new TypeError('Unsupported redirect mode: error token=SECRET')),{errorName:'TypeError',errorClass:'redirect_init_unsupported'});
  assert.equal(classifyTransportError(new TypeError('Network request blocked by policy SECRET')).errorClass,'policy_or_blocked');
  assert.equal(classifyTransportError(new DOMException('timeout','TimeoutError')).errorClass,'timeout_or_abort');
  assert.equal(classifyTransportError(new TypeError('Failed to fetch')).errorClass,'network_error');
  assert.equal(classifyTransportError(new TypeError('Invalid argument')).errorClass,'invalid_init');
});
