"""Read endpoints, one per screen (contract §D).

Every figure comes from the stored money fields on orders (`paid`, `credited`,
`outstanding`, `refund`, `dueAt`) and MongoDB aggregations, so no request reads
a whole collection into Python except the small reference ones (branches,
products, customers for /lookups, stock for /inventory).
"""
import asyncio
import functools
import json
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from .. import assistant, ledger
from ..auth import Me, approved_user
from ..db import db, now_ms, out
from ..ledger import DAY, rs

router = APIRouter(tags=["views"])

APPROVALS_CAP = 200
STATUSES = ("pending", "approved", "rejected", "cancelled")
OPEN = {"status": "approved", "outstanding": {"$gt": 0}}  # matches the partial indexes on orders
# The planner tends to pick {status, createdAt} and fetch every approved order, so name the
# partial (open-only) indexes explicitly.
OPEN_HINT = {"dueAt": 1}
OPEN_CUSTOMER_HINT = {"customerId": 1, "dueAt": 1}


# ---------- small helpers ----------
def fast(fn):
    """Serialise the endpoint's plain dict/list result with json.dumps, skipping FastAPI's
    jsonable_encoder (which walks every value and costs more than the query on big lists)."""
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        body = json.dumps(await fn(*args, **kwargs), separators=(",", ":"), ensure_ascii=False, default=str)
        return Response(body.encode(), media_type="application/json")
    return wrapper


def _num(v) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def _r2(v) -> float:
    return round(_num(v), 2)


def _pager(page: int, size: int) -> tuple[int, int]:
    page, size = max(int(page), 1), min(max(int(size), 1), 200)
    return page, size


def _paged(items: list, total: int, page: int, size: int) -> dict:
    return {"items": items, "total": total, "page": page, "size": size}


def _contains(q: str) -> dict:
    return {"$regex": re.escape(q.strip()), "$options": "i"}


def _status_filter(status: str) -> dict:
    # "all" is spelled as every status so the {status, createdAt} index serves a newest-first
    # sort (a merge of four index ranges) instead of a collection scan and an in-memory sort.
    if status in ("", "all"):
        return {"status": {"$in": list(STATUSES)}}
    if status not in STATUSES:
        raise HTTPException(400, "Unknown status filter.")
    return {"status": status}


async def _count(coll, flt: dict, status: str = "all") -> int:
    # With no filter but status, the cheap metadata count is exact enough (it is exact after
    # a clean shutdown, and every document has one of the four statuses).
    if status in ("", "all") and set(flt) <= {"status"}:
        return await coll.estimated_document_count()
    return await coll.count_documents(flt)


ORDER_NO = re.compile(r"(?:so)?[-\s]*(\d+)", re.I)


async def _branch_names() -> dict[str, str]:
    return {b["_id"]: b["name"] for b in await db().branches.find({}, {"name": 1}).to_list(None)}


async def _customer_names(ids) -> dict[str, str]:
    ids = list({i for i in ids if i})
    if not ids:
        return {}
    return {c["_id"]: c["name"] for c in await db().customers.find({"_id": {"$in": ids}}, {"name": 1}).to_list(None)}


async def _order_nos(ids) -> dict[str, str]:
    ids = list({i for i in ids if i})
    if not ids:
        return {}
    return {o["_id"]: o["no"] for o in await db().orders.find({"_id": {"$in": ids}}, {"no": 1}).to_list(None)}


def _bname(names: dict, bid) -> str:
    return names.get(bid, "Removed branch")


def _cname(names: dict, cid) -> str:
    return names.get(cid, "Unknown customer")


async def balances(customer_ids, now: int | None = None) -> dict[str, dict]:
    """customerId -> {credit, overdue, nextDue, openCount} over open invoices, in one aggregation."""
    now = now or now_ms()
    match = dict(OPEN)
    if customer_ids is not None:
        ids = list(set(customer_ids))
        if not ids:
            return {}
        match["customerId"] = {"$in": ids}
    rows = await (await db().orders.aggregate([
        {"$match": match},
        {"$group": {"_id": "$customerId", "credit": {"$sum": "$outstanding"},
                    "overdue": {"$sum": {"$cond": [{"$lt": ["$dueAt", now]}, "$outstanding", 0]}},
                    "nextDue": {"$min": "$dueAt"}, "openCount": {"$sum": 1}}},
    ], hint=OPEN_CUSTOMER_HINT if "customerId" in match else OPEN_HINT)).to_list(None)
    return {r["_id"]: {"credit": _r2(r["credit"]), "overdue": _r2(r["overdue"]), "nextDue": r["nextDue"],
                       "openCount": r["openCount"]} for r in rows}


