"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon } from "lucide-react";
import { EmptyState, LoadingState, PageHeader, Pager, SegmentedTabs, Section, SelectField, Stat, StatusBadge } from "@/components/app-ui";
import { ExpenseActions, RowActions } from "@/components/actions";
import { ExpenseDetail, ExpenseForm } from "@/components/forms";
import { useApi, useApp } from "@/components/store";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withQuery } from "@/lib/api";
import { PAGE_SIZE } from "@/lib/derive";
import { fd, rs } from "@/lib/format";
import type { ExpenseRow, ExpenseSummary, Paginated } from "@/lib/types";

const FILTERS = [{ value: "all", label: "All requests" }, { value: "pending", label: "Pending" }, { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" }, { value: "cancelled", label: "Cancelled" }];

export default function Expenses() {
  const { openModal } = useApp();
  const [tab, setTab] = useState<"list" | "customers">("list");
  return <>
    <PageHeader title="Expenses"><Button onClick={() => openModal(<ExpenseForm />)}><PlusIcon />New expense request</Button></PageHeader>
    <SegmentedTabs value={tab} onChange={setTab} options={[["list", "Requests"], ["customers", "By customer"]]} />
    {tab === "list" ? <Requests /> : <ByCustomer />}
  </>;
}

function Requests() {
  const { nm, openModal } = useApp();
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const { data } = useApi<Paginated<ExpenseRow>>(withQuery("/expenses", { status: filter, page, size: PAGE_SIZE }));
  const rows = data?.items || [];
  return (
    <Section title={<SelectField aria-label="Filter requests" className="w-44" value={filter} onValueChange={(v) => { setFilter(v); setPage(1); }} options={FILTERS} />} description="Only the Admin approves expenses.">
      {!data ? <LoadingState /> : rows.length ? <>
        <Table>
          <TableHeader><TableRow><TableHead>No.</TableHead><TableHead>Date</TableHead><TableHead>Against</TableHead><TableHead>Category</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead><TableHead>Raised by</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{rows.map((e) => (
            <TableRow key={e.id}>
              <TableCell><Button variant="link" className="h-auto p-0 font-mono" onClick={() => openModal(<ExpenseDetail id={e.id} no={e.no} />)}>{e.no}</Button></TableCell>
              <TableCell>{fd(e.createdAt)}</TableCell><TableCell>{e.against}</TableCell><TableCell>{e.category}</TableCell><TableCell className="num">{rs(e.amount)}</TableCell>
              <TableCell><StatusBadge s={e.status} /></TableCell><TableCell className="text-muted-foreground">{nm(e.createdBy)}</TableCell><RowActions><ExpenseActions e={e} /></RowActions>
            </TableRow>
          ))}</TableBody>
        </Table>
        <Pager page={data.page} size={data.size} total={data.total} onPage={setPage} />
      </> : <EmptyState>No expense requests yet.</EmptyState>}
    </Section>
  );
}

function ByCustomer() {
  const router = useRouter();
  const { data } = useApi<ExpenseSummary>("/expenses/summary");
  if (!data) return <LoadingState />;
  const { byType, byCustomer } = data;
  return <>
    <div className="grid gap-4 sm:grid-cols-3">
      <Stat label="On customers" value={rs(byType.customer)} />
      <Stat label="On employees" value={rs(byType.employee)} />
      <Stat label="General business" value={rs(byType.business)} />
    </div>
    <Section title="Total expenditure by customer" description="Approved expenses only">
      {byCustomer.length ? <Table>
        <TableHeader><TableRow><TableHead>Customer</TableHead><TableHead className="text-right">Approved</TableHead><TableHead className="text-right">Pending</TableHead><TableHead className="text-right">Requests</TableHead></TableRow></TableHeader>
        <TableBody>{byCustomer.map((c) => (
          <TableRow key={c.customerId} className="cursor-pointer" onClick={() => router.push(`/customers/${c.customerId}`)}>
            <TableCell>{c.name} <span className="font-mono text-muted-foreground">{c.customerId}</span></TableCell><TableCell className="num">{rs(c.approved)}</TableCell><TableCell className="num">{rs(c.pending)}</TableCell><TableCell className="num">{c.count}</TableCell>
          </TableRow>
        ))}</TableBody>
      </Table> : <EmptyState>No expenses have been raised against customers yet.</EmptyState>}
    </Section>
  </>;
}
