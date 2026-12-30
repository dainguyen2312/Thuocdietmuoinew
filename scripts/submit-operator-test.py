#!/usr/bin/env python3
"""One explicitly marked no-ship operator test. Does not contain or print credentials."""
import getpass, json, uuid, urllib.request, urllib.error
from urllib.parse import urlparse
host=input("Exact A/B hostname (no scheme/path): ").strip()
if not host or urlparse("https://"+host).netloc!=host or any(c in host for c in "/?#@"):
    raise SystemExit("Invalid hostname")
if input("Type TEST to create one non-shipping POS test order: ").strip()!="TEST":
    raise SystemExit("Cancelled")
secret=getpass.getpass("PESTSHIELD_TEST_SECRET: ")
order_id=input("Existing submission UUID for reconcile/replay, or Enter for new: ").strip() or str(uuid.uuid4())
uuid.UUID(order_id)
print("Submission ID:", order_id)
base="https://"+host
body={"submissionId":order_id,"name":"TEST A/B - KHÔNG GIAO/KHÔNG GỌI","phone":"0000000000","address":"TEST A/B - KHÔNG GIAO/KHÔNG GỌI - kiểm tra kỹ thuật","pack":2,"attribution":{"utm_source":"internal_qa","utm_campaign":"pestshield_ab_test"}}
req=urllib.request.Request(base+"/api/order",data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Origin":base,"X-PestShield-Test":secret},method="POST")
try:
    with urllib.request.urlopen(req,timeout=45) as res:
        print("HTTP",res.status,res.read().decode())
except urllib.error.HTTPError as e:
    print("HTTP",e.code,e.read().decode())
except Exception:
    print("Uncertain response; reconcile existing submission ID; do not create a new test.")