_ZERO = {"credit": 0, "overdue": 0, "nextDue": None, "openCount": 0}


def _issues(customer: dict, bal: dict, extra_total: float) -> list[str]:
    """Same checks and wording as ledger.credit_issues, from precomputed balances (for lists)."""
    credit, overdue = bal["credit"], bal["overdue"]
    limit = _num(customer.get("creditLimit"))
    issues = []
    if limit > 0 and credit + extra_total > limit:
        issues.append(f"This order would take their credit to {rs(credit + extra_total)}, above their limit of {rs(limit)}.")
    if overdue > 0:
        issues.append(f"{rs(overdue)} is already overdue.")
    return issues


async def _pending_issues(orders: list[dict]) -> dict[str, list[str]]:
    """orderId -> credit-check issues, for pending orders, batched per customer."""
    pend = [o for o in orders if o.get("status") == "pending"]
    if not pend:
        return {}
    cids = {o["customerId"] for o in pend}
    custs = {c["_id"]: c for c in await db().customers.find({"_id": {"$in": list(cids)}}, {"creditLimit": 1}).to_list(None)}
    bal = await balances(cids)
    return {o["_id"]: _issues(custs[o["customerId"]], bal.get(o["customerId"], _ZERO), _num(o.get("total")))
            for o in pend if o["customerId"] in custs}


async def _returned(order_ids, statuses=("pending", "approved")) -> dict[tuple[str, int], int]:
    """(orderId, line idx) -> quantity covered by returns in these statuses."""
    ids = list(set(order_ids))
    if not ids:
        return {}
    rows = await (await db().returns.aggregate([
        {"$match": {"orderId": {"$in": ids}, "status": {"$in": list(statuses)}}},
        {"$unwind": "$lines"},
        {"$group": {"_id": {"o": "$orderId", "i": "$lines.idx"}, "q": {"$sum": "$lines.qty"}}},
    ])).to_list(None)
    return {(r["_id"]["o"], r["_id"]["i"]): r["q"] for r in rows}


def _remaining(o: dict, returned: dict) -> list[int]:
    return [int(l["qty"]) - int(returned.get((o["_id"], i), 0)) for i, l in enumerate(o.get("lines") or [])]


ORDER_ROW_FIELDS = {"no": 1, "customerId": 1, "branchId": 1, "total": 1, "status": 1, "createdAt": 1,
                    "createdBy": 1, "dueDays": 1, "paid": 1, "credited": 1, "outstanding": 1, "refund": 1,
                    "dueAt": 1, "lines.qty": 1}


def _order_row(o: dict, cnames: dict, bnames: dict, issues: dict, returned: dict, now: int) -> dict:
    approved = o.get("status") == "approved"
    outstanding = _r2(o.get("outstanding"))
    due = o.get("dueAt") if approved else None
    return {
        "id": o["_id"], "no": o.get("no"), "customerId": o.get("customerId"),
        "customerName": _cname(cnames, o.get("customerId")), "branchId": o.get("branchId"),
        "branchName": _bname(bnames, o.get("branchId")), "total": _r2(o.get("total")),
        "status": o.get("status"), "createdAt": o.get("createdAt"), "createdBy": o.get("createdBy"),
        "dueDays": o.get("dueDays", 0), "paid": _r2(o.get("paid")), "credited": _r2(o.get("credited")),
        "outstanding": outstanding, "refund": _r2(o.get("refund")), "dueAt": due,
        "overdue": bool(approved and outstanding > 0 and due is not None and due < now),
        "creditCheck": bool(issues.get(o["_id"])),
        "returnable": bool(approved and any(r > 0 for r in _remaining(o, returned))),
    }


async def order_rows(orders: list[dict], with_issues: bool = False) -> list[dict]:
    """Order docs -> OrderRow, resolving names, credit checks and returnable in a few batched queries."""
    now = now_ms()
    bnames, cnames, issues, returned = await asyncio.gather(
        _branch_names(), _customer_names(o.get("customerId") for o in orders), _pending_issues(orders),
        _returned([o["_id"] for o in orders if o.get("status") == "approved"]))
    rows = [_order_row(o, cnames, bnames, issues, returned, now) for o in orders]
    if with_issues:
        for o, r in zip(orders, rows):
            r["creditIssues"] = issues.get(o["_id"], [])
    return rows


