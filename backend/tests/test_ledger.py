"""Randomised consistency test for the stored order money fields and stock moves.

    API=http://localhost:8011 MONGO_URL='mongodb://localhost:27021/?replicaSet=rs0&directConnection=true' \
    ADMIN_USERNAME=admin ADMIN_PASSWORD=password123 python tests/test_ledger.py [ops]

Runs a long random sequence of order / payment / return operations through the API,
then checks every order's stored `paid`, `credited`, `outstanding`, `refund` and
`dueAt` against a from-scratch recomputation from the payments and returns, and every
stock level against the sum of stock-log deltas from a known start. Finally it erases
the fields on some orders and checks that two concurrent backfills restore them.

Uses the standard library and pymongo. Creates data; run it against a throwaway database.
"""
import http.cookiejar
import json
import os
import random
import sys
import threading
import time
import urllib.error
import urllib.request

from pymongo import MongoClient

API = os.environ.get("API", "http://localhost:8011").rstrip("/") + "/api"
MONGO_URL = os.environ.get("MONGO_URL", "mongodb://localhost:27021/?replicaSet=rs0&directConnection=true")
MONGO_DB = os.environ.get("MONGO_DB", "axis")
DAY = 86_400_000
OK_ERRORS = {400, 404, 409}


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
        if expect is not None and status != expect:
            sys.exit(f"FAIL {method} {path}: expected {expect}, got {status}: {payload}")
        return status, payload

    def post(self, path, body=None, expect=200):
        return self.call("POST", path, body if body is not None else {}, expect)[1]

    def try_post(self, path, body=None):
        """POST that may legitimately be refused (4xx); a 5xx fails the test."""
        status, payload = self.call("POST", path, body if body is not None else {}, None)
        if status != 200 and status not in OK_ERRORS:
            sys.exit(f"FAIL POST {path}: {status}: {payload}")
        return status, payload


def recompute(o, pays, rets):
    paid = round(sum(p["amount"] for p in pays if not p.get("voided")), 2)
    credited = round(sum(r["total"] for r in rets if r["status"] == "approved"), 2)
    if o["status"] != "approved":
        return {"paid": paid, "credited": credited, "outstanding": 0, "refund": 0, "dueAt": None}
    return {"paid": paid, "credited": credited,
            "outstanding": max(round(o["total"] - paid - credited, 2), 0),
            "refund": max(round(paid + credited - o["total"], 2), 0),
            "dueAt": o["decision"]["at"] + o["dueDays"] * DAY}


def check_orders(d, order_ids):
    orders = list(d.orders.find({"_id": {"$in": order_ids}}))
    pays, rets = {}, {}
    for p in d.payments.find({"orderId": {"$in": order_ids}}):
        pays.setdefault(p["orderId"], []).append(p)
    for r in d.returns.find({"orderId": {"$in": order_ids}}):
        rets.setdefault(r["orderId"], []).append(r)
    bad = []
    for o in orders:
        want = recompute(o, pays.get(o["_id"], []), rets.get(o["_id"], []))
        for k, v in want.items():
            got = o.get(k, "<missing>")
            if v is None or got is None or got == "<missing>":
                ok = v == got
            else:
                ok = abs(got - v) < 0.005
            if not ok:
                bad.append(f"{o['no']} {o['status']} {k}: stored {got}, expected {v}")
    assert len(orders) == len(order_ids), "orders missing"
    assert not bad, "money fields wrong:\n" + "\n".join(bad[:30])
    return orders


