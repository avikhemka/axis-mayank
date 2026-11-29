"""End-to-end smoke test against a running API on an empty database.

    API=http://localhost:8000 ADMIN_USERNAME=admin ADMIN_PASSWORD=... [SETUP_CODE=...] python tests/smoke.py

On an empty database it creates the Admin through first-run setup; otherwise it
signs in as that Admin. Uses only the standard library. Creates data; run it
against a throwaway database.
"""
import http.cookiejar
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = os.environ.get("API", "http://localhost:8000").rstrip("/") + "/api"


class Client:
    def __init__(self):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def call(self, method, path, body=None, expect=200):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(API + path, data=data, method=method,
                                     headers={"content-type": "application/json"})
        try:
            with self.op.open(req) as r:
                status, payload = r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            status, payload = e.code, json.loads(e.read() or b"null")
        if status != expect:
            sys.exit(f"FAIL {method} {path}: expected {expect}, got {status}: {payload}")
        return payload

    get = lambda self, p, **k: self.call("GET", p, **k)
    post = lambda self, p, b=None, **k: self.call("POST", p, b if b is not None else {}, **k)


def main():
    tag = str(int(time.time()))[-5:]
    admin = Client()
    creds = {"username": os.environ.get("ADMIN_USERNAME", "admin"), "password": os.environ["ADMIN_PASSWORD"]}
    if admin.get("/auth/setup")["needsSetup"]:
        Client().post("/auth/register", {"username": "early", "password": "password123"}, expect=409)
        me = admin.post("/auth/setup", {**creds, "setupCode": os.environ.get("SETUP_CODE", "")})
        assert me["isAdmin"], me
    else:
        admin.post("/auth/login", creds)
    assert not admin.get("/auth/setup")["needsSetup"]
    Client().post("/auth/setup", {"username": f"x{tag}", "password": "password123",
                                  "setupCode": os.environ.get("SETUP_CODE", "")}, expect=409)

    # Admin-created account: one-time password, must change it before anything else.
    made = admin.post("/team", {"username": f"head{tag}", "role": "head"})
    head = Client()
    head.post("/auth/login", {"username": made["username"], "password": made["tempPassword"]})
    assert head.get("/auth/me")["mustChangePassword"]
    head.get("/snapshot", expect=403)
    head.post("/auth/password", {"current": made["tempPassword"], "new": "headpass123"})
    assert head.get("/snapshot")["branches"] is not None
    reset = admin.post(f"/team/{made['id']}/reset-password")
    head.get("/auth/me", expect=401)  # reset signs them out
    head.post("/auth/login", {"username": made["username"], "password": reset["tempPassword"]})

    # Sign-in throttling per username.
    for _ in range(10):
        Client().post("/auth/login", {"username": f"nobody{tag}", "password": "wrong"}, expect=401)
    Client().post("/auth/login", {"username": f"nobody{tag}", "password": "wrong"}, expect=429)

    # A new accountant registers and is gated until approved.
    acct = Client()
    me = acct.post("/auth/register", {"username": f"acct{tag}", "password": "password123", "designation": "acct"})
    assert me["status"] == "pending"
    acct.get("/snapshot", expect=403)
    admin.post(f"/team/{me['id']}/approve", {"role": "acct"})
    assert acct.get("/auth/me")["role"] == "acct"

    # Setup: branch, product (accountant's goes to approval), stock, customer.
    acct.post("/branches", {"name": "X"}, expect=403)
    b = admin.post("/branches", {"name": f"Pokhara {tag}", "city": "Pokhara"})
    req = acct.post("/products", {"name": "Bolt", "price": 10})
    assert req["requested"]
    admin.post(f"/changes/{req['change']['id']}/approve")
    snap = admin.get("/snapshot")
    p = next(x for x in snap["products"] if x["id"] == req["change"]["productId"])
    admin.call("PUT", "/stock", {"branchId": b["id"], "productId": p["id"], "qty": 50, "reason": "Opening"})
    c = acct.post("/customers", {"name": "Ram Traders", "phone": "9800000000", "creditLimit": 300, "termsDays": 0})
    assert c["id"].startswith("AX-")
    acct.call("PATCH", f"/customers/{c['id']}", {**c, "creditLimit": 999999}, expect=403)
    acct.call("PATCH", f"/customers/{c['id']}", {**c, "notes": "Pays on Fridays"})

    # Order -> credit check -> forced approval -> stock deducted.
    o = acct.post("/orders", {"customerId": c["id"], "branchId": b["id"], "lines": [{"productId": p["id"], "qty": 40, "price": 10}], "dueDays": 0})
    acct.post(f"/orders/{o['id']}/approve", expect=403)
    big = acct.post("/orders", {"customerId": c["id"], "branchId": b["id"], "lines": [{"productId": p["id"], "qty": 20, "price": 10}]})
    r = admin.post(f"/orders/{o['id']}/approve", {"force": False}, expect=409)
    assert r["issues"], r
    admin.post(f"/orders/{o['id']}/approve", {"force": True})
    admin.post(f"/orders/{o['id']}/approve", {"force": True}, expect=409)
    admin.post(f"/orders/{big['id']}/approve", {"force": True}, expect=409)  # only 10 left
    stock = {s["id"]: s["qty"] for s in admin.get("/snapshot")["stock"]}
    assert stock[f"{b['id']}__{p['id']}"] == 10, stock
    admin_id = admin.get("/auth/me")["id"]
    sale = next(l for l in admin.get("/snapshot")["stockLog"] if l["kind"] == "order" and l["ref"] == o["no"])
    assert sale["by"] == admin_id and sale["delta"] == -40, sale

    # Payment, over-payment refused; return restocks and reduces the invoice.
    acct.post("/payments", {"orderId": o["id"], "amount": 500, "method": "Cash"}, expect=400)
    acct.post("/payments", {"orderId": o["id"], "amount": 100, "method": "Cash"})
    rt = acct.post("/returns", {"orderId": o["id"], "lines": [{"idx": 0, "qty": 5}], "reason": "Damaged"})
    acct.post("/returns", {"orderId": o["id"], "lines": [{"idx": 0, "qty": 36}], "reason": "Too many"}, expect=400)
    admin.post(f"/returns/{rt['id']}/approve")
    stock = {s["id"]: s["qty"] for s in admin.get("/snapshot")["stock"]}
    assert stock[f"{b['id']}__{p['id']}"] == 15, stock
    acct.post("/payments", {"orderId": o["id"], "amount": 251, "method": "Cash"}, expect=400)  # 400-100-50=250
    acct.post("/payments", {"orderId": o["id"], "amount": 250, "method": "Cash"})

    # Expenses: only the Admin decides.
    e = acct.post("/expenses", {"type": "customer", "customerId": c["id"], "category": "Hospitality", "amount": 1200, "description": "Lunch"})
    acct.post(f"/expenses/{e['id']}/approve", expect=403)
    admin.post(f"/expenses/{e['id']}/approve")

    # Reversals: nothing is deleted, every undo records who/when/why.
    def outstanding():
        snap = admin.get("/snapshot")
        order = next(x for x in snap["orders"] if x["id"] == o["id"])
        paid = sum(p_["amount"] for p_ in snap["payments"] if p_["orderId"] == o["id"] and not p_.get("voided"))
        cred = sum(r_["total"] for r_ in snap["returns"] if r_["orderId"] == o["id"] and r_["status"] == "approved")
        return round(order["total"] - paid - cred, 2), {s_["id"]: s_["qty"] for s_ in snap["stock"]}[f"{b['id']}__{p['id']}"], snap
    pays = [x for x in admin.get("/snapshot")["payments"] if x["orderId"] == o["id"]]
    acct.post(f"/payments/{pays[-1]['id']}/void", {"reason": "Typo"}, expect=403)  # approvers only
    admin.post(f"/payments/{pays[-1]['id']}/void", {"reason": "Cheque bounced"})
    admin.post(f"/payments/{pays[-1]['id']}/void", {"reason": "again"}, expect=409)
    assert outstanding()[0] == 250, outstanding()[0]
    acct.post("/payments", {"orderId": o["id"], "amount": 250, "method": "Cash"})  # can pay again after a void
    admin.post(f"/payments/{admin.get('/snapshot')['payments'][-1]['id']}/void", {"reason": "Duplicate"})
    admin.post(f"/returns/{rt['id']}/cancel", {"reason": "Goods were fine"})  # takes the 5 restocked units back
    out_, qty_, _ = outstanding()
    assert out_ == 300 and qty_ == 10, (out_, qty_)
    admin.post(f"/orders/{o['id']}/cancel", {"reason": "Wrong customer", "restock": True}, expect=409)  # payment still active
    admin.post(f"/payments/{pays[0]['id']}/void", {"reason": "Moving to the right customer"})
    r = admin.post(f"/orders/{o['id']}/cancel", {"reason": "Wrong customer", "restock": True})
    out_, qty_, snap = outstanding()
    assert r["restocked"] == 40 and qty_ == 50, (r, qty_)
    order = next(x for x in snap["orders"] if x["id"] == o["id"])
    assert order["status"] == "cancelled" and order["cancellation"]["reason"] == "Wrong customer"
    assert any(l["kind"] == "reversal" and l["ref"] == o["no"] and l["delta"] == 40 for l in snap["stockLog"])
    acct.post("/payments", {"orderId": o["id"], "amount": 10, "method": "Cash"}, expect=404)
    acct.post("/returns", {"orderId": o["id"], "lines": [{"idx": 0, "qty": 1}], "reason": "x"}, expect=404)
    admin.post(f"/orders/{o['id']}/cancel", {"reason": "again"}, expect=409)
    acct.post(f"/expenses/{e['id']}/cancel", {"reason": "x"}, expect=403)  # Admin only
    admin.post(f"/expenses/{e['id']}/cancel", {"reason": "Charged to the wrong customer"})
    assert next(x for x in admin.get("/snapshot")["expenses"] if x["id"] == e["id"])["status"] == "cancelled"
    admin.post(f"/expenses/{e['id']}/cancel", {"reason": "again"}, expect=409)
    admin.post(f"/expenses/{e['id']}/cancel", {"reason": ""}, expect=422)

    # Chat and DMs.
    acct.post("/chat", {"text": "hello team"})
    acct.post(f"/dm/{me['id']}", {"text": "hi admin"})
    assert admin.get(f"/dm/{me['id']}")[-1]["text"] == "hi admin"
    acct.get(f"/dm/{snap['staff'][0]['id']}", expect=403) if snap["staff"][0]["id"] != me["id"] else None

    # Assistant settings: the key is stored but never sent back.
    admin.call("PUT", "/settings/assistant", {"provider": "openrouter", "model": "some/model", "apiKey": "sk-test-1234567890", "enabled": True})
    cfg = admin.get("/settings/assistant")
    assert cfg["hasKey"] and cfg["keyHint"] == "…7890" and "apiKey" not in cfg and "apiKeyEnc" not in cfg, cfg
    acct.get("/settings/assistant", expect=403)
    admin.call("PUT", "/settings/assistant", {"provider": "openai", "model": "m", "enabled": True}, expect=400)  # new provider needs a key
    admin.call("PUT", "/settings/assistant", {"provider": "openrouter", "model": "some/model", "enabled": False})
    assert admin.get("/settings/assistant")["hasKey"]  # blank key keeps the saved one

    # Revoking access ends the session.
    admin.post(f"/team/{me['id']}/revoke")
    acct.get("/auth/me", expect=401)
    print("OK: all smoke checks passed")


if __name__ == "__main__":
    main()
