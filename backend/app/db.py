import secrets
import time
from typing import Any, Awaitable, Callable, TypeVar

from pymongo import ASCENDING, DESCENDING, AsyncMongoClient, ReturnDocument
from pymongo.asynchronous.client_session import AsyncClientSession
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import CollectionInvalid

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
                 "dm_messages", "counters", "settings", "login_failures"]:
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


Doc = dict[str, Any]
