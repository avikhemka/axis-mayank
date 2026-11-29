"use client";

import { FormEvent, useMemo, useState } from "react";
import { del, post } from "@/lib/api";
import { ActionButton, EmptyState, FormField, LoadingState, PageHeader, Section } from "@/components/app-ui";
import { RowActions } from "@/components/actions";
import { useApi, useApp } from "@/components/store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { BranchRow } from "@/lib/types";

export default function Branches() {
  const { isAdmin, run } = useApp();
  const [rm, setRm] = useState<string | null>(null);
  const { data } = useApi<BranchRow[]>("/branches");
  const brs = useMemo(() => (data || []).slice().sort((a, b) => a.name.localeCompare(b.name)), [data]);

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
      {!data ? <LoadingState /> : brs.length ? <Table>
        <TableHeader><TableRow><TableHead>Branch</TableHead><TableHead>City</TableHead><TableHead className="text-right">Products stocked</TableHead><TableHead className="text-right">Units in stock</TableHead><TableHead className="text-right">Customers</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>{brs.map((b) => (
          <TableRow key={b.id}>
            <TableCell className="font-medium">{b.name}</TableCell><TableCell>{b.city || "–"}</TableCell><TableCell className="num">{b.productsStocked}</TableCell><TableCell className="num">{b.unitsInStock}</TableCell>
            <TableCell className="num">{b.customers}</TableCell>
            <RowActions>{isAdmin && (rm === b.id ? <>
              <span className="self-center text-xs text-destructive">Remove {b.name} and its stock records?</span>
              <ActionButton size="sm" variant="destructive" onClick={async () => { if (await run(() => del(`/branches/${b.id}`), "Branch removed.")) setRm(null); }}>Remove</ActionButton>
              <Button size="sm" variant="outline" onClick={() => setRm(null)}>Keep</Button>
            </> : <Button size="sm" variant="ghost" onClick={() => setRm(b.id)}>Remove</Button>)}</RowActions>
          </TableRow>
        ))}</TableBody>
      </Table> : <EmptyState>No branches yet. {isAdmin ? "Add your first branch above." : "The Admin adds and removes branches."}</EmptyState>}
    </Section>
  </>;
}
