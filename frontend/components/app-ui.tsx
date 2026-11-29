"use client";

// App-level building blocks composed from the shadcn/ui primitives in components/ui.
import { FormEvent, ReactNode, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useApp } from "./store";

export function StatusBadge({ s }: { s: string }) {
  if (s === "approved") return <Badge variant="success">Approved</Badge>;
  if (s === "rejected") return <Badge variant="destructive">Rejected</Badge>;
  if (s === "cancelled") return <Badge variant="outline" className="text-muted-foreground line-through decoration-1">Cancelled</Badge>;
  return <Badge variant="warning">Pending</Badge>;
}

export function PageHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** A titled card. Tables go straight in (flush), other content gets padding. */
export function Section({ title, description, action, children, flush = true, className }: {
  title?: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; flush?: boolean; className?: string;
}) {
  return (
    <Card className={cn("gap-0 py-0", className)}>
      {title !== undefined && (
        <CardHeader className="border-b py-4">
          <CardTitle>{title}</CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
          {action && <CardAction>{action}</CardAction>}
        </CardHeader>
      )}
      <CardContent className={flush ? "px-0" : "py-4"}>{children}</CardContent>
    </Card>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "crit" }) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4"><CardDescription className="text-xs font-medium uppercase tracking-wide">{label}</CardDescription></CardHeader>
      <CardContent className="px-4">
        <div className={cn("font-mono text-2xl font-semibold tabular-nums break-words", tone === "crit" && "text-destructive")}>{value}</div>
        {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
      </CardContent>
    </Card>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <Empty className="py-10">
      <EmptyHeader><EmptyDescription>{children}</EmptyDescription></EmptyHeader>
    </Empty>
  );
}

/** A button that shows a spinner and disables itself while its async action runs. */
export function ActionButton({ onClick, children, ...props }: Omit<React.ComponentProps<typeof Button>, "onClick"> & { onClick: () => Promise<unknown> | void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button {...props} disabled={busy || props.disabled}
      onClick={async (e) => { e.stopPropagation(); setBusy(true); try { await onClick(); } finally { setBusy(false); } }}>
      {busy && <Spinner />}{children}
    </Button>
  );
}

export function FormField({ label, htmlFor, children, description }: { label: string; htmlFor?: string; children: ReactNode; description?: ReactNode }) {
  return (
    <Field>
      <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
      {children}
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
    </Field>
  );
}

export type Option = { value: string; label: string };

/**
 * shadcn Select. Pass `name` to submit it with a form (Radix renders a hidden native select),
 * or `value` + `onValueChange` to control it.
 */
export function SelectField({ options, className, placeholder, id, ...props }: {
  options: Option[]; className?: string; placeholder?: string; id?: string; name?: string; value?: string;
  defaultValue?: string; onValueChange?: (v: string) => void; disabled?: boolean; "aria-label"?: string; required?: boolean;
}) {
  return (
    <Select {...props}>
      <SelectTrigger id={id} className={cn("w-full", className)} aria-label={props["aria-label"]}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
    </Select>
  );
}

export function SegmentedTabs<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v as T)}>
      <TabsList>{options.map(([k, l]) => <TabsTrigger key={k} value={k}>{l}</TabsTrigger>)}</TabsList>
    </Tabs>
  );
}

/**
 * Dialog opened through useApp().openModal(<FormDialog .../>). `onSubmit` receives the form;
 * throw an Error to show its message and keep the dialog open. Without `onSubmit` it's a detail view.
 */
export function FormDialog({ title, description, submit = "Save", onSubmit, children, wide, destructive }: {
  title: string; description?: ReactNode; submit?: string; onSubmit?: (f: HTMLFormElement) => Promise<void>; children: ReactNode; wide?: boolean; destructive?: boolean;
}) {
  const { closeModal } = useApp();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submitForm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!onSubmit) return;
    setBusy(true); setErr("");
    try { await onSubmit(e.currentTarget); closeModal(); }
    catch (x) { setErr((x as Error).message || "Could not save. Try again."); setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && closeModal()}>
      <DialogContent className={cn("max-h-[90svh] overflow-y-auto", wide ? "sm:max-w-2xl" : "sm:max-w-lg")}>
        <form onSubmit={submitForm} autoComplete="off" className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
          </DialogHeader>
          {children}
          {err && <FieldError>{err}</FieldError>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeModal}>{!onSubmit ? "Done" : destructive ? "Go back" : "Cancel"}</Button>
            {onSubmit && <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={busy}>{busy && <Spinner />}{submit}</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Key/value list used in detail dialogs and profiles. */
export function DetailList({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(110px,160px)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
      {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
    </dl>
  );
}

export const val = (f: HTMLFormElement, name: string) => String(new FormData(f).get(name) ?? "").trim();
export const num = (f: HTMLFormElement, name: string) => Number(new FormData(f).get(name)) || 0;
