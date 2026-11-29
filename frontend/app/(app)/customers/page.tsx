"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon, SearchIcon } from "lucide-react";
import { EmptyState, LoadingState, PageHeader, Pager, Section } from "@/components/app-ui";
import { CustomerForm } from "@/components/forms";
import { useApi, useApp, useDebounced } from "@/components/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withQuery } from "@/lib/api";
import { PAGE_SIZE } from "@/lib/derive";
import { fd, rs } from "@/lib/format";
import type { CustomerRow, Paginated } from "@/lib/types";
import { cn } from "@/lib/utils";

export default function Customers() {
  const { bName, openModal } = useApp();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const search = useDebounced(q.trim(), 250);
  const { data } = useApi<Paginated<CustomerRow>>(withQuery("/customers", { q: search, page, size: PAGE_SIZE }));
  const rows = data?.items || [];
  const now = Date.now();

  return <>
    <PageHeader title="Customers"><Button onClick={() => openModal(<CustomerForm />)}><PlusIcon />New customer</Button></PageHeader>
    <Section title={
      <InputGroup className="max-w-sm">
        <InputGroupInput placeholder="Search name, ID or phone" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Search customers" />
        <InputGroupAddon><SearchIcon /></InputGroupAddon>
      </InputGroup>
    }>
      {!data ? <LoadingState /> : rows.length ? <>
        <Table>
          <TableHeader><TableRow><TableHead>ID</TableHead><TableHead>Customer</TableHead><TableHead>Phone</TableHead><TableHead>Branches</TableHead><TableHead className="text-right">Credit</TableHead><TableHead>Next due</TableHead><TableHead>Order cycle</TableHead></TableRow></TableHeader>
          <TableBody>{rows.map((c) => (
            <TableRow key={c.id} className="cursor-pointer" onClick={() => router.push(`/customers/${c.id}`)}>
              <TableCell className="font-mono">{c.id}</TableCell>
              <TableCell className="font-medium">{c.name}</TableCell>
              <TableCell className="font-mono">{c.phone}</TableCell>
              <TableCell><div className="flex flex-wrap gap-1">{c.branchIds?.length ? c.branchIds.map((b) => <Badge key={b} variant="outline">{bName(b)}</Badge>) : <span className="text-muted-foreground">–</span>}</div></TableCell>
              <TableCell className={cn("num", c.overdue && "text-destructive")}>{rs(c.credit)}{c.overLimit && <div><Badge variant="destructive">Over limit</Badge></div>}</TableCell>
              <TableCell className={cn(c.nextDue && c.nextDue < now && "text-destructive")}>{fd(c.nextDue)}</TableCell>
              <TableCell>{c.cycleDays ? `Every ${c.cycleDays} days` : "–"}</TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
        <Pager page={data.page} size={data.size} total={data.total} onPage={setPage} />
      </> : <EmptyState>{search ? "No customer matches that search." : "No customers yet. Create the first one to get an Axis customer ID."}</EmptyState>}
    </Section>
  </>;
}
