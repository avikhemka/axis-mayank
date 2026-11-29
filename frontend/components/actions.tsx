"use client";

import { post } from "@/lib/api";
import { fd } from "@/lib/format";
import type { ChangeRow, Status } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { ActionButton } from "./app-ui";
import { RejectForm, useApproveOrder } from "./forms";
import { useApp, useData } from "./store";

const Approve = (p: { onClick: () => Promise<unknown> | void }) => <ActionButton size="sm" onClick={p.onClick}>Approve</ActionButton>;
const Reject = (p: { onClick: () => Promise<unknown> | void }) => <ActionButton size="sm" variant="outline" className="text-destructive" onClick={p.onClick}>Reject</ActionButton>;

export function OrderActions({ o }: { o: { id: string; no: string; status: Status; customerId: string; customerName?: string } }) {
  const { isApprover, openModal } = useApp();
  const approve = useApproveOrder();
  if (o.status !== "pending" || !isApprover) return null;
  return <>
    <Approve onClick={() => approve(o)} />
    <Reject onClick={() => openModal(<RejectForm title={`Reject ${o.no}`} path={`/orders/${o.id}/reject`} done="Order rejected." />)} />
  </>;
}

export function ExpenseActions({ e, waiting }: { e: { id: string; no: string; status: Status }; waiting?: boolean }) {
  const { isAdmin, openModal, run } = useApp();
  if (e.status !== "pending") return null;
  if (!isAdmin) return waiting ? <Badge variant="warning">Waiting for Admin</Badge> : null;
  return <>
    <Approve onClick={() => run(() => post(`/expenses/${e.id}/approve`), "Expense approved.")} />
    <Reject onClick={() => openModal(<RejectForm title={`Reject ${e.no}`} path={`/expenses/${e.id}/reject`} done="Expense rejected." />)} />
  </>;
}

export function ReturnActions({ r }: { r: { id: string; no: string; status: Status; restock: boolean } }) {
  const { isApprover, openModal, run } = useApp();
  if (r.status !== "pending" || !isApprover) return null;
  return <>
    <Approve onClick={() => run(() => post(`/returns/${r.id}/approve`), r.restock ? `${r.no} approved. Stock returned.` : `${r.no} approved. The invoice is reduced.`)} />
    <Reject onClick={() => openModal(<RejectForm title={`Reject ${r.no}`} path={`/returns/${r.id}/reject`} done="Return rejected." />)} />
  </>;
}

export function ChangeActions({ c }: { c: ChangeRow }) {
  const { isApprover, openModal, run } = useApp();
  if (!isApprover) return <Badge variant="warning">Pending</Badge>;
  return <>
    <Approve onClick={() => run(() => post(`/changes/${c.id}/approve`), "Change approved and applied.")} />
    <Reject onClick={() => openModal(<RejectForm title="Reject inventory change" path={`/changes/${c.id}/reject`} done="Change rejected." />)} />
  </>;
}

export function ChangeTable({ list }: { list: ChangeRow[] }) {
  const { nm } = useData();
  return (
    <Table>
      <TableBody>
        {list.map((c) => (
          <TableRow key={c.id}>
            <TableCell className="whitespace-normal">{c.summary}<div className="text-xs text-muted-foreground">Raised by {nm(c.createdBy)} · {fd(c.createdAt)}</div></TableCell>
            <TableCell><div className="flex justify-end gap-2"><ChangeActions c={c} /></div></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Right-aligned cell for row action buttons. */
export function RowActions({ children }: { children: React.ReactNode }) {
  return <TableCell><div className="flex justify-end gap-2">{children}</div></TableCell>;
}
