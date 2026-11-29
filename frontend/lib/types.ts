export type Status = "pending" | "approved" | "rejected" | "cancelled";
export type Role = "admin" | "head" | "acct";

export interface Decision { by: string; at: number; note?: string }
/** Who reversed an approved record, when and why. Reversed records are kept, never deleted. */
export interface Reversal { by: string; at: number; reason: string; restock?: boolean }

export interface Me {
  id: string;
  username: string;
  status: "pending" | "approved" | "rejected" | "revoked";
  role: Role | null;
  designation: "head" | "acct";
  roleName: string;
  isAdmin: boolean;
  isApprover: boolean;
  mustChangePassword: boolean;
}

export interface Branch { id: string; name: string; city: string; createdAt: number }
export interface Product { id: string; name: string; sku: string; unit: string; price: number; reorderAt: number }
export interface StockRow { id: string; branchId: string; productId: string; qty: number }

export interface Customer {
  id: string; name: string; phone: string; branchIds: string[];
  cycleDays: number; termsDays: number; creditLimit: number; notes: string;
  createdBy: string; createdAt: number;
}

export interface OrderLine { productId: string; name: string; unit: string; qty: number; price: number }
export interface Order {
  id: string; no: string; customerId: string; branchId: string; lines: OrderLine[];
  total: number; dueDays: number; note: string; createdBy: string; createdAt: number;
  status: Status; decision: Decision | null; cancellation?: Reversal;
}

export interface Payment { id: string; orderId: string; customerId: string; amount: number; method: string; note: string; at: number; by: string; voided?: Reversal }

export type ExpenseType = "business" | "employee" | "customer";
export interface Expense {
  id: string; no: string; type: ExpenseType; category: string; amount: number; description: string;
  employee?: string; customerId?: string; createdBy: string; createdAt: number;
  status: Status; decision: Decision | null; cancellation?: Reversal;
}

export interface Change {
  id: string; kind: "product-add" | "product-edit" | "stock-set"; summary: string;
  createdBy: string; createdAt: number; status: Status; decision: Decision | null;
}

export interface ReturnLine extends OrderLine { idx: number }
export interface Return {
  id: string; no: string; orderId: string; customerId: string; branchId: string; lines: ReturnLine[];
  total: number; restock: boolean; reason: string; createdBy: string; createdAt: number;
  status: Status; decision: Decision | null; cancellation?: Reversal;
}

export interface StockLog {
  id: string; branchId: string; productId: string; before: number; after: number; delta: number;
  kind: "manual" | "request" | "order" | "return" | "reversal"; reason: string; ref: string; by: string; at: number;
}

export interface Staff {
  id: string; username: string; role: Role | null; status: Me["status"];
  designation?: "head" | "acct"; requestedAt?: number;
}

/* ---------- API read models (server computes balances and resolves names) ---------- */
export interface Paginated<T> { items: T[]; total: number; page: number; size: number }

export interface LookupBranch { id: string; name: string; city: string }
export interface LookupCustomer { id: string; name: string; phone: string; branchIds: string[]; termsDays: number; creditLimit: number }
export interface Lookups {
  branches: LookupBranch[];
  products: Product[];
  customers: LookupCustomer[];
  staff: Staff[];
  assistantEnabled: boolean;
}

export type QueueKind = "order" | "expense" | "change" | "return";
export interface Summary {
  receivable: { outstanding: number; openCount: number; overdue: number; overdueCount: number };
  awaitingMe: number;
  myPending: number;
  waitingAccess: number;
  spendThisMonth: number;
  queue: { kind: QueueKind; id: string; ts: number; by: string; title: string; sub: string }[];
  collectNext: { orderId: string; no: string; customerId: string; customerName: string; branchName: string; outstanding: number; dueAt: number; overdue: boolean }[];
  lowStock: { productId: string; name: string; unit: string; total: number; reorderAt: number }[];
  setup: { branches: number; products: number; customers: number };
}

export interface CustomerRow {
  id: string; name: string; phone: string; branchIds: string[];
  credit: number; overdue: number; nextDue: number | null; cycleDays: number; creditLimit: number; overLimit: boolean;
}

export interface OrderRow {
  id: string; no: string; customerId: string; customerName: string; branchId: string; branchName: string;
  total: number; status: Status; createdAt: number; createdBy: string; dueDays: number;
  paid: number; credited: number; outstanding: number; refund: number; dueAt: number | null; overdue: boolean;
  creditCheck: boolean; returnable: boolean;
}

export interface CustomerDetail {
  customer: Customer;
  stats: {
    credit: number; overdue: number; nextDue: number | null; openCount: number; invoiceCount: number;
    observedCycleDays: number | null;
    spend: { approved: number; pending: number; count: number };
  };
  orders: Paginated<OrderRow>;
  expenses: ExpenseRow[];
}

export interface OrderDetailData {
  order: OrderRow & { lines: OrderLine[]; note: string; decision: Decision | null; cancellation?: Reversal };
  payments: Payment[];
  returns: { id: string; no: string; total: number; status: Status; createdAt: number; reason: string }[];
  remaining: number[];
  unsoldQty: number;
  canCancel: { ok: boolean; reason?: string };
}

export interface ReturnRow {
  id: string; no: string; orderId: string; orderNo: string; customerId: string; customerName: string;
  branchId: string; branchName: string; total: number; restock: boolean; status: Status; reason: string;
  createdAt: number; createdBy: string;
}
export type ReturnDetailData = ReturnRow & { lines: ReturnLine[]; decision: Decision | null; cancellation?: Reversal; orderStatus: Status };

export interface ExpenseRow {
  id: string; no: string; type: ExpenseType; category: string; amount: number; description: string;
  employee?: string; customerId?: string; customerName?: string; against: string;
  status: Status; createdAt: number; createdBy: string; decision: Decision | null; cancellation?: Reversal;
}
export interface ExpenseSummary {
  byType: { customer: number; employee: number; business: number };
  byCustomer: { customerId: string; name: string; approved: number; pending: number; count: number }[];
}

export type ChangeRow = Pick<Change, "id" | "kind" | "summary" | "createdBy" | "createdAt">;

export interface Approvals {
  expenses: ExpenseRow[];
  orders: (OrderRow & { lineCount: number; creditIssues: string[] })[];
  returns: ReturnRow[];
  changes: ChangeRow[];
  /** Full pending totals; each list above is capped at 200, newest first. */
  counts?: { expenses: number; orders: number; returns: number; changes: number };
}

export interface InventoryData {
  branches: LookupBranch[];
  products: Product[];
  stock: { branchId: string; productId: string; qty: number }[];
  pendingChanges: ChangeRow[];
}

export interface BranchRow { id: string; name: string; city: string; productsStocked: number; unitsInStock: number; customers: number }

export type Buckets = { cur: number; b1: number; b2: number; b3: number; total: number };
export interface Ageing { rows: (Buckets & { customerId: string; name: string })[]; totals: Buckets }

export interface ChatMessage { id: string; from: string; text: string; ts: number }
export interface Thread { id: string; uid: string; last: string; ts: number; lastFrom: string }

export interface AssistantSettings {
  provider: "anthropic" | "openrouter" | "openai" | "custom";
  baseUrl: string; model: string; enabled: boolean;
  hasKey: boolean; keyHint: string; keyUnreadable: boolean; updatedAt?: number;
  providers: Record<string, { name: string; baseUrl: string }>;
}
