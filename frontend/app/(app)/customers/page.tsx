"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon, SearchIcon } from "lucide-react";
import { EmptyState, PageHeader, Section } from "@/components/app-ui";
import { CustomerForm } from "@/components/forms";
import { useApp } from "@/components/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fd, rs } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function Customers() {
  const { D, h, openModal } = useApp();
  const router = useRouter();
  const [q, setQ] = useState("");
  const ql = q.toLowerCase();
  const rows = D.customers.map((c) => ({ c, s: h.cstats(c) }))
    .filter((x) => !ql || `${x.c.name} ${x.c.id} ${x.c.phone}`.toLowerCase().includes(ql))
    .sort((a, b) => a.c.id.localeCompare(b.c.id, undefined, { numeric: true }));

  return <>
    <PageHeader title="Customers"><Button onClick={() => openModal(<CustomerForm />)}><PlusIcon />New customer</Button></PageHeader>
    <Section title={
      <InputGroup className="max-w-sm">
        <InputGroupInput placeholder="Search name, ID or phone" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search customers" />
        <InputGroupAddon><SearchIcon /></InputGroupAddon>
      </InputGroup>
    }>
      {rows.length ? <Table>
        <TableHeader><TableRow><TableHead>ID</TableHead><TableHead>Customer</TableHead><TableHead>Phone</TableHead><TableHead>Branches</TableHead><TableHead className="text-right">Credit</TableHead><TableHead>Next due</TableHead><TableHead>Order cycle</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map(({ c, s }) => (
          <TableRow key={c.id} className="cursor-pointer" onClick={() => router.push(`/customers/${c.id}`)}>
            <TableCell className="font-mono">{c.id}</TableCell>
            <TableCell className="font-medium">{c.name}</TableCell>
            <TableCell className="font-mono">{c.phone}</TableCell>
            <TableCell><div className="flex flex-wrap gap-1">{s.branches.length ? s.branches.map((b) => <Badge key={b} variant="outline">{h.bName(b)}</Badge>) : <span className="text-muted-foreground">–</span>}</div></TableCell>
            <TableCell className={cn("num", s.overdueAmt && "text-destructive")}>{rs(s.credit)}{c.creditLimit > 0 && s.credit > c.creditLimit && <div><Badge variant="destructive">Over limit</Badge></div>}</TableCell>
            <TableCell className={cn(s.nextDue && s.nextDue < Date.now() && "text-destructive")}>{fd(s.nextDue)}</TableCell>
            <TableCell>{c.cycleDays ? `Every ${c.cycleDays} days` : "–"}</TableCell>
          </TableRow>
        ))}</TableBody>
      </Table> : <EmptyState>{D.customers.length ? "No customer matches that search." : "No customers yet. Create the first one to get an Axis customer ID."}</EmptyState>}
    </Section>
  </>;
}
