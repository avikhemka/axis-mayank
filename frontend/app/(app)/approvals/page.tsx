"use client";

import { EmptyState, PageHeader, Section } from "@/components/app-ui";
import { ChangeTable, ExpenseActions, OrderActions, ReturnActions, RowActions } from "@/components/actions";
import { ExpenseDetail, OrderDetail, ReturnDetail } from "@/components/forms";
import { useApp } from "@/components/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { rs } from "@/lib/format";

export default function Approvals() {
  const { D, h, nm, openModal, isApprover } = useApp();
  const newest = <T extends { createdAt: number }>(a: T[]) => a.slice().sort((x, y) => y.createdAt - x.createdAt);
  const ex = newest(D.expenses.filter((e) => e.status === "pending"));
  const or = newest(D.orders.filter((o) => o.status === "pending"));
  const ch = newest(D.changes.filter((c) => c.status === "pending"));
  const rt = newest(D.returns.filter((r) => r.status === "pending"));
  const wait = <Badge variant="warning">Waiting for approval</Badge>;
  const link = (label: string, onClick: () => void) => <Button variant="link" className="h-auto p-0 font-mono" onClick={onClick}>{label}</Button>;
  const by = (id: string) => <TableCell className="text-muted-foreground">{nm(id)}</TableCell>;

  return <>
    <PageHeader title="Approvals" />
    <Section title="Expense requests" description="Approved by the Admin">
      {ex.length ? <Table><TableBody>{ex.map((e) => (
        <TableRow key={e.id}>
          <TableCell>{link(e.no, () => openModal(<ExpenseDetail e={e} />))}</TableCell>
          <TableCell className="whitespace-normal">{h.expFor(e)}<div className="text-xs text-muted-foreground">{e.category} · {e.description}</div></TableCell>
          <TableCell className="num">{rs(e.amount)}</TableCell>{by(e.createdBy)}
          <RowActions><ExpenseActions e={e} waiting /></RowActions>
        </TableRow>
      ))}</TableBody></Table> : <EmptyState>No expense requests waiting.</EmptyState>}
    </Section>
    <Section title="Sales orders" description="Approved by the Head of Accounts or Admin">
      {or.length ? <Table><TableBody>{or.map((o) => (
        <TableRow key={o.id}>
          <TableCell>{link(o.no, () => openModal(<OrderDetail o={o} />))}</TableCell>
          <TableCell className="whitespace-normal">{h.cName(o.customerId)}<div className="text-xs text-muted-foreground">{h.bName(o.branchId)} · {o.lines.length} line{o.lines.length === 1 ? "" : "s"}</div>
            {h.creditIssues(o.customerId, o.total).map((x) => <div key={x} className="text-xs text-warning">Credit check: {x}</div>)}</TableCell>
          <TableCell className="num">{rs(o.total)}</TableCell>{by(o.createdBy)}
          <RowActions>{isApprover ? <OrderActions o={o} /> : wait}</RowActions>
        </TableRow>
      ))}</TableBody></Table> : <EmptyState>No sales orders waiting.</EmptyState>}
    </Section>
    <Section title="Returns and credit notes" description="Approved by the Head of Accounts or Admin">
      {rt.length ? <Table><TableBody>{rt.map((r) => (
        <TableRow key={r.id}>
          <TableCell>{link(r.no, () => openModal(<ReturnDetail r={r} />))}</TableCell>
          <TableCell className="whitespace-normal">{h.cName(r.customerId)}<div className="text-xs text-muted-foreground">{h.orderNo(r.orderId)} · {r.reason} · {r.restock ? "restock" : "no restock"}</div></TableCell>
          <TableCell className="num">{rs(r.total)}</TableCell>{by(r.createdBy)}
          <RowActions>{isApprover ? <ReturnActions r={r} /> : wait}</RowActions>
        </TableRow>
      ))}</TableBody></Table> : <EmptyState>No returns waiting.</EmptyState>}
    </Section>
    <Section title="Product and stock changes" description="Raised by accountants">
      {ch.length ? <ChangeTable list={ch} /> : <EmptyState>No inventory changes waiting.</EmptyState>}
    </Section>
  </>;
}
