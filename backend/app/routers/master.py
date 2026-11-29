"""Branches, customers, products and stock (including inventory change requests)."""
from typing import Callable

from fastapi import APIRouter, Depends, HTTPException
from pymongo import UpdateOne
from pymongo.asynchronous.client_session import AsyncClientSession

from ..auth import Me, admin, approved_user, approver
from ..db import db, new_id, next_number, now_ms, out, txn
from ..ledger import rs
from ..schemas import BranchIn, CustomerIn, NoteIn, ProductIn, StockIn

router = APIRouter(tags=["master data"])


# ---------- stock helpers (used by orders and returns too) ----------
def stock_id(branch_id: str, product_id: str) -> str:
    return f"{branch_id}__{product_id}"


async def log_stock(s: AsyncClientSession, b: str, p: str, before: int, after: int, kind: str,
                    reason: str, ref: str, by: str) -> None:
    await db().stock_log.insert_one({
        "_id": new_id("sl_"), "branchId": b, "productId": p, "before": before, "after": after,
        "delta": after - before, "kind": kind, "reason": reason or "", "ref": ref or "", "by": by,
        "at": now_ms()}, session=s)


async def set_stock(s: AsyncClientSession, b: str, p: str, qty: int, kind: str, reason: str,
                    by: str, ref: str = "") -> None:
    cur = await db().stock.find_one({"_id": stock_id(b, p)}, session=s)
    before = int(cur["qty"]) if cur else 0
    await db().stock.update_one({"_id": stock_id(b, p)},
                                {"$set": {"branchId": b, "productId": p, "qty": qty}},
                                upsert=True, session=s)
    if qty != before:
        await log_stock(s, b, p, before, qty, kind, reason, ref, by)


async def move_stock(s: AsyncClientSession, b: str, lines: list[tuple[str, int]], kind: str, reason: str,
                     by: str, ref: str, short: Callable[[str, int, int], HTTPException] | None = None) -> None:
    """Apply several stock moves at one branch in a few round trips.

    `lines` is [(productId, delta)]; a product may appear more than once. Removals
    never take stock below zero: `short(productId, have, needed)` builds the error
    (default "Not enough stock."). One stock-log entry is written per line, in order,
    with running before/after values, as if each line were applied in turn.
    """
    d = db()
    if not lines:
        return
    pids = list(dict.fromkeys(p for p, _ in lines))
    net: dict[str, int] = {}
    need: dict[str, int] = {}
    for p, delta in lines:
        net[p] = net.get(p, 0) + delta
        if delta < 0:
            need[p] = need.get(p, 0) - delta
    have = {st["productId"]: int(st["qty"]) for st in
            await d.stock.find({"_id": {"$in": [stock_id(b, p) for p in pids]}}, {"productId": 1, "qty": 1},
                               session=s).to_list(None)}

    def fail(p: str) -> HTTPException:
        return short(p, have.get(p, 0), need.get(p, 0)) if short else HTTPException(409, "Not enough stock.")

    # Check every line first (running totals, in line order), so nothing is written on failure.
    run = dict(have)
    for p, delta in lines:
        run[p] = run.get(p, 0) + delta
        if run[p] < 0:
            raise fail(p)
    for p in pids:
        n = net[p]
        if n < 0:
            r = await d.stock.update_one({"_id": stock_id(b, p), "qty": {"$gte": -n}}, {"$inc": {"qty": n}}, session=s)
            if r.matched_count == 0:
                raise fail(p)
    adds = [UpdateOne({"_id": stock_id(b, p)}, {"$inc": {"qty": net[p]},
                                                 "$setOnInsert": {"branchId": b, "productId": p}}, upsert=True)
            for p in pids if net[p] > 0]
    if adds:
        await d.stock.bulk_write(adds, ordered=False, session=s)
    at, run, logs = now_ms(), dict(have), []
    for p, delta in lines:
        before = run.get(p, 0)
        run[p] = before + delta
        logs.append({"_id": new_id("sl_"), "branchId": b, "productId": p, "before": before, "after": run[p],
                     "delta": delta, "kind": kind, "reason": reason or "", "ref": ref or "", "by": by, "at": at})
    await d.stock_log.insert_many(logs, ordered=True, session=s)


async def _branch(bid: str, s=None) -> dict:
    b = await db().branches.find_one({"_id": bid}, session=s)
    if not b:
        raise HTTPException(404, "That branch no longer exists.")
    return b


async def _product(pid: str, s=None) -> dict:
    p = await db().products.find_one({"_id": pid}, session=s)
    if not p:
        raise HTTPException(404, "That product no longer exists.")
    return p


# ---------- branches ----------
@router.post("/branches")
async def add_branch(body: BranchIn, me: Me = Depends(admin)):
    doc = {"_id": new_id("b_"), "name": body.name, "city": body.city, "createdAt": now_ms()}
    await db().branches.insert_one(doc)
    return out(doc)


@router.delete("/branches/{bid}")
async def remove_branch(bid: str, me: Me = Depends(admin)):
    await _branch(bid)
    if await db().orders.find_one({"branchId": bid, "status": "pending"}):
        raise HTTPException(409, "This branch has sales orders waiting for approval. Decide them first.")

    async def run(s):
        await db().stock.delete_many({"branchId": bid}, session=s)
        await db().branches.delete_one({"_id": bid}, session=s)
    await txn(run)
    return {"ok": True}


