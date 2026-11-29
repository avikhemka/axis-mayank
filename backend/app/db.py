import secrets
import time
from typing import Any, Awaitable, Callable, TypeVar

from pymongo import ASCENDING, DESCENDING, AsyncMongoClient, ReturnDocument, UpdateOne
from pymongo.asynchronous.client_session import AsyncClientSession
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import CollectionInvalid, DuplicateKeyError

from .config import get_settings

T = TypeVar("T")

_client: AsyncMongoClient | None = None


def client() -> AsyncMongoClient:
    global _client
    if _client is None:
        _client = AsyncMongoClient(get_settings().mongo_url, tz_aware=True)
    return _client


def db() -> AsyncDatabase:
    return client()[get_settings().mongo_db]


async def close() -> None:
    global _client
    if _client is not None:
        await _client.close()
        _client = None


def now_ms() -> int:
    return int(time.time() * 1000)


def new_id(prefix: str) -> str:
    return prefix + secrets.token_hex(6)


def out(doc: dict | None) -> dict | None:
    """Mongo document -> API object (`_id` becomes `id`)."""
    if doc is None:
        return None
    d = dict(doc)
    d["id"] = d.pop("_id")
    d.pop("username_lc", None)
    d.pop("password_hash", None)
    return d


async def txn(fn: Callable[[AsyncClientSession], Awaitable[T]]) -> T:
    """Run `fn` inside a multi-document transaction (needs a replica set)."""
    async with client().start_session() as s:
        return await s.with_transaction(fn)


# Human-readable running numbers: SO-1001, EX-1001, CN-1001, AX-1001.
COUNTERS = {"SO": 1000, "EX": 1000, "CN": 1000, "AX": 1000}


async def next_number(key: str, session: AsyncClientSession | None = None) -> str:
    doc = await db().counters.find_one_and_update(
        {"_id": key}, {"$inc": {"seq": 1}}, upsert=True,
        return_document=ReturnDocument.AFTER, session=session,
    )
    return f"{key}-{doc['seq']}"


async def init_db() -> None:
    d = db()
    for key, start in COUNTERS.items():
        await d.counters.update_one({"_id": key}, {"$setOnInsert": {"seq": start}}, upsert=True)
    # Collections must exist before they can be written inside a transaction.
    existing = set(await d.list_collection_names())
    for name in ["users", "branches", "products", "stock", "customers", "orders", "payments",
                 "expenses", "changes", "returns", "stock_log", "chat", "dm_threads",
                 "dm_messages", "counters", "settings", "login_failures", "meta"]:
        if name not in existing:
            try:
                await d.create_collection(name)
            except CollectionInvalid:
                pass  # another worker created it first
    await d.users.create_index("username_lc", unique=True)
    # At most one Admin: makes "the first account becomes Admin" race-free.
    await d.users.create_index("role", name="one_admin", unique=True,
                               partialFilterExpression={"role": "admin"})
    await d.login_failures.create_index("at", expireAfterSeconds=15 * 60)
    await d.login_failures.create_index("key")
    await d.stock.create_index([("branchId", ASCENDING), ("productId", ASCENDING)], unique=True)
    await d.orders.create_index("customerId")
    await d.orders.create_index("status")
    await d.payments.create_index("orderId")
    await d.returns.create_index("orderId")
    await d.expenses.create_index("status")
    await d.stock_log.create_index([("at", DESCENDING)])
    await d.chat.create_index([("ts", DESCENDING)])
    await d.dm_messages.create_index([("thread", ASCENDING), ("ts", DESCENDING)])
    # Read paths (lists, receivables, reports).
    open_ = {"status": "approved", "outstanding": {"$gt": 0}}
    await d.orders.create_index([("customerId", ASCENDING), ("createdAt", DESCENDING)])
    await d.orders.create_index([("status", ASCENDING), ("createdAt", DESCENDING)])
    await d.orders.create_index("no")
    await d.orders.create_index([("dueAt", ASCENDING)], name="open_dueAt", partialFilterExpression=open_)
    await d.orders.create_index([("customerId", ASCENDING), ("dueAt", ASCENDING)],
                                name="open_customer_dueAt", partialFilterExpression=open_)
    await d.payments.create_index([("customerId", ASCENDING), ("at", DESCENDING)])
    await d.returns.create_index([("status", ASCENDING), ("createdAt", DESCENDING)])
    await d.expenses.create_index([("status", ASCENDING), ("createdAt", DESCENDING)])
    await d.expenses.create_index([("customerId", ASCENDING), ("status", ASCENDING)])
    await d.expenses.create_index([("status", ASCENDING), ("decision.at", ASCENDING)])  # spend this month
    await d.changes.create_index([("status", ASCENDING), ("createdAt", DESCENDING)])
    await d.customers.create_index([("createdAt", ASCENDING)])
    await d.stock_log.create_index([("productId", ASCENDING), ("at", DESCENDING)])
    await backfill_order_money_once()


