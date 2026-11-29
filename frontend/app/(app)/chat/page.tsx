"use client";

import { FormEvent, KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SendIcon, SparklesIcon } from "lucide-react";
import { get, post } from "@/lib/api";
import { EmptyState, PageHeader, SegmentedTabs } from "@/components/app-ui";
import { useApp } from "@/components/store";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ft, roleName } from "@/lib/format";
import type { ChatMessage, Thread } from "@/lib/types";
import { cn } from "@/lib/utils";

const POLL_MS = 3000;

export default function Chat() {
  const { D, me, isAdmin, nm, toast } = useApp();
  const [tab, setTab] = useState<"group" | "dm">("group");
  const [dmUid, setDmUid] = useState<string | null>(isAdmin ? null : me!.id);
  const [msgs, setMsgs] = useState<ChatMessage[]>([]);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [botBusy, setBotBusy] = useState(false);
  const [text, setText] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const near = useRef(true);

  const path = tab === "group" ? "/chat" : dmUid ? `/dm/${dmUid}` : null;

  const load = useCallback(async () => {
    try {
      if (path) setMsgs(await get<ChatMessage[]>(path)); else setMsgs([]);
      if (isAdmin && tab === "dm") setThreads(await get<Thread[]>("/dm"));
    } catch { /* the shell banner reports connectivity */ }
  }, [path, isAdmin, tab]);

  useEffect(() => {
    near.current = true;
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  useLayoutEffect(() => {
    const b = box.current;
    if (b && near.current) b.scrollTop = b.scrollHeight;
  }, [msgs, botBusy]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const t = text.trim();
    if (!t || !path) return;
    setText("");
    near.current = true;
    try {
      await post(path, { text: t });
      await load();
    } catch (x) { setText(t); toast((x as Error).message || "Message not sent.", true); return; }
    if (tab === "group" && /@axis\b/i.test(t)) {
      if (!D.assistantEnabled) { toast(isAdmin ? "The assistant is off. Set it up under Settings." : "The assistant is not set up yet. Ask the Admin.", true); return; }
      setBotBusy(true);
      try { await post("/assistant/ask", { question: t }); await load(); }
      catch (x) { toast((x as Error).message, true); }
      setBotBusy(false);
    }
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  };

  const messages = (
    <div ref={box} className="flex h-[min(56svh,520px)] min-h-72 flex-col gap-3 overflow-y-auto p-4"
      onScroll={(e) => { const b = e.currentTarget; near.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80; }}>
      {msgs.length ? msgs.map((m) => {
        const mine = m.from === me?.id, bot = m.from === "bot";
        return (
          <div key={m.id} className={cn("max-w-[min(560px,88%)] rounded-lg px-3 py-2 text-sm",
            mine ? "self-end bg-primary text-primary-foreground" : bot ? "self-start border border-dashed bg-card" : "self-start bg-muted")}>
            <div className={cn("mb-0.5 flex items-center gap-2 text-xs", mine ? "text-primary-foreground/70" : "text-muted-foreground")}>
              {bot && <SparklesIcon className="size-3" />}<span className="font-medium">{nm(m.from)}</span><span>{ft(m.ts)}</span>
            </div>
            <div className="break-words whitespace-pre-wrap">{m.text}</div>
          </div>
        );
      }) : <EmptyState>No messages yet.</EmptyState>}
      {botBusy && tab === "group" && (
        <div className="flex items-center gap-2 self-start rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground"><Spinner />Axis assistant is looking at the books…</div>
      )}
    </div>
  );
  const composer = (
    <form className="flex items-end gap-2 border-t p-3" onSubmit={send}>
      <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} aria-label="Message" className="min-h-0 resize-none"
        placeholder={tab === "group" ? "Message the team. Mention @axis to ask the assistant about customers, stock or expenses." : "Write a message"} />
      <Button type="submit" size="icon" aria-label="Send"><SendIcon /></Button>
    </form>
  );
  const chatCard = (title: string, description?: string) => (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b py-4"><CardTitle>{title}</CardTitle>{description && <CardDescription>{description}</CardDescription>}</CardHeader>
      <CardContent className="px-0">{messages}{composer}</CardContent>
    </Card>
  );

  const people = D.staff.filter((s) => s.id !== me?.id && s.status === "approved");

  return <>
    <PageHeader title="Team chat">
      <SegmentedTabs value={tab} onChange={(v) => { setTab(v); setMsgs([]); }} options={[["group", "Accounts team"], ["dm", isAdmin ? "Direct messages" : "Message the Admin"]]} />
    </PageHeader>
    {tab === "group" ? chatCard("Accounts team", "Everyone approved for Axis Accounts sees this chat")
      : isAdmin ? (
        <div className="grid gap-5 md:grid-cols-[240px_minmax(0,1fr)]">
          <Card className="gap-0 py-0">
            <CardHeader className="border-b py-4"><CardTitle>Team</CardTitle></CardHeader>
            <CardContent className="grid gap-1 p-2">
              {people.length ? people.map((s) => {
                const t = threads.find((x) => x.uid === s.id);
                return (
                  <Button key={s.id} variant={dmUid === s.id ? "secondary" : "ghost"} className="h-auto flex-col items-start gap-0 py-2 text-left"
                    onClick={() => { setDmUid(s.id); setMsgs([]); }}>
                    <span>{s.username}</span>
                    <span className="w-full truncate text-xs font-normal text-muted-foreground">{roleName(s.role)}{t ? " · " + t.last : ""}</span>
                  </Button>
                );
              }) : <EmptyState>Team members appear here once you approve them.</EmptyState>}
            </CardContent>
          </Card>
          {dmUid ? chatCard(nm(dmUid)) : <Card><CardContent><EmptyState>Pick a team member to start a private conversation.</EmptyState></CardContent></Card>}
        </div>
      ) : chatCard("Direct line to the Admin", "Only you and the Admin can read this")}
  </>;
}