# ---------- customers ----------
async def _valid_branches(ids: list[str]) -> list[str]:
    ids = list(dict.fromkeys(ids))
    found = {b["_id"] for b in await db().branches.find({"_id": {"$in": ids}}).to_list(None)}
    return [i for i in ids if i in found]


@router.post("/customers")
async def add_customer(body: CustomerIn, me: Me = Depends(approved_user)):
    data = body.model_dump()
    data["branchIds"] = await _valid_branches(body.branchIds)
    doc = {"_id": await next_number("AX"), **data, "createdBy": me.id, "createdAt": now_ms()}
    await db().customers.insert_one(doc)
    return out(doc)


@router.patch("/customers/{cid}")
async def edit_customer(cid: str, body: CustomerIn, me: Me = Depends(approved_user)):
    cur = await db().customers.find_one({"_id": cid})
    if not cur:
        raise HTTPException(404, "Customer not found.")
    if not me.is_approver and (float(cur.get("creditLimit") or 0) != body.creditLimit
                               or int(cur.get("termsDays") or 0) != body.termsDays):
        raise HTTPException(403, "Only the Head of Accounts or the Admin can change a customer's credit limit or terms.")
    data = body.model_dump()
    data["branchIds"] = await _valid_branches(body.branchIds)
    await db().customers.update_one({"_id": cid}, {"$set": data})
    return out(await db().customers.find_one({"_id": cid}))


# ---------- products and stock ----------
async def _request(me: Me, doc: dict) -> dict:
    doc.update({"_id": new_id("c_"), "createdBy": me.id, "createdAt": now_ms(), "status": "pending", "decision": None})
    await db().changes.insert_one(doc)
    return {"requested": True, "change": out(doc)}


@router.post("/products")
async def add_product(body: ProductIn, me: Me = Depends(approved_user)):
    data = body.model_dump()
    pid = new_id("p_")
    if not me.is_approver:
        return await _request(me, {"kind": "product-add", "productId": pid, "data": data,
                                   "summary": f"Add product {data['name']} at {rs(data['price'])}"})
    doc = {"_id": pid, **data, "createdBy": me.id, "createdAt": now_ms()}
    await db().products.insert_one(doc)
    return {"requested": False, "product": out(doc)}


@router.patch("/products/{pid}")
async def edit_product(pid: str, body: ProductIn, me: Me = Depends(approved_user)):
    await _product(pid)
    data = body.model_dump()
    if not me.is_approver:
        return await _request(me, {"kind": "product-edit", "productId": pid, "data": data,
                                   "summary": f"Edit product {data['name']} at {rs(data['price'])}"})
    await db().products.update_one({"_id": pid}, {"$set": data})
    return {"requested": False, "product": out(await db().products.find_one({"_id": pid}))}


@router.put("/stock")
async def put_stock(body: StockIn, me: Me = Depends(approved_user)):
    b = await _branch(body.branchId)
    p = await _product(body.productId)
    if not me.is_approver:
        cur = await db().stock.find_one({"_id": stock_id(b["_id"], p["_id"])})
        before = int(cur["qty"]) if cur else 0
        return await _request(me, {
            "kind": "stock-set", "branchId": b["_id"], "productId": p["_id"], "qty": body.qty,
            "reason": body.reason,
            "summary": f"Set {p['name']} at {b['name']} from {before} to {body.qty}"
                       + (f" ({body.reason})" if body.reason else "")})

    async def run(s):
        await set_stock(s, b["_id"], p["_id"], body.qty, "manual", body.reason, me.id)
    await txn(run)
    return {"requested": False}


# ---------- inventory change requests ----------
@router.post("/changes/{cid}/approve")
async def approve_change(cid: str, me: Me = Depends(approver)):
    async def run(s):
        c = await db().changes.find_one({"_id": cid}, session=s)
        if not c:
            raise HTTPException(404, "Change request not found.")
        if c["status"] != "pending":
            raise HTTPException(409, "Already decided.")
        if c["kind"] == "product-add":
            await db().products.insert_one({"_id": c["productId"], **c["data"], "createdBy": c["createdBy"],
                                            "createdAt": c["createdAt"]}, session=s)
        elif c["kind"] == "product-edit":
            await _product(c["productId"], s)
            await db().products.update_one({"_id": c["productId"]}, {"$set": c["data"]}, session=s)
        elif c["kind"] == "stock-set":
            await _branch(c["branchId"], s)
            await _product(c["productId"], s)
            await set_stock(s, c["branchId"], c["productId"], int(c["qty"]), "request", c.get("reason", ""), c["createdBy"])
        await db().changes.update_one({"_id": cid}, {"$set": {
            "status": "approved", "decision": {"by": me.id, "at": now_ms(), "note": ""}}}, session=s)
    await txn(run)
    return {"ok": True}


@router.post("/changes/{cid}/reject")
async def reject_change(cid: str, body: NoteIn, me: Me = Depends(approver)):
    r = await db().changes.update_one({"_id": cid, "status": "pending"}, {"$set": {
        "status": "rejected", "decision": {"by": me.id, "at": now_ms(), "note": body.note}}})
    if not r.matched_count:
        raise HTTPException(409, "Already decided.")
    return {"ok": True}