def _against(e: dict, cnames: dict) -> str:
    if e.get("type") == "employee":
        return "Employee: " + (e.get("employee") or "")
    if e.get("type") == "customer":
        return "Customer: " + _cname(cnames, e.get("customerId"))
    return "General business"


async def expense_rows(exps: list[dict]) -> list[dict]:
    cnames = await _customer_names(e.get("customerId") for e in exps)
    rows = []
    for e in exps:
        r = {"id": e["_id"], "no": e.get("no"), "type": e.get("type"), "category": e.get("category", ""),
             "amount": _r2(e.get("amount")), "description": e.get("description", ""),
             "against": _against(e, cnames), "status": e.get("status"), "createdAt": e.get("createdAt"),
             "createdBy": e.get("createdBy"), "decision": e.get("decision")}
        if e.get("employee") is not None:
            r["employee"] = e["employee"]
        if e.get("customerId"):
            r["customerId"] = e["customerId"]
            r["customerName"] = _cname(cnames, e["customerId"])
        if e.get("cancellation"):
            r["cancellation"] = e["cancellation"]
        rows.append(r)
    return rows


async def return_rows(rets: list[dict]) -> list[dict]:
    bnames, cnames, nos = await asyncio.gather(
        _branch_names(), _customer_names(r.get("customerId") for r in rets), _order_nos(r.get("orderId") for r in rets))
    return [{"id": r["_id"], "no": r.get("no"), "orderId": r.get("orderId"), "orderNo": nos.get(r.get("orderId"), ""),
             "customerId": r.get("customerId"), "customerName": _cname(cnames, r.get("customerId")),
             "branchId": r.get("branchId"), "branchName": _bname(bnames, r.get("branchId")),
             "total": _r2(r.get("total")), "restock": bool(r.get("restock")), "status": r.get("status"),
             "reason": r.get("reason", ""), "createdAt": r.get("createdAt"), "createdBy": r.get("createdBy")}
            for r in rets]


def _change_row(c: dict) -> dict:
    return {"id": c["_id"], "kind": c.get("kind"), "summary": c.get("summary", ""),
            "createdBy": c.get("createdBy"), "createdAt": c.get("createdAt")}


async def _pending_changes(limit: int = 0) -> list[dict]:
    return [_change_row(c) for c in await db().changes.find(
        {"status": "pending"}, {"kind": 1, "summary": 1, "createdBy": 1, "createdAt": 1}
    ).sort("createdAt", -1).limit(limit).to_list(None)]


async def _customer(cid: str) -> dict:
    c = await db().customers.find_one({"_id": cid})
    if not c:
        raise HTTPException(404, "Customer not found.")
    return c


# ---------- version (contract §C) ----------
@router.get("/version")
@fast
async def version(me: Me = Depends(approved_user)):
    doc = await db().meta.find_one({"_id": "version"})
    return {"v": int(doc["v"]) if doc else 0}


# ---------- lookups ----------
@router.get("/lookups")
@fast
async def lookups(me: Me = Depends(approved_user)):
    d = db()
    branches, products, customers, users, cfg = await asyncio.gather(
        d.branches.find({}, {"name": 1, "city": 1}).sort("name", 1).to_list(None),
        d.products.find({}, {"name": 1, "sku": 1, "unit": 1, "price": 1, "reorderAt": 1}).sort("name", 1).to_list(None),
        d.customers.find({}, {"name": 1, "phone": 1, "branchIds": 1, "termsDays": 1, "creditLimit": 1})
            .sort([("createdAt", 1), ("_id", 1)]).to_list(None),
        d.users.find({}, {"username": 1, "role": 1, "status": 1, "designation": 1, "requestedAt": 1}).to_list(None),
        assistant.load())
    staff = []
    for u in users:
        s = {"id": u["_id"], "username": u["username"], "role": u.get("role"), "status": u.get("status")}
        if me.is_admin:
            s["designation"] = u.get("designation")
            s["requestedAt"] = u.get("requestedAt")
        staff.append(s)
    return {
        "branches": [{"id": b["_id"], "name": b["name"], "city": b.get("city", "")} for b in branches],
        "products": [{"id": p["_id"], "name": p["name"], "sku": p.get("sku", ""), "unit": p.get("unit", ""),
                      "price": _r2(p.get("price")), "reorderAt": p.get("reorderAt", 0)} for p in products],
        "customers": [{"id": c["_id"], "name": c["name"], "phone": c.get("phone", ""), "branchIds": c.get("branchIds") or [],
                       "termsDays": c.get("termsDays", 0), "creditLimit": c.get("creditLimit", 0)} for c in customers],
        "staff": staff,
        "assistantEnabled": assistant.is_ready(cfg),
    }


