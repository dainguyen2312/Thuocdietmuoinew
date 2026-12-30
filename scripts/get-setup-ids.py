#!/usr/bin/env python3
"""Read-only helper. Enter tokens in a secure local Terminal; only relevant IDs are printed."""
import getpass
import json
import re
import sys
import urllib.parse
import urllib.request
import urllib.error

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

OPENER = urllib.request.build_opener(NoRedirect())
def get_json(url):
    try:
        with OPENER.open(url, timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as err:
        raise RuntimeError(f"API trả HTTP {err.code}. Kiểm tra quyền/key; không in URL hoặc token.") from None
    except Exception:
        raise RuntimeError("Không kết nối được API hoặc phản hồi không hợp lệ.") from None

def pancake():
    key = getpass.getpass("Pancake Shop API Key (ẩn khi nhập): ").strip()
    if not key:
        raise RuntimeError("Chưa nhập key.")
    base = "https://pos.pages.fm/api/v1"
    def get(path, **params):
        data = get_json(base+path+"?"+urllib.parse.urlencode({"api_key":key, **params}))
        if not isinstance(data, dict) or data.get("success") is False:
            raise RuntimeError("Pancake không chấp nhận yêu cầu. Kiểm tra key/quyền.")
        return data
    shops = get("/shops").get("shops", [])
    print("Shop ID / Tên shop:")
    for shop in shops:
        print(shop.get("id"), shop.get("name"))
    shop_id = input("Nhập Shop ID PestShield: ").strip()
    if not re.fullmatch(r"[0-9]+", shop_id):
        raise RuntimeError("Shop ID phải là số.")
    if shops and str(shop_id) not in {str(s.get("id")) for s in shops}:
        raise RuntimeError("Shop ID không có trong danh sách được phép.")
    prefix = "/shops/"+shop_id
    keyword = input("Tên/SKU sản phẩm [PestShield]: ").strip() or "PestShield"
    all_products = []
    for page in range(1, 6):
        response = get(prefix+"/products/variations",search=keyword,page_size=30,page_number=page)
        for v in response.get("data", []):
            product=v.get("product") or {}
            all_products.append({"product":product.get("name"),"product_id":v.get("product_id"),"variation_id":v.get("id"),"sku":v.get("display_id"),"fields":[{"name":f.get("name"),"value":f.get("value")} for f in v.get("fields",[])],"retail_price":v.get("retail_price")})
        if int(response.get("total_pages") or 1)<=page:
            break
    print("Sản phẩm khớp tìm kiếm (tối đa 5 trang):")
    print(json.dumps(all_products,ensure_ascii=False,indent=2))
    for path,title,fields in [
        ("/warehouses","Kho",["id","name","allow_create_order"]),
        ("/order_source","Nguồn đơn",["id","name","alias_name","parent_id"])
    ]:
        try:
            resp=get(prefix+path)
            print(title, json.dumps([{k:item.get(k) for k in fields} for item in resp.get("data",[])],ensure_ascii=False,indent=2))
        except RuntimeError as e:
            print(title, str(e))
    print("Chỉ sao chép ID và mapping đúng gói 3/6/9; không gửi key.")

def telegram():
    token=getpass.getpass("Telegram Bot Token (ẩn khi nhập): ").strip()
    if not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+",token):
        raise RuntimeError("Token không đúng định dạng.")
    data=get_json("https://api.telegram.org/bot"+token+"/getUpdates?timeout=0")
    if not isinstance(data,dict) or data.get("ok") is not True:
        raise RuntimeError("Telegram không chấp nhận yêu cầu.")
    chats={}
    for update in data.get("result",[]):
        for kind in ("message","channel_post","edited_message","edited_channel_post","my_chat_member"):
            msg=update.get(kind)
            if not isinstance(msg,dict):continue
            chat=msg.get("chat") or {}
            if "id" in chat:chats[str(chat["id"])]=chat.get("type")
    if not chats:
        print("Chưa thấy chat mới. Mở bot, bấm Start/gửi /start; với group riêng, thêm bot và gửi /start@usernamebot, rồi chạy lại. Nếu bot đang có webhook, không xóa webhook: dùng bot mới.")
    else:
        for chat_id,chat_type in chats.items():print("Chat ID:",chat_id,"| Loại:",chat_type)
        print("Chọn chat đúng của bạn; token không xuất hiện trong kết quả.")

if __name__=="__main__":
    if len(sys.argv)!=2 or sys.argv[1] not in ("pancake","telegram"):
        print("Dùng: python3 scripts/get-setup-ids.py pancake | telegram")
        sys.exit(1)
    try:
        (pancake if sys.argv[1]=="pancake" else telegram)()
    except (RuntimeError,KeyboardInterrupt,EOFError) as e:
        print(str(e) if isinstance(e,RuntimeError) else "Đã dừng.")
        sys.exit(1)
