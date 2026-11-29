"use client";

import { useMemo, useState } from "react";
import { PencilIcon, PlusIcon } from "lucide-react";
import { Combobox, EmptyState, LoadingState, PageHeader, Section } from "@/components/app-ui";
import { ChangeTable } from "@/components/actions";
import { ProductForm, StockForm } from "@/components/forms";
import { useApi, useApp } from "@/components/store";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withQuery } from "@/lib/api";
import { ft, rs } from "@/lib/format";
import type { InventoryData, StockLog } from "@/lib/types";
import { cn } from "@/lib/utils";

const KIND: Record<string, string> = { manual: "Manual change", request: "Approved request", order: "Sales order", return: "Return", reversal: "Reversal" };

export default function Inventory() {
  const { isApprover, openModal } = useApp();
  const { data } = useApi<InventoryData>("/inventory");
  const brs = useMemo(() => (data?.branches || []).slice().sort((a, b) => a.name.localeCompare(b.name)), [data]);
  const prods = useMemo(() => (data?.products || []).slice().sort((a, b) => a.name.localeCompare(b.name)), [data]);
  const qty = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of data?.stock || []) m.set(`${s.branchId}|${s.productId}`, Number(s.qty) || 0);
    return (b: string, p: string) => m.get(`${b}|${p}`) || 0;
  }, [data]);
  const pend = data?.pendingChanges || [];

  return <>
    <PageHeader title="Inventory"><Button onClick={() => openModal(<ProductForm />)}><PlusIcon />{isApprover ? "Add product" : "Request new product"}</Button></PageHeader>
    <p className="-mt-2 text-sm text-muted-foreground">{isApprover ? "You can change products and stock directly." : "Changes you make here are sent to the Head of Accounts for approval."} Sales orders deduct stock automatically when approved. Click a quantity to change it.</p>
    <Section title="Stock by branch">
      {!data ? <LoadingState /> : prods.length && brs.length ? <Table>
        <TableHeader><TableRow><TableHead>Product</TableHead><TableHead className="text-right">Price</TableHead>{brs.map((b) => <TableHead key={b.id} className="text-right">{b.name}</TableHead>)}<TableHead className="text-right">Total</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>{prods.map((p) => {
          let total = 0;
          return (
            <TableRow key={p.id}>
              <TableCell>{p.name}<div className="font-mono text-xs text-muted-foreground">{[p.sku, p.unit || "unit"].filter(Boolean).join(" · ")}</div></TableCell>
              <TableCell className="num">{rs(p.price)}</TableCell>
              {brs.map((b) => {
                const q = qty(b.id, p.id);
                total += q;
                return <TableCell key={b.id} className="text-right">
                  <Button variant="ghost" size="sm" className={cn("font-mono tabular-nums", !q && "text-muted-foreground")} title={"Change stock" + (isApprover ? "" : " (needs approval)")}
                    onClick={() => openModal(<StockForm b={b.id} p={p.id} cur={q} />)}>{q}</Button>
                </TableCell>;
              })}
              <TableCell className="num font-medium">{total}</TableCell>
              <TableCell className="text-right"><Button variant="ghost" size="icon" aria-label={`Edit ${p.name}`} onClick={() => openModal(<ProductForm p={p} />)}><PencilIcon /></Button></TableCell>
            </TableRow>
          );
        })}</TableBody>
      </Table> : <EmptyState>{!brs.length ? "Add a branch first (Admin), then add products and stock." : "No products yet. Add your first product, then click a quantity to set its stock at each branch."}</EmptyState>}
    </Section>
    <StockHistory />
    {pend.length > 0 && <Section title="Inventory changes awaiting approval"><ChangeTable list={pend} /></Section>}
  </>;
}

function StockHistory() {
  const { lookups, nm, bName, product } = useApp();
  const [sh, setSh] = useState("all");
  const { data: log } = useApi<StockLog[]>(withQuery("/stock-log", { productId: sh === "all" ? null : sh, limit: 60 }));
  const options = useMemo(() => [
    { value: "all", label: "All products" },
    ...lookups.products.slice().sort((a, b) => a.name.localeCompare(b.name)).map((p) => ({ value: p.id, label: p.name, keywords: p.sku })),
  ], [lookups.products]);

  return (
    <Section title="Stock history" action={
      <Combobox aria-label="Filter by product" className="w-56" value={sh} onValueChange={setSh} options={options} searchPlaceholder="Search product or SKU" emptyText="No product matches." />}>
      {!log ? <LoadingState /> : log.length ? <Table>
        <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Product</TableHead><TableHead>Branch</TableHead><TableHead className="text-right">Change</TableHead><TableHead className="text-right">Now</TableHead><TableHead>Type</TableHead><TableHead>Reason</TableHead><TableHead>By</TableHead></TableRow></TableHeader>
        <TableBody>{log.map((l) => (
          <TableRow key={l.id}>
            <TableCell>{ft(l.at)}</TableCell><TableCell>{product(l.productId)?.name || "Removed product"}</TableCell><TableCell>{bName(l.branchId)}</TableCell>
            <TableCell className={cn("num", l.delta < 0 ? "text-destructive" : "text-success")}>{l.delta > 0 ? "+" : ""}{l.delta}</TableCell><TableCell className="num">{l.after}</TableCell>
            <TableCell>{KIND[l.kind] || l.kind}{l.ref && <span className="ml-1 font-mono text-muted-foreground">{l.ref}</span>}</TableCell><TableCell>{l.reason}</TableCell><TableCell className="text-muted-foreground">{nm(l.by)}</TableCell>
          </TableRow>
        ))}</TableBody>
      </Table> : <EmptyState>No stock movements yet. Every change to stock is recorded here with who made it and why.</EmptyState>}
    </Section>
  );
}