# ---------- dashboard ----------
def _month_start() -> int:
    n = datetime.now(timezone.utc)
    return int(datetime(n.year, n.month, 1, tzinfo=timezone.utc).timestamp() * 1000)


@router.get("/summary")
@fast
async def summary(monthStart: int | None = None, me: Me = Depends(approved_user)):
    d, now = db(), now_ms()
    m0 = monthStart if monthStart is not None else _month_start()
    kinds_i_act = (["expense"] if me.is_admin else []) + (["order", "change", "return"] if me.is_approver else [])
    colls = {"expense": d.expenses, "order": d.orders, "change": d.changes, "return": d.returns}

    async def receivable():
        rows = await (await d.orders.aggregate([
            {"$match": OPEN},
            {"$group": {"_id": None, "outstanding": {"$sum": "$outstanding"}, "openCount": {"$sum": 1},
                        "overdue": {"$sum": {"$cond": [{"$lt": ["$dueAt", now]}, "$outstanding", 0]}},
                        "overdueCount": {"$sum": {"$cond": [{"$lt": ["$dueAt", now]}, 1, 0]}}}},
        ], hint=OPEN_HINT)).to_list(None)
        r = rows[0] if rows else {}
        return {"outstanding": _r2(r.get("outstanding")), "openCount": r.get("openCount", 0),
                "overdue": _r2(r.get("overdue")), "overdueCount": r.get("overdueCount", 0)}

    async def pending_count(kind, mine=False):
        q = {"status": "pending", **({"createdBy": me.id} if mine else {})}
        return await colls[kind].count_documents(q)

    async def spend():
        rows = await (await d.expenses.aggregate([
            {"$match": {"status": "approved", "decision.at": {"$gte": m0}}},
            {"$group": {"_id": None, "s": {"$sum": "$amount"}}}])).to_list(None)
        return _r2(rows[0]["s"]) if rows else 0

    async def recent(kind, mine):
        q = {"status": "pending", **({"createdBy": me.id} if mine else {})}
        return kind, await colls[kind].find(q).sort("createdAt", -1).limit(7).to_list(None)

    async def collect():
        return await d.orders.find(OPEN, {"no": 1, "customerId": 1, "branchId": 1, "outstanding": 1, "dueAt": 1}
                                   ).sort("dueAt", 1).hint(list(OPEN_HINT.items())).limit(8).to_list(None)

    async def low_stock():
        prods = await d.products.find({"reorderAt": {"$gt": 0}}, {"name": 1, "unit": 1, "reorderAt": 1}).to_list(None)
        if not prods:
            return []
        bids = [b["_id"] for b in await d.branches.find({}, {"_id": 1}).to_list(None)]
        tot = {r["_id"]: r["t"] for r in await (await d.stock.aggregate([
            {"$match": {"branchId": {"$in": bids}, "productId": {"$in": [p["_id"] for p in prods]}}},
            {"$group": {"_id": "$productId", "t": {"$sum": "$qty"}}}])).to_list(None)}
        rows = [{"productId": p["_id"], "name": p["name"], "unit": p.get("unit", ""), "total": tot.get(p["_id"], 0),
                 "reorderAt": p["reorderAt"]} for p in prods]
        return sorted([r for r in rows if r["total"] <= _num(r["reorderAt"])], key=lambda r: r["name"])

    queue_kinds = kinds_i_act if me.is_approver else list(colls)
    queue_mine = not me.is_approver
    (rec, sp, coll, low, waiting, setup_b, setup_p, setup_c, *rest) = await asyncio.gather(
        receivable(), spend(), collect(), low_stock(),
        d.users.count_documents({"status": "pending", "_id": {"$ne": me.id}}) if me.is_admin else asyncio.sleep(0, 0),
        d.branches.estimated_document_count(), d.products.estimated_document_count(),
        d.customers.estimated_document_count(),
        *[pending_count(k) for k in kinds_i_act], *[pending_count(k, True) for k in colls],
        *[recent(k, queue_mine) for k in queue_kinds])
    n_act = len(kinds_i_act)
    awaiting = sum(rest[:n_act])
    my_pending = sum(rest[n_act:n_act + 4])
    recents = rest[n_act + 4:]

    # Queue rows, newest first, with the same titles the dashboard showed before.
    docs = [(k, x) for k, xs in recents for x in xs]
    docs.sort(key=lambda kx: kx[1].get("createdAt") or 0, reverse=True)
    docs = docs[:7]
    bnames = await _branch_names()
    cnames = await _customer_names([x.get("customerId") for _, x in docs] + [o.get("customerId") for o in coll])
    nos = await _order_nos(x.get("orderId") for k, x in docs if k == "return")
    queue = []
    for k, x in docs:
        if k == "expense":
            title, sub = f"{x.get('no')} · {rs(x.get('amount'))}", f"{_against(x, cnames)} · {x.get('category') or ''}"
        elif k == "order":
            title, sub = f"{x.get('no')} · {rs(x.get('total'))}", f"{_cname(cnames, x.get('customerId'))} · {_bname(bnames, x.get('branchId'))}"
        elif k == "change":
            title, sub = "Inventory change", x.get("summary", "")
        else:
            title, sub = (f"{x.get('no')} · {rs(x.get('total'))}",
                          f"{_cname(cnames, x.get('customerId'))} · return against {nos.get(x.get('orderId'), '')}")
        queue.append({"kind": k, "id": x["_id"], "ts": x.get("createdAt"), "by": x.get("createdBy"), "title": title, "sub": sub})

    return {
        "receivable": rec,
        "awaitingMe": awaiting,
        "myPending": my_pending,
        "waitingAccess": waiting or 0,
        "spendThisMonth": sp,
        "queue": queue,
        "collectNext": [{"orderId": o["_id"], "no": o.get("no"), "customerId": o.get("customerId"),
                         "customerName": _cname(cnames, o.get("customerId")), "branchName": _bname(bnames, o.get("branchId")),
                         "outstanding": _r2(o.get("outstanding")), "dueAt": o.get("dueAt"),
                         "overdue": (o.get("dueAt") or 0) < now} for o in coll],
        "lowStock": low,
        "setup": {"branches": setup_b, "products": setup_p, "customers": setup_c},
    }


