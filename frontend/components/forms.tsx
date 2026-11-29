"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { ApiError, patch, post, put } from "@/lib/api";
import { byId } from "@/lib/derive";
import { fd, rs, sum } from "@/lib/format";
import type { Customer, Expense, Order, Product, Return, Reversal } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { DetailList, FormDialog, FormField, num, SelectField, StatusBadge, val } from "./app-ui";
import { useApp } from "./store";

const grid2 = "grid gap-4 sm:grid-cols-2";

/* ---------- customers ---------- */
export function CustomerForm({ c }: { c?: Customer }) {
  const { D, refresh, toast, isApprover } = useApp();
  const router = useRouter();
  const lockTerms = !!c && !isApprover; // credit terms on existing customers are an approver decision
  return (
    <FormDialog title={c ? "Edit customer" : "New customer"} submit={c ? "Save changes" : "Create customer"} wide onSubmit={async (f) => {
      const data = {
        name: val(f, "name"), phone: val(f, "phone"), branchIds: new FormData(f).getAll("br"),
        cycleDays: num(f, "cycleDays"), termsDays: num(f, "termsDays"), creditLimit: num(f, "creditLimit"), notes: val(f, "notes"),
      };
      if (!data.name || data.phone.length < 5) throw new Error("Enter a name and a phone number.");
      if (c) { await patch(`/customers/${c.id}`, data); toast("Customer updated."); }
      else { const n = await post<Customer>("/customers", data); toast(`Created ${n.id}.`); router.push(`/customers/${n.id}`); }
      await refresh();
    }}>
      <FieldGroup>
        <div className={grid2}>
          <FormField label="Customer name" htmlFor="c-name"><Input id="c-name" name="name" defaultValue={c?.name} required /></FormField>
          <FormField label="Phone number" htmlFor="c-phone"><Input id="c-phone" name="phone" defaultValue={c?.phone} required inputMode="tel" /></FormField>
        </div>
        <Field>
          <FieldLabel>Branches they buy from</FieldLabel>
          {D.branches.length ? (
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {D.branches.map((b) => (
                <div key={b.id} className="flex items-center gap-2">
                  <Checkbox id={`br-${b.id}`} name="br" value={b.id} defaultChecked={c?.branchIds?.includes(b.id)} />
                  <Label htmlFor={`br-${b.id}`} className="font-normal">{b.name}</Label>
                </div>
              ))}
            </div>
          ) : <p className="text-sm text-muted-foreground">No branches yet. They are also added automatically when an order is approved.</p>}
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Usual order cycle (days)" htmlFor="c-cycle"><Input id="c-cycle" name="cycleDays" type="number" min={0} step={1} defaultValue={c?.cycleDays || ""} /></FormField>
          <FormField label="Credit terms (days)" htmlFor="c-terms"><Input id="c-terms" name="termsDays" type="number" min={0} step={1} defaultValue={c ? c.termsDays : 30} readOnly={lockTerms} className={cn(lockTerms && "cursor-not-allowed bg-muted text-muted-foreground")} /></FormField>
          <FormField label="Credit limit (Rs)" htmlFor="c-limit" description="Blank for none"><Input id="c-limit" name="creditLimit" type="number" min={0} step={1} defaultValue={c?.creditLimit || ""} readOnly={lockTerms} className={cn(lockTerms && "cursor-not-allowed bg-muted text-muted-foreground")} /></FormField>
        </div>
        {lockTerms && <p className="text-xs text-muted-foreground">Only the Head of Accounts or the Admin can change credit terms and limits.</p>}
        <FormField label="Notes" htmlFor="c-notes"><Textarea id="c-notes" name="notes" rows={2} defaultValue={c?.notes} /></FormField>
      </FieldGroup>
    </FormDialog>
  );
}

/* ---------- sales orders ---------- */
type Line = { key: number; productId: string; qty: number; price: number };

