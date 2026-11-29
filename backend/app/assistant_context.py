"""Context for the @axis assistant: a compact text summary of the books.

Everything comes from aggregations over the stored order money fields
(`outstanding`, `dueAt`, ...), so building it does not depend on how much
history there is. The base summary is the same for every question and is
cached in-process for 60 s; the detail for customers and products named in
the question is looked up fresh each time.
"""
import asyncio
import re
import time
from datetime import datetime, timezone

from .config import get_settings
from .db import db, now_ms

DAY = 86_400_000
CACHE_SECONDS = 60
TOP_CUSTOMERS = 25
TOP_SPEND = 10
LOW_STOCK_MAX = 40
MAX_MATCHES = 5  # per kind (customers, products) given in full detail

OPEN = {"status": "approved", "outstanding": {"$gt": 0}}

_cache: tuple[float, str] | None = None
_lock = asyncio.Lock()


# ---------- formatting ----------
def _m(n) -> str:
    """Money: 1234567.5 -> 1,234,567.50; whole amounts without decimals."""
    n = round(float(n or 0), 2)
    return f"{n:,.0f}" if n == int(n) else f"{n:,.2f}"


def _d(ms: int | None) -> str:
    if not ms:
        return "none"
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%d %b %Y")


# ---------- shared lookups ----------
async def _agg(coll, pipeline: list[dict]) -> list[dict]:
    return await (await coll.aggregate(pipeline)).to_list(None)


async def _branches() -> list[dict]:
    return await db().branches.find({}, {"name": 1}).sort("name", 1).to_list(None)


async def _receivable_by_customer(now: int, match: dict | None = None) -> list[dict]:
    pipeline = [
        {"$match": {**OPEN, **(match or {})}},
        {"$group": {
            "_id": "$customerId",
            "out": {"$sum": "$outstanding"},
            "overdue": {"$sum": {"$cond": [{"$lt": ["$dueAt", now]}, "$outstanding", 0]}},
            "open": {"$sum": 1},
            "next": {"$min": "$dueAt"},
        }},
    ]
    return await _agg(db().orders, pipeline)


