"""CSV exports and customer statements (approvers only).

Columns match what reports/page.tsx and the customer page used to build in the
browser. Files are UTF-8 with a BOM and CRLF line ends so they open cleanly in
Excel, cells starting with = + - @ tab or CR get a leading ' (no formula
injection), and rows are streamed straight from MongoDB cursors.
"""
from datetime import datetime, timezone
from typing import AsyncIterator, Iterable

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse

from ..auth import Me, approver
from ..db import db, now_ms
from .views import OPEN, OPEN_HINT, _against, _bname, _cname, ageing_rows

router = APIRouter(prefix="/exports", tags=["exports"])
statement_router = APIRouter(tags=["exports"])

BUCKETS = [("cur", "Not yet due"), ("b1", "1–30 days"), ("b2", "31–60 days"), ("b3", "61+ days")]
BATCH = 500


def _cell(v) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        v = str(v).lower()
    if isinstance(v, (int, float)):
        n = round(float(v), 2)
        if n == 0:
            return "0"
        return str(int(n)) if n.is_integer() else repr(n)
    s = str(v)
    if s[:1] in ("=", "+", "-", "@", "\t", "\r"):
        s = "'" + s
    if any(ch in s for ch in '",\n\r'):
        s = '"' + s.replace('"', '""') + '"'
    return s


def _line(row: Iterable) -> str:
    return ",".join(_cell(v) for v in row) + "\r\n"


def _iso(ms) -> str:
    if not ms:
        return ""
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d")


def _csv(name: str, rows: AsyncIterator[list]) -> StreamingResponse:
    async def body():
        yield "﻿".encode()
        buf: list[str] = []
        async for r in rows:
            buf.append(_line(r))
            if len(buf) >= BATCH:
                yield "".join(buf).encode()
                buf = []
        if buf:
            yield "".join(buf).encode()

    fname = f"{name}-{_iso(now_ms())}.csv"
    return StreamingResponse(body(), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="{fname}"',
                                      "Cache-Control": "no-store"})


async def _names(coll: str, field: str = "name") -> dict[str, str]:
    return {d["_id"]: d.get(field, "") for d in await db()[coll].find({}, {field: 1}).to_list(None)}


def _username(users: dict, uid) -> str:
    if uid == "bot":
        return "Axis assistant"
    return users.get(uid) or "Team member"


# ---------- exports ----------
@router.get("/invoices.csv")
async def invoices_csv(me: Me = Depends(approver)):
    cnames, bnames = await _names("customers"), await _names("branches")

    async def rows():
        yield ["Invoice", "Customer ID", "Customer", "Branch", "Issued", "Due", "Total", "Paid", "Credit notes", "Outstanding", "Status"]
        now = now_ms()
        cur = db().orders.find({"status": "approved"}, {"no": 1, "customerId": 1, "branchId": 1, "decision.at": 1, "dueAt": 1,
                                                        "total": 1, "paid": 1, "credited": 1, "outstanding": 1}
                               ).sort([("dueAt", 1), ("_id", 1)]).allow_disk_use(True)
        async for o in cur:
            out_ = o.get("outstanding") or 0
            status = "Paid" if out_ <= 0 else "Overdue" if (o.get("dueAt") or 0) < now else "Open"
            yield [o.get("no"), o.get("customerId"), _cname(cnames, o.get("customerId")), _bname(bnames, o.get("branchId")),
                   _iso((o.get("decision") or {}).get("at")), _iso(o.get("dueAt")), o.get("total"), o.get("paid"),
                   o.get("credited"), out_, status]
    return _csv("axis-invoices", rows())


@router.get("/expenses.csv")
async def expenses_csv(me: Me = Depends(approver)):
    cnames, users = await _names("customers"), await _names("users", "username")

    async def rows():
        yield ["No.", "Date", "Type", "Against", "Category", "Amount", "Status", "Raised by", "Decided by", "Decided on", "Description"]
        async for e in db().expenses.find().sort([("createdAt", 1), ("_id", 1)]).allow_disk_use(True):
            dec = e.get("decision")
            yield [e.get("no"), _iso(e.get("createdAt")), e.get("type"), _against(e, cnames), e.get("category"), e.get("amount"),
                   e.get("status"), _username(users, e.get("createdBy")), _username(users, dec["by"]) if dec else "",
                   _iso(dec["at"]) if dec else "", e.get("description")]
    return _csv("axis-expenses", rows())


def _id_key(cid: str):
    # Numeric-aware ordering, like localeCompare(..., {numeric: true}): AX-999 before AX-1000.
    head = cid.rstrip("0123456789")
    tail = cid[len(head):]
    return (head, int(tail) if tail else -1, cid)


