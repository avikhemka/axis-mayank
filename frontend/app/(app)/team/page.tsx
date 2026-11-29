"use client";

import { FormEvent, ReactNode, useState } from "react";
import { post } from "@/lib/api";
import { ActionButton, EmptyState, FormDialog, FormField, PageHeader, Section, SelectField } from "@/components/app-ui";
import { RowActions } from "@/components/actions";
import { useApp } from "@/components/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { fd, roleName } from "@/lib/format";
import type { Staff } from "@/lib/types";

const ROLES = [{ value: "acct", label: "Accountant" }, { value: "head", label: "Head of Accounts" }];

function Row({ s, children }: { s: Staff; children: (role: string, setRole: (r: string) => void) => ReactNode }) {
  const [role, setRole] = useState<string>(s.status === "approved" ? s.role || "acct" : s.designation || "acct");
  return (
    <TableRow>
      <TableCell className="font-medium">{s.username}<div className="text-xs font-normal text-muted-foreground">Since {fd(s.requestedAt)} · asked for {roleName(s.designation)}</div></TableCell>
      {children(role, setRole)}
    </TableRow>
  );
}

const RoleSelect = ({ v, on }: { v: string; on: (r: string) => void }) => <SelectField aria-label="Role" className="w-44" value={v} onValueChange={on} options={ROLES} />;

function TempPassword({ username, pw, fresh }: { username: string; pw: string; fresh: boolean }) {
  return (
    <FormDialog title={fresh ? `Account created for ${username}` : `New password for ${username}`}
      description={`Give ${username} this one-time password. They choose their own the first time they sign in.${fresh ? "" : " They have been signed out everywhere."}`}>
      <div className="rounded-md bg-muted px-4 py-3 text-center font-mono text-2xl tracking-wider select-all">{pw}</div>
      <p className="text-xs text-muted-foreground">It is shown only once. If it gets lost, reset the password again.</p>
    </FormDialog>
  );
}

export default function Team() {
  const { lookups, me, isAdmin, run, openModal } = useApp();
  const [newRole, setNewRole] = useState("acct");
  const resetPw = (s: Staff) => run(async () => {
    const r = await post(`/team/${s.id}/reset-password`);
    openModal(<TempPassword username={r.username} pw={r.tempPassword} fresh={false} />);
  });
  async function addMember(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = e.currentTarget, username = String(new FormData(f).get("username") || "").trim();
    if (!username) return;
    await run(async () => {
      const r = await post("/team", { username, role: newRole });
      f.reset();
      openModal(<TempPassword username={r.username} pw={r.tempPassword} fresh />);
    });
  }
  if (!isAdmin) return <><PageHeader title="Team access" /><Section><EmptyState>Only the Admin manages team access.</EmptyState></Section></>;
  const all = lookups.staff.filter((s) => s.id !== me?.id && s.role !== "admin");
  const pend = all.filter((s) => s.status === "pending"), ok = all.filter((s) => s.status === "approved"), off = all.filter((s) => s.status === "rejected" || s.status === "revoked");
  const table = (rows: Staff[], cells: (s: Staff, role: string, setRole: (r: string) => void) => ReactNode) => (
    <Table><TableBody>{rows.map((s) => <Row key={s.id} s={s}>{(r, sr) => cells(s, r, sr)}</Row>)}</TableBody></Table>
  );

  return <>
    <PageHeader title="Team access" />
    <p className="-mt-2 text-sm text-muted-foreground">Each person signs in with their own username and password. People can request access from the sign-in page, or you can add them here. Nobody sees accounts data until approved. Removing access or resetting a password signs them out at once.</p>
    <Section title="Add a team member" flush={false}>
      <form className="grid items-end gap-4 sm:grid-cols-[1fr_auto_auto]" onSubmit={addMember}>
        <FormField label="Username" htmlFor="t-username"><Input id="t-username" name="username" required minLength={2} maxLength={40} autoComplete="off" /></FormField>
        <FormField label="Role"><RoleSelect v={newRole} on={setNewRole} /></FormField>
        <Button type="submit">Create account</Button>
      </form>
    </Section>
    <Section title="Waiting for approval">
      {pend.length ? table(pend, (s, r, sr) => <>
        <TableCell><RoleSelect v={r} on={sr} /></TableCell>
        <RowActions>
          <ActionButton size="sm" onClick={() => run(() => post(`/team/${s.id}/approve`, { role: r }), "Access approved.")}>Approve</ActionButton>
          <ActionButton size="sm" variant="outline" className="text-destructive" onClick={() => run(() => post(`/team/${s.id}/reject`), "Request declined.")}>Decline</ActionButton>
        </RowActions>
      </>) : <EmptyState>No access requests waiting.</EmptyState>}
    </Section>
    <Section title="Approved team">
      {ok.length ? table(ok, (s, r, sr) => <>
        <TableCell><RoleSelect v={r} on={sr} /></TableCell>
        <RowActions>
          <ActionButton size="sm" variant="outline" onClick={() => run(() => post(`/team/${s.id}/role`, { role: r }), "Role saved.")}>Save role</ActionButton>
          <ActionButton size="sm" variant="ghost" onClick={() => resetPw(s)}>Reset password</ActionButton>
          <ActionButton size="sm" variant="outline" className="text-destructive" onClick={() => run(() => post(`/team/${s.id}/revoke`), "Access removed.")}>Remove access</ActionButton>
        </RowActions>
      </>) : <EmptyState>Nobody approved yet.</EmptyState>}
    </Section>
    {off.length > 0 && <Section title="Declined or removed">
      {table(off, (s, r, sr) => <>
        <TableCell><Badge variant="destructive">{s.status === "revoked" ? "Removed" : "Declined"}</Badge></TableCell>
        <RowActions>
          <RoleSelect v={r} on={sr} />
          <ActionButton size="sm" variant="outline" onClick={() => run(() => post(`/team/${s.id}/approve`, { role: r }), "Access approved.")}>Approve again</ActionButton>
          <ActionButton size="sm" variant="ghost" onClick={() => resetPw(s)}>Reset password</ActionButton>
        </RowActions>
      </>)}
    </Section>}
  </>;
}
