"""Receivables maths shared by validation and approvals.

Every order stores its own money fields (`paid`, `credited`, `outstanding`,
`refund`, `dueAt`). `sync_order` recomputes them for one order from its
payments and returns and must be called in the same transaction as every
change that affects them. Reads (credit checks, payment validation, lists,
reports) then use the stored fields instead of re-summing history.
"""
from pymongo.asynchronous.client_session import AsyncClientSession

from .db import db, now_ms

DAY = 86_400_000
MONEY_FIELDS = ("paid", "credited", "outstanding", "refund", "dueAt")
# Initial values for a new (pending) order.
ZERO_MONEY = {"paid": 0, "credited": 0, "outstanding": 0, "refund": 0, "dueAt": None}


def _num(v) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def money_fields(order: dict, paid: float, credited: float) -> dict:
    """The stored money fields for `order`, given its non-voided payments and approved returns."""
    paid, credited = round(_num(paid), 2), round(_num(credited), 2)
    total = _num(order.get("total"))
    if order.get("status") != "approved":
        return {"paid": paid, "credited": credited, "outstanding": 0, "refund": 0, "dueAt": None}
    decision = order.get("decision") or {}
    due = int(decision.get("at") or 0) + int(order.get("dueDays") or 0) * DAY
    # Round to paise so float noise (e.g. 3 x 33.33 against 99.99) can't leave an invoice "open" at Rs 0.
    return {"paid": paid, "credited": credited,
            "outstanding": max(round(total - paid - credited, 2), 0),
            "refund": max(round(paid + credited - total, 2), 0),
            "dueAt": due}


async def order_sums(order_id: str, session: AsyncClientSession | None = None) -> tuple[float, float]:
    """(paid, credited) for one order: indexed lookups by orderId only."""
    d = db()
    pays = await d.payments.find({"orderId": order_id, "voided": None}, {"amount": 1},
                                 session=session).to_list(None)
    rets = await d.returns.find({"orderId": order_id, "status": "approved"}, {"total": 1},
                                session=session).to_list(None)
    return sum(_num(p.get("amount")) for p in pays), sum(_num(r.get("total")) for r in rets)


async def sync_order(session: AsyncClientSession, order: dict | str, *, set_: dict | None = None,
                     inc: dict | None = None) -> dict:
    """Recompute and store one order's money fields inside `session`'s transaction.

    `order` is the order document (as read earlier in the same transaction) or its id.
    `set_` holds other fields to change in the same write (e.g. status, decision); they
    are applied before the money fields are computed. `inc` is an optional `$inc`.
    Returns the order as it now stands (money fields included).
    """
    d = db()
    if isinstance(order, str):
        found = await d.orders.find_one({"_id": order}, session=session)
        if not found:
            raise LookupError(f"order {order} not found")
        order = found
    new = {**order, **(set_ or {})}
    paid, credited = await order_sums(new["_id"], session)
    fields = money_fields(new, paid, credited)
    update: dict = {"$set": {**(set_ or {}), **fields}}
    if inc:
        update["$inc"] = inc
    await d.orders.update_one({"_id": new["_id"]}, update, session=session)
    return {**new, **fields}


async def customer_receivable(customer_id: str, session: AsyncClientSession | None = None,
                              now: int | None = None) -> tuple[float, float]:
    """(credit outstanding, overdue) for one customer, from the stored order fields."""
    now = now_ms() if now is None else now
    cur = await db().orders.aggregate([
        {"$match": {"customerId": customer_id, "status": "approved", "outstanding": {"$gt": 0}}},
        {"$group": {"_id": None, "credit": {"$sum": "$outstanding"},
                    "overdue": {"$sum": {"$cond": [{"$lt": ["$dueAt", now]}, "$outstanding", 0]}}}},
    ], session=session)
    rows = await cur.to_list(1)
    if not rows:
        return 0.0, 0.0
    return round(_num(rows[0]["credit"]), 2), round(_num(rows[0]["overdue"]), 2)


async def credit_issues(customer: dict, extra_total: float, session: AsyncClientSession | None = None) -> list[str]:
    credit, overdue = await customer_receivable(customer["_id"], session)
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