export function OrderForm({ cid }: { cid?: string }) {
  const { D, h, refresh, toast } = useApp();
  const first = byId(D.customers, cid);
  const [cust, setCust] = useState(cid || D.customers[0]?.id || "");
  const [branch, setBranch] = useState(first?.branchIds?.[0] || D.branches[0]?.id || "");
  const [dueDays, setDueDays] = useState(String(first?.termsDays ?? 30));
  const newLine = (k: number): Line => ({ key: k, productId: D.products[0]?.id, qty: 1, price: D.products[0]?.price || 0 });
  const [lines, setLines] = useState<Line[]>([newLine(0)]);
  const total = sum(lines, (l) => l.qty * l.price);
  const issues = useMemo(() => h.creditIssues(cust, total), [h, cust, total]);
  const upd = (k: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));
  const products = D.products.map((p) => ({ value: p.id, label: p.name }));

  return (
    <FormDialog title="New sales order" submit="Send for approval" wide onSubmit={async (f) => {
      const ls = lines.filter((l) => l.qty > 0).map(({ productId, qty, price }) => ({ productId, qty, price }));
      if (!ls.length) throw new Error("Add at least one item with a quantity.");
      if (ls.some((l) => !Number.isInteger(l.qty))) throw new Error("Quantities must be whole numbers.");
      const o = await post<Order>("/orders", { customerId: cust, branchId: branch, lines: ls, dueDays: Number(dueDays) || 0, note: val(f, "note") });
      toast(`${o.no} sent for approval.`);
      await refresh();
    }}>
      <FieldGroup>
        <div className={grid2}>
          <FormField label="Customer" htmlFor="o-cust">
            <SelectField id="o-cust" value={cust} disabled={!!cid} options={D.customers.map((c) => ({ value: c.id, label: `${c.name} (${c.id})` }))} onValueChange={(v) => {
              setCust(v);
              const c = byId(D.customers, v);
              if (c) { setDueDays(String(c.termsDays ?? 30)); if (c.branchIds?.[0]) setBranch(c.branchIds[0]); }
            }} />
          </FormField>
          <FormField label="Sold from branch" htmlFor="o-branch">
            <SelectField id="o-branch" value={branch} onValueChange={setBranch} options={D.branches.map((b) => ({ value: b.id, label: b.name }))} />
          </FormField>
        </div>
        <Field>
          <FieldLabel>Items</FieldLabel>
          <div className="grid gap-3">
            {lines.map((l) => {
              const av = h.stockQty(branch, l.productId);
              return (
                <div key={l.key} className="grid grid-cols-[minmax(0,1fr)_72px_100px_auto] items-center gap-2">
                  <SelectField aria-label="Product" value={l.productId} options={products}
                    onValueChange={(v) => upd(l.key, { productId: v, price: byId(D.products, v)?.price || 0 })} />
                  <Input type="number" min={1} step={1} value={l.qty} aria-label="Quantity" onChange={(e) => upd(l.key, { qty: Number(e.target.value) || 0 })} />
                  <Input type="number" min={0} step={0.01} value={l.price} aria-label="Unit price" onChange={(e) => upd(l.key, { price: Number(e.target.value) || 0 })} />
                  <Button type="button" variant="ghost" size="icon" aria-label="Remove item" disabled={lines.length < 2}
                    onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2Icon /></Button>
                  <p className={cn("col-span-full -mt-1 text-xs", av >= l.qty ? "text-muted-foreground" : "text-destructive")}>
                    {av >= l.qty ? `In stock at ${h.bName(branch)}: ${av}` : `Only ${av} in stock at ${h.bName(branch)}. Approval will fail until stock is added.`}
                  </p>
                </div>
              );
            })}
          </div>
          <div><Button type="button" variant="outline" size="sm" onClick={() => setLines([...lines, newLine(Math.max(...lines.map((x) => x.key)) + 1)])}><PlusIcon />Add item</Button></div>
        </Field>
        <div className={grid2}>
          <FormField label="Payment due after (days)" htmlFor="o-due"><Input id="o-due" type="number" min={0} step={1} value={dueDays} onChange={(e) => setDueDays(e.target.value)} /></FormField>
          <FormField label="Note" htmlFor="o-note"><Input id="o-note" name="note" /></FormField>
        </div>
        {issues.length > 0 && (
          <Alert><AlertDescription>{issues.map((x) => "Credit check: " + x).join(" ")} The approver will be asked to confirm.</AlertDescription></Alert>
        )}
        <div className="text-right text-sm">Order total <span className="ml-1 font-mono text-base font-semibold">{rs(total)}</span></div>
      </FieldGroup>
    </FormDialog>
  );
}

