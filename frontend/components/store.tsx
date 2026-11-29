"use client";

import { createContext, memo, ReactNode, RefObject, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast as sonner } from "sonner";
import { ApiError, get, isAbort, withQuery } from "@/lib/api";
import { mapById } from "@/lib/derive";
import type { LookupBranch, LookupCustomer, Lookups, Me, Product, Summary } from "@/lib/types";

const EMPTY: Lookups = { branches: [], products: [], customers: [], staff: [], assistantEnabled: false };
const POLL_MS = 5000;

const monthStart = () => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d.getTime(); };

interface DataCtx {
  me: Me | null;
  /** Small reference data: branches, products, customers (id, name, terms), staff. */
  lookups: Lookups;
  /** Dashboard figures and nav badges. */
  summary: Summary | null;
  loaded: boolean;
  error: string | null;
  isAdmin: boolean;
  isApprover: boolean;
  /** Changes whenever the server's data may have changed; useApi refetches on it. */
  stamp: number;
  /** Refetch lookups, summary and every mounted useApi query now (call after a mutation). */
  refresh: () => Promise<void>;
  reloadMe: () => Promise<void>;
  toast: (text: string, err?: boolean) => void;
  /** Staff name for an id ("You", "Axis assistant", "Team member"). */
  nm: (id?: string) => string;
  bName: (id?: string | null) => string;
  cName: (id?: string | null) => string;
  customer: (id?: string | null) => LookupCustomer | undefined;
  product: (id?: string | null) => Product | undefined;
  /** Run an action, refresh the data, and show any error as a toast. */
  run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
  /** Sends the browser to sign-in on a 401. Returns true if it did. */
  onAuthError: (e: unknown) => boolean;
}

interface ModalCtx {
  openModal: (n: ReactNode) => void;
  closeModal: () => void;
}

const DataContext = createContext<DataCtx | null>(null);
const ModalContext = createContext<ModalCtx | null>(null);

export function useData() {
  const c = useContext(DataContext);
  if (!c) throw new Error("useData outside AppProvider");
  return c;
}

/** Modal controls only. Its value never changes, so it never causes a re-render. */
export function useModal() {
  const c = useContext(ModalContext);
  if (!c) throw new Error("useModal outside AppProvider");
  return c;
}

export function useApp() {
  return { ...useData(), ...useModal() };
}

/**
 * GET `path` (null = don't fetch). Refetches when the path changes and whenever the server's
 * data changes (version poll or refresh()). Keeps the previous data while loading, aborts
 * superseded requests and ignores stale responses.
 */
export function useApi<T>(path: string | null) {
  const { stamp, onAuthError } = useData();
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const id = ++seq.current;
    if (!path) { setData(undefined); setError(null); setLoading(false); return; }
    const ac = new AbortController();
    setLoading(true);
    get<T>(path, ac.signal).then(
      (d) => { if (id === seq.current) { setData(d); setError(null); setLoading(false); } },
      (e) => {
        if (isAbort(e) || id !== seq.current) return;
        if (onAuthError(e)) return;
        setError(e as Error); setLoading(false);
      },
    );
    return () => ac.abort();
  }, [path, stamp, nonce, onAuthError]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, error, loading, reload };
}

/** `value`, updated only after it has stopped changing for `ms`. */
export function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Holds the open dialog, so opening or closing one re-renders nothing else. */
const ModalHost = memo(function ModalHost({ bind }: { bind: RefObject<(n: ReactNode) => void> }) {
  const [modal, setModal] = useState<ReactNode>(null);
  useLayoutEffect(() => { bind.current = setModal; }, [bind]);
  return <>{modal}</>;
});

