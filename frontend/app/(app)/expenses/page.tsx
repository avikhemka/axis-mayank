"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon } from "lucide-react";
import { EmptyState, PageHeader, SegmentedTabs, Section, SelectField, Stat, StatusBadge } from "@/components/app-ui";
import { ExpenseActions, RowActions } from "@/components/actions";
import { ExpenseDetail, ExpenseForm } from "@/components/forms";
import { useApp } from "@/components/store";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fd, rs, sum } from "@/lib/format";

const FILTERS = [{ value: "all", label: "All requests" }, { value: "pending", label: "Pending" }, { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" }, { value: "cancelled", label: "Cancelled" }];

export default function Expenses() {
  const { D, h, nm, openModal } = useApp();
  const router = useRouter();
  const [tab, setTab] = useState<"list" | "customers">("list");
  const [filter, setFilter] = useState("all");
  const byType = (t: string) => sum(D.expenses.filter((e) => e.type === t && e.status === "approved"), (e) => e.amount);

  const rows = D.expenses.filter((e) => filter === "all" || e.status === filter).sort((a, b) => b.createdAt - a.createdAt);
  const byCustomer = D.customers.map((c) => ({ c, s: h.cstats(c).spend })).filter((x) => x.s.count).sort((a, b) => b.s.approved - a.s.approved);

  return <>
    <PageHeader title="Expenses"><Button onClick={() => openModal(<ExpenseForm />)}><PlusIcon />New expense request</Button></PageHeader>
    <SegmentedTabs value={tab} onChange={setTab} options={[["list", "Requests"], ["customers", "By customer"]]} />
    {tab === "list" ? (
      <Section title={<SelectField aria-label="Filter requests" className="w-44" value={filter} onValueChange={setFilter} options={FILTERS} />} description="Only the Admin approves expenses.">
        {rows.length ? <Table>
          <TableHeader><TableRow><TableHead>No.</TableHead><TableHead>Date</TableHead><TableHead>Against</TableHead><TableHead>Category</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead><TableHead>Raised by</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{rows.map((e) => (
            <TableRow key={e.id}>
              <TableCell><Button variant="link" className="h-auto p-0 font-mono" onClick={() => openModal(<ExpenseDetail e={e} />)}>{e.no}</Button></TableCell>
              <TableCell>{fd(e.createdAt)}</TableCell><TableCell>{h.expFor(e)}</TableCell><TableCell>{e.category}</TableCell><TableCell className="num">{rs(e.amount)}</TableCell>
              <TableCell><StatusBadge s={e.status} /></TableCell><TableCell className="text-muted-foreground">{nm(e.createdBy)}</TableCell><RowActions><ExpenseActions e={e} /></RowActions>
            </TableRow>
          ))}</TableBody>
        </Table> : <EmptyState>No expense requests yet.</EmptyState>}
      </Section>
    ) : <>
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="On customers" value={rs(byType("customer"))} />
        <Stat label="On employees" value={rs(byType("employee"))} />
        <Stat label="General business" value={rs(byType("business"))} />
      </div>
      <Section title="Total expenditure by customer" description="Approved expenses only">
        {byCustomer.length ? <Table>
          <TableHeader><TableRow><TableHead>Customer</TableHead><TableHead className="text-right">Approved</TableHead><TableHead className="text-right">Pending</TableHead><TableHead className="text-right">Requests</TableHead></TableRow></TableHeader>
          <TableBody>{byCustomer.map(({ c, s }) => (
            <TableRow key={c.id} className="cursor-pointer" onClick={() => router.push(`/customers/${c.id}`)}>
              <TableCell>{c.name} <span className="font-mono text-muted-foreground">{c.id}</span></TableCell><TableCell className="num">{rs(s.approved)}</TableCell><TableCell className="num">{rs(s.pending)}</TableCell><TableCell className="num">{s.count}</TableCell>
            </TableRow>
          ))}</TableBody>
        </Table> : <EmptyState>No expenses have been raised against customers yet.</EmptyState>}
      </Section>
    </>}
  </>;
}
