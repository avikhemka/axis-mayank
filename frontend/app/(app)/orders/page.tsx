"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { EmptyState, LoadingState, PageHeader, Pager, SegmentedTabs, Section, SelectField, StatusBadge } from "@/components/app-ui";
import { OrderActions, ReturnActions, RowActions } from "@/components/actions";
import { OrderDetail, OrderForm, ReturnDetail, ReturnForm } from "@/components/forms";
import { useApi, useApp } from "@/components/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withQuery } from "@/lib/api";
import { PAGE_SIZE } from "@/lib/derive";
import { fd, rs } from "@/lib/format";
import type { OrderRow, Paginated, ReturnRow } from "@/lib/types";

const FILTERS = [{ value: "all", label: "All orders" }, { value: "pending", label: "Pending" }, { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" }, { value: "cancelled", label: "Cancelled" }];

const link = (label: string, onClick: () => void) => <Button variant="link" className="h-auto p-0 font-mono" onClick={onClick}>{label}</Button>;

export default function Orders() {
  const { lookups, openModal } = useApp();
  const [tab, setTab] = useState<"orders" | "returns">("orders");
  const ready = lookups.branches.length && lookups.products.length && lookups.customers.length;

  return <>
    <PageHeader title="Sales orders">{tab === "orders" && ready ? <Button onClick={() => openModal(<OrderForm />)}><PlusIcon />New sales order</Button> : null}</PageHeader>
    <SegmentedTabs value={tab} onChange={setTab} options={[["orders", "Orders"], ["returns", "Returns and credit notes"]]} />
    {tab === "orders" ? <OrdersTab ready={!!ready} /> : <ReturnsTab />}
  </>;
}

function OrdersTab({ ready }: { ready: boolean }) {
  const { nm, openModal } = useApp();
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const { data } = useApi<Paginated<OrderRow>>(withQuery("/orders", { status: filter, page, size: PAGE_SIZE }));
  const rows = data?.items || [];
  return (
    <Section title={<SelectField aria-label="Filter orders" className="w-44" value={filter} onValueChange={(v) => { setFilter(v); setPage(1); }} options={FILTERS} />}
      description="Approving an order deducts its quantities from the branch's stock and creates the invoice.">
      {!data ? <LoadingState /> : rows.length ? <>
        <Table>
          <TableHeader><TableRow><TableHead>Order</TableHead><TableHead>Date</TableHead><TableHead>Customer</TableHead><TableHead>Branch</TableHead><TableHead className="text-right">Total</TableHead><TableHead>Status</TableHead><TableHead>Raised by</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{rows.map((o) => (
            <TableRow key={o.id}>
              <TableCell>{link(o.no, () => openModal(<OrderDetail id={o.id} no={o.no} />))}</TableCell>
              <TableCell>{fd(o.createdAt)}</TableCell><TableCell>{o.customerName}</TableCell><TableCell>{o.branchName}</TableCell><TableCell className="num">{rs(o.total)}</TableCell>
              <TableCell><div className="flex gap-1"><StatusBadge s={o.status} />{o.status === "pending" && o.creditCheck && <Badge variant="warning">Credit check</Badge>}</div></TableCell>
              <TableCell className="text-muted-foreground">{nm(o.createdBy)}</TableCell>
              <RowActions><OrderActions o={o} />{o.returnable && <Button size="sm" variant="ghost" onClick={() => openModal(<ReturnForm o={o} />)}>Return</Button>}</RowActions>
            </TableRow>
          ))}</TableBody>
        </Table>
        <Pager page={data.page} size={data.size} total={data.total} onPage={setPage} />
      </> : <EmptyState>{ready ? "No orders in this view." : "Add at least one branch, product and customer before raising sales orders."}</EmptyState>}
    </Section>
  );
}

function ReturnsTab() {
  const { nm, openModal } = useApp();
  const [page, setPage] = useState(1);
  const { data } = useApi<Paginated<ReturnRow>>(withQuery("/returns", { page, size: PAGE_SIZE }));
  const rows = data?.items || [];
  return (
    <Section title="Returns and credit notes" description="Raise a return from an approved order. Approval reduces the invoice and, if chosen, puts the goods back in stock.">
      {!data ? <LoadingState /> : rows.length ? <>
        <Table>
          <TableHeader><TableRow><TableHead>Credit note</TableHead><TableHead>Date</TableHead><TableHead>Order</TableHead><TableHead>Customer</TableHead><TableHead>Branch</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Stock</TableHead><TableHead>Status</TableHead><TableHead>Raised by</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell>{link(r.no, () => openModal(<ReturnDetail id={r.id} no={r.no} />))}</TableCell>
              <TableCell>{fd(r.createdAt)}</TableCell><TableCell className="font-mono">{r.orderNo}</TableCell><TableCell>{r.customerName}</TableCell><TableCell>{r.branchName}</TableCell>
              <TableCell className="num">{rs(r.total)}</TableCell><TableCell>{r.restock ? "Restocked" : "Not restocked"}</TableCell><TableCell><StatusBadge s={r.status} /></TableCell>
              <TableCell className="text-muted-foreground">{nm(r.createdBy)}</TableCell><RowActions><ReturnActions r={r} /></RowActions>
            </TableRow>
          ))}</TableBody>
        </Table>
        <Pager page={data.page} size={data.size} total={data.total} onPage={setPage} />
      </> : <EmptyState>No returns yet.</EmptyState>}
    </Section>
  );
}