# ---------- base summary (cached) ----------
async def _base() -> str:
    d = db()
    now = now_ms()
    branches = await _branches()
    branch_ids = [b["_id"] for b in branches]

    # Receivables: totals and ageing by days past due, from open orders only.
    def bucket(lo, hi=None):
        cond = [{"$lt": ["$dueAt", now - lo * DAY]}]
        if hi is not None:
            cond.append({"$gte": ["$dueAt", now - hi * DAY]})
        return {"$sum": {"$cond": [{"$and": cond}, "$outstanding", 0]}}

    tot = await _agg(d.orders, [
        {"$match": OPEN},
        {"$group": {
            "_id": None, "out": {"$sum": "$outstanding"}, "open": {"$sum": 1},
            "overdue": {"$sum": {"$cond": [{"$lt": ["$dueAt", now]}, "$outstanding", 0]}},
            "overdueN": {"$sum": {"$cond": [{"$lt": ["$dueAt", now]}, 1, 0]}},
            "b1": bucket(0, 30), "b2": bucket(30, 60), "b3": bucket(60),
        }},
    ])
    t = tot[0] if tot else {"out": 0, "open": 0, "overdue": 0, "overdueN": 0, "b1": 0, "b2": 0, "b3": 0}

    by_cust = await _receivable_by_customer(now)
    debtors = len(by_cust)
    top = sorted(by_cust, key=lambda r: r["out"], reverse=True)[:TOP_CUSTOMERS]

    # Customer expenditure (approved and pending), top by approved spend.
    spend = await _agg(d.expenses, [
        {"$match": {"type": "customer", "status": {"$in": ["approved", "pending"]}}},
        {"$group": {
            "_id": "$customerId",
            "approved": {"$sum": {"$cond": [{"$eq": ["$status", "approved"]}, "$amount", 0]}},
            "pending": {"$sum": {"$cond": [{"$eq": ["$status", "pending"]}, "$amount", 0]}},
        }},
        {"$sort": {"approved": -1}},
        {"$limit": TOP_SPEND},
    ])

    names = {c["_id"]: c["name"] for c in await d.customers.find(
        {"_id": {"$in": [r["_id"] for r in top] + [r["_id"] for r in spend]}}, {"name": 1}).to_list(None)}

    by_type = {(r["_id"]["t"], r["_id"]["s"]): r for r in await _agg(d.expenses, [
        {"$match": {"status": {"$in": ["approved", "pending"]}}},
        {"$group": {"_id": {"t": "$type", "s": "$status"}, "sum": {"$sum": "$amount"}, "n": {"$sum": 1}}},
    ])}

    # Low stock: total across existing branches at or below the reorder level.
    products = await d.products.find({"reorderAt": {"$gt": 0}}, {"name": 1, "sku": 1, "unit": 1, "reorderAt": 1}
                                     ).sort("name", 1).to_list(None)
    totals = {r["_id"]: r["qty"] for r in await _agg(d.stock, [
        {"$match": {"branchId": {"$in": branch_ids}}},
        {"$group": {"_id": "$productId", "qty": {"$sum": "$qty"}}},
    ])}
    low = [p for p in products if totals.get(p["_id"], 0) <= (p.get("reorderAt") or 0)]

    pend_o, pend_r, pend_c, pend_e = await asyncio.gather(
        d.orders.count_documents({"status": "pending"}),
        d.returns.count_documents({"status": "pending"}),
        d.changes.count_documents({"status": "pending"}),
        d.expenses.count_documents({"status": "pending"}),
    )
    n_cust, n_prod = await asyncio.gather(d.customers.estimated_document_count(),
                                          d.products.estimated_document_count())

    L = [f"Today: {_d(now)}. Amounts in {get_settings().currency_label}. Dates are UTC.",
         f"Branches ({len(branches)}): " + (", ".join(b["name"] for b in branches) or "none"),
         f"Customers: {n_cust}. Products: {n_prod}.",
         "",
         "## Receivables",
         f"Outstanding {_m(t['out'])} on {t['open']} open invoices from {debtors} customers. "
         f"Overdue {_m(t['overdue'])} on {t['overdueN']} invoices "
         f"(1-30 days late {_m(t['b1'])}, 31-60 {_m(t['b2'])}, 61+ {_m(t['b3'])}).",
         "",
         f"## Top {len(top)} customers by outstanding (id name: outstanding; overdue; open invoices; next due)"]
    for r in top:
        L.append(f"- {r['_id']} {names.get(r['_id'], 'Unknown customer')}: {_m(r['out'])}; overdue {_m(r['overdue'])}; "
                 f"{r['open']} open; next due {_d(r['next'])}")
    if debtors > len(top):
        L.append(f"(+{debtors - len(top)} more customers owe money; ask about one by name or id for detail)")

    L += ["", f"## Low stock ({len(low)} products at or below reorder level; total across branches / reorder at)"]
    for p in low[:LOW_STOCK_MAX]:
        L.append(f"- {p['name']} ({p.get('sku') or 'no sku'}): {totals.get(p['_id'], 0)} {p.get('unit') or ''}".rstrip()
                 + f" / {p['reorderAt']}")
    if len(low) > LOW_STOCK_MAX:
        L.append(f"(+{len(low) - LOW_STOCK_MAX} more)")
    if not low:
        L.append("- none")

    def et(t_, s="approved"):
        return by_type.get((t_, s), {}).get("sum", 0)

    L += ["", "## Expenses",
          f"Approved: on customers {_m(et('customer'))}, employees {_m(et('employee'))}, general business {_m(et('business'))}. "
          f"Pending: customers {_m(et('customer', 'pending'))}, employees {_m(et('employee', 'pending'))}, "
          f"general {_m(et('business', 'pending'))}.",
          f"Top {len(spend)} customers by approved expenditure (approved; pending):"]
    for r in spend:
        L.append(f"- {r['_id']} {names.get(r['_id'], 'Unknown customer')}: {_m(r['approved'])}; {_m(r['pending'])}")

    L += ["", "## Pending approvals",
          f"{pend_e} expenses, {pend_o} sales orders, {pend_r} returns, {pend_c} inventory changes."]
    return "\n".join(L)


async def base_summary() -> str:
    global _cache
    if _cache and _cache[0] > time.monotonic():
        return _cache[1]
    async with _lock:
        if _cache and _cache[0] > time.monotonic():
            return _cache[1]
        text = await _base()
        _cache = (time.monotonic() + CACHE_SECONDS, text)
        return text


def clear_cache() -> None:
    global _cache
    _cache = None


