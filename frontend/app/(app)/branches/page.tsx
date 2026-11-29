"use client";

import { FormEvent, useState } from "react";
import { del, post } from "@/lib/api";
import { ActionButton, EmptyState, FormField, PageHeader, Section } from "@/components/app-ui";
import { RowActions } from "@/components/actions";
import { useApp } from "@/components/store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { sum } from "@/lib/format";

export default function Branches() {
  const { D, h, isAdmin, run } = useApp();
  const [rm, setRm] = useState<string | null>(null);
  const brs = D.branches.slice().sort((a, b) => a.name.localeCompare(b.name));

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = e.currentTarget, fd = new FormData(f);
    const name = String(fd.get("name") || "").trim();
    if (!name) return;
    if (await run(() => post("/branches", { name, city: String(fd.get("city") || "").trim() }), "Branch added.")) f.reset();
  }

  return <>
    <PageHeader title="Branches" />
    {isAdmin && (
      <Section title="Add a branch" flush={false}>
        <form className="grid items-end gap-4 sm:grid-cols-[1fr_1fr_auto]" onSubmit={add}>
          <FormField label="Branch name" htmlFor="b-name"><Input id="b-name" name="name" required placeholder="e.g. Pokhara Depot" /></FormField>
          <FormField label="City or region" htmlFor="b-city"><Input id="b-city" name="city" placeholder="Pokhara" /></FormField>
          <Button type="submit">Add branch</Button>
        </form>
      </Section>
    )}
    <Section title="All branches">
      {brs.length ? <Table>
        <TableHeader><TableRow><TableHead>Branch</TableHead><TableHead>City</TableHead><TableHead className="text-right">Products stocked</TableHead><TableHead className="text-right">Units in stock</TableHead><TableHead className="text-right">Customers</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>{brs.map((b) => {
          const st = D.stock.filter((s) => s.branchId === b.id && s.qty > 0);
          return (
            <TableRow key={b.id}>
              <TableCell className="font-medium">{b.name}</TableCell><TableCell>{b.city || "–"}</TableCell><TableCell className="num">{st.length}</TableCell><TableCell className="num">{sum(st, (s) => s.qty)}</TableCell>
              <TableCell className="num">{D.customers.filter((c) => h.cstats(c).branches.includes(b.id)).length}</TableCell>
              <RowActions>{isAdmin && (rm === b.id ? <>
                <span className="self-center text-xs text-destructive">Remove {b.name} and its stock records?</span>
                <ActionButton size="sm" variant="destructive" onClick={async () => { if (await run(() => del(`/branches/${b.id}`), "Branch removed.")) setRm(null); }}>Remove</ActionButton>
                <Button size="sm" variant="outline" onClick={() => setRm(null)}>Keep</Button>
              </> : <Button size="sm" variant="ghost" onClick={() => setRm(b.id)}>Remove</Button>)}</RowActions>
            </TableRow>
          );
        })}</TableBody>
      </Table> : <EmptyState>No branches yet. {isAdmin ? "Add your first branch above." : "The Admin adds and removes branches."}</EmptyState>}
    </Section>
  </>;
}
