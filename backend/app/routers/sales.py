"""Sales orders, payments, and returns / credit notes."""
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse

from ..auth import Me, approved_user, approver
from ..db import db, new_id, next_number, now_ms, out, txn
from ..ledger import ZERO_MONEY, credit_issues, money_fields, order_sums, sync_order
from ..schemas import ApproveOrderIn, CancelOrderIn, NoteIn, OrderIn, PaymentIn, ReasonIn, ReturnIn
from .master import move_stock

router = APIRouter(tags=["sales"])


def _decision(me: Me, note: str = "") -> dict:
    return {"by": me.id, "at": now_ms(), "note": note}


# ---------- orders ----------
@router.post("/orders")
async def create_order(body: OrderIn, me: Me = Depends(approved_user)):
    d = db()
    if not await d.customers.find_one({"_id": body.customerId}):
        raise HTTPException(404, "Customer not found.")
    if not await d.branches.find_one({"_id": body.branchId}):
        raise HTTPException(404, "Branch not found.")
    pids = [l.productId for l in body.lines]
    prods = {p["_id"]: p for p in await d.products.find({"_id": {"$in": pids}}).to_list(None)}
    lines = []
    for l in body.lines:
        p = prods.get(l.productId)
        if not p:
            raise HTTPException(404, "One of the products no longer exists.")
        lines.append({"productId": p["_id"], "name": p["name"], "unit": p.get("unit") or "",
                      "qty": l.qty, "price": round(l.price, 2)})
    doc = {"_id": new_id("o_"), "no": await next_number("SO"), "customerId": body.customerId,
           "branchId": body.branchId, "lines": lines,
           "total": round(sum(l["qty"] * l["price"] for l in lines), 2),
           "dueDays": body.dueDays, "note": body.note, "createdBy": me.id, "createdAt": now_ms(),
           "status": "pending", "decision": None, **ZERO_MONEY}
    await d.orders.insert_one(doc)
    return out(doc)


@router.post("/orders/{oid}/approve")
async def approve_order(oid: str, body: ApproveOrderIn, me: Me = Depends(approver)):
    """Approve: issue the invoice and deduct stock at the branch, all or nothing."""
    d = db()

    async def run(s):
        o = await d.orders.find_one({"_id": oid}, session=s)
        if not o:
            raise HTTPException(404, "Order not found.")
        if o["status"] != "pending":
            raise HTTPException(409, "This order was already decided.")
        c = await d.customers.find_one({"_id": o["customerId"]}, session=s)
        if not c:
            raise HTTPException(404, "The customer on this order no longer exists.")
        branch = await d.branches.find_one({"_id": o["branchId"]}, session=s)
        if not branch:
            raise HTTPException(404, "The branch on this order no longer exists.")
        if not body.force:
            issues = await credit_issues(c, o["total"], s)
            if issues:
                return {"needsConfirm": True, "issues": issues}
        names = {l["productId"]: l["name"] for l in o["lines"]}

        def short(pid, have, needed):
            return HTTPException(409, f"Not enough {names[pid]} at {branch['name']}: {have} in stock, "
                                      f"{needed} needed. Add stock first.")
        await move_stock(s, o["branchId"], [(l["productId"], -l["qty"]) for l in o["lines"]], kind="order",
                         reason=f"Sale to {c['name']}", by=me.id, ref=o["no"], short=short)
        await sync_order(s, o, set_={"status": "approved", "decision": _decision(me)})
        await d.customers.update_one({"_id": c["_id"]}, {"$addToSet": {"branchIds": o["branchId"]}}, session=s)
        return {"ok": True, "no": o["no"], "branch": branch["name"]}

    res = await txn(run)
    if res.get("needsConfirm"):
        return JSONResponse(status_code=409, content={"detail": "Credit check", **res})
    return res


@router.post("/orders/{oid}/reject")
async def reject_order(oid: str, body: NoteIn, me: Me = Depends(approver)):
    # A pending order has no payments or credit notes, so its money fields are all zero.
    r = await db().orders.update_one({"_id": oid, "status": "pending"},
                                     {"$set": {"status": "rejected", "decision": _decision(me, body.note),
                                               **ZERO_MONEY}})
    if not r.matched_count:
        raise HTTPException(409, "This order was already decided.")
    return {"ok": True}