export function LinesTable({ lines, total }: { lines: { name: string; qty: number; unit: string; price: number }[]; total: number }) {
  return (
    <div className="rounded-md border">
      <Table>
        <TableHeader><TableRow><TableHead>Item</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Price</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
        <TableBody>
          {lines.map((l, i) => <TableRow key={i}><TableCell>{l.name}</TableCell><TableCell className="num">{l.qty} {l.unit}</TableCell><TableCell className="num">{rs(l.price)}</TableCell><TableCell className="num">{rs(l.qty * l.price)}</TableCell></TableRow>)}
        </TableBody>
        <TableFooter><TableRow><TableCell colSpan={3} className="text-right">Total</TableCell><TableCell className="num">{rs(total)}</TableCell></TableRow></TableFooter>
      </Table>
    </div>
  );
}

function DecisionLine({ status, d, c }: { status: string; d: { by: string; at: number; note?: string } | null; c?: Reversal }) {
  const { nm } = useApp();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <StatusBadge s={status} />
      {c ? <span>by {nm(c.by)} on {fd(c.at)}</span> : d && <span>by {nm(d.by)} on {fd(d.at)}</span>}
      {c && <span className="w-full text-xs text-muted-foreground">Reason: {c.reason}{d ? ` · originally approved by ${nm(d.by)} on ${fd(d.at)}` : ""}</span>}
      {!c && d?.note && <span className="w-full text-xs text-muted-foreground">{d.note}</span>}
    </div>
  );
}

/** Ask for a reason, then reverse an approved record. */
function ReverseDialog({ title, description, path, submit, done, restockLabel }: {
  title: string; description: React.ReactNode; path: string; submit: string; done: string; restockLabel?: string;
}) {
  const { refresh, toast } = useApp();
  const [restock, setRestock] = useState(true);
  return (
    <FormDialog title={title} description={description} submit={submit} destructive onSubmit={async (f) => {
      const reason = val(f, "reason");
      if (!reason) throw new Error("Say why, so the record explains itself later.");
      await post(path, restockLabel ? { reason, restock } : { reason });
      toast(done); await refresh();
    }}>
      <FieldGroup>
        <FormField label="Reason" htmlFor="rev-reason" description="Kept on the record with your name and the date."><Textarea id="rev-reason" name="reason" rows={2} required /></FormField>
        {restockLabel && (
          <Field orientation="horizontal">
            <Checkbox id="rev-restock" checked={restock} onCheckedChange={(v) => setRestock(v === true)} />
            <FieldLabel htmlFor="rev-restock" className="font-normal">{restockLabel}</FieldLabel>
          </Field>
        )}
      </FieldGroup>
    </FormDialog>
  );
}

function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="grid gap-2"><h3 className="text-sm font-medium">{title}</h3>{children}</div>;
}