def main():
    n_ops = int(sys.argv[1]) if len(sys.argv) > 1 else 600
    seed = int(os.environ.get("SEED", time.time()))
    rnd = random.Random(seed)
    print(f"seed {seed}, {n_ops} ops")
    d = MongoClient(MONGO_URL)[MONGO_DB]

    admin = Client()
    creds = {"username": os.environ.get("ADMIN_USERNAME", "admin"),
             "password": os.environ.get("ADMIN_PASSWORD", "password123")}
    if admin.call("GET", "/auth/setup")[1]["needsSetup"]:
        admin.post("/auth/setup", {**creds, "setupCode": os.environ.get("SETUP_CODE", "")})
    else:
        admin.post("/auth/login", creds)

    tag = f"{seed % 100000}"
    b = admin.post("/branches", {"name": f"Ledger test {tag}", "city": "Test"})
    bid = b["id"]
    prods = []
    for i in range(6):
        r = admin.post("/products", {"name": f"LT{tag} item {i}", "price": rnd.choice([10, 33.33, 99.99, 250])})
        prods.append(r["product"])
    for p in prods:
        admin.call("PUT", "/stock", {"branchId": bid, "productId": p["id"], "qty": rnd.randint(50, 300),
                                     "reason": "Opening"})
    start = {s["productId"]: s["qty"] for s in d.stock.find({"branchId": bid})}
    start_logs = {l["_id"] for l in d.stock_log.find({"branchId": bid}, {"_id": 1})}
    custs = [admin.post("/customers", {"name": f"LT{tag} cust {i}", "phone": "9800000000",
                                       "creditLimit": rnd.choice([0, 0, 2000, 20000]),
                                       "termsDays": rnd.choice([0, 15, 30])}) for i in range(5)]

    # Credit-check wording (overdue + over limit) via the approve endpoint.
    order_ids, counts = [], {}

    def count(k, status):
        counts[f"{k}:{status}"] = counts.get(f"{k}:{status}", 0) + 1

    for i in range(n_ops):
        roll = rnd.random()
        approved = [o for o in d.orders.find({"_id": {"$in": order_ids}, "status": "approved"})]
        if roll < 0.22 or not order_ids:
            lines = []
            for _ in range(rnd.randint(1, 4)):
                p = rnd.choice(prods)
                lines.append({"productId": p["id"], "qty": rnd.randint(1, 15), "price": p["price"]})
            o = admin.post("/orders", {"customerId": rnd.choice(custs)["id"], "branchId": bid, "lines": lines,
                                       "dueDays": rnd.choice([0, 30])})
            assert o["outstanding"] == 0 and o["paid"] == 0 and o["dueAt"] is None, o
            order_ids.append(o["id"])
            count("create", 200)
        elif roll < 0.40:
            pend = list(d.orders.find({"_id": {"$in": order_ids}, "status": "pending"}))
            if pend:
                o = rnd.choice(pend)
                st, res = admin.try_post(f"/orders/{o['_id']}/approve", {"force": rnd.random() < 0.7})
                if st == 409 and res.get("detail") == "Credit check":
                    for msg in res["issues"]:
                        assert msg.startswith("This order would take their credit to Rs ") or \
                            msg.endswith(" is already overdue."), msg
                elif st == 409:
                    assert res["detail"].startswith("Not enough ") or "already decided" in res["detail"], res
                count("approve", st)
        elif roll < 0.45:
            pend = list(d.orders.find({"_id": {"$in": order_ids}, "status": "pending"}))
            if pend:
                st, _ = admin.try_post(f"/orders/{rnd.choice(pend)['_id']}/reject", {"note": "no"})
                count("reject", st)
        elif roll < 0.62:
            if approved:
                o = rnd.choice(approved)
                amt = round(rnd.choice([o["outstanding"], o["outstanding"] / 3, o["outstanding"] + 5, 1.01]), 2)
                if amt > 0:
                    st, res = admin.try_post("/payments", {"orderId": o["_id"], "amount": amt})
                    if amt > o["outstanding"] + 0.005:
                        assert st == 400 and "more than the outstanding" in res["detail"], (st, res)
                    count("pay", st)
        elif roll < 0.68:
            pays = list(d.payments.find({"orderId": {"$in": order_ids}, "voided": None}))
            if pays:
                st, _ = admin.try_post(f"/payments/{rnd.choice(pays)['_id']}/void", {"reason": "bounced"})
                count("void", st)
        elif roll < 0.80:
            if approved:
                o = rnd.choice(approved)
                idx = rnd.randrange(len(o["lines"]))
                st, _ = admin.try_post("/returns", {"orderId": o["_id"], "lines": [{"idx": idx, "qty": rnd.randint(1, 4)}],
                                                    "restock": rnd.random() < 0.7, "reason": "damaged"})
                count("return", st)
        elif roll < 0.90:
            rets = list(d.returns.find({"orderId": {"$in": order_ids}, "status": {"$in": ["pending", "approved"]}}))
            if rets:
                r = rnd.choice(rets)
                if r["status"] == "pending":
                    act = "approve" if rnd.random() < 0.75 else "reject"
                    st, _ = admin.try_post(f"/returns/{r['_id']}/{act}", {"note": ""} if act == "reject" else None)
                    count(f"return-{act}", st)
                else:
                    st, _ = admin.try_post(f"/returns/{r['_id']}/cancel", {"reason": "mistake"})
                    count("return-cancel", st)
        elif roll < 0.95:
            if approved:
                st, _ = admin.try_post(f"/orders/{rnd.choice(approved)['_id']}/cancel",
                                       {"reason": "called off", "restock": rnd.random() < 0.8})
                count("cancel", st)
        else:
            p = rnd.choice(prods)
            admin.call("PUT", "/stock", {"branchId": bid, "productId": p["id"], "qty": rnd.randint(0, 60),
                                         "reason": "Recount"})
            count("stock-set", 200)

    # Two payments at once against one order: together they exceed what is owed, so one must fail.
    open_ = [o for o in d.orders.find({"_id": {"$in": order_ids}, "status": "approved", "outstanding": {"$gt": 2}})]
    if open_:
        o = open_[0]
        amt = round(o["outstanding"] * 0.6, 2)
        results = []
        clients = [Client() for _ in range(2)]
        for c in clients:
            c.post("/auth/login", creds)
        ts = [threading.Thread(target=lambda c=c: results.append(c.try_post("/payments", {"orderId": o["_id"], "amount": amt})[0]))
              for c in clients]
        [t.start() for t in ts]
        [t.join() for t in ts]
        assert sorted(results) == [200, 400], results
        count("concurrent-pay", "ok")

    orders = check_orders(d, order_ids)

    # Stock = known start + sum of every stock-log delta since.
    stock = {s["productId"]: s["qty"] for s in d.stock.find({"branchId": bid})}
    deltas = {}
    for l in d.stock_log.find({"branchId": bid}):
        if l["_id"] not in start_logs:
            deltas[l["productId"]] = deltas.get(l["productId"], 0) + l["delta"]
            assert l["after"] - l["before"] == l["delta"], l
    for p in prods:
        pid = p["id"]
        assert stock.get(pid, 0) == start.get(pid, 0) + deltas.get(pid, 0), (pid, stock.get(pid), start.get(pid), deltas.get(pid))
        assert stock.get(pid, 0) >= 0

    # Backfill: erase the fields on some orders, run two backfills at once, check again.
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
    os.environ.setdefault("JWT_SECRET", "test-secret-test-secret-0123")
    os.environ["MONGO_URL"] = MONGO_URL
    os.environ["MONGO_DB"] = MONGO_DB
    import asyncio
    from app import db as dbm
    erase = [o["_id"] for o in orders if rnd.random() < 0.5]
    d.orders.update_many({"_id": {"$in": erase}}, {"$unset": {k: "" for k in ("paid", "credited", "outstanding", "refund", "dueAt")}})

    async def two_backfills():
        try:
            return await asyncio.gather(dbm.backfill_order_money(batch=7), dbm.backfill_order_money(batch=7))
        finally:
            await dbm.close()
    done = asyncio.run(two_backfills())
    assert sum(done) >= len(erase) - d.orders.count_documents({"_id": {"$in": erase}, "outstanding": {"$exists": False}}), done
    assert d.orders.count_documents({"outstanding": {"$exists": False}}) == 0
    check_orders(d, order_ids)

    by = {}
    for o in orders:
        by[o["status"]] = by.get(o["status"], 0) + 1
    print("operations:", dict(sorted(counts.items())))
    print("orders by status:", by)
    print(f"OK: {len(orders)} orders consistent, stock matches the log, backfill restored {len(erase)} orders")


if __name__ == "__main__":
    main()
