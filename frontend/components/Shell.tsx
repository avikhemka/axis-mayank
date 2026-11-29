"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { FormEvent, ReactNode, useState } from "react";
import { ChevronDownIcon, KeyRoundIcon, LogOutIcon } from "lucide-react";
import { post } from "@/lib/api";
import { queue } from "@/lib/derive";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldError, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { FormDialog, FormField } from "./app-ui";
import { useApp } from "./store";

const SECTIONS: [string, string][] = [
  ["/", "Dashboard"], ["/customers", "Customers"], ["/orders", "Sales orders"], ["/expenses", "Expenses"],
  ["/inventory", "Inventory"], ["/branches", "Branches"], ["/reports", "Reports"], ["/approvals", "Approvals"], ["/chat", "Team chat"],
];

export function Shell({ children }: { children: ReactNode }) {
  const { me, D, h, loaded, error, isAdmin, isApprover, openModal } = useApp();
  const path = usePathname();
  const router = useRouter();
  const ok = me?.status === "approved" && !me.mustChangePassword;
  const sections: [string, string][] = isAdmin ? [...SECTIONS, ["/team", "Team access"], ["/settings", "Settings"]] : SECTIONS;
  const pending = ok ? queue(D, h, isAdmin, isApprover).filter((x) => x.canAct).length : 0;
  const waitingAcc = isAdmin ? D.staff.filter((s) => s.id !== me?.id && s.status === "pending").length : 0;
  const on = (k: string) => (k === "/" ? path === "/" : path === k || path.startsWith(k + "/"));

  async function logout() {
    await post("/auth/logout").catch(() => {});
    router.replace("/login");
  }

  return (
    <div className="mx-auto w-full max-w-7xl px-4 pb-16">
      <header className="sticky top-0 z-20 -mx-4 border-b bg-background/95 px-4 pt-3 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-2">
          <div className="flex items-baseline gap-2">
            <span className="text-lg font-semibold tracking-tight">Axis Accounts</span>
            <span className="text-xs uppercase tracking-widest text-muted-foreground">Axis Industry</span>
          </div>
          <div className="flex items-center gap-2">
            {ok && !loaded && <Spinner className="text-muted-foreground" />}
            {me && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm">{me.username}<Badge variant="secondary">{me.roleName}</Badge><ChevronDownIcon /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>{me.username}</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => openModal(<ChangePasswordDialog />)}><KeyRoundIcon />Change password</DropdownMenuItem>
                  <DropdownMenuItem onSelect={logout}><LogOutIcon />Sign out</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
        {ok && (
          <nav aria-label="Sections" className="-mb-px flex gap-1 overflow-x-auto">
            {sections.map(([k, l]) => (
              <Link key={k} href={k}
                className={cn("flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors",
                  on(k) ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {l}
                {k === "/approvals" && pending > 0 && <Badge>{pending}</Badge>}
                {k === "/team" && waitingAcc > 0 && <Badge>{waitingAcc}</Badge>}
              </Link>
            ))}
          </nav>
        )}
      </header>
      {error && <Alert className="mt-4"><AlertDescription>{error}</AlertDescription></Alert>}
      <main className="flex flex-col gap-5 pt-6">
        {!me ? <Loading text="Connecting to Axis Accounts…" />
          : ok ? (loaded ? children : <Loading text="Loading the books…" />)
          : me.mustChangePassword && me.status === "approved" ? <ForceChange /> : <Gate />}
      </main>
    </div>
  );
}

function Loading({ text }: { text: string }) {
  return <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"><Spinner />{text}</div>;
}

function Gate() {
  const { me, reloadMe } = useApp();
  if (!me) return null;
  if (me.status === "pending")
    return (
      <Card className="max-w-lg">
        <CardHeader>
          <CardTitle>Waiting for approval</CardTitle>
          <CardDescription>Your request has gone to the Admin as {me.designation === "head" ? "Head of Accounts" : "Accountant"}. This page updates by itself once you are approved.</CardDescription>
        </CardHeader>
        <CardContent><Button variant="outline" size="sm" onClick={reloadMe}>Check now</Button></CardContent>
      </Card>
    );
  return (
    <Alert variant="destructive" className="max-w-lg">
      <AlertTitle>Access not available</AlertTitle>
      <AlertDescription>The Admin has {me.status === "revoked" ? "removed" : "declined"} your access. Contact the Admin if this is a mistake.</AlertDescription>
    </Alert>
  );
}

function ForceChange() {
  const { reloadMe, refresh } = useApp();
  return (
    <Card className="max-w-lg">
      <CardHeader>
        <CardTitle>Choose your password</CardTitle>
        <CardDescription>You signed in with a one-time password from the Admin. Choose your own password to continue.</CardDescription>
      </CardHeader>
      <CardContent><PasswordForm currentLabel="One-time password" onDone={async () => { await reloadMe(); await refresh(); }} /></CardContent>
    </Card>
  );
}

async function changePassword(f: HTMLFormElement) {
  const fd = new FormData(f);
  if (fd.get("new") !== fd.get("confirm")) throw new Error("The two new passwords do not match.");
  await post("/auth/password", { current: fd.get("current"), new: fd.get("new") });
}

function PasswordFields({ currentLabel }: { currentLabel: string }) {
  return (
    <FieldGroup>
      <FormField label={currentLabel} htmlFor="pw-current"><Input id="pw-current" name="current" type="password" required autoComplete="current-password" /></FormField>
      <FormField label="New password" htmlFor="pw-new" description="At least 8 characters."><Input id="pw-new" name="new" type="password" required minLength={8} autoComplete="new-password" /></FormField>
      <FormField label="Confirm new password" htmlFor="pw-confirm"><Input id="pw-confirm" name="confirm" type="password" required minLength={8} autoComplete="new-password" /></FormField>
    </FieldGroup>
  );
}

function ChangePasswordDialog() {
  const { toast } = useApp();
  return (
    <FormDialog title="Change password" description="This signs you out on your other devices." submit="Change password"
      onSubmit={async (f) => { await changePassword(f); toast("Password changed."); }}>
      <PasswordFields currentLabel="Current password" />
    </FormDialog>
  );
}

function PasswordForm({ currentLabel, onDone }: { currentLabel: string; onDone: () => void }) {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setErr("");
    try { await changePassword(e.currentTarget); onDone(); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="grid gap-4">
      <PasswordFields currentLabel={currentLabel} />
      {err && <FieldError>{err}</FieldError>}
      <div><Button type="submit" disabled={busy}>{busy && <Spinner />}Change password</Button></div>
    </form>
  );
}