# ---------- naming customers and products in the question ----------
_WORD = re.compile(r"[a-z0-9]+")
_CODE = re.compile(r"[a-z0-9](?:[a-z0-9_\-/.]*[a-z0-9])?")
# Question words that never identify a customer or product on their own.
_STOP = {"the", "and", "for", "how", "much", "many", "what", "who", "whom", "does", "did", "has", "have", "with",
         "our", "their", "they", "this", "that", "from", "are", "was", "were", "any", "all", "can", "you", "show",
         "give", "list", "tell", "about", "owe", "owes", "due", "stock", "left", "pvt", "ltd", "limited",
         "company", "customer", "customers", "product", "products", "traders", "store", "shop"}
RARE = 10  # a name word shared by at most this many names can identify them


def _tok(word: str) -> str:
    # "007" and "7" are the same number.
    return (word.lstrip("0") or "0") if word.isdigit() else word


def _words(s: str) -> list[str]:
    return [_tok(w) for w in _WORD.findall(s.lower())]


class _Question:
    def __init__(self, text: str):
        self.text = text
        self.codes = set(_CODE.findall(text.lower()))
        self.set_words(text)

    def set_words(self, text: str) -> None:
        words = _words(text)
        self.words = set(words)
        self.phrase = " " + " ".join(words) + " "

    def drop_codes(self, codes: set[str]) -> None:
        """Forget codes already matched exactly, so "AX-1500" does not also match "Customer 1500"."""
        text = self.text
        for c in sorted(codes, key=len, reverse=True):
            text = re.sub(r"(?<![a-z0-9])" + re.escape(c) + r"(?![a-z0-9])", " ", text, flags=re.I)
        self.set_words(text)

    def run(self, name_words: list[str], must: set[str]) -> int:
        """Longest run of consecutive name words that also appears in the question and contains a word in `must`."""
        best = 0
        n = len(name_words)
        for i in range(n):
            for j in range(i + 1, n + 1):
                if j - i > best and must & set(name_words[i:j]) and f" {' '.join(name_words[i:j])} " in self.phrase:
                    best = j - i
        return best


def _codes(r: dict, fields: tuple[str, ...]) -> set[str]:
    return {str(r.get(f) or "").lower() for f in fields} - {""}


def exact_matches(q: _Question, rows: list[dict], fields: tuple[str, ...]) -> tuple[list[dict], set[str]]:
    hits, used = [], set()
    for r in rows:
        c = _codes(r, fields) & q.codes
        if c:
            hits.append(r)
            used |= c
    return hits, used


def name_matches(q: _Question, kinds: list[list[dict]]) -> list[list[dict]]:
    """Rows of each kind named in the question, best first.

    A row matches when its whole name appears as a phrase, or the question has a
    distinctive word of its name (one shared by few names, like "Sharma" or "0042")
    that no whole-name match already explains. Where rows (of any kind) share a
    matched word, only those whose name matches the question over the longest run
    of words are kept, so "customer 42" picks Customer 0042, not Product 042.
    """
    names = [{r["_id"]: _words(r.get("name") or "") for r in rows} for rows in kinds]
    full: list[list[tuple[int, dict]]] = [[] for _ in kinds]
    covered: set[str] = set()
    for k, rows in enumerate(kinds):
        for r in rows:
            ws = names[k][r["_id"]]
            if ws and f" {' '.join(ws)} " in q.phrase:
                full[k].append((len(ws) + 100, r))
                covered |= set(ws)

    by_word: dict[str, list[tuple[int, int, dict]]] = {}
    for k, rows in enumerate(kinds):
        df: dict[str, int] = {}
        for ws in names[k].values():
            for w in set(ws):
                df[w] = df.get(w, 0) + 1
        done = {r["_id"] for _, r in full[k]}
        for r in rows:
            if r["_id"] in done:
                continue
            ws = names[k][r["_id"]]
            rare = {w for w in ws if w in q.words and w not in covered and df[w] <= RARE and w not in _STOP
                    and (w.isdigit() or len(w) >= 3)}
            if rare:
                score = q.run(ws, rare)
                for w in rare:
                    by_word.setdefault(w, []).append((score, k, r))

    result = [dict((r["_id"], (s, r)) for s, r in f) for f in full]
    for cands in by_word.values():
        best = max(s for s, _, _ in cands)
        for s, k, r in cands:
            if s == best and r["_id"] not in result[k]:
                result[k][r["_id"]] = (s, r)
    return [[r for _, r in sorted(res.values(), key=lambda x: -x[0])] for res in result]