export function OrderDetail({ o: initial }: { o: Order }) {
  const { D, h, nm, isApprover, openModal } = useApp();
  const o = byId(D.orders, initial.id) || initial; // stays current after a void or cancel
  const pays = D.payments.filter((p) => p.orderId === o.id).sort((a, b) => a.at - b.at);
  const notes = D.returns.filter((r) => r.orderId === o.id).sort((a, b) => a.createdAt - b.createdAt);
  const inv = h.invoices(o.customerId).find((x) => x.o.id === o.id);
  const activePays = pays.filter((p) => !p.voided);
  const pendingReturn = notes.some((r) => r.status === "pending");
  const back = o.lines.reduce((n, l, i) => n + l.qty - notes.filter((r) => r.status === "approved").reduce((m, r) => m + r.lines.filter((x) => x.idx === i).reduce((k, x) => k + x.qty, 0), 0), 0);

  return (
    <FormDialog title={`${o.no} · ${h.cName(o.customerId)}`} wide>
      <DetailList rows={[
        ["Status", <DecisionLine key="s" status={o.status} d={o.decision} c={o.cancellation} />],
        ["Branch", h.bName(o.branchId)],
        ["Raised", `${fd(o.createdAt)} by ${nm(o.createdBy)}`],
        ["Payment terms", `${o.dueDays} days after approval`],
        ...(inv ? [["Outstanding", <span key="o" className="font-mono">{rs(inv.out)}</span>] as [string, React.ReactNode]] : []),
        ...(o.note ? [["Note", o.note] as [string, string]] : []),
      ]} />
      <LinesTable lines={o.lines} total={o.total} />
      {pays.length > 0 && (
        <DetailSection title="Payments">
          <div className="rounded-md border">
            <Table><TableBody>{pays.map((p) => (
              <TableRow key={p.id} className={cn(p.voided && "text-muted-foreground")}>
                <TableCell>{fd(p.at)}<div className="text-xs text-muted-foreground">{p.method} · {nm(p.by)}{p.note ? ` · ${p.note}` : ""}</div></TableCell>
                <TableCell className={cn("num", p.voided && "line-through")}>{rs(p.amount)}</TableCell>
                <TableCell className="text-right">
                  {p.voided
                    ? <div className="text-xs"><Badge variant="outline">Voided</Badge><div className="mt-1 max-w-56 whitespace-normal">{p.voided.reason} · {nm(p.voided.by)}, {fd(p.voided.at)}</div></div>
                    : isApprover && o.status === "approved" && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => openModal(
                      <ReverseDialog title={`Void ${rs(p.amount)} payment`} path={`/payments/${p.id}/void`} submit="Void payment" done="Payment voided."
                        description={`Use this for a payment recorded by mistake, a bounced cheque or a refund. ${o.no}'s outstanding amount goes back up by ${rs(p.amount)}. The payment stays on record as voided.`} />)}>Void</Button>}
                </TableCell>
              </TableRow>
            ))}</TableBody></Table>
          </div>
        </DetailSection>
      )}
      {notes.length > 0 && (
        <DetailSection title="Credit notes">
          <div className="rounded-md border">
            <Table><TableBody>{notes.map((r) => (
              <TableRow key={r.id}>
                <TableCell><Button type="button" variant="link" className="h-auto p-0 font-mono" onClick={() => openModal(<ReturnDetail r={r} />)}>{r.no}</Button><div className="text-xs text-muted-foreground">{fd(r.createdAt)} · {r.reason}</div></TableCell>
                <TableCell className="num">{rs(r.total)}</TableCell>
                <TableCell className="text-right"><StatusBadge s={r.status} /></TableCell>
              </TableRow>
            ))}</TableBody></Table>
          </div>
        </DetailSection>
      )}
      {isApprover && o.status === "approved" && (
        <Alert>
          <AlertDescription className="grid gap-2">
            <span>Approved by mistake, or the customer called it off? Cancelling withdraws the invoice and can put the goods back in stock. The order stays on record as cancelled.</span>
            {activePays.length > 0 || pendingReturn
              ? <span className="text-xs">{activePays.length > 0 ? `Void its ${activePays.length} payment${activePays.length === 1 ? "" : "s"} first (refund the customer if money changed hands).` : "Decide its pending return first."}</span>
              : <div><Button type="button" size="sm" variant="outline" className="text-destructive" onClick={() => openModal(
                  <ReverseDialog title={`Cancel ${o.no}`} path={`/orders/${o.id}/cancel`} submit="Cancel order" done={`${o.no} cancelled.`}
                    description={`The ${rs(o.total)} invoice for ${h.cName(o.customerId)} is withdrawn.`}
                    restockLabel={back > 0 ? `Put the ${back} unsold unit${back === 1 ? "" : "s"} back in stock at ${h.bName(o.branchId)}` : undefined} />)}>Cancel order</Button></div>}
          </AlertDescription>
        </Alert>
      )}
    </FormDialog>
  );
}

/** Approve an order; if the credit check flags it, ask the approver to confirm. */
export function useApproveOrder() {
  const { run, openModal, h, toast, refresh } = useApp();
  return async (o: Order) => {
    try {
      const r = await post(`/orders/${o.id}/approve`, { force: false });
      toast(`${r.no} approved. Stock updated at ${r.branch}.`);
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.payload?.needsConfirm) {
        openModal(
          <FormDialog title={`Credit check for ${o.no}`} submit="Approve anyway"
            description="Approving will issue the invoice and deduct stock. You can also reject the order or ask the customer to pay first."
            onSubmit={async () => {
              const r = await post(`/orders/${o.id}/approve`, { force: true });
              toast(`${r.no} approved. Stock updated at ${r.branch}.`);
              await refresh();
            }}>
            <Alert>
              <AlertDescription>
                <p className="font-medium text-foreground">{h.cName(o.customerId)}</p>
                <ul className="list-disc pl-4">{(e.payload.issues as string[]).map((x) => <li key={x}>{x}</li>)}</ul>
              </AlertDescription>
            </Alert>
          </FormDialog>,
        );
      } else {
        await run(async () => { throw e; });
      }
    }
  };
}

/* ---------- payments ---------- */
const METHODS = ["Cash", "Bank transfer", "Cheque", "Mobile wallet"].map((m) => ({ value: m, label: m }));