# ---------- payments ----------
@router.post("/payments")
async def record_payment(body: PaymentIn, me: Me = Depends(approved_user)):
    async def run(s):
        o = await db().orders.find_one({"_id": body.orderId}, session=s)
        if not o or o["status"] != "approved":
            raise HTTPException(404, "Payments can only be recorded against an approved order.")
        if "outstanding" in o:
            outstanding = o["outstanding"]
        else:  # not backfilled yet
            outstanding = money_fields(o, *await order_sums(o["_id"], s))["outstanding"]
        if body.amount > outstanding + 0.005:
            raise HTTPException(400, f"That is more than the outstanding Rs {outstanding:,.2f}.")
        doc = {"_id": new_id("pay_"), "orderId": o["_id"], "customerId": o["customerId"],
               "amount": round(body.amount, 2), "method": body.method, "note": body.note,
               "at": now_ms(), "by": me.id}
        await db().payments.insert_one(doc, session=s)
        # Writing the order also makes two simultaneous payments conflict, so one retries.
        await sync_order(s, o, inc={"paymentsRev": 1})
        return out(doc)
    return await txn(run)


# ---------- returns ----------
async def _returned_qty(s, order_id: str, statuses: tuple[str, ...], exclude: str | None = None) -> dict[int, int]:
    """Returned quantity per order line index, over the order's returns in `statuses`."""
    rs_ = await db().returns.find({"orderId": order_id, "status": {"$in": list(statuses)}}, {"lines": 1},
                                  session=s).to_list(None)
    per: dict[int, int] = {}
    for r in rs_:
        if r["_id"] != exclude:
            for l in r["lines"]:
                per[l["idx"]] = per.get(l["idx"], 0) + l["qty"]
    return per


@router.post("/returns")
async def create_return(body: ReturnIn, me: Me = Depends(approved_user)):
    async def run(s):
        o = await db().orders.find_one({"_id": body.orderId}, session=s)
        if not o or o["status"] != "approved":
            raise HTTPException(404, "Returns can only be raised against an approved order.")
        lines, seen = [], set()
        returned = await _returned_qty(s, o["_id"], ("pending", "approved"))
        for l in body.lines:
            if l.idx >= len(o["lines"]) or l.idx in seen:
                raise HTTPException(400, "Invalid order line.")
            seen.add(l.idx)
            ol = o["lines"][l.idx]
            left = ol["qty"] - returned.get(l.idx, 0)
            if l.qty > left:
                raise HTTPException(400, f"Return quantity for {ol['name']} must be a whole number up to {left}.")
            lines.append({"idx": l.idx, "productId": ol["productId"], "name": ol["name"],
                          "unit": ol.get("unit", ""), "qty": l.qty, "price": ol["price"]})
        doc = {"_id": new_id("r_"), "no": await next_number("CN", s), "orderId": o["_id"],
               "customerId": o["customerId"], "branchId": o["branchId"], "lines": lines,
               "total": round(sum(l["qty"] * l["price"] for l in lines), 2), "restock": body.restock,
               "reason": body.reason, "createdBy": me.id, "createdAt": now_ms(),
               "status": "pending", "decision": None}
        await db().returns.insert_one(doc, session=s)
        await db().orders.update_one({"_id": o["_id"]}, {"$inc": {"returnsRev": 1}}, session=s)
        return out(doc)
    return await txn(run)


@router.post("/returns/{rid}/approve")
async def approve_return(rid: str, me: Me = Depends(approver)):
    """Approve: the credit note reduces the invoice, and the goods go back in stock if chosen."""
    d = db()

    async def run(s):
        r = await d.returns.find_one({"_id": rid}, session=s)
        if not r:
            raise HTTPException(404, "Return not found.")
        if r["status"] != "pending":
            raise HTTPException(409, "This return was already decided.")
        o = await d.orders.find_one({"_id": r["orderId"]}, session=s)
        others = await _returned_qty(s, o["_id"], ("approved",), exclude=rid)
        for l in r["lines"]:
            if others.get(l["idx"], 0) + l["qty"] > o["lines"][l["idx"]]["qty"]:
                raise HTTPException(409, f"Another return already covers some of these items on {o['no']}. "
                                         "Reject this one and raise it again.")
        if r["restock"] and await d.branches.find_one({"_id": r["branchId"]}, session=s):
            c = await d.customers.find_one({"_id": r["customerId"]}, session=s)
            await move_stock(s, r["branchId"], [(l["productId"], l["qty"]) for l in r["lines"]], kind="return",
                             reason=f"Returned by {c['name'] if c else 'customer'}", by=me.id, ref=r["no"])
        await d.returns.update_one({"_id": rid}, {"$set": {"status": "approved", "decision": _decision(me)}}, session=s)
        await sync_order(s, o, inc={"returnsRev": 1})
        return {"ok": True, "no": r["no"], "restocked": r["restock"]}
    return await txn(run)