# ---------- customers ----------
def _customer_query(q: str) -> dict:
    if not q.strip():
        return {}
    rx = _contains(q)
    return {"$or": [{"name": rx}, {"_id": rx}, {"phone": rx}]}


@router.get("/customers")
@fast
async def customers(q: str = "", page: int = 1, size: int = 50, me: Me = Depends(approved_user)):
    page, size = _pager(page, size)
    flt = _customer_query(q)
    docs, total = await asyncio.gather(
        db().customers.find(flt, {"name": 1, "phone": 1, "branchIds": 1, "cycleDays": 1, "creditLimit": 1})
            .sort([("createdAt", 1), ("_id", 1)]).skip((page - 1) * size).limit(size).to_list(None),
        db().customers.count_documents(flt))
    bal = await balances([c["_id"] for c in docs])
    items = []
    for c in docs:
        b = bal.get(c["_id"], _ZERO)
        limit = _num(c.get("creditLimit"))
        items.append({"id": c["_id"], "name": c["name"], "phone": c.get("phone", ""), "branchIds": c.get("branchIds") or [],
                      "credit": b["credit"], "overdue": b["overdue"], "nextDue": b["nextDue"],
                      "cycleDays": c.get("cycleDays", 0), "creditLimit": c.get("creditLimit", 0),
                      "overLimit": limit > 0 and b["credit"] > limit})
    return _paged(items, total, page, size)


@router.get("/customers/{cid}")
@fast
async def customer_detail(cid: str, page: int = 1, size: int = 50, me: Me = Depends(approved_user)):
    page, size = _pager(page, size)
    d = db()
    c = await _customer(cid)

    async def cycle():
        rows = await (await d.orders.aggregate([
            {"$match": {"customerId": cid, "status": "approved"}},
            {"$group": {"_id": None, "n": {"$sum": 1}, "lo": {"$min": "$decision.at"}, "hi": {"$max": "$decision.at"}}},
        ])).to_list(None)
        return rows[0] if rows else {"n": 0}

    async def spend():
        rows = await (await d.expenses.aggregate([
            {"$match": {"customerId": cid, "type": "customer"}},
            {"$group": {"_id": "$status", "s": {"$sum": "$amount"}, "n": {"$sum": 1}}}])).to_list(None)
        by = {r["_id"]: r for r in rows}
        return {"approved": _r2(by.get("approved", {}).get("s")), "pending": _r2(by.get("pending", {}).get("s")),
                "count": sum(r["n"] for r in rows)}

    bal, cyc, sp, odocs, total, exps = await asyncio.gather(
        balances([cid]), cycle(), spend(),
        d.orders.find({"customerId": cid}, ORDER_ROW_FIELDS).sort("createdAt", -1).skip((page - 1) * size).limit(size).to_list(None),
        d.orders.count_documents({"customerId": cid}),
        d.expenses.find({"customerId": cid, "type": "customer"}).sort("createdAt", -1).limit(100).to_list(None))
    b = bal.get(cid, _ZERO)
    observed = round((cyc["hi"] - cyc["lo"]) / DAY / (cyc["n"] - 1)) if cyc["n"] > 1 and cyc.get("hi") is not None else None
    return {
        "customer": out(c),
        "stats": {"credit": b["credit"], "overdue": b["overdue"], "nextDue": b["nextDue"], "openCount": b["openCount"],
                  "invoiceCount": cyc["n"], "observedCycleDays": observed, "spend": sp},
        "orders": _paged(await order_rows(odocs), total, page, size),
        "expenses": await expense_rows(exps),
    }


