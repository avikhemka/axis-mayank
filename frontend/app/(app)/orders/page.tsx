"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { EmptyState, PageHeader, SegmentedTabs, Section, SelectField, StatusBadge } from "@/components/app-ui";
import { OrderActions, ReturnActions, RowActions } from "@/components/actions";
import { OrderDetail, OrderForm, ReturnDetail, ReturnForm } from "@/components/forms";
import { useApp } from "@/components/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fd, rs } from "@/lib/format";

const FILTERS = [{ value: "all", label: "All orders" }, { value: "pending", label: "Pending" }, { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" }, { value: "cancelled", label: "Cancelled" }];

export default function Orders() {
  const { D, h, nm, openModal } = useApp();
  const [tab, setTab] = useState<"orders" | "returns">("orders");
  const [filter, setFilter] = useState("all");
  const ready = D.branches.length && D.products.length && D.customers.length;
  const link = (label: string, onClick: () => void) => <Button variant="link" className="h-auto p-0 font-mono" onClick={onClick}>{label}</Button>;

  const header = <>
    <PageHeader title="Sales orders">{tab === "orders" && ready ? <Button onClick={() => openModal(<OrderForm />)}><PlusIcon />New sales order</Button> : null}</PageHeader>
    <SegmentedTabs value={tab} onChange={setTab} options={[["orders", "Orders"], ["returns", "Returns and credit notes"]]} />
  </>;

  if (tab === "returns") {
    const rows = D.returns.slice().sort((a, b) => b.createdAt - a.createdAt);
    return <>
      {header}
      <Section title="Returns and credit notes" description="Raise a return from an approved order. Approval reduces the invoice and, if chosen, puts the goods back in stock.">
        {rows.length ? <Table>
          <TableHeader><TableRow><TableHead>Credit note</TableHead><TableHead>Date</TableHead><TableHead>Order</TableHead><TableHead>Customer</TableHead><TableHead>Branch</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Stock</TableHead><TableHead>Status</TableHead><TableHead>Raised by</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell>{link(r.no, () => openModal(<ReturnDetail r={r} />))}</TableCell>
              <TableCell>{fd(r.createdAt)}</TableCell><TableCell className="font-mono">{h.orderNo(r.orderId)}</TableCell><TableCell>{h.cName(r.customerId)}</TableCell><TableCell>{h.bName(r.branchId)}</TableCell>
              <TableCell className="num">{rs(r.total)}</TableCell><TableCell>{r.restock ? "Restocked" : "Not restocked"}</TableCell><TableCell><StatusBadge s={r.status} /></TableCell>
              <TableCell className="text-muted-foreground">{nm(r.createdBy)}</TableCell><RowActions><ReturnActions r={r} /></RowActions>
            </TableRow>
          ))}</TableBody>
        </Table> : <EmptyState>No returns yet.</EmptyState>}
      </Section>
    </>;
  }

  const rows = D.orders.filter((o) => filter === "all" || o.status === filter).sort((a, b) => b.createdAt - a.createdAt);
  return <>
    {header}
    <Section title={<SelectField aria-label="Filter orders" className="w-44" value={filter} onValueChange={setFilter} options={FILTERS} />}
      description="Approving an order deducts its quantities from the branch's stock and creates the invoice.">
      {rows.length ? <Table>
        <TableHeader><TableRow><TableHead>Order</TableHead><TableHead>Date</TableHead><TableHead>Customer</TableHead><TableHead>Branch</TableHead><TableHead className="text-right">Total</TableHead><TableHead>Status</TableHead><TableHead>Raised by</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>{rows.map((o) => (
          <TableRow key={o.id}>
            <TableCell>{link(o.no, () => openModal(<OrderDetail o={o} />))}</TableCell>
            <TableCell>{fd(o.createdAt)}</TableCell><TableCell>{h.cName(o.customerId)}</TableCell><TableCell>{h.bName(o.branchId)}</TableCell><TableCell className="num">{rs(o.total)}</TableCell>
            <TableCell><div className="flex gap-1"><StatusBadge s={o.status} />{o.status === "pending" && h.creditIssues(o.customerId, o.total).length > 0 && <Badge variant="warning">Credit check</Badge>}</div></TableCell>
            <TableCell className="text-muted-foreground">{nm(o.createdBy)}</TableCell>
            <RowActions><OrderActions o={o} />{h.returnable(o) && <Button size="sm" variant="ghost" onClick={() => openModal(<ReturnForm o={o} />)}>Return</Button>}</RowActions>
          </TableRow>
        ))}</TableBody>
      </Table> : <EmptyState>{ready ? "No orders in this view." : "Add at least one branch, product and customer before raising sales orders."}</EmptyState>}
    </Section>
  </>;
}
