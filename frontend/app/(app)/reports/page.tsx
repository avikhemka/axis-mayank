"use client";

import { useRouter } from "next/navigation";
import { DownloadIcon } from "lucide-react";
import { EmptyState, PageHeader, Section, Stat } from "@/components/app-ui";
import { useApp } from "@/components/store";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { downloadCsv } from "@/lib/csv";
import { BUCKETS } from "@/lib/derive";
import { iso, rs, sum } from "@/lib/format";
import { cn } from "@/lib/utils";

const EXPORTS: [string, string][] = [["invoices", "Invoices"], ["ageing", "Ageing"], ["customers", "Customers"], ["expenses", "Expenses"], ["stock", "Stock by branch"]];

export default function Reports() {
  const { D, h, nm, isApprover } = useApp();
  const router = useRouter();
  const ag = h.ageing(), tot = (k: "cur" | "b1" | "b2" | "b3" | "total") => sum(ag, (r) => r[k]);
  const late = tot("b1") + tot("b2") + tot("b3");

  function exportCsv(kind: string) {
    if (kind === "invoices") {
      const rows: unknown[][] = [["Invoice", "Customer ID", "Customer", "Branch", "Issued", "Due", "Total", "Paid", "Credit notes", "Outstanding", "Status"]];
      h.invoices().forEach((i) => rows.push([i.o.no, i.o.customerId, h.cName(i.o.customerId), h.bName(i.o.branchId), iso(i.issued), iso(i.due), i.o.total, i.paid, i.credited, i.out, i.out <= 0 ? "Paid" : i.overdue ? "Overdue" : "Open"]));
      return downloadCsv("axis-invoices", rows);
    }
    if (kind === "expenses") {
      const rows: unknown[][] = [["No.", "Date", "Type", "Against", "Category", "Amount", "Status", "Raised by", "Decided by", "Decided on", "Description"]];
      D.expenses.slice().sort((a, b) => a.createdAt - b.createdAt).forEach((e) => rows.push([e.no, iso(e.createdAt), e.type, h.expFor(e), e.category, e.amount, e.status, nm(e.createdBy), e.decision ? nm(e.decision.by) : "", e.decision ? iso(e.decision.at) : "", e.description]));
      return downloadCsv("axis-expenses", rows);
    }
    if (kind === "customers") {
      const rows: unknown[][] = [["Customer ID", "Name", "Phone", "Branches", "Credit limit", "Outstanding", "Overdue", "Next due", "Order cycle (days)", "Spend on customer (approved)"]];
      D.customers.slice().sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })).forEach((c) => {
        const s = h.cstats(c);
        rows.push([c.id, c.name, c.phone, s.branches.map(h.bName).join("; "), c.creditLimit, s.credit, s.overdueAmt, s.nextDue ? iso(s.nextDue) : "", c.cycleDays, s.spend.approved]);
      });
      return downloadCsv("axis-customers", rows);
    }
    if (kind === "ageing") {
      const rows: unknown[][] = [["Customer ID", "Customer", ...BUCKETS.map((b) => b[1]), "Total"]];
      ag.forEach((r) => rows.push([r.id, h.cName(r.id), ...BUCKETS.map((b) => r[b[0]]), r.total]));
      return downloadCsv("axis-ageing", rows);
    }
    const brs = D.branches.slice().sort((a, b) => a.name.localeCompare(b.name));
    const rows: unknown[][] = [["Product", "SKU", "Unit", "Price", ...brs.map((b) => b.name), "Total"]];
    D.products.slice().sort((a, b) => a.name.localeCompare(b.name)).forEach((p) => rows.push([p.name, p.sku, p.unit, p.price, ...brs.map((b) => h.stockQty(b.id, p.id)), sum(brs, (b) => h.stockQty(b.id, p.id))]));
    downloadCsv("axis-stock", rows);
  }

  return <>
    <PageHeader title="Reports" />
    <div className="grid gap-4 sm:grid-cols-3">
      <Stat label="Total receivable" value={rs(tot("total"))} />
      <Stat label="Past due" tone={late > 0 ? "crit" : undefined} value={rs(late)} />
      <Stat label="Over 60 days late" tone={tot("b3") > 0 ? "crit" : undefined} value={rs(tot("b3"))} />
    </div>
    <Section title="Receivables ageing" description="Days past each invoice's due date">
      {ag.length ? <Table>
        <TableHeader><TableRow><TableHead>Customer</TableHead>{BUCKETS.map((b) => <TableHead key={b[0]} className="text-right">{b[1]}</TableHead>)}<TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
        <TableBody>
          {ag.map((r) => (
            <TableRow key={r.id} className="cursor-pointer" onClick={() => router.push(`/customers/${r.id}`)}>
              <TableCell>{h.cName(r.id)} <span className="font-mono text-muted-foreground">{r.id}</span></TableCell>
              {BUCKETS.map((b) => <TableCell key={b[0]} className={cn("num", b[0] !== "cur" && r[b[0]] > 0 && "text-destructive")}>{r[b[0]] ? rs(r[b[0]]) : "–"}</TableCell>)}
              <TableCell className="num font-medium">{rs(r.total)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter><TableRow><TableCell>Total</TableCell>{BUCKETS.map((b) => <TableCell key={b[0]} className="num">{rs(tot(b[0]))}</TableCell>)}<TableCell className="num">{rs(tot("total"))}</TableCell></TableRow></TableFooter>
      </Table> : <EmptyState>Nothing is owed right now. Approved sales orders appear here until they are paid.</EmptyState>}
    </Section>
    <Section title="Export" description="Files open in Excel. Each customer's own statement is on their profile." flush={false}>
      {isApprover
        ? <div className="flex flex-wrap gap-2">{EXPORTS.map(([k, l]) => <Button key={k} variant="outline" onClick={() => exportCsv(k)}><DownloadIcon />{l} CSV</Button>)}</div>
        : <p className="text-sm text-muted-foreground">Exports are available to the Admin and Head of Accounts.</p>}
    </Section>
  </>;
}
