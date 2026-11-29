"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckIcon } from "lucide-react";
import { EmptyState, PageHeader, Section, Stat } from "@/components/app-ui";
import { useApp } from "@/components/store";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { fd, rs } from "@/lib/format";
import { cn } from "@/lib/utils";

const KIND = { order: "Sales order", expense: "Expense", change: "Inventory", return: "Return" } as const;

export default function Dashboard() {
  const { summary, nm, isAdmin, isApprover } = useApp();
  const router = useRouter();
  if (!summary) return null;
  const { receivable: rc, queue: list, collectNext: collect, lowStock: low, setup: st } = summary;
  const pendingCount = isApprover ? summary.awaitingMe : summary.myPending;
  const setup = !st.branches || !st.products || !st.customers;
  const waiting = isAdmin ? summary.waitingAccess : 0;
  const steps: [boolean, string, string, string?][] = [
    [st.branches > 0, "/branches", "Add your branches", isAdmin ? undefined : "Admin adds branches"],
    [st.products > 0, "/inventory", "Add products and opening stock"],
    [st.customers > 0, "/customers", "Create customers"],
  ];

  return <>
    <PageHeader title="Dashboard" />
    {waiting > 0 && (
      <Alert><AlertDescription>{waiting} {waiting === 1 ? "person is" : "people are"} waiting for access. <Link href="/team" className="underline underline-offset-4">Review requests</Link></AlertDescription></Alert>
    )}
    {setup && (
      <Section title="Set up Axis Accounts" description="Work through these in order. Each step unlocks the next." flush={false}>
        <ol className="grid gap-2 text-sm">
          {steps.map(([done, href, label, note], i) => (
            <li key={href} className="flex items-center gap-2">
              <span className={cn("flex size-5 items-center justify-center rounded-full border text-xs", done && "border-success bg-success text-background")}>{done ? <CheckIcon className="size-3" /> : i + 1}</span>
              <Link href={href} className="underline-offset-4 hover:underline">{label}</Link>
              {note && <span className="text-muted-foreground">({note})</span>}
            </li>
          ))}
        </ol>
      </Section>
    )}
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Stat label="Credit outstanding" value={rs(rc.outstanding)} sub={`${rc.openCount} open invoices`} />
      <Stat label="Overdue" tone={rc.overdueCount ? "crit" : undefined} value={rs(rc.overdue)} sub={`${rc.overdueCount} invoice${rc.overdueCount === 1 ? "" : "s"} past due`} />
      <Stat label={isApprover ? "Awaiting you" : "Your requests pending"} value={pendingCount} sub={isAdmin ? "expenses, orders, changes" : isApprover ? "orders, inventory changes" : "with Admin or Head of Accounts"} />
      <Stat label="Approved spend, this month" value={rs(summary.spendThisMonth)} sub="all expense types" />
    </div>
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title={isApprover ? "Needs your approval" : "Your pending requests"} action={<Button asChild variant="link" size="sm"><Link href="/approvals">Open approvals</Link></Button>}>
        {list.length ? <Table><TableBody>
          {list.slice(0, 7).map((x) => (
            <TableRow key={x.kind + x.id}>
              <TableCell><Badge variant="secondary">{KIND[x.kind]}</Badge></TableCell>
              <TableCell className="whitespace-normal">{x.title}<div className="text-xs text-muted-foreground">{x.sub}</div></TableCell>
              <TableCell className="text-right text-xs text-muted-foreground">{nm(x.by)}<br />{fd(x.ts)}</TableCell>
            </TableRow>
          ))}
        </TableBody></Table> : <EmptyState>Nothing waiting.</EmptyState>}
      </Section>
      <Section title="Collect next" action={<Button asChild variant="link" size="sm"><Link href="/customers">All customers</Link></Button>}>
        {collect.length ? <Table><TableBody>
          {collect.map((i) => (
            <TableRow key={i.orderId} className="cursor-pointer" onClick={() => router.push(`/customers/${i.customerId}`)}>
              <TableCell className="whitespace-normal">{i.customerName}<div className="font-mono text-xs text-muted-foreground">{i.no} · {i.branchName}</div></TableCell>
              <TableCell className="num">{rs(i.outstanding)}</TableCell>
              <TableCell className={cn("text-right", i.overdue && "text-destructive")}>{i.overdue ? "Overdue since " : "Due "}{fd(i.dueAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody></Table> : <EmptyState>No open invoices. Approved sales orders appear here until paid.</EmptyState>}
      </Section>
    </div>
    {low.length > 0 && (
      <Section title="Low stock" action={<Button asChild variant="link" size="sm"><Link href="/inventory">Inventory</Link></Button>}>
        <Table><TableBody>
          {low.map((x) => <TableRow key={x.productId}><TableCell>{x.name}</TableCell><TableCell className="num">{x.total} {x.unit}</TableCell><TableCell className="text-right text-xs text-muted-foreground">reorder at {x.reorderAt}</TableCell></TableRow>)}
        </TableBody></Table>
      </Section>
    )}
  </>;
}