@router.get("/customers.csv")
async def customers_csv(me: Me = Depends(approver)):
    d, now = db(), now_ms()
    bnames = await _names("branches")
    custs = await d.customers.find({}, {"name": 1, "phone": 1, "branchIds": 1, "creditLimit": 1, "cycleDays": 1}).to_list(None)
    bal = {r["_id"]: r for r in await (await d.orders.aggregate([
        {"$match": OPEN},
        {"$group": {"_id": "$customerId", "credit": {"$sum": "$outstanding"}, "nextDue": {"$min": "$dueAt"},
                    "overdue": {"$sum": {"$cond": [{"$lt": ["$dueAt", now]}, "$outstanding", 0]}}}}], hint=OPEN_HINT)).to_list(None)}
    sold_from = {r["_id"]: r["b"] for r in await (await d.orders.aggregate([
        {"$match": {"status": "approved"}}, {"$group": {"_id": "$customerId", "b": {"$addToSet": "$branchId"}}}])).to_list(None)}
    spend = {r["_id"]: r["s"] for r in await (await d.expenses.aggregate([
        {"$match": {"customerId": {"$gt": ""}, "type": "customer", "status": "approved"}},
        {"$group": {"_id": "$customerId", "s": {"$sum": "$amount"}}}])).to_list(None)}
    custs.sort(key=lambda c: _id_key(c["_id"]))

    async def rows():
        yield ["Customer ID", "Name", "Phone", "Branches", "Credit limit", "Outstanding", "Overdue", "Next due",
               "Order cycle (days)", "Spend on customer (approved)"]
        for c in custs:
            b = bal.get(c["_id"], {})
            brs = list(dict.fromkeys([*(c.get("branchIds") or []), *sold_from.get(c["_id"], [])]))
            yield [c["_id"], c.get("name"), c.get("phone"), "; ".join(_bname(bnames, x) for x in brs), c.get("creditLimit", 0),
                   b.get("credit", 0), b.get("overdue", 0), _iso(b.get("nextDue")), c.get("cycleDays", 0), spend.get(c["_id"], 0)]
    return _csv("axis-customers", rows())


@router.get("/ageing.csv")
async def ageing_csv(me: Me = Depends(approver)):
    data = await ageing_rows()

    async def rows():
        yield ["Customer ID", "Customer", *[b[1] for b in BUCKETS], "Total"]
        for r in data:
            yield [r["customerId"], r["name"], *[r[b[0]] for b in BUCKETS], r["total"]]
    return _csv("axis-ageing", rows())


@router.get("/stock.csv")
async def stock_csv(me: Me = Depends(approver)):
    d = db()
    brs = await d.branches.find({}, {"name": 1}).sort("name", 1).to_list(None)
    prods = await d.products.find({}, {"name": 1, "sku": 1, "unit": 1, "price": 1}).sort("name", 1).to_list(None)
    qty = {(s["branchId"], s["productId"]): int(s.get("qty") or 0)
           for s in await d.stock.find({}, {"_id": 0, "branchId": 1, "productId": 1, "qty": 1}).to_list(None)}

    async def rows():
        yield ["Product", "SKU", "Unit", "Price", *[b["name"] for b in brs], "Total"]
        for p in prods:
            per = [qty.get((b["_id"], p["_id"]), 0) for b in brs]
            yield [p["name"], p.get("sku"), p.get("unit"), p.get("price"), *per, sum(per)]
    return _csv("axis-stock", rows())


# ---------- customer statement ----------
@statement_router.get("/customers/{cid}/statement.csv")
async def statement_csv(cid: str, me: Me = Depends(approver)):
    d = db()
    c = await d.customers.find_one({"_id": cid}, {"name": 1})
    if not c:
        raise HTTPException(404, "Customer not found.")
    orders = await d.orders.find({"customerId": cid}, {"no": 1, "status": 1, "decision.at": 1, "total": 1}).to_list(None)
    nos = {o["_id"]: o["no"] for o in orders}
    ids = list(nos)
    pays = await d.payments.find({"orderId": {"$in": ids}, "voided": None}, {"orderId": 1, "at": 1, "amount": 1}).to_list(None)
    rets = await d.returns.find({"orderId": {"$in": ids}, "status": "approved"}, {"no": 1, "decision.at": 1, "total": 1}).to_list(None)
    ev = [(o["decision"]["at"], "Invoice", o["no"], o.get("total") or 0, 0)
          for o in orders if o.get("status") == "approved" and o.get("decision")]
    ev += [(p["at"], "Payment", nos.get(p["orderId"], ""), 0, p.get("amount") or 0) for p in pays]
    ev += [(r["decision"]["at"], "Credit note", r["no"], 0, r.get("total") or 0) for r in rets if r.get("decision")]
    ev.sort(key=lambda e: e[0])  # stable, like Array.prototype.sort

    async def rows():
        yield ["Statement for", c["name"], cid]
        yield ["Date", "Type", "Reference", "Charges", "Payments and credits", "Balance"]
        bal = 0.0
        for t, typ, ref, dr, cr in ev:
            bal += dr - cr
            yield [_iso(t), typ, ref, dr or "", cr or "", bal]
    return _csv(f"axis-statement-{cid}", rows())