def match_question(question: str, custs: list[dict], prods: list[dict]) -> tuple[list[dict], list[dict]]:
    """Customers and products named in the question (by id, phone, SKU or name)."""
    q = _Question(question)
    ec, uc = exact_matches(q, custs, ("_id", "phone"))
    ep, up = exact_matches(q, prods, ("_id", "sku"))
    if uc or up:
        q.drop_codes(uc | up)
    nc, np_ = name_matches(q, [custs, prods])

    def merge(exact, named):
        seen, res = set(), []
        for r in exact + named:
            if r["_id"] not in seen:
                seen.add(r["_id"])
                res.append(r)
        return res
    return merge(ec, nc), merge(ep, np_)


# ---------- detail for named customers and products (not cached) ----------
async def _customer_detail(c: dict, bname: dict, now: int) -> list[str]:
    d = db()
    cid = c["_id"]
    rec = await _receivable_by_customer(now, {"customerId": cid})
    r = rec[0] if rec else {"out": 0, "overdue": 0, "open": 0, "next": None}
    life, open_orders, recent, pays, exp, pend = await asyncio.gather(
        _agg(d.orders, [
            {"$match": {"customerId": cid, "status": "approved"}},
            {"$group": {"_id": None, "n": {"$sum": 1}, "billed": {"$sum": "$total"}, "paid": {"$sum": "$paid"},
                        "credited": {"$sum": "$credited"}, "refund": {"$sum": "$refund"},
                        "first": {"$min": "$decision.at"}, "last": {"$max": "$decision.at"}}},
        ]),
        d.orders.find({**OPEN, "customerId": cid}, {"no": 1, "outstanding": 1, "dueAt": 1, "total": 1}
                      ).sort("dueAt", 1).limit(8).to_list(None),
        d.orders.find({"customerId": cid}, {"no": 1, "createdAt": 1, "status": 1, "total": 1, "outstanding": 1,
                                            "branchId": 1}).sort("createdAt", -1).limit(6).to_list(None),
        d.payments.find({"customerId": cid, "voided": None}, {"amount": 1, "at": 1, "method": 1, "orderId": 1}
                        ).sort("at", -1).limit(5).to_list(None),
        _agg(d.expenses, [
            {"$match": {"customerId": cid, "status": {"$in": ["approved", "pending"]}}},
            {"$group": {"_id": "$status", "sum": {"$sum": "$amount"}, "n": {"$sum": 1}}},
        ]),
        _agg(d.orders, [
            {"$match": {"customerId": cid, "status": "pending"}},
            {"$group": {"_id": None, "n": {"$sum": 1}, "total": {"$sum": "$total"}}},
        ]),
    )
    lf = life[0] if life else {"n": 0, "billed": 0, "paid": 0, "credited": 0, "refund": 0, "first": None, "last": None}
    ex = {e["_id"]: e for e in exp}
    pd = pend[0] if pend else {"n": 0, "total": 0}
    limit = c.get("creditLimit") or 0
    cycle = None
    if lf["n"] > 1 and lf["first"] and lf["last"]:
        cycle = round((lf["last"] - lf["first"]) / (lf["n"] - 1) / DAY)
    pay_nos = {o["_id"]: o["no"] for o in await d.orders.find(
        {"_id": {"$in": [p["orderId"] for p in pays]}}, {"no": 1}).to_list(None)} if pays else {}

    L = [f"### Customer {cid} {c['name']}",
         f"Phone {c.get('phone') or 'none'}; branches {'/'.join(bname.get(b, 'Removed branch') for b in c.get('branchIds') or []) or 'none'}; "
         f"terms {c.get('termsDays') or 0} days; credit limit {_m(limit) if limit else 'none'}; "
         f"usual cycle {str(c['cycleDays']) + ' days' if c.get('cycleDays') else 'not set'}"
         f"{f' (observed about {cycle} days between orders)' if cycle is not None else ''}.",
         f"Outstanding {_m(r['out'])} on {r['open']} open invoices; overdue {_m(r['overdue'])}; next due {_d(r['next'])}"
         + (f"; over credit limit by {_m(r['out'] - limit)}" if limit and r["out"] > limit else "")
         + (f"; refunds owed to them {_m(lf['refund'])}" if lf["refund"] else "") + ".",
         f"Lifetime: {lf['n']} invoices, billed {_m(lf['billed'])}, paid {_m(lf['paid'])}, credit notes {_m(lf['credited'])}; "
         f"first {_d(lf['first'])}, last {_d(lf['last'])}. Pending orders: {pd['n']} worth {_m(pd['total'])}.",
         f"Expenditure on this customer: approved {_m(ex.get('approved', {}).get('sum', 0))} "
         f"({ex.get('approved', {}).get('n', 0)}), pending {_m(ex.get('pending', {}).get('sum', 0))} "
         f"({ex.get('pending', {}).get('n', 0)})."]
    if open_orders:
        L.append("Open invoices, oldest due first (no: outstanding of total, due):")
        L += [f"- {o['no']}: {_m(o['outstanding'])} of {_m(o['total'])}, due {_d(o['dueAt'])}"
              + (" OVERDUE" if (o.get("dueAt") or 0) < now else "") for o in open_orders]
        if r["open"] > len(open_orders):
            L.append(f"(+{r['open'] - len(open_orders)} more open invoices)")
    if recent:
        L.append("Latest orders (no, date, status, total, outstanding, branch):")
        L += [f"- {o['no']}, {_d(o['createdAt'])}, {o['status']}, {_m(o['total'])}, {_m(o.get('outstanding') or 0)}, "
              f"{bname.get(o.get('branchId'), 'Removed branch')}" for o in recent]
    if pays:
        L.append("Latest payments: " + "; ".join(
            f"{_m(p['amount'])} on {_d(p['at'])} ({p.get('method') or 'n/a'}, {pay_nos.get(p['orderId'], '?')})" for p in pays))
    return L