export function AppProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [lookups, setLookups] = useState<Lookups>(EMPTY);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stamp, setStamp] = useState(0);
  const meRef = useRef<Me | null>(null);
  const version = useRef<number | null>(null);
  const polling = useRef(false);
  const loadSeq = useRef(0);
  const modalSetter = useRef<(n: ReactNode) => void>(() => {});

  const toast = useCallback((text: string, err?: boolean) => {
    if (err) sonner.error(text); else sonner.success(text);
  }, []);

  const onAuthError = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) { router.replace("/login"); return true; }
    return false;
  }, [router]);

  const canLoad = () => { const m = meRef.current; return !!m && m.status === "approved" && !m.mustChangePassword; };

  const reloadMe = useCallback(async () => {
    try {
      const m = await get<Me>("/auth/me");
      meRef.current = m;
      setMe(m);
    } catch (e) {
      if (!onAuthError(e)) setError("Could not reach Axis Accounts. Retrying…");
    }
  }, [onAuthError]);

  const failed = useCallback(async (e: unknown) => {
    version.current = null; // reload everything on the next successful poll
    if (onAuthError(e)) return;
    if (e instanceof ApiError && e.status === 403) { await reloadMe(); return; }
    setError("Some data could not be loaded. Figures may be out of date.");
  }, [onAuthError, reloadMe]);

  /** Refetch mounted queries (via stamp) and the shared lookups and summary. */
  const load = useCallback(async () => {
    const id = ++loadSeq.current;
    setStamp((s) => s + 1);
    const [l, s] = await Promise.all([
      get<Lookups>("/lookups"),
      get<Summary>(withQuery("/summary", { monthStart: monthStart() })),
    ]);
    if (id !== loadSeq.current) return; // a newer load is under way
    setLookups(l); setSummary(s); setLoaded(true); setError(null);
  }, []);

  const refresh = useCallback(async () => {
    if (!canLoad()) { await reloadMe(); return; }
    try {
      const { v } = await get<{ v: number }>("/version");
      version.current = v;
      await load();
    } catch (e) { await failed(e); }
  }, [load, failed, reloadMe]);

  const poll = useCallback(async () => {
    if (polling.current || document.visibilityState !== "visible" || !canLoad()) return;
    polling.current = true;
    try {
      const { v } = await get<{ v: number }>("/version");
      if (v !== version.current) { version.current = v; await load(); }
      else setError(null);
    } catch (e) { await failed(e); }
    finally { polling.current = false; }
  }, [load, failed]);

  useEffect(() => { reloadMe(); }, [reloadMe]);

  // Load once the account can see data (first sign-in, approval, password chosen).
  const ready = me?.status === "approved" && !me.mustChangePassword;
  useEffect(() => { if (ready) refresh(); }, [ready, refresh]);

  // Keep figures current for everyone on the team: a cheap version check, a full reload only on change.
  useEffect(() => {
    const t = setInterval(poll, POLL_MS);
    const onVis = () => { if (document.visibilityState === "visible") poll(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [poll]);

  // Role changes (approval, promotion) show up through /auth/me.
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && reloadMe(), 20000);
    return () => clearInterval(t);
  }, [reloadMe]);

  const maps = useMemo(() => ({
    staff: mapById(lookups.staff), branches: mapById(lookups.branches),
    customers: mapById(lookups.customers), products: mapById(lookups.products),
  }), [lookups]);

  const nm = useCallback((id?: string) => {
    if (id === "bot") return "Axis assistant";
    if (me && id === me.id) return "You";
    return (id && maps.staff.get(id)?.username) || "Team member";
  }, [maps, me]);

  const run = useCallback(async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast(ok);
      await refresh();
      return true;
    } catch (e) {
      if (onAuthError(e)) return false;
      toast((e as Error).message || "Something went wrong. Try again.", true);
      await refresh();
      return false;
    }
  }, [toast, refresh, onAuthError]);

  const value = useMemo<DataCtx>(() => {
    const branch = (id?: string | null): LookupBranch | undefined => (id ? maps.branches.get(id) : undefined);
    return {
      me, lookups, summary, loaded, error, stamp, refresh, reloadMe, toast, nm, run, onAuthError,
      isAdmin: !!me?.isAdmin, isApprover: !!me?.isApprover,
      bName: (id) => branch(id)?.name || "Removed branch",
      cName: (id) => (id && maps.customers.get(id)?.name) || "Unknown customer",
      customer: (id) => (id ? maps.customers.get(id) : undefined),
      product: (id) => (id ? maps.products.get(id) : undefined),
    };
  }, [me, lookups, summary, loaded, error, stamp, refresh, reloadMe, toast, nm, run, onAuthError, maps]);

  const modal = useMemo<ModalCtx>(() => ({
    openModal: (n) => modalSetter.current(n),
    closeModal: () => modalSetter.current(null),
  }), []);

  return (
    <ModalContext.Provider value={modal}>
      <DataContext.Provider value={value}>
        {children}
        <ModalHost bind={modalSetter} />
      </DataContext.Provider>
    </ModalContext.Provider>
  );
}