@router.get("/customers/{cid}/credit-check")
@fast
async def credit_check(cid: str, total: float = 0, me: Me = Depends(approved_user)):
    return {"issues": await ledger.credit_issues(await _customer(cid), total)}


# ---------- stock hints ----------
@router.get("/stock")
@fast
async def stock(branchId: str, me: Me = Depends(approved_user)):
    return {s["productId"]: s.get("qty", 0)
            for s in await db().stock.find({"branchId": branchId}, {"productId": 1, "qty": 1, "_id": 0}).to_list(None)}


# ---------- orders ----------
@router.get("/orders")
@fast
async def orders(status: str = "all", q: str = "", page: int = 1, size: int = 50, me: Me = Depends(approved_user)):
    page, size = _pager(page, size)
    flt = _status_filter(status)
    hint = None
    q = q.strip()
    if q:
        # Order numbers match by prefix ("4999", "so-4999" and "SO-49" all find SO-4999), which an
        # index on `no` answers directly; anything else matches customer names.
        ors = []
        m = ORDER_NO.fullmatch(q)
        if m:
            ors.append({"no": {"$regex": "^SO-" + m.group(1)}})
        elif q.upper().startswith("SO"):
            ors.append({"no": {"$regex": "^" + re.escape(q.upper())}})
        cids = [c["_id"] for c in await db().customers.find({"name": _contains(q)}, {"_id": 1}).to_list(None)]
        if cids:
            ors.append({"customerId": {"$in": cids}})
            if len(cids) > 50 and not m:
                hint = [("status", 1), ("createdAt", -1)]  # broad name match: walk newest-first and stop early
        flt["$or"] = ors or [{"_id": None}]
    cur = db().orders.find(flt, ORDER_ROW_FIELDS).sort("createdAt", -1)
    if hint:
        cur = cur.hint(hint)
    docs, total = await asyncio.gather(
        cur.skip((page - 1) * size).limit(size).to_list(None), _count(db().orders, flt, status if not q else "x"))
    return _paged(await order_rows(docs), total, page, size)


def _cancel_check(o: dict, me: Me, active_payments: int, pending_return: bool) -> dict:
    if not me.is_approver:
        return {"ok": False, "reason": "Only the Head of Accounts or the Admin can cancel an order."}
    if o.get("status") != "approved":
        return {"ok": False, "reason": "Only an approved order can be cancelled. Reject a pending one instead."}
    if active_payments:
        return {"ok": False, "reason": f"Void its {active_payments} payment{'' if active_payments == 1 else 's'} first "
                                       "(refund the customer if money changed hands)."}
    if pending_return:
        return {"ok": False, "reason": "Decide its pending return first."}
    return {"ok": True}