export function PaymentForm({ o }: { o: Order }) {
  const { h, refresh, toast } = useApp();
  const i = h.invoices(o.customerId).find((x) => x.o.id === o.id);
  if (!i) return null;
  return (
    <FormDialog title={`Record payment for ${o.no}`} description={<>Outstanding: <span className="font-mono font-medium text-foreground">{rs(i.out)}</span></>} submit="Record payment" onSubmit={async (f) => {
      const amount = num(f, "amount");
      if (!(amount > 0)) throw new Error("Enter an amount above zero.");
      if (amount > i.out + 0.005) throw new Error(`That is more than the outstanding ${rs(i.out)}.`);
      await post("/payments", { orderId: o.id, amount, method: val(f, "method"), note: val(f, "note") });
      toast("Payment recorded."); await refresh();
    }}>
      <FieldGroup>
        <div className={grid2}>
          <FormField label="Amount received (Rs)" htmlFor="p-amount"><Input id="p-amount" name="amount" type="number" min={0.01} step={0.01} defaultValue={i.out} required /></FormField>
          <FormField label="Method" htmlFor="p-method"><SelectField id="p-method" name="method" defaultValue="Cash" options={METHODS} /></FormField>
        </div>
        <FormField label="Reference or note" htmlFor="p-note"><Input id="p-note" name="note" /></FormField>
      </FieldGroup>
    </FormDialog>
  );
}

/* ---------- returns ---------- */
export function ReturnForm({ o }: { o: Order }) {
  const { h, refresh, toast } = useApp();
  const rows = o.lines.map((l, i) => ({ l, i, rem: h.remaining(o, i) })).filter((x) => x.rem > 0);
  const [qty, setQty] = useState<Record<number, number>>({});
  const [restock, setRestock] = useState(true);
  const total = sum(rows, (x) => (qty[x.i] || 0) * x.l.price);
  return (
    <FormDialog title={`Return goods · ${o.no}`} description={`${h.cName(o.customerId)} · sold from ${h.bName(o.branchId)}`} submit="Send for approval" wide onSubmit={async (f) => {
      const lines = rows.filter((x) => (qty[x.i] || 0) > 0).map((x) => {
        const q = qty[x.i];
        if (q > x.rem || !Number.isInteger(q)) throw new Error(`Return quantity for ${x.l.name} must be a whole number up to ${x.rem}.`);
        return { idx: x.i, qty: q };
      });
      if (!lines.length) throw new Error("Enter a quantity for at least one item.");
      const r = await post<Return>("/returns", { orderId: o.id, lines, restock, reason: val(f, "reason") });
      toast(`${r.no} sent for approval.`); await refresh();
    }}>
      <FieldGroup>
        <div className="rounded-md border">
          <Table>
            <TableHeader><TableRow><TableHead>Item</TableHead><TableHead className="text-right">Price</TableHead><TableHead className="text-right">Can return</TableHead><TableHead className="text-right">Return qty</TableHead></TableRow></TableHeader>
            <TableBody>{rows.map((x) => (
              <TableRow key={x.i}><TableCell>{x.l.name}</TableCell><TableCell className="num">{rs(x.l.price)}</TableCell><TableCell className="num">{x.rem}</TableCell>
                <TableCell className="text-right"><Input type="number" min={0} max={x.rem} step={1} value={qty[x.i] || 0} className="ml-auto w-20" aria-label={`Return quantity for ${x.l.name}`}
                  onChange={(e) => setQty({ ...qty, [x.i]: Number(e.target.value) || 0 })} /></TableCell></TableRow>
            ))}</TableBody>
          </Table>
        </div>
        <Field orientation="horizontal">
          <Checkbox id="r-restock" checked={restock} onCheckedChange={(v) => setRestock(v === true)} />
          <FieldLabel htmlFor="r-restock" className="font-normal">Put the returned goods back in stock at {h.bName(o.branchId)}</FieldLabel>
        </Field>
        <FormField label="Reason" htmlFor="r-reason"><Input id="r-reason" name="reason" required placeholder="Damaged, wrong item, excess…" /></FormField>
        <div className="text-right text-sm">Credit note total <span className="ml-1 font-mono text-base font-semibold">{rs(total)}</span></div>
      </FieldGroup>
    </FormDialog>
  );
}

