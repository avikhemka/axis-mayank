"use client";

import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast as sonner } from "sonner";
import { ApiError, get } from "@/lib/api";
import { helpers, Helpers } from "@/lib/derive";
import type { Me, Snapshot } from "@/lib/types";

const EMPTY: Snapshot = {
  branches: [], products: [], stock: [], customers: [], orders: [], payments: [], expenses: [],
  changes: [], returns: [], stockLog: [], staff: [], assistantEnabled: false,
};
const POLL_MS = 5000;

interface Ctx {
  me: Me | null;
  D: Snapshot;
  h: Helpers;
  loaded: boolean;
  error: string | null;
  isAdmin: boolean;
  isApprover: boolean;
  refresh: () => Promise<void>;
  reloadMe: () => Promise<void>;
  toast: (text: string, err?: boolean) => void;
  modal: ReactNode;
  openModal: (n: ReactNode) => void;
  closeModal: () => void;
  nm: (id?: string) => string;
  /** Run an action, refresh the data, and show any error as a toast. */
  run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
}

const AppCtx = createContext<Ctx | null>(null);

export function useApp() {
  const c = useContext(AppCtx);
  if (!c) throw new Error("useApp outside AppProvider");
  return c;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [D, setD] = useState<Snapshot>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<ReactNode>(null);
  const meRef = useRef<Me | null>(null);

  const toast = useCallback((text: string, err?: boolean) => {
    if (err) sonner.error(text); else sonner.success(text);
  }, []);

  const onAuthError = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) { router.replace("/login"); return true; }
    return false;
  }, [router]);

  const reloadMe = useCallback(async () => {
    try {
      const m = await get<Me>("/auth/me");
      meRef.current = m;
      setMe(m);
    } catch (e) {
      if (!onAuthError(e)) setError("Could not reach Axis Accounts. Retrying…");
    }
  }, [onAuthError]);

  const refresh = useCallback(async () => {
    const m = meRef.current;
    if (!m || m.status !== "approved" || m.mustChangePassword) { await reloadMe(); return; }
    try {
      setD(await get<Snapshot>("/snapshot"));
      setLoaded(true);
      setError(null);
    } catch (e) {
      if (onAuthError(e)) return;
      if (e instanceof ApiError && e.status === 403) { await reloadMe(); return; }
      setError("Some data could not be loaded. Figures may be out of date.");
    }
  }, [onAuthError, reloadMe]);

  useEffect(() => { reloadMe().then(refresh); }, [reloadMe, refresh]);

  // Keep figures current for everyone on the team (the original page was live-synced).
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      refresh();
    }, POLL_MS);
    const onVis = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [refresh, reloadMe]);

  // Role changes (approval, promotion) show up through /auth/me.
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && reloadMe(), 20000);
    return () => clearInterval(t);
  }, [reloadMe]);

  const h = useMemo(() => helpers(D), [D]);
  const nm = useCallback((id?: string) => {
    if (id === "bot") return "Axis assistant";
    if (me && id === me.id) return "You";
    return D.staff.find((s) => s.id === id)?.username || "Team member";
  }, [D.staff, me]);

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

  const value: Ctx = {
    me, D, h, loaded, error, refresh, reloadMe, toast, modal, nm, run,
    isAdmin: !!me?.isAdmin, isApprover: !!me?.isApprover,
    openModal: setModal, closeModal: () => setModal(null),
  };

  return (
    <AppCtx.Provider value={value}>
      {children}
      {modal}
    </AppCtx.Provider>
  );
}