@router.get("/orders/{oid}")
@fast
async def order_detail(oid: str, me: Me = Depends(approved_user)):
    d = db()
    o = await d.orders.find_one({"_id": oid})
    if not o:
        raise HTTPException(404, "Order not found.")
    pays, rets = await asyncio.gather(
        d.payments.find({"orderId": oid}).sort("at", 1).to_list(None),
        d.returns.find({"orderId": oid}).sort("createdAt", 1).to_list(None))
    row = (await order_rows([o]))[0]
    row.update({"lines": o.get("lines") or [], "note": o.get("note", ""), "decision": o.get("decision")})
    if o.get("cancellation"):
        row["cancellation"] = o["cancellation"]
    live, approved_back = {}, {}
    for r in rets:
        for l in r.get("lines") or []:
            k = (oid, l["idx"])
            if r.get("status") in ("pending", "approved"):
                live[k] = live.get(k, 0) + l["qty"]
            if r.get("status") == "approved":
                approved_back[k] = approved_back.get(k, 0) + l["qty"]
    lines = o.get("lines") or []
    return {
        "order": row,
        "payments": [out(p) for p in pays],
        "returns": [{"id": r["_id"], "no": r.get("no"), "total": _r2(r.get("total")), "status": r.get("status"),
                     "createdAt": r.get("createdAt"), "reason": r.get("reason", "")} for r in rets],
        "remaining": _remaining(o, live),
        "unsoldQty": sum(int(l["qty"]) - int(approved_back.get((oid, i), 0)) for i, l in enumerate(lines)),
        "canCancel": _cancel_check(o, me, sum(1 for p in pays if not p.get("voided")),
                                   any(r.get("status") == "pending" for r in rets)),
    }


# ---------- returns ----------
@router.get("/returns")
@fast
async def returns(page: int = 1, size: int = 50, me: Me = Depends(approved_user)):
    page, size = _pager(page, size)
    proj = {"lines": 0, "decision": 0, "cancellation": 0}
    docs, total = await asyncio.gather(
        db().returns.find(_status_filter("all"), proj).sort("createdAt", -1).skip((page - 1) * size).limit(size).to_list(None),
        db().returns.estimated_document_count())
    return _paged(await return_rows(docs), total, page, size)


@router.get("/returns/{rid}")
@fast
async def return_detail(rid: str, me: Me = Depends(approved_user)):
    r = await db().returns.find_one({"_id": rid})
    if not r:
        raise HTTPException(404, "Return not found.")
    row = (await return_rows([r]))[0]
    o = await db().orders.find_one({"_id": r.get("orderId")}, {"status": 1})
    row.update({"lines": r.get("lines") or [], "decision": r.get("decision"), "orderStatus": o.get("status") if o else None})
    if r.get("cancellation"):
        row["cancellation"] = r["cancellation"]
    return row


# ---------- expenses ----------
@router.get("/expenses/summary")
@fast
async def expenses_summary(me: Me = Depends(approved_user)):
    d = db()
    by_type_rows, by_cust = await asyncio.gather(
        (await d.expenses.aggregate([{"$match": {"status": "approved"}},
                                     {"$group": {"_id": "$type", "s": {"$sum": "$amount"}}}])).to_list(None),
        (await d.expenses.aggregate([
            {"$match": {"customerId": {"$gt": ""}, "type": "customer"}},
            {"$group": {"_id": "$customerId", "count": {"$sum": 1},
                        "approved": {"$sum": {"$cond": [{"$eq": ["$status", "approved"]}, "$amount", 0]}},
                        "pending": {"$sum": {"$cond": [{"$eq": ["$status", "pending"]}, "$amount", 0]}}}},
            {"$sort": {"approved": -1, "_id": 1}}, {"$limit": 200}])).to_list(None))
    bt = {r["_id"]: _r2(r["s"]) for r in by_type_rows}
    names = await _customer_names(r["_id"] for r in by_cust)
    return {
        "byType": {"customer": bt.get("customer", 0), "employee": bt.get("employee", 0), "business": bt.get("business", 0)},
        "byCustomer": [{"customerId": r["_id"], "name": _cname(names, r["_id"]), "approved": _r2(r["approved"]),
                        "pending": _r2(r["pending"]), "count": r["count"]} for r in by_cust],
    }


@router.get("/expenses")
@fast
async def expenses(status: str = "all", page: int = 1, size: int = 50, me: Me = Depends(approved_user)):
    page, size = _pager(page, size)
    flt = _status_filter(status)
    docs, total = await asyncio.gather(
        db().expenses.find(flt).sort("createdAt", -1).skip((page - 1) * size).limit(size).to_list(None),
        _count(db().expenses, flt, status))
    return _paged(await expense_rows(docs), total, page, size)


@router.get("/expenses/{eid}")
@fast
async def expense_detail(eid: str, me: Me = Depends(approved_user)):
    e = await db().expenses.find_one({"_id": eid})
    if not e:
        raise HTTPException(404, "Expense not found.")
    return (await expense_rows([e]))[0]


