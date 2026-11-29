"use client";

import { useRouter } from "next/navigation";
import { DownloadIcon } from "lucide-react";
import { EmptyState, LoadingState, PageHeader, Section, Stat } from "@/components/app-ui";
import { useApi, useApp } from "@/components/store";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BUCKETS } from "@/lib/derive";
import { rs } from "@/lib/format";
import type { Ageing } from "@/lib/types";
import { cn } from "@/lib/utils";

const EXPORTS: [string, string][] = [["invoices", "Invoices"], ["ageing", "Ageing"], ["customers", "Customers"], ["expenses", "Expenses"], ["stock", "Stock by branch"]];

export default function Reports() {
  const { isApprover } = useApp();
  const router = useRouter();
  const { data } = useApi<Ageing>("/reports/ageing");
  const ag = data?.rows || [];
  const t = data?.totals || { cur: 0, b1: 0, b2: 0, b3: 0, total: 0 };
  const late = t.b1 + t.b2 + t.b3;

  return <>
    <PageHeader title="Reports" />
    <div className="grid gap-4 sm:grid-cols-3">
      <Stat label="Total receivable" value={rs(t.total)} />
      <Stat label="Past due" tone={late > 0 ? "crit" : undefined} value={rs(late)} />
      <Stat label="Over 60 days late" tone={t.b3 > 0 ? "crit" : undefined} value={rs(t.b3)} />
    </div>
    <Section title="Receivables ageing" description="Days past each invoice's due date">
      {!data ? <LoadingState /> : ag.length ? <Table>
        <TableHeader><TableRow><TableHead>Customer</TableHead>{BUCKETS.map((b) => <TableHead key={b[0]} className="text-right">{b[1]}</TableHead>)}<TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
        <TableBody>
          {ag.map((r) => (
            <TableRow key={r.customerId} className="cursor-pointer" onClick={() => router.push(`/customers/${r.customerId}`)}>
              <TableCell>{r.name} <span className="font-mono text-muted-foreground">{r.customerId}</span></TableCell>
              {BUCKETS.map((b) => <TableCell key={b[0]} className={cn("num", b[0] !== "cur" && r[b[0]] > 0 && "text-destructive")}>{r[b[0]] ? rs(r[b[0]]) : "–"}</TableCell>)}
              <TableCell className="num font-medium">{rs(r.total)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter><TableRow><TableCell>Total</TableCell>{BUCKETS.map((b) => <TableCell key={b[0]} className="num">{rs(t[b[0]])}</TableCell>)}<TableCell className="num">{rs(t.total)}</TableCell></TableRow></TableFooter>
      </Table> : <EmptyState>Nothing is owed right now. Approved sales orders appear here until they are paid.</EmptyState>}
    </Section>
    <Section title="Export" description="Files open in Excel. Each customer's own statement is on their profile." flush={false}>
      {isApprover
        ? <div className="flex flex-wrap gap-2">{EXPORTS.map(([k, l]) => <Button key={k} asChild variant="outline"><a href={`/api/exports/${k}.csv`} download><DownloadIcon />{l} CSV</a></Button>)}</div>
        : <p className="text-sm text-muted-foreground">Exports are available to the Admin and Head of Accounts.</p>}
    </Section>
  </>;
}