export function ReturnDetail({ r: initial }: { r: Return }) {
  const { D, h, nm, isApprover, openModal } = useApp();
  const r = byId(D.returns, initial.id) || initial;
  const orderActive = byId(D.orders, r.orderId)?.status === "approved";
  return (
    <FormDialog title={`${r.no} · ${h.cName(r.customerId)}`} wide>
      <DetailList rows={[
        ["Status", <DecisionLine key="s" status={r.status} d={r.decision} c={r.cancellation} />],
        ["Against order", h.orderNo(r.orderId)],
        ["Reason", r.reason],
        ["Stock", r.restock ? `Goods go back to ${h.bName(r.branchId)}` : "Not restocked"],
        ["Raised", `${fd(r.createdAt)} by ${nm(r.createdBy)}`],
      ]} />
      <LinesTable lines={r.lines} total={r.total} />
      {isApprover && r.status === "approved" && orderActive && (
        <div><Button type="button" size="sm" variant="outline" className="text-destructive" onClick={() => openModal(
          <ReverseDialog title={`Cancel ${r.no}`} path={`/returns/${r.id}/cancel`} submit="Cancel credit note" done={`${r.no} cancelled.`}
            description={`${h.orderNo(r.orderId)}'s outstanding amount goes back up by ${rs(r.total)}.${r.restock ? ` The ${r.lines.reduce((n, l) => n + l.qty, 0)} returned units are taken back out of stock at ${h.bName(r.branchId)}.` : ""} The credit note stays on record as cancelled.`} />)}>Cancel credit note</Button></div>
      )}
    </FormDialog>
  );
}

/* ---------- expenses ---------- */
const EXP_TYPES = [{ value: "business", label: "General business expense" }, { value: "employee", label: "An individual employee" }, { value: "customer", label: "A customer" }];

export function ExpenseForm({ cid }: { cid?: string }) {
  const { D, refresh, toast } = useApp();
  const [type, setType] = useState(cid ? "customer" : "business");
  return (
    <FormDialog title="New expense request" description="Only the Admin approves expenses." submit="Send to Admin" wide onSubmit={async (f) => {
      const amount = num(f, "amount");
      if (!(amount > 0)) throw new Error("Enter an amount above zero.");
      const body = { type, category: val(f, "category"), amount, description: val(f, "description"), employee: val(f, "employee"), customerId: val(f, "cust") };
      if (type === "employee" && !body.employee) throw new Error("Enter the employee name.");
      if (type === "customer" && !body.customerId) throw new Error("Choose a customer. Create one first if needed.");
      const e = await post<Expense>("/expenses", body);
      toast(`${e.no} sent to the Admin for approval.`); await refresh();
    }}>
      <FieldGroup>
        <div className={grid2}>
          <FormField label="Expense against" htmlFor="e-type"><SelectField id="e-type" value={type} onValueChange={setType} options={EXP_TYPES} /></FormField>
          {type === "employee" && <FormField label="Employee name" htmlFor="e-emp"><Input id="e-emp" name="employee" required /></FormField>}
          {type === "customer" && <FormField label="Customer" htmlFor="e-cust"><SelectField id="e-cust" name="cust" defaultValue={cid || D.customers[0]?.id} options={D.customers.map((c) => ({ value: c.id, label: `${c.name} (${c.id})` }))} /></FormField>}
        </div>
        <div className={grid2}>
          <FormField label="Category" htmlFor="e-cat">
            <Input id="e-cat" name="category" required list="cats" placeholder="Travel, Repairs, Hospitality…" />
            <datalist id="cats">{["Travel", "Salary advance", "Repairs", "Hospitality", "Transport", "Office"].map((c) => <option key={c} value={c} />)}</datalist>
          </FormField>
          <FormField label="Amount (Rs)" htmlFor="e-amount"><Input id="e-amount" name="amount" type="number" min={1} step={0.01} required /></FormField>
        </div>
        <FormField label="What is it for?" htmlFor="e-desc"><Textarea id="e-desc" name="description" rows={2} required /></FormField>
      </FieldGroup>
    </FormDialog>
  );
}

