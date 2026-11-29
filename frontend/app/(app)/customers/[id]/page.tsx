"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeftIcon, DownloadIcon, PlusIcon } from "lucide-react";
import { DetailList, EmptyState, LoadingState, PageHeader, Pager, Section, Stat, StatusBadge } from "@/components/app-ui";
import { RowActions } from "@/components/actions";
import { CustomerForm, ExpenseForm, OrderDetail, OrderForm, PaymentForm, ReturnForm } from "@/components/forms";
import { useApi, useApp } from "@/components/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ApiError, withQuery } from "@/lib/api";
import { PAGE_SIZE } from "@/lib/derive";
import { fd, rs } from "@/lib/format";
import type { CustomerDetail } from "@/lib/types";
import { cn } from "@/lib/utils";

const muted = (t: string) => <span className="text-muted-foreground">{t}</span>;

export default function CustomerPage() {
  const { id: raw } = useParams<{ id: string }>();
  const id = decodeURIComponent(raw);
  const { lookups, bName, nm, openModal, isApprover } = useApp();
  const [page, setPage] = useState(1);
  const { data, error } = useApi<CustomerDetail>(withQuery(`/customers/${encodeURIComponent(id)}`, { page, size: PAGE_SIZE }));

  if (error instanceof ApiError && error.status === 404)
    return <><PageHeader title="Customer" /><Section><EmptyState>This customer was not found. <Link href="/customers" className="underline">Back to customers</Link></EmptyState></Section></>;
  if (!data) return <><PageHeader title="Customer" /><LoadingState /></>;

  const { customer: c, stats: s, orders, expenses: exps } = data;
  const ready = lookups.branches.length && lookups.products.length;
  const branches = c.branchIds || [];

  return <>
    <div><Button asChild variant="ghost" size="sm" className="-ml-2"><Link href="/customers"><ArrowLeftIcon />All customers</Link></Button></div>
    <PageHeader title={<>{c.name} <span className="ml-1 font-mono text-base font-normal text-muted-foreground">{c.id}</span></>}>
      <Button variant="outline" onClick={() => openModal(<CustomerForm c={c} />)}>Edit profile</Button>
      <Button variant="outline" onClick={() => openModal(<ExpenseForm cid={c.id} />)}>Expense for customer</Button>
      {isApprover && <Button asChild variant="outline"><a href={`/api/customers/${encodeURIComponent(c.id)}/statement.csv`} download><DownloadIcon />Statement CSV</a></Button>}
      {ready ? <Button onClick={() => openModal(<OrderForm cid={c.id} />)}><PlusIcon />New sales order</Button> : null}
    </PageHeader>
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Stat label="Total credit" value={rs(s.credit)} sub={`across ${s.openCount} open invoices${c.creditLimit > 0 ? " · limit " + rs(c.creditLimit) : ""}`} />
      <Stat label="Overdue" tone={s.overdue ? "crit" : undefined} value={rs(s.overdue)} />
      <Stat label="Next due" value={fd(s.nextDue)} />
      <Stat label="Spent on this customer" value={rs(s.spend.approved)} sub={s.spend.pending ? `${rs(s.spend.pending)} still pending` : "approved expenses"} />
    </div>
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title="Profile" flush={false}>
        <DetailList rows={[
          ["Phone", <span key="p" className="font-mono">{c.phone}</span>],
          ["Purchases from", branches.length ? <div key="b" className="flex flex-wrap gap-1">{branches.map((b) => <Badge key={b} variant="outline">{bName(b)}</Badge>)}</div> : muted("No branch yet")],
          ["Usual order cycle", <div key="c">{c.cycleDays ? `Every ${c.cycleDays} days` : muted("Not set")}{s.observedCycleDays ? <div className="text-xs text-muted-foreground">Observed: about every {Math.round(s.observedCycleDays)} days over {s.invoiceCount} orders</div> : null}</div>],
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
      {orders.items.length ? <>
        <Table>
          <TableHeader><TableRow><TableHead>Order</TableHead><TableHead>Date</TableHead><TableHead>Branch</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead><TableHead>Due date</TableHead><TableHead className="text-right">Paid</TableHead><TableHead className="text-right">Credit notes</TableHead><TableHead className="text-right">Outstanding</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{orders.items.map((o) => {
            const inv = o.status === "approved"; // approved orders are invoices
            return (
              <TableRow key={o.id}>
                <TableCell><Button variant="link" className="h-auto p-0 font-mono" onClick={() => openModal(<OrderDetail id={o.id} no={o.no} />)}>{o.no}</Button></TableCell>
                <TableCell>{fd(o.createdAt)}</TableCell><TableCell>{o.branchName}</TableCell><TableCell className="num">{rs(o.total)}</TableCell><TableCell><StatusBadge s={o.status} /></TableCell>
                <TableCell className={cn(o.overdue && "text-destructive")}>{inv ? fd(o.dueAt) : "–"}</TableCell>
                <TableCell className="num">{inv ? rs(o.paid) : "–"}</TableCell>
                <TableCell className="num">{inv && o.credited ? rs(o.credited) : "–"}</TableCell>
                <TableCell className={cn("num", o.overdue && "text-destructive")}>{inv ? rs(o.outstanding) : "–"}{inv && o.refund > 0 && <div className="text-xs text-warning">Refund due {rs(o.refund)}</div>}</TableCell>
                <RowActions>
                  {inv && o.outstanding > 0 && <Button size="sm" variant="outline" onClick={() => openModal(<PaymentForm o={o} />)}>Record payment</Button>}
                  {inv && o.returnable && <Button size="sm" variant="ghost" onClick={() => openModal(<ReturnForm o={o} />)}>Return goods</Button>}
                </RowActions>
              </TableRow>
            );
          })}</TableBody>
        </Table>
        <Pager page={orders.page} size={orders.size} total={orders.total} onPage={setPage} />
      </> : <EmptyState>No orders yet for this customer.</EmptyState>}
    </Section>
  </>;
}