@router.post("/returns/{rid}/reject")
async def reject_return(rid: str, body: NoteIn, me: Me = Depends(approver)):
    r = await db().returns.update_one({"_id": rid, "status": "pending"},
                                      {"$set": {"status": "rejected", "decision": _decision(me, body.note)}})
    if not r.matched_count:
        raise HTTPException(409, "This return was already decided.")
    return {"ok": True}


# ---------- reversals ----------
# Nothing is deleted. A reversal marks the record with who, when and why, and
# moves stock back where needed, so the history stays complete for audit.
def _reversal(me: Me, reason: str, **extra) -> dict:
    return {"by": me.id, "at": now_ms(), "reason": reason, **extra}


@router.post("/payments/{pid}/void")
async def void_payment(pid: str, body: ReasonIn, me: Me = Depends(approver)):
    """Void a payment recorded by mistake. The invoice's outstanding amount goes back up."""
    async def run(s):
        p = await db().payments.find_one({"_id": pid}, session=s)
        if not p:
            raise HTTPException(404, "Payment not found.")
        if p.get("voided"):
            raise HTTPException(409, "This payment was already voided.")
        await db().payments.update_one({"_id": pid}, {"$set": {"voided": _reversal(me, body.reason)}}, session=s)
        await sync_order(s, p["orderId"], inc={"paymentsRev": 1})
        return {"ok": True}
    return await txn(run)


@router.post("/orders/{oid}/cancel")
async def cancel_order(oid: str, body: CancelOrderIn, me: Me = Depends(approver)):
    """Cancel an approved order: the invoice is withdrawn and, if chosen, the goods go back in stock."""
    d = db()

    async def run(s):
        o = await d.orders.find_one({"_id": oid}, session=s)
        if not o:
            raise HTTPException(404, "Order not found.")
        if o["status"] != "approved":
            raise HTTPException(409, "Only an approved order can be cancelled. Reject a pending one instead.")
        if await d.payments.find_one({"orderId": oid, "voided": None}, session=s):
            raise HTTPException(409, f"{o['no']} has payments recorded. Void them first (or refund the customer), then cancel.")
        if await d.returns.find_one({"orderId": oid, "status": "pending"}, session=s):
            raise HTTPException(409, f"{o['no']} has a return waiting for approval. Decide it first.")
        restocked = 0
        if body.restock and await d.branches.find_one({"_id": o["branchId"]}, session=s):
            returned = await _returned_qty(s, oid, ("approved",))  # already handled by credit notes
            moves = [(l["productId"], l["qty"] - returned.get(i, 0)) for i, l in enumerate(o["lines"])]
            moves = [m for m in moves if m[1] > 0]
            await move_stock(s, o["branchId"], moves, kind="reversal",
                             reason=f"Cancelled order: {body.reason}", by=me.id, ref=o["no"])
            restocked = sum(q for _, q in moves)
        await sync_order(s, o, set_={
            "status": "cancelled", "cancellation": _reversal(me, body.reason, restock=body.restock)})
        return {"ok": True, "no": o["no"], "restocked": restocked}
    return await txn(run)


@router.post("/returns/{rid}/cancel")
async def cancel_return(rid: str, body: ReasonIn, me: Me = Depends(approver)):
    """Cancel an approved credit note: the invoice goes back up and restocked goods leave stock again."""
    d = db()

    async def run(s):
        r = await d.returns.find_one({"_id": rid}, session=s)
        if not r:
            raise HTTPException(404, "Credit note not found.")
        if r["status"] != "approved":
            raise HTTPException(409, "Only an approved credit note can be cancelled. Reject a pending one instead.")
        o = await d.orders.find_one({"_id": r["orderId"]}, session=s)
        if not o or o["status"] != "approved":
            raise HTTPException(409, "The order for this credit note is no longer active.")
        if r["restock"] and await d.branches.find_one({"_id": r["branchId"]}, session=s):
            first = {}
            for l in r["lines"]:
                first.setdefault(l["productId"], l)

            def short(pid, have, needed):
                l = first[pid]
                return HTTPException(409, f"Not enough {l['name']} left in stock to take back the {l['qty']} "
                                          "returned units. Correct the stock first.")
            await move_stock(s, r["branchId"], [(l["productId"], -l["qty"]) for l in r["lines"]], kind="reversal",
                             reason=f"Cancelled credit note: {body.reason}", by=me.id, ref=r["no"], short=short)
        await d.returns.update_one({"_id": rid}, {"$set": {"status": "cancelled", "cancellation": _reversal(me, body.reason)}}, session=s)
        await sync_order(s, o, inc={"returnsRev": 1})
        return {"ok": True, "no": r["no"]}
    return await txn(run)
