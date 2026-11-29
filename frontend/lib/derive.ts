// Small display helpers. Balances, ageing, credit checks and queues are computed by the
// server (backend/app/ledger.py and the read endpoints), so nothing here scans collections.

/** id → item, for O(1) lookups. */
export function mapById<T extends { id: string }>(a: T[]): Map<string, T> {
  const m = new Map<string, T>();
  for (const x of a) m.set(x.id, x);
  return m;
}

export const BUCKETS: [("cur" | "b1" | "b2" | "b3"), string][] = [["cur", "Not yet due"], ["b1", "1–30 days"], ["b2", "31–60 days"], ["b3", "61+ days"]];

export const PAGE_SIZE = 50;

/** Customer picker label, as the old Select showed it. */
export const customerLabel = (c: { id: string; name: string }) => `${c.name} (${c.id})`;