export function ExpenseDetail({ e: initial }: { e: Expense }) {
  const { D, h, nm, isAdmin, openModal } = useApp();
  const e = byId(D.expenses, initial.id) || initial;
  return (
    <FormDialog title={`${e.no} · ${rs(e.amount)}`}>
      <DetailList rows={[
        ["Status", <DecisionLine key="s" status={e.status} d={e.decision} c={e.cancellation} />],
        ["Against", h.expFor(e)], ["Category", e.category], ["Purpose", e.description],
        ["Raised", `${fd(e.createdAt)} by ${nm(e.createdBy)}`],
      ]} />
      {isAdmin && e.status === "approved" && (
        <div><Button type="button" size="sm" variant="outline" className="text-destructive" onClick={() => openModal(
          <ReverseDialog title={`Reverse ${e.no}`} path={`/expenses/${e.id}/cancel`} submit="Reverse expense" done={`${e.no} reversed.`}
            description={`${rs(e.amount)} comes off the approved spend totals. The expense stays on record as cancelled.`} />)}>Reverse expense</Button></div>
      )}
    </FormDialog>
  );
}

/* ---------- products and stock ---------- */
export function ProductForm({ p }: { p?: Product }) {
  const { isApprover, refresh, toast } = useApp();
  return (
    <FormDialog title={(p ? "Edit product" : "New product") + (isApprover ? "" : " (needs approval)")} submit={isApprover ? "Save" : "Send for approval"} wide onSubmit={async (f) => {
      const data = { name: val(f, "name"), sku: val(f, "sku"), unit: val(f, "unit") || "pcs", price: num(f, "price"), reorderAt: num(f, "reorderAt") };
      if (!data.name) throw new Error("Enter a product name.");
      const r = p ? await patch(`/products/${p.id}`, data) : await post("/products", data);
      toast(r.requested ? "Sent to the Head of Accounts for approval." : "Product saved."); await refresh();
    }}>
      <FieldGroup>
        <div className={grid2}>
          <FormField label="Product name" htmlFor="pr-name"><Input id="pr-name" name="name" defaultValue={p?.name} required /></FormField>
          <FormField label="SKU / code" htmlFor="pr-sku"><Input id="pr-sku" name="sku" defaultValue={p?.sku} /></FormField>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Unit" htmlFor="pr-unit" description="pcs, kg, box…"><Input id="pr-unit" name="unit" defaultValue={p ? p.unit : "pcs"} /></FormField>
          <FormField label="Selling price (Rs)" htmlFor="pr-price"><Input id="pr-price" name="price" type="number" min={0} step={0.01} defaultValue={p?.price} required /></FormField>
          <FormField label="Reorder alert at" htmlFor="pr-reorder" description="Units, optional"><Input id="pr-reorder" name="reorderAt" type="number" min={0} step={1} defaultValue={p?.reorderAt || ""} /></FormField>
        </div>
      </FieldGroup>
    </FormDialog>
  );
}

export function StockForm({ b, p }: { b: string; p: string }) {
  const { h, isApprover, refresh, toast } = useApp();
  const prod = h.pObj(p), cur = h.stockQty(b, p);
  return (
    <FormDialog title={`Stock: ${prod.name} at ${h.bName(b)}`} description={<>Current quantity: <span className="font-mono font-medium text-foreground">{cur}</span> {prod.unit}{isApprover ? "" : ". Changes go to the Head of Accounts for approval."}</>}
      submit={isApprover ? "Update stock" : "Send for approval"} onSubmit={async (f) => {
        const qty = Number(new FormData(f).get("qty"));
        if (!(qty >= 0) || !Number.isInteger(qty)) throw new Error("Enter a whole quantity of zero or more.");
        const r = await put("/stock", { branchId: b, productId: p, qty, reason: val(f, "reason") });
        toast(r.requested ? "Sent to the Head of Accounts for approval." : "Stock updated."); await refresh();
      }}>
      <FieldGroup>
        <FormField label="New quantity" htmlFor="s-qty"><Input id="s-qty" name="qty" type="number" min={0} step={1} defaultValue={cur} required /></FormField>
        <FormField label="Reason" htmlFor="s-reason"><Input id="s-reason" name="reason" placeholder="Stock received, recount, damage…" /></FormField>
      </FieldGroup>
    </FormDialog>
  );
}

/* ---------- reject with a note ---------- */
export function RejectForm({ title, path, done }: { title: string; path: string; done: string }) {
  const { refresh, toast } = useApp();
  return (
    <FormDialog title={title} submit="Reject" onSubmit={async (f) => { await post(path, { note: val(f, "note") }); toast(done); await refresh(); }}>
      <FormField label="Reason (visible to the requester)" htmlFor="rej-note"><Textarea id="rej-note" name="note" rows={3} /></FormField>
    </FormDialog>
  );
}
