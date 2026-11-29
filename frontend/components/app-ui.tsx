"use client";

// App-level building blocks composed from the shadcn/ui primitives in components/ui.
import { FormEvent, ReactNode, useMemo, useState } from "react";
import { ChevronsUpDownIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Pagination, PaginationContent, PaginationEllipsis, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from "@/components/ui/pagination";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useModal } from "./store";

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
  const { closeModal } = useModal();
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

/** Centered spinner for a section whose data is still loading. */
export function LoadingState() {
  return <div className="flex justify-center py-10 text-muted-foreground"><Spinner /></div>;
}

export type ComboOption = Option & { keywords?: string };

const COMBO_MAX = 50;

/**
 * Searchable picker (shadcn Popover + Command) for long lists such as customers and products.
 * It filters itself and renders at most 50 matches, so thousands of options stay fast.
 */
export function Combobox({ options, value, onValueChange, id, placeholder = "Choose…", searchPlaceholder = "Search…", emptyText = "No match.", disabled, className, ...props }: {
  options: ComboOption[]; value: string; onValueChange: (v: string) => void; id?: string; placeholder?: string;
  searchPlaceholder?: string; emptyText?: string; disabled?: boolean; className?: string; "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const selected = useMemo(() => options.find((o) => o.value === value), [options, value]);
  const matches = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const out: ComboOption[] = [];
    for (const o of options) {
      if (!ql || `${o.label} ${o.keywords || ""}`.toLowerCase().includes(ql)) out.push(o);
      if (out.length > COMBO_MAX) break;
    }
    return out;
  }, [options, q]);
  const more = matches.length > COMBO_MAX;

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }} modal>
      <PopoverTrigger asChild>
        <Button type="button" id={id} variant="outline" role="combobox" aria-expanded={open} aria-label={props["aria-label"]} disabled={disabled}
          className={cn("w-full min-w-0 justify-between font-normal", !selected && "text-muted-foreground", className)}>
          <span className="truncate">{selected ? selected.label : placeholder}</span>
          <ChevronsUpDownIcon className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder={searchPlaceholder} value={q} onValueChange={setQ} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            {matches.slice(0, COMBO_MAX).map((o) => (
              <CommandItem key={o.value} value={o.value} data-checked={o.value === value}
                onSelect={() => { onValueChange(o.value); setOpen(false); setQ(""); }}>
                <span className="truncate">{o.label}</span>
              </CommandItem>
            ))}
            {more && <p className="px-2 py-1.5 text-xs text-muted-foreground">Keep typing to narrow the list.</p>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Page numbers to show: first, last, and a window around the current page. */
function pageList(page: number, pages: number): (number | "gap")[] {
  const out: (number | "gap")[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) out.push(p);
    else if (out[out.length - 1] !== "gap") out.push("gap");
  }
  return out;
}

/** shadcn pagination under a paginated table. Hidden when everything fits on one page. */
export function Pager({ page, size, total, onPage, className }: { page: number; size: number; total: number; onPage: (p: number) => void; className?: string }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return null;
  const go = (p: number) => (e: React.MouseEvent) => { e.preventDefault(); if (p >= 1 && p <= pages && p !== page) onPage(p); };
  const off = "pointer-events-none opacity-50";
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3", className)}>
      <p className="text-xs text-muted-foreground">{(page - 1) * size + 1}–{Math.min(page * size, total)} of {total.toLocaleString("en-IN")}</p>
      <Pagination className="mx-0 w-auto">
        <PaginationContent>
          <PaginationItem><PaginationPrevious href="#" onClick={go(page - 1)} aria-disabled={page <= 1} className={cn(page <= 1 && off)} /></PaginationItem>
          {pageList(page, pages).map((p, i) => (
            <PaginationItem key={p === "gap" ? `g${i}` : p}>
              {p === "gap" ? <PaginationEllipsis /> : <PaginationLink href="#" isActive={p === page} onClick={go(p)}>{p}</PaginationLink>}
            </PaginationItem>
          ))}
          <PaginationItem><PaginationNext href="#" onClick={go(page + 1)} aria-disabled={page >= pages} className={cn(page >= pages && off)} /></PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );
}
