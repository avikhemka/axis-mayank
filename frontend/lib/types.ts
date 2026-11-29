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

export interface Snapshot {
  branches: Branch[]; products: Product[]; stock: StockRow[]; customers: Customer[];
  orders: Order[]; payments: Payment[]; expenses: Expense[]; changes: Change[];
  returns: Return[]; stockLog: StockLog[]; staff: Staff[]; assistantEnabled: boolean;
}

export interface ChatMessage { id: string; from: string; text: string; ts: number }
export interface Thread { id: string; uid: string; last: string; ts: number; lastFrom: string }

export interface AssistantSettings {
  provider: "anthropic" | "openrouter" | "openai" | "custom";
  baseUrl: string; model: string; enabled: boolean;
  hasKey: boolean; keyHint: string; keyUnreadable: boolean; updatedAt?: number;
  providers: Record<string, { name: string; baseUrl: string }>;
}
