"""End-to-end smoke test against a running API on an empty database.

    API=http://localhost:8000 ADMIN_USERNAME=admin ADMIN_PASSWORD=... [SETUP_CODE=...] python tests/smoke.py

On an empty database it creates the Admin through first-run setup; otherwise it
signs in as that Admin. Uses only the standard library. Creates data; run it
against a throwaway database.
"""
import gzip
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

    def raw(self, path, headers=None, expect=200):
        """GET without JSON decoding: returns (status, headers, body bytes as sent)."""
        req = urllib.request.Request(API + path, headers=headers or {})
        try:
            with self.op.open(req) as r:
                status, hdrs, body = r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            status, hdrs, body = e.code, e.headers, e.read()
        if status != expect:
            sys.exit(f"FAIL GET {path}: expected {expect}, got {status}: {body[:200]!r}")
        return status, hdrs, body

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
    head.get("/lookups", expect=403)
    head.get("/summary", expect=403)
    head.post("/auth/password", {"current": made["tempPassword"], "new": "headpass123"})
    assert head.get("/lookups")["branches"] is not None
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
    acct.get("/lookups", expect=403)
    acct.get("/version", expect=403)
    admin.post(f"/team/{me['id']}/approve", {"role": "acct"})
    assert acct.get("/auth/me")["role"] == "acct"

    # Setup: branch, product (accountant's goes to approval), stock, customer.
    acct.post("/branches", {"name": "X"}, expect=403)
    b = admin.post("/branches", {"name": f"Pokhara {tag}", "city": "Pokhara"})
    req = acct.post("/products", {"name": "Bolt", "price": 10})
    assert req["requested"]
    admin.post(f"/changes/{req['change']['id']}/approve")
    assert not any(c["id"] == req["change"]["id"] for c in admin.get("/inventory")["pendingChanges"])
    p = next(x for x in admin.get("/lookups")["products"] if x["id"] == req["change"]["productId"])
    admin.call("PUT", "/stock", {"branchId": b["id"], "productId": p["id"], "qty": 50, "reason": "Opening"})

    def qty():
        return admin.get(f"/stock?branchId={b['id']}").get(p["id"], 0)

    # Change version: bumped by every successful write, not by chat, sign-in or failed writes.
    v0 = admin.get("/version")["v"]
    c0 = acct.post("/customers", {"name": "Version Check", "phone": f"97000{tag}"})
    v1 = admin.get("/version")["v"]
    assert v1 > v0, (v0, v1)
    acct.post("/chat", {"text": "no bump"})
    acct.post(f"/dm/{me['id']}", {"text": "no bump either"})
    Client().post("/auth/login", {"username": f"nobody{tag}x", "password": "wrong"}, expect=401)
    acct.post("/branches", {"name": "X"}, expect=403)
    acct.call("PATCH", "/customers/AX-0", c0, expect=404)
    assert admin.get("/version")["v"] == v1, "chat, sign-in and failed writes must not bump the version"
    c = acct.post("/customers", {"name": "Ram Traders", "phone": "9800000000", "creditLimit": 300, "termsDays": 0})
    assert c["id"].startswith("AX-")
    acct.call("PATCH", f"/customers/{c['id']}", {**c, "creditLimit": 999999}, expect=403)
    acct.call("PATCH", f"/customers/{c['id']}", {**c, "notes": "Pays on Fridays"})

    # Order -> credit check -> forced approval -> stock deducted.
    o = acct.post("/orders", {"customerId": c["id"], "branchId": b["id"], "lines": [{"productId": p["id"], "qty": 40, "price": 10}], "dueDays": 0})
    acct.post(f"/orders/{o['id']}/approve", expect=403)
    big = acct.post("/orders", {"customerId": c["id"], "branchId": b["id"], "lines": [{"productId": p["id"], "qty": 20, "price": 10}]})
    # Pending orders: credit check flagged in lists, approvals and the order form's check.
    assert admin.get(f"/customers/{c['id']}/credit-check?total=400")["issues"]
    assert not admin.get(f"/customers/{c['id']}/credit-check?total=100")["issues"]
    appr = admin.get("/approvals")
    ao = next(x for x in appr["orders"] if x["id"] == o["id"])
    assert ao["creditCheck"] and ao["creditIssues"] and ao["lineCount"] == 1 and ao["customerName"] == "Ram Traders", ao
    assert appr["counts"]["orders"] >= 2, appr["counts"]
    assert next(x for x in acct.get("/orders?status=pending&size=200")["items"] if x["id"] == o["id"])["creditCheck"]
    r = admin.post(f"/orders/{o['id']}/approve", {"force": False}, expect=409)
    assert r["issues"], r
    admin.post(f"/orders/{o['id']}/approve", {"force": True})
    admin.post(f"/orders/{o['id']}/approve", {"force": True}, expect=409)
    admin.post(f"/orders/{big['id']}/approve", {"force": True}, expect=409)  # only 10 left
    assert qty() == 10, qty()
    assert next(x for x in admin.get("/inventory")["stock"] if x["branchId"] == b["id"] and x["productId"] == p["id"])["qty"] == 10
    admin_id = admin.get("/auth/me")["id"]
    sale = next(l for l in admin.get(f"/stock-log?productId={p['id']}") if l["kind"] == "order" and l["ref"] == o["no"])
    assert sale["by"] == admin_id and sale["delta"] == -40, sale
    det = admin.get(f"/orders/{o['id']}")
    assert det["order"]["status"] == "approved" and det["order"]["outstanding"] == 400 and det["order"]["dueAt"], det["order"]
    assert det["order"]["returnable"] and det["remaining"] == [40] and det["unsoldQty"] == 40, det
    assert det["canCancel"] == {"ok": True}, det["canCancel"]
    assert acct.get(f"/orders/{o['id']}")["canCancel"]["ok"] is False  # accountants can't cancel
    cs = admin.get(f"/customers/{c['id']}")
    assert cs["stats"]["credit"] == 400 and cs["stats"]["openCount"] == 1 and cs["stats"]["invoiceCount"] == 1, cs["stats"]
    assert cs["orders"]["total"] == 2 and cs["orders"]["items"][0]["id"] == big["id"], cs["orders"]  # newest first
    summ = admin.get("/summary")
    assert summ["receivable"]["outstanding"] >= 400 and any(x["orderId"] == o["id"] for x in summ["collectNext"]), summ
    assert any(x["kind"] == "order" and x["id"] == big["id"] for x in summ["queue"]) and summ["awaitingMe"] >= 1, summ
    assert acct.get("/summary")["myPending"] >= 1
    row = next(x for x in admin.get("/customers?q=Ram%20Traders")["items"] if x["id"] == c["id"])
    assert row["credit"] == 400 and row["overLimit"], row

    # Payment, over-payment refused; return restocks and reduces the invoice.
    acct.post("/payments", {"orderId": o["id"], "amount": 500, "method": "Cash"}, expect=400)
    acct.post("/payments", {"orderId": o["id"], "amount": 100, "method": "Cash"})
    rt = acct.post("/returns", {"orderId": o["id"], "lines": [{"idx": 0, "qty": 5}], "reason": "Damaged"})
    acct.post("/returns", {"orderId": o["id"], "lines": [{"idx": 0, "qty": 36}], "reason": "Too many"}, expect=400)
    det = admin.get(f"/orders/{o['id']}")
    assert det["remaining"] == [35] and det["unsoldQty"] == 40, det  # a pending return holds the qty, isn't sold back yet
    assert det["canCancel"]["ok"] is False and "Void its 1 payment first" in det["canCancel"]["reason"], det["canCancel"]
    rd = admin.get(f"/returns/{rt['id']}")
    assert rd["orderNo"] == o["no"] and rd["orderStatus"] == "approved" and rd["lines"][0]["qty"] == 5, rd
    admin.post(f"/returns/{rt['id']}/approve")
    assert qty() == 15, qty()
    det = admin.get(f"/orders/{o['id']}")
    assert det["remaining"] == [35] and det["unsoldQty"] == 35 and det["order"]["credited"] == 50, det
    assert det["order"]["outstanding"] == 250, det["order"]
    acct.post("/payments", {"orderId": o["id"], "amount": 251, "method": "Cash"}, expect=400)  # 400-100-50=250
    acct.post("/payments", {"orderId": o["id"], "amount": 250, "method": "Cash"})

    # Expenses: only the Admin decides.
    e = acct.post("/expenses", {"type": "customer", "customerId": c["id"], "category": "Hospitality", "amount": 1200, "description": "Lunch"})
    acct.post(f"/expenses/{e['id']}/approve", expect=403)
    admin.post(f"/expenses/{e['id']}/approve")

    # Reversals: nothing is deleted, every undo records who/when/why.
    def outstanding():
        det = admin.get(f"/orders/{o['id']}")
        order = det["order"]
        paid = sum(p_["amount"] for p_ in det["payments"] if not p_.get("voided"))
        cred = sum(r_["total"] for r_ in det["returns"] if r_["status"] == "approved")
        assert order["paid"] == round(paid, 2) and order["credited"] == round(cred, 2), (order, paid, cred)
        expect = round(order["total"] - paid - cred, 2) if order["status"] == "approved" else 0
        assert order["outstanding"] == max(expect, 0), (order, expect)
        return round(order["total"] - paid - cred, 2), qty(), det
    pays = admin.get(f"/orders/{o['id']}")["payments"]
    acct.post(f"/payments/{pays[-1]['id']}/void", {"reason": "Typo"}, expect=403)  # approvers only
    admin.post(f"/payments/{pays[-1]['id']}/void", {"reason": "Cheque bounced"})
    admin.post(f"/payments/{pays[-1]['id']}/void", {"reason": "again"}, expect=409)
    assert outstanding()[0] == 250, outstanding()[0]
    acct.post("/payments", {"orderId": o["id"], "amount": 250, "method": "Cash"})  # can pay again after a void
    admin.post(f"/payments/{admin.get(f'/orders/{o['id']}')['payments'][-1]['id']}/void", {"reason": "Duplicate"})
    admin.post(f"/returns/{rt['id']}/cancel", {"reason": "Goods were fine"})  # takes the 5 restocked units back
    out_, qty_, _ = outstanding()
    assert out_ == 300 and qty_ == 10, (out_, qty_)
    admin.post(f"/orders/{o['id']}/cancel", {"reason": "Wrong customer", "restock": True}, expect=409)  # payment still active
    assert admin.get(f"/orders/{o['id']}")["canCancel"]["ok"] is False
    admin.post(f"/payments/{pays[0]['id']}/void", {"reason": "Moving to the right customer"})
    det = admin.get(f"/orders/{o['id']}")
    assert det["canCancel"] == {"ok": True} and det["unsoldQty"] == 40, det
    r = admin.post(f"/orders/{o['id']}/cancel", {"reason": "Wrong customer", "restock": True})
    out_, qty_, det = outstanding()
    assert r["restocked"] == 40 and qty_ == 50, (r, qty_)
    order = det["order"]
    assert order["status"] == "cancelled" and order["cancellation"]["reason"] == "Wrong customer"
    assert order["outstanding"] == 0 and order["dueAt"] is None and not order["returnable"], order
    assert det["canCancel"]["ok"] is False, det["canCancel"]
    assert any(l["kind"] == "reversal" and l["ref"] == o["no"] and l["delta"] == 40 for l in admin.get("/stock-log"))
    acct.post("/payments", {"orderId": o["id"], "amount": 10, "method": "Cash"}, expect=404)
    acct.post("/returns", {"orderId": o["id"], "lines": [{"idx": 0, "qty": 1}], "reason": "x"}, expect=404)
    admin.post(f"/orders/{o['id']}/cancel", {"reason": "again"}, expect=409)
    acct.post(f"/expenses/{e['id']}/cancel", {"reason": "x"}, expect=403)  # Admin only
    admin.post(f"/expenses/{e['id']}/cancel", {"reason": "Charged to the wrong customer"})
    ex_ = admin.get(f"/expenses/{e['id']}")
    assert ex_["status"] == "cancelled" and ex_["cancellation"]["reason"] == "Charged to the wrong customer", ex_
    assert ex_["against"] == "Customer: Ram Traders" and ex_["customerName"] == "Ram Traders", ex_
    admin.post(f"/expenses/{e['id']}/cancel", {"reason": "again"}, expect=409)
    admin.post(f"/expenses/{e['id']}/cancel", {"reason": ""}, expect=422)

    # Pagination: {items, total, page, size}, newest first, size capped at 200.
    p1, p2 = admin.get("/orders?page=1&size=1"), admin.get("/orders?page=2&size=1")
    assert p1["total"] >= 2 and len(p1["items"]) == 1 and p1["page"] == 1 and p1["size"] == 1, p1
    assert p2["items"][0]["id"] != p1["items"][0]["id"] and p2["items"][0]["createdAt"] <= p1["items"][0]["createdAt"]
    assert admin.get("/orders?size=500")["size"] == 200
    assert admin.get(f"/orders?q={o['no']}")["items"][0]["id"] == o["id"]
    cust_all = admin.get("/customers?size=200")
    assert cust_all["total"] >= 2 and admin.get(f"/customers?q=97000{tag}")["items"][0]["id"] == c0["id"]
    for path in ("/returns", "/expenses", "/expenses?status=cancelled"):
        pg = admin.get(path + ("&" if "?" in path else "?") + "size=1")
        assert set(pg) == {"items", "total", "page", "size"} and pg["total"] >= 1 and len(pg["items"]) == 1, (path, pg)
    exs = admin.get("/expenses/summary")
    assert any(x["customerId"] == c["id"] and x["count"] == 1 and x["approved"] == 0 for x in exs["byCustomer"]), exs
    assert admin.get("/reports/ageing")["totals"]["total"] >= 0
    assert any(x["id"] == b["id"] and x["customers"] >= 1 for x in admin.get("/branches"))

    # Gzip when the client accepts it; plain JSON otherwise.
    # (the API schema stands in for a big list response; tiny bodies under 1 KB are sent as is)
    _, hdrs, body = admin.raw("/openapi.json", {"Accept-Encoding": "gzip"})
    assert hdrs.get("Content-Encoding") == "gzip", dict(hdrs)
    assert "/api/lookups" in json.loads(gzip.decompress(body))["paths"]
    _, hdrs, body = admin.raw("/openapi.json", {"Accept-Encoding": "identity"})
    assert hdrs.get("Content-Encoding") is None and "paths" in json.loads(body)
    _, hdrs, body = admin.raw("/orders?size=200", {"Accept-Encoding": "gzip"})
    data = json.loads(gzip.decompress(body) if hdrs.get("Content-Encoding") == "gzip" else body)
    assert len(body) <= 1000 or hdrs.get("Content-Encoding") == "gzip", (len(body), dict(hdrs))
    assert data["total"] >= 2

    # CSV exports: approvers only, UTF-8 BOM, CRLF, header row as the screens used to build it.
    headers = {"invoices": "Invoice,Customer ID,Customer,Branch,Issued,Due,Total,Paid,Credit notes,Outstanding,Status",
               "ageing": "Customer ID,Customer,Not yet due,1–30 days,31–60 days,61+ days,Total",
               "customers": "Customer ID,Name,Phone,Branches,Credit limit,Outstanding,Overdue,Next due,Order cycle (days),Spend on customer (approved)",
               "expenses": "No.,Date,Type,Against,Category,Amount,Status,Raised by,Decided by,Decided on,Description",
               "stock": "Product,SKU,Unit,Price,"}
    for kind, head_row in headers.items():
        acct.raw(f"/exports/{kind}.csv", expect=403)
        _, hdrs, body = admin.raw(f"/exports/{kind}.csv")
        assert body.startswith(b"\xef\xbb\xbf") and b"\r\n" in body, (kind, body[:80])
        assert hdrs["Content-Type"].startswith("text/csv") and f"axis-{kind}-" in hdrs["Content-Disposition"], dict(hdrs)
        assert body.decode("utf-8-sig").split("\r\n")[0].startswith(head_row), (kind, body[:200])
    acct.raw(f"/customers/{c['id']}/statement.csv", expect=403)
    _, _, body = admin.raw(f"/customers/{c['id']}/statement.csv")
    lines = body.decode("utf-8-sig").split("\r\n")
    assert lines[0] == f"Statement for,Ram Traders,{c['id']}" and lines[1].startswith("Date,Type,Reference"), lines[:3]
    # Spreadsheet formula injection is neutralised.
    inj = acct.post("/expenses", {"type": "business", "category": "=HYPERLINK(1)", "amount": 1, "description": "x"})
    _, _, body = admin.raw("/exports/expenses.csv")
    assert any(l.startswith(inj["no"]) and "'=HYPERLINK(1)" in l for l in body.decode("utf-8-sig").split("\r\n"))

    # Chat and DMs.
    acct.post("/chat", {"text": "hello team"})
    acct.post(f"/dm/{me['id']}", {"text": "hi admin"})
    assert admin.get(f"/dm/{me['id']}")[-1]["text"] == "hi admin"
    staff = admin.get("/lookups")["staff"]
    assert all("designation" not in s_ for s_ in acct.get("/lookups")["staff"])  # Admin-only fields
    acct.get(f"/dm/{staff[0]['id']}", expect=403) if staff[0]["id"] != me["id"] else None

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
