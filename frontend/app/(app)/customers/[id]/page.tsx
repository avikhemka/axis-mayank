"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeftIcon, DownloadIcon, PlusIcon } from "lucide-react";
import { DetailList, EmptyState, PageHeader, Section, Stat, StatusBadge } from "@/components/app-ui";
import { RowActions } from "@/components/actions";
import { CustomerForm, ExpenseForm, OrderDetail, OrderForm, PaymentForm, ReturnForm } from "@/components/forms";
import { useApp } from "@/components/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { downloadCsv } from "@/lib/csv";
import { byId } from "@/lib/derive";
import { fd, iso, rs } from "@/lib/format";
import { cn } from "@/lib/utils";

const muted = (t: string) => <span className="text-muted-foreground">{t}</span>;

export default function CustomerPage() {
  const { id } = useParams<{ id: string }>();
  const { D, h, nm, openModal, isApprover } = useApp();
  const c = byId(D.customers, decodeURIComponent(id));
  if (!c) return <><PageHeader title="Customer" /><Section><EmptyState>This customer was not found. <Link href="/customers" className="underline">Back to customers</Link></EmptyState></Section></>;

  const s = h.cstats(c);
  const orders = D.orders.filter((o) => o.customerId === c.id).sort((a, b) => b.createdAt - a.createdAt);
  const exps = D.expenses.filter((e) => e.type === "customer" && e.customerId === c.id).sort((a, b) => b.createdAt - a.createdAt);
  const ready = D.branches.length && D.products.length;

  function exportStatement() {
    const ev: { t: number; type: string; ref: string; dr: number; cr: number }[] = [];
    h.invoices(c!.id).forEach((i) => ev.push({ t: i.issued, type: "Invoice", ref: i.o.no, dr: i.o.total, cr: 0 }));
    D.payments.filter((p) => p.customerId === c!.id && !p.voided).forEach((p) => ev.push({ t: p.at, type: "Payment", ref: h.orderNo(p.orderId), dr: 0, cr: p.amount }));
    D.returns.filter((r) => r.customerId === c!.id && r.status === "approved").forEach((r) => ev.push({ t: r.decision!.at, type: "Credit note", ref: r.no, dr: 0, cr: r.total }));
    ev.sort((a, b) => a.t - b.t);
    let bal = 0;
    const rows: unknown[][] = [["Statement for", c!.name, c!.id], ["Date", "Type", "Reference", "Charges", "Payments and credits", "Balance"]];
    ev.forEach((e) => { bal += e.dr - e.cr; rows.push([iso(e.t), e.type, e.ref, e.dr || "", e.cr || "", bal]); });
    downloadCsv(`axis-statement-${c!.id}`, rows);
  }

  return <>
    <div><Button asChild variant="ghost" size="sm" className="-ml-2"><Link href="/customers"><ArrowLeftIcon />All customers</Link></Button></div>
    <PageHeader title={<>{c.name} <span className="ml-1 font-mono text-base font-normal text-muted-foreground">{c.id}</span></>}>
      <Button variant="outline" onClick={() => openModal(<CustomerForm c={c} />)}>Edit profile</Button>
      <Button variant="outline" onClick={() => openModal(<ExpenseForm cid={c.id} />)}>Expense for customer</Button>
      {isApprover && <Button variant="outline" onClick={exportStatement}><DownloadIcon />Statement CSV</Button>}
      {ready ? <Button onClick={() => openModal(<OrderForm cid={c.id} />)}><PlusIcon />New sales order</Button> : null}
    </PageHeader>
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Stat label="Total credit" value={rs(s.credit)} sub={`across ${s.inv.filter((i) => i.out > 0).length} open invoices${c.creditLimit > 0 ? " · limit " + rs(c.creditLimit) : ""}`} />
      <Stat label="Overdue" tone={s.overdueAmt ? "crit" : undefined} value={rs(s.overdueAmt)} />
      <Stat label="Next due" value={fd(s.nextDue)} />
      <Stat label="Spent on this customer" value={rs(s.spend.approved)} sub={s.spend.pending ? `${rs(s.spend.pending)} still pending` : "approved expenses"} />
    </div>
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title="Profile" flush={false}>
        <DetailList rows={[
          ["Phone", <span key="p" className="font-mono">{c.phone}</span>],
          ["Purchases from", s.branches.length ? <div key="b" className="flex flex-wrap gap-1">{s.branches.map((b) => <Badge key={b} variant="outline">{h.bName(b)}</Badge>)}</div> : muted("No branch yet")],
          ["Usual order cycle", <div key="c">{c.cycleDays ? `Every ${c.cycleDays} days` : muted("Not set")}{s.observed ? <div className="text-xs text-muted-foreground">Observed: about every {s.observed} days over {s.inv.length} orders</div> : null}</div>],
          ["Credit terms", c.termsDays ? `${c.termsDays} days per invoice` : muted("Not set")],
          ["Credit limit", c.creditLimit > 0 ? <div key="l">{rs(c.creditLimit)}<div className="text-xs text-muted-foreground">{rs(Math.max(c.creditLimit - s.credit, 0))} still available</div></div> : muted("No limit set")],
          ["Notes", c.notes || muted("–")],
          ["Created", `${fd(c.createdAt)} by ${nm(c.createdBy)}`],
        ]} />
      </Section>
      <Section title="Expenditure on this customer" action={<span className="font-mono text-sm">{rs(s.spend.approved)}</span>}>
        {exps.length ? <Table><TableBody>
          {exps.map((e) => <TableRow key={e.id}><TableCell className="font-mono">{e.no}</TableCell><TableCell className="whitespace-normal">{e.category}<div className="text-xs text-muted-foreground">{e.description}</div></TableCell><TableCell className="num">{rs(e.amount)}</TableCell><TableCell className="text-right"><StatusBadge s={e.status} /></TableCell></TableRow>)}
        </TableBody></Table> : <EmptyState>No expenses raised against this customer.</EmptyState>}
      </Section>
    </div>
    <Section title="Orders and invoices" description="Click an order number to see its payments and credit notes, void a payment, or cancel the order.">
      {orders.length ? <Table>
        <TableHeader><TableRow><TableHead>Order</TableHead><TableHead>Date</TableHead><TableHead>Branch</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead><TableHead>Due date</TableHead><TableHead className="text-right">Paid</TableHead><TableHead className="text-right">Credit notes</TableHead><TableHead className="text-right">Outstanding</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>{orders.map((o) => {
          const i = s.inv.find((x) => x.o.id === o.id);
          return (
            <TableRow key={o.id}>
              <TableCell><Button variant="link" className="h-auto p-0 font-mono" onClick={() => openModal(<OrderDetail o={o} />)}>{o.no}</Button></TableCell>
              <TableCell>{fd(o.createdAt)}</TableCell><TableCell>{h.bName(o.branchId)}</TableCell><TableCell className="num">{rs(o.total)}</TableCell><TableCell><StatusBadge s={o.status} /></TableCell>
              <TableCell className={cn(i?.overdue && "text-destructive")}>{i ? fd(i.due) : "–"}</TableCell>
              <TableCell className="num">{i ? rs(i.paid) : "–"}</TableCell>
              <TableCell className="num">{i?.credited ? rs(i.credited) : "–"}</TableCell>
              <TableCell className={cn("num", i?.overdue && "text-destructive")}>{i ? rs(i.out) : "–"}{i && i.refund > 0 && <div className="text-xs text-warning">Refund due {rs(i.refund)}</div>}</TableCell>
              <RowActions>
                {i && i.out > 0 && <Button size="sm" variant="outline" onClick={() => openModal(<PaymentForm o={o} />)}>Record payment</Button>}
                {i && h.returnable(o) && <Button size="sm" variant="ghost" onClick={() => openModal(<ReturnForm o={o} />)}>Return goods</Button>}
              </RowActions>
            </TableRow>
          );
        })}</TableBody>
      </Table> : <EmptyState>No orders yet for this customer.</EmptyState>}
    </Section>
  </>;
}