async def _product_detail(p: dict, branches: list[dict]) -> list[str]:
    d = db()
    pid = p["_id"]
    stock, logs, changes = await asyncio.gather(
        d.stock.find({"productId": pid}, {"branchId": 1, "qty": 1}).to_list(None),
        d.stock_log.find({"productId": pid}, {"branchId": 1, "delta": 1, "after": 1, "kind": 1, "ref": 1, "at": 1}
                         ).sort("at", -1).limit(5).to_list(None),
        d.changes.count_documents({"productId": pid, "status": "pending"}),
    )
    qty = {s["branchId"]: s["qty"] for s in stock}
    bname = {b["_id"]: b["name"] for b in branches}
    total = sum(qty.get(b["_id"], 0) for b in branches)
    reorder = p.get("reorderAt") or 0
    L = [f"### Product {p['name']} ({p.get('sku') or 'no sku'})",
         f"Price {_m(p.get('price') or 0)} per {p.get('unit') or 'unit'}; reorder at {reorder or 'not set'}; "
         f"total in stock {total}{' (LOW)' if reorder and total <= reorder else ''}; pending stock change requests {changes}.",
         "Stock by branch: " + (", ".join(f"{b['name']} {qty.get(b['_id'], 0)}" for b in branches) or "no branches")]
    if logs:
        L.append("Latest stock movements: " + "; ".join(
            f"{_d(x['at'])} {bname.get(x.get('branchId'), 'Removed branch')} {x.get('delta', 0):+g} -> {x.get('after')} "
            f"({x.get('kind')}{' ' + x['ref'] if x.get('ref') else ''})" for x in logs))
    return L


async def named_detail(question: str) -> str:
    d = db()
    now = now_ms()
    custs, prods, branches = await asyncio.gather(
        d.customers.find({}, {"name": 1, "phone": 1, "branchIds": 1, "termsDays": 1, "creditLimit": 1,
                              "cycleDays": 1}).to_list(None),
        d.products.find({}, {"name": 1, "sku": 1, "unit": 1, "price": 1, "reorderAt": 1}).to_list(None),
        _branches(),
    )
    mc, mp = match_question(question, custs, prods)
    if not mc and not mp:
        return ""
    bname = {b["_id"]: b["name"] for b in branches}
    parts = await asyncio.gather(*[_customer_detail(c, bname, now) for c in mc[:MAX_MATCHES]],
                                 *[_product_detail(p, branches) for p in mp[:MAX_MATCHES]])
    L = ["## Named in the question"]
    for part in parts:
        L += part
    extra = [c["name"] for c in mc[MAX_MATCHES:]] + [p["name"] for p in mp[MAX_MATCHES:]]
    if extra:
        L.append(f"Also matched (ask about them separately for detail): {', '.join(extra[:20])}"
                 + (f" and {len(extra) - 20} more" if len(extra) > 20 else ""))
    return "\n".join(L)


async def build(question: str) -> str:
    """The DATA block for one assistant question."""
    base, named = await asyncio.gather(base_summary(), named_detail(question))
    return base + ("\n\n" + named if named else "")
