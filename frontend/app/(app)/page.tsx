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
import { queue } from "@/lib/derive";
import { fd, rs, sum } from "@/lib/format";
import { cn } from "@/lib/utils";

const KIND = { order: "Sales order", expense: "Expense", change: "Inventory", return: "Return" } as const;

export default function Dashboard() {
  const { D, h, me, nm, isAdmin, isApprover } = useApp();
  const router = useRouter();
  const inv = h.invoices(), od = inv.filter((i) => i.overdue);
  const m0 = new Date(); m0.setDate(1); m0.setHours(0, 0, 0, 0);
  const spendM = sum(D.expenses.filter((e) => e.status === "approved" && (e.decision?.at || 0) >= m0.getTime()), (e) => e.amount);
  const q = queue(D, h, isAdmin, isApprover), mine = q.filter((x) => x.canAct), own = q.filter((x) => x.by === me?.id);
  const list = isApprover ? mine : own;
  const low = D.products.filter((p) => Number(p.reorderAt) > 0)
    .map((p) => ({ p, t: sum(D.stock.filter((s) => s.productId === p.id && D.branches.some((b) => b.id === s.branchId)), (s) => s.qty) }))
    .filter((x) => x.t <= Number(x.p.reorderAt));
  const setup = !D.branches.length || !D.products.length || !D.customers.length;
  const collect = inv.filter((i) => i.out > 0).slice(0, 8);
  const waiting = isAdmin ? D.staff.filter((s) => s.id !== me?.id && s.status === "pending").length : 0;
  const steps: [boolean, string, string, string?][] = [
    [D.branches.length > 0, "/branches", "Add your branches", isAdmin ? undefined : "Admin adds branches"],
    [D.products.length > 0, "/inventory", "Add products and opening stock"],
    [D.customers.length > 0, "/customers", "Create customers"],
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
      <Stat label="Credit outstanding" value={rs(sum(inv, (i) => i.out))} sub={`${inv.filter((i) => i.out > 0).length} open invoices`} />
      <Stat label="Overdue" tone={od.length ? "crit" : undefined} value={rs(sum(od, (i) => i.out))} sub={`${od.length} invoice${od.length === 1 ? "" : "s"} past due`} />
      <Stat label={isApprover ? "Awaiting you" : "Your requests pending"} value={list.length} sub={isAdmin ? "expenses, orders, changes" : isApprover ? "orders, inventory changes" : "with Admin or Head of Accounts"} />
      <Stat label="Approved spend, this month" value={rs(spendM)} sub="all expense types" />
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
            <TableRow key={i.o.id} className="cursor-pointer" onClick={() => router.push(`/customers/${i.o.customerId}`)}>
              <TableCell className="whitespace-normal">{h.cName(i.o.customerId)}<div className="font-mono text-xs text-muted-foreground">{i.o.no} · {h.bName(i.o.branchId)}</div></TableCell>
              <TableCell className="num">{rs(i.out)}</TableCell>
              <TableCell className={cn("text-right", i.overdue && "text-destructive")}>{i.overdue ? "Overdue since " : "Due "}{fd(i.due)}</TableCell>
            </TableRow>
          ))}
        </TableBody></Table> : <EmptyState>No open invoices. Approved sales orders appear here until paid.</EmptyState>}
      </Section>
    </div>
    {low.length > 0 && (
      <Section title="Low stock" action={<Button asChild variant="link" size="sm"><Link href="/inventory">Inventory</Link></Button>}>
        <Table><TableBody>
          {low.map((x) => <TableRow key={x.p.id}><TableCell>{x.p.name}</TableCell><TableCell className="num">{x.t} {x.p.unit}</TableCell><TableCell className="text-right text-xs text-muted-foreground">reorder at {x.p.reorderAt}</TableCell></TableRow>)}
        </TableBody></Table>
      </Section>
    )}
  </>;
}
