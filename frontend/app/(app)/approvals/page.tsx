"use client";

import { EmptyState, LoadingState, PageHeader, Section } from "@/components/app-ui";
import { ChangeTable, ExpenseActions, OrderActions, ReturnActions, RowActions } from "@/components/actions";
import { ExpenseDetail, OrderDetail, ReturnDetail } from "@/components/forms";
import { useApi, useApp } from "@/components/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { rs } from "@/lib/format";
import type { Approvals as ApprovalsData } from "@/lib/types";

const newest = <T extends { createdAt: number }>(a: T[]) => a.slice().sort((x, y) => y.createdAt - x.createdAt);

export default function Approvals() {
  const { nm, openModal, isApprover } = useApp();
  const { data } = useApi<ApprovalsData>("/approvals");
  if (!data) return <><PageHeader title="Approvals" /><LoadingState /></>;
  const ex = newest(data.expenses), or = newest(data.orders), ch = newest(data.changes), rt = newest(data.returns);
  const wait = <Badge variant="warning">Waiting for approval</Badge>;
  const link = (label: string, onClick: () => void) => <Button variant="link" className="h-auto p-0 font-mono" onClick={onClick}>{label}</Button>;
  const by = (id: string) => <TableCell className="text-muted-foreground">{nm(id)}</TableCell>;
  // Each list is capped at 200 (newest first); say so when there are more.
  const of = (shown: number, k: keyof NonNullable<ApprovalsData["counts"]>, base: string) => {
    const n = data.counts?.[k] ?? shown;
    return n > shown ? `${base} · showing the newest ${shown} of ${n.toLocaleString("en-IN")}` : base;
  };

  return <>
    <PageHeader title="Approvals" />
    <Section title="Expense requests" description={of(ex.length, "expenses", "Approved by the Admin")}>
      {ex.length ? <Table><TableBody>{ex.map((e) => (
        <TableRow key={e.id}>
          <TableCell>{link(e.no, () => openModal(<ExpenseDetail id={e.id} no={e.no} />))}</TableCell>
          <TableCell className="whitespace-normal">{e.against}<div className="text-xs text-muted-foreground">{e.category} · {e.description}</div></TableCell>
          <TableCell className="num">{rs(e.amount)}</TableCell>{by(e.createdBy)}
          <RowActions><ExpenseActions e={e} waiting /></RowActions>
        </TableRow>
      ))}</TableBody></Table> : <EmptyState>No expense requests waiting.</EmptyState>}
    </Section>
    <Section title="Sales orders" description={of(or.length, "orders", "Approved by the Head of Accounts or Admin")}>
      {or.length ? <Table><TableBody>{or.map((o) => (
        <TableRow key={o.id}>
          <TableCell>{link(o.no, () => openModal(<OrderDetail id={o.id} no={o.no} />))}</TableCell>
          <TableCell className="whitespace-normal">{o.customerName}<div className="text-xs text-muted-foreground">{o.branchName} · {o.lineCount} line{o.lineCount === 1 ? "" : "s"}</div>
            {(o.creditIssues || []).map((x) => <div key={x} className="text-xs text-warning">Credit check: {x}</div>)}</TableCell>
          <TableCell className="num">{rs(o.total)}</TableCell>{by(o.createdBy)}
          <RowActions>{isApprover ? <OrderActions o={o} /> : wait}</RowActions>
        </TableRow>
      ))}</TableBody></Table> : <EmptyState>No sales orders waiting.</EmptyState>}
    </Section>
    <Section title="Returns and credit notes" description={of(rt.length, "returns", "Approved by the Head of Accounts or Admin")}>
      {rt.length ? <Table><TableBody>{rt.map((r) => (
        <TableRow key={r.id}>
          <TableCell>{link(r.no, () => openModal(<ReturnDetail id={r.id} no={r.no} />))}</TableCell>
          <TableCell className="whitespace-normal">{r.customerName}<div className="text-xs text-muted-foreground">{r.orderNo} · {r.reason} · {r.restock ? "restock" : "no restock"}</div></TableCell>
          <TableCell className="num">{rs(r.total)}</TableCell>{by(r.createdBy)}
          <RowActions>{isApprover ? <ReturnActions r={r} /> : wait}</RowActions>
        </TableRow>
      ))}</TableBody></Table> : <EmptyState>No returns waiting.</EmptyState>}
    </Section>
    <Section title="Product and stock changes" description={of(ch.length, "changes", "Raised by accountants")}>
      {ch.length ? <ChangeTable list={ch} /> : <EmptyState>No inventory changes waiting.</EmptyState>}
    </Section>
  </>;
}