# ---------- approvals ----------
@router.get("/approvals")
@fast
async def approvals(me: Me = Depends(approved_user)):
    """Pending items, newest first, at most APPROVALS_CAP of each kind; `counts` has the full totals."""
    d = db()
    pend = {"status": "pending"}
    cap = APPROVALS_CAP
    exps, ords, rets, chs, *counts = await asyncio.gather(
        d.expenses.find(pend).sort("createdAt", -1).limit(cap).to_list(None),
        d.orders.find(pend, {**ORDER_ROW_FIELDS}).sort("createdAt", -1).limit(cap).to_list(None),
        d.returns.find(pend, {"lines": 0, "decision": 0}).sort("createdAt", -1).limit(cap).to_list(None),
        _pending_changes(cap),
        d.expenses.count_documents(pend), d.orders.count_documents(pend),
        d.returns.count_documents(pend), d.changes.count_documents(pend))
    orows = await order_rows(ords, with_issues=True)
    for o, r in zip(ords, orows):
        r["lineCount"] = len(o.get("lines") or [])
    return {"expenses": await expense_rows(exps), "orders": orows, "returns": await return_rows(rets), "changes": chs,
            "counts": dict(zip(("expenses", "orders", "returns", "changes"), counts))}


# ---------- inventory and branches ----------
@router.get("/inventory")
@fast
async def inventory(me: Me = Depends(approved_user)):
    d = db()
    brs, prods, st, chs = await asyncio.gather(
        d.branches.find().sort("name", 1).to_list(None),
        d.products.find().sort("name", 1).to_list(None),
        d.stock.find({}, {"_id": 0, "branchId": 1, "productId": 1, "qty": 1}).to_list(None),
        _pending_changes())
    return {"branches": [out(b) for b in brs], "products": [out(p) for p in prods], "stock": st, "pendingChanges": chs}


@router.get("/stock-log")
@fast
async def stock_log(productId: str = "", limit: int = Query(60, ge=1, le=300), me: Me = Depends(approved_user)):
    flt = {"productId": productId} if productId and productId != "all" else {}
    return [out(x) for x in await db().stock_log.find(flt).sort("at", -1).limit(limit).to_list(None)]


@router.get("/branches")
@fast
async def branches(me: Me = Depends(approved_user)):
    d = db()
    brs, st, cu = await asyncio.gather(
        d.branches.find().sort("name", 1).to_list(None),
        (await d.stock.aggregate([{"$match": {"qty": {"$gt": 0}}},
                                  {"$group": {"_id": "$branchId", "n": {"$sum": 1}, "u": {"$sum": "$qty"}}}])).to_list(None),
        (await d.customers.aggregate([{"$unwind": "$branchIds"},
                                      {"$group": {"_id": "$branchIds", "n": {"$sum": 1}}}])).to_list(None))
    st_by = {r["_id"]: r for r in st}
    cu_by = {r["_id"]: r["n"] for r in cu}
    return [{"id": b["_id"], "name": b["name"], "city": b.get("city", ""),
             "productsStocked": st_by.get(b["_id"], {}).get("n", 0), "unitsInStock": st_by.get(b["_id"], {}).get("u", 0),
             "customers": cu_by.get(b["_id"], 0)} for b in brs]


# ---------- reports ----------
async def ageing_rows() -> list[dict]:
    now = now_ms()
    days = {"$floor": {"$divide": [{"$subtract": [now, "$dueAt"]}, DAY]}}

    def bucket(lo, hi):
        cond = [{"$gte": ["$$d", lo]} if lo is not None else True, {"$lte": ["$$d", hi]} if hi is not None else True]
        return {"$sum": {"$let": {"vars": {"d": days}, "in": {"$cond": [{"$and": cond}, "$outstanding", 0]}}}}

    rows = await (await db().orders.aggregate([
        {"$match": OPEN},
        {"$group": {"_id": "$customerId", "cur": bucket(None, 0), "b1": bucket(1, 30), "b2": bucket(31, 60),
                    "b3": bucket(61, None), "total": {"$sum": "$outstanding"}}},
    ], hint=OPEN_HINT)).to_list(None)
    names = await _customer_names(r["_id"] for r in rows)
    res = [{"customerId": r["_id"], "name": _cname(names, r["_id"]),
            **{k: _r2(r[k]) for k in ("cur", "b1", "b2", "b3", "total")}} for r in rows]
    res.sort(key=lambda r: (-r["b3"], -r["b2"], -r["total"]))
    return res


@router.get("/reports/ageing")
@fast
async def ageing(me: Me = Depends(approved_user)):
    rows = await ageing_rows()
    return {"rows": rows, "totals": {k: _r2(sum(r[k] for r in rows)) for k in ("cur", "b1", "b2", "b3", "total")}}
