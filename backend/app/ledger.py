"""Receivables maths shared by validation, approvals and the assistant.

Mirrors frontend/lib/derive.ts, which does the same sums for display.
"""
from datetime import datetime, timezone

from pymongo.asynchronous.client_session import AsyncClientSession

from .config import get_settings
from .db import db, now_ms

DAY = 86_400_000


def _num(v) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def invoice_for(order: dict, payments: list[dict], returns: list[dict], now: int) -> dict:
    paid = sum(_num(p["amount"]) for p in payments if p["orderId"] == order["_id"] and not p.get("voided"))
    credited = sum(_num(r["total"]) for r in returns
                   if r["orderId"] == order["_id"] and r.get("status") == "approved")
    total = _num(order.get("total"))
    # Round to paise so float noise (e.g. 3 x 33.33 against 99.99) can't leave an invoice "open" at Rs 0.
    outstanding = max(round(total - paid - credited, 2), 0)
    issued = order["decision"]["at"]
    due = issued + int(order.get("dueDays") or 0) * DAY
    return {"order": order, "paid": paid, "credited": credited, "out": outstanding,
            "refund": max(round(paid + credited - total, 2), 0), "issued": issued, "due": due,
            "overdue": outstanding > 0 and due < now}


async def invoices(customer_id: str | None = None, session: AsyncClientSession | None = None) -> list[dict]:
    q: dict = {"status": "approved"}
    if customer_id:
        q["customerId"] = customer_id
    orders = await db().orders.find(q, session=session).to_list(None)
    ids = [o["_id"] for o in orders]
    payments = await db().payments.find({"orderId": {"$in": ids}, "voided": None}, session=session).to_list(None)
    returns = await db().returns.find({"orderId": {"$in": ids}, "status": "approved"}, session=session).to_list(None)
    now = now_ms()
    inv = [invoice_for(o, payments, returns, now) for o in orders]
    return sorted(inv, key=lambda i: i["due"])


async def credit_issues(customer: dict, extra_total: float, session: AsyncClientSession | None = None) -> list[str]:
    inv = await invoices(customer["_id"], session)
    credit = sum(i["out"] for i in inv)
    overdue = sum(i["out"] for i in inv if i["overdue"])
    limit = _num(customer.get("creditLimit"))
    issues = []
    if limit > 0 and credit + extra_total > limit:
        issues.append(f"This order would take their credit to {rs(credit + extra_total)}, above their limit of {rs(limit)}.")
    if overdue > 0:
        issues.append(f"{rs(overdue)} is already overdue.")
    return issues


def rs(n: float) -> str:
    n = round(_num(n), 2)
    s = f"{n:,.2f}".rstrip("0").rstrip(".")
    return "Rs " + _indian_grouping(s)


def _indian_grouping(s: str) -> str:
    # 1,234,567 -> 12,34,567 (en-IN), as the original page displayed amounts.
    neg = s.startswith("-")
    s = s.lstrip("-")
    whole, _, frac = s.replace(",", "").partition(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        whole = ",".join(parts + [tail])
    return ("-" if neg else "") + whole + ("." + frac if frac else "")


def _fd(ms: int | None) -> str:
    if not ms:
        return "none"
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%d %b %Y")


async def data_snapshot() -> str:
    """Plain-text summary of the books, given to the assistant as context."""
    d = db()
    branches = await d.branches.find().to_list(None)
    bname = {b["_id"]: b["name"] for b in branches}
    customers = await d.customers.find().sort("_id", 1).to_list(200)
    products = await d.products.find().sort("name", 1).to_list(200)
    stock = {(s["branchId"], s["productId"]): s["qty"] for s in await d.stock.find().to_list(None)}
    expenses = await d.expenses.find().to_list(None)
    inv = await invoices()

    lines = [f"Currency: {get_settings().currency_label}.",
             "Branches: " + (", ".join(b["name"] for b in branches) or "none"), "Customers:"]
    for c in customers:
        ci = [i for i in inv if i["order"]["customerId"] == c["_id"]]
        open_ = [i for i in ci if i["out"] > 0]
        brs = set(c.get("branchIds") or []) | {i["order"]["branchId"] for i in ci}
        ex = [e for e in expenses if e["type"] == "customer" and e.get("customerId") == c["_id"]]
        lines.append(
            f"- {c['_id']} {c['name']}, phone {c['phone']}; "
            f"branches {'/'.join(bname.get(b, 'Removed branch') for b in brs) or 'none'}; "
            f"credit outstanding {sum(i['out'] for i in ci):g}; "
            f"overdue {sum(i['out'] for i in ci if i['overdue']):g}; "
            f"next due {_fd(open_[0]['due']) if open_ else 'none'}; "
            f"usual cycle {str(c['cycleDays']) + ' days' if c.get('cycleDays') else 'not set'}; "
            f"approved expenditure on customer {sum(_num(e['amount']) for e in ex if e.get('status') == 'approved'):g}; "
            f"pending {sum(_num(e['amount']) for e in ex if e.get('status') == 'pending'):g}")
    lines.append("Stock (product: branch qty):")
    for p in products:
        per = ", ".join(f"{b['name']} {stock.get((b['_id'], p['_id']), 0)}" for b in branches)
        lines.append(f"- {p['name']} ({p.get('sku') or 'no sku'}, price {p.get('price', 0):g}): {per}")

    def by_type(t):
        return sum(_num(e["amount"]) for e in expenses if e["type"] == t and e.get("status") == "approved")

    lines.append(f"Approved expenses: customers {by_type('customer'):g}, employees {by_type('employee'):g}, "
                 f"general {by_type('business'):g}.")
    pend_o = await d.orders.count_documents({"status": "pending"})
    pend_c = await d.changes.count_documents({"status": "pending"})
    pend_r = await d.returns.count_documents({"status": "pending"})
    pend_e = sum(1 for e in expenses if e.get("status") == "pending")
    lines.append(f"Pending approvals: {pend_e} expenses, {pend_o} sales orders, {pend_c} inventory changes, {pend_r} returns.")
    return "\n".join(lines)[:40000]