async def backfill_order_money_once(lease_ms: int = 120_000) -> int:
    """Run the backfill in one worker only; the others wait until it has finished.

    A lease in `meta` picks the worker. If its holder dies, the lease expires and a
    waiting worker takes over (running two at once would still be correct, just slower).
    """
    import asyncio

    d = db()
    while await d.orders.find_one({"outstanding": {"$exists": False}}, {"_id": 1}):
        now = now_ms()
        try:
            await d.meta.find_one_and_update({"_id": "backfill-lease", "until": {"$lt": now}},
                                             {"$set": {"until": now + lease_ms}}, upsert=True)
        except DuplicateKeyError:
            await asyncio.sleep(0.2)  # another worker holds it
            continue
        try:
            return await backfill_order_money()
        finally:
            await d.meta.update_one({"_id": "backfill-lease"}, {"$set": {"until": 0}})
    return 0


async def backfill_order_money(batch: int = 5000, parallel: int = 4) -> int:
    """Store the money fields on orders that lack them (data from before they existed).

    Idempotent, and safe when several workers start at once: each write only applies
    while the order still has no `outstanding`, and a live change always recomputes
    from scratch, so neither can overwrite the other with stale numbers.
    About 2.5 s for 50k orders. Returns the number of orders updated.
    """
    import asyncio

    from .ledger import money_fields  # ledger imports this module

    d = db()
    missing = {"outstanding": {"$exists": False}}
    gate = asyncio.Semaphore(parallel)

    async def chunk(orders: list[dict]) -> int:
        async with gate:
            ids = [o["_id"] for o in orders]
            paid = {r["_id"]: r["s"] async for r in await d.payments.aggregate([
                {"$match": {"orderId": {"$in": ids}, "voided": None}},
                {"$group": {"_id": "$orderId", "s": {"$sum": "$amount"}}}])}
            credited = {r["_id"]: r["s"] async for r in await d.returns.aggregate([
                {"$match": {"orderId": {"$in": ids}, "status": "approved"}},
                {"$group": {"_id": "$orderId", "s": {"$sum": "$total"}}}])}
            # hint: without it every op is multi-planned, which doubles the time.
            ops = [UpdateOne({"_id": o["_id"], **missing},
                             {"$set": money_fields(o, paid.get(o["_id"], 0), credited.get(o["_id"], 0))},
                             hint="_id_")
                   for o in orders]
            return (await d.orders.bulk_write(ops, ordered=False)).modified_count

    updated = 0
    while await d.orders.find_one(missing, {"_id": 1}):
        tasks, buf = [], []
        async for o in d.orders.find(missing, {"total": 1, "status": 1, "decision": 1, "dueDays": 1}):
            buf.append(o)
            if len(buf) >= batch:
                tasks.append(asyncio.create_task(chunk(buf)))
                buf = []
        if buf:
            tasks.append(asyncio.create_task(chunk(buf)))
        updated += sum(await asyncio.gather(*tasks))
    return updated

Doc = dict[str, Any]
