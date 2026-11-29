"""Everything an approved team member can see, in one request.

The original page subscribed to every collection; the frontend polls this
endpoint instead and derives the dashboard figures from it.
"""
from fastapi import APIRouter, Depends

from ..auth import Me, approved_user
from .. import assistant
from ..db import db, out

router = APIRouter(tags=["data"])


async def _all(name: str, sort=None, limit: int | None = None) -> list[dict]:
    cur = db()[name].find()
    if sort:
        cur = cur.sort(*sort)
    if limit:
        cur = cur.limit(limit)
    return [out(d) for d in await cur.to_list(None)]


@router.get("/snapshot")
async def snapshot(me: Me = Depends(approved_user)):
    users = await db().users.find({}, {"password_hash": 0}).to_list(None)
    if me.is_admin:
        staff = [out(u) for u in users]
    else:
        staff = [{"id": u["_id"], "username": u["username"], "role": u.get("role"),
                  "status": u.get("status")} for u in users]
    return {
        "branches": await _all("branches"),
        "products": await _all("products"),
        "stock": await _all("stock"),
        "customers": await _all("customers"),
        "orders": await _all("orders"),
        "payments": await _all("payments"),
        "expenses": await _all("expenses"),
        "changes": await _all("changes"),
        "returns": await _all("returns"),
        "stockLog": await _all("stock_log", ("at", -1), 300),
        "staff": staff,
        "assistantEnabled": assistant.is_ready(await assistant.load()),
    }
