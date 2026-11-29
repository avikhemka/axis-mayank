// Figures derived from the snapshot for display. backend/app/ledger.py does the same
// sums server-side for validation, so keep the two in step.
import { DAY, rs, sum } from "./format";
import type { Customer, Order, Snapshot } from "./types";

export interface Invoice {
  o: Order; paid: number; credited: number; refund: number; out: number;
  due: number; issued: number; overdue: boolean;
}

export const byId = <T extends { id: string }>(a: T[], id?: string | null) => a.find((x) => x.id === id);

export function helpers(D: Snapshot) {
  const bName = (id: string) => byId(D.branches, id)?.name || "Removed branch";
  const cName = (id?: string) => byId(D.customers, id)?.name || "Unknown customer";
  const pObj = (id: string) => byId(D.products, id) || { name: "Removed product", unit: "" };
  const stockQty = (b: string, p: string) => Number(D.stock.find((x) => x.branchId === b && x.productId === p)?.qty) || 0;
  const orderNo = (id: string) => byId(D.orders, id)?.no || "";

  function invoices(cid?: string): Invoice[] {
    const now = Date.now();
    return D.orders
      .filter((o) => (!cid || o.customerId === cid) && o.status === "approved" && o.decision)
      .map((o) => {
        const paid = sum(D.payments.filter((p) => p.orderId === o.id && !p.voided), (p) => p.amount);
        const credited = sum(D.returns.filter((r) => r.orderId === o.id && r.status === "approved"), (r) => r.total);
        const tot = Number(o.total) || 0;
        // Round to paise so float noise (3 x 33.33 against 99.99) can't leave an invoice open at Rs 0.
        const out = Math.max(Math.round((tot - paid - credited) * 100) / 100, 0);
        const issued = o.decision!.at;
        const due = issued + (Number(o.dueDays) || 0) * DAY;
        return { o, paid, credited, refund: Math.max(Math.round((paid + credited - tot) * 100) / 100, 0), out, due, issued, overdue: out > 0 && due < now };
      })
      .sort((a, b) => a.due - b.due);
  }

  function cstats(c: Customer) {
    const inv = invoices(c.id);
    const open = inv.filter((i) => i.out > 0);
    const ts = inv.map((i) => i.issued).sort((a, b) => a - b);
    const observed = ts.length > 1 ? Math.round((ts[ts.length - 1] - ts[0]) / DAY / (ts.length - 1)) : null;
    const branches = [...new Set([...(c.branchIds || []), ...inv.map((i) => i.o.branchId)])];
    const ex = D.expenses.filter((e) => e.type === "customer" && e.customerId === c.id);
    return {
      inv, credit: sum(inv, (i) => i.out), overdueAmt: sum(inv.filter((i) => i.overdue), (i) => i.out),
      nextDue: open.length ? open[0].due : null, observed, branches,
      spend: {
        approved: sum(ex.filter((e) => e.status === "approved"), (e) => e.amount),
        pending: sum(ex.filter((e) => e.status === "pending"), (e) => e.amount),
        count: ex.length,
      },
    };
  }

  function creditIssues(cid: string, total: number): string[] {
    const c = byId(D.customers, cid);
    if (!c) return [];
    const s = cstats(c), lim = Number(c.creditLimit) || 0, out: string[] = [];
    if (lim > 0 && s.credit + total > lim) out.push(`This order would take their credit to ${rs(s.credit + total)}, above their limit of ${rs(lim)}.`);
    if (s.overdueAmt > 0) out.push(`${rs(s.overdueAmt)} is already overdue.`);
    return out;
  }

  const retQty = (o: Order, i: number) =>
    sum(D.returns.filter((r) => r.orderId === o.id && (r.status === "pending" || r.status === "approved")), (r) => sum(r.lines.filter((l) => l.idx === i), (l) => l.qty));
  const remaining = (o: Order, i: number) => o.lines[i].qty - retQty(o, i);
  const returnable = (o: Order) => o.status === "approved" && o.lines.some((_, i) => remaining(o, i) > 0);

  const expFor = (e: { type: string; employee?: string; customerId?: string }) =>
    e.type === "employee" ? "Employee: " + (e.employee || "") : e.type === "customer" ? "Customer: " + cName(e.customerId) : "General business";

  function ageing() {
    const now = Date.now();
    const rows: Record<string, { cur: number; b1: number; b2: number; b3: number; total: number }> = {};
    invoices().filter((i) => i.out > 0).forEach((i) => {
      const days = Math.floor((now - i.due) / DAY);
      const k = days <= 0 ? "cur" : days <= 30 ? "b1" : days <= 60 ? "b2" : "b3";
      const r = rows[i.o.customerId] || (rows[i.o.customerId] = { cur: 0, b1: 0, b2: 0, b3: 0, total: 0 });
      r[k] += i.out; r.total += i.out;
    });
    return Object.keys(rows).map((id) => ({ id, ...rows[id] }))
      .sort((a, b) => b.b3 - a.b3 || b.b2 - a.b2 || b.total - a.total);
  }

  return { bName, cName, pObj, stockQty, orderNo, invoices, cstats, creditIssues, retQty, remaining, returnable, expFor, ageing };
}

export type Helpers = ReturnType<typeof helpers>;

export const BUCKETS: [("cur" | "b1" | "b2" | "b3"), string][] = [["cur", "Not yet due"], ["b1", "1–30 days"], ["b2", "31–60 days"], ["b3", "61+ days"]];

export type QueueItem = { kind: "order" | "expense" | "change" | "return"; id: string; ts: number; by: string; canAct: boolean; title: string; sub: string };

export function queue(D: Snapshot, h: Helpers, isAdmin: boolean, isApprover: boolean): QueueItem[] {
  const q: QueueItem[] = [];
  D.expenses.filter((e) => e.status === "pending").forEach((e) => q.push({ kind: "expense", id: e.id, ts: e.createdAt, by: e.createdBy, canAct: isAdmin, title: `${e.no} · ${rs(e.amount)}`, sub: `${h.expFor(e)} · ${e.category || ""}` }));
  D.orders.filter((o) => o.status === "pending").forEach((o) => q.push({ kind: "order", id: o.id, ts: o.createdAt, by: o.createdBy, canAct: isApprover, title: `${o.no} · ${rs(o.total)}`, sub: `${h.cName(o.customerId)} · ${h.bName(o.branchId)}` }));
  D.changes.filter((c) => c.status === "pending").forEach((c) => q.push({ kind: "change", id: c.id, ts: c.createdAt, by: c.createdBy, canAct: isApprover, title: "Inventory change", sub: c.summary }));
  D.returns.filter((r) => r.status === "pending").forEach((r) => q.push({ kind: "return", id: r.id, ts: r.createdAt, by: r.createdBy, canAct: isApprover, title: `${r.no} · ${rs(r.total)}`, sub: `${h.cName(r.customerId)} · return against ${h.orderNo(r.orderId)}` }));
  return q.sort((a, b) => b.ts - a.ts);
}
