"use client";

import { useEffect, useState } from "react";
import { CheckIcon, ListIcon, PlugIcon } from "lucide-react";
import { get, post, put } from "@/lib/api";
import { ActionButton, EmptyState, FormField, PageHeader, Section, SelectField } from "@/components/app-ui";
import { useApp } from "@/components/store";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ft } from "@/lib/format";
import type { AssistantSettings } from "@/lib/types";
import { cn } from "@/lib/utils";

type Provider = AssistantSettings["provider"];

const HELP: Record<Provider, string> = {
  anthropic: "Claude models, using an API key from the Anthropic Console.",
  openrouter: "One key for hundreds of models (Claude, GPT, Gemini, Llama, DeepSeek…). Get a key at openrouter.ai.",
  openai: "GPT models, using an OpenAI API key.",
  custom: "Any OpenAI-compatible API: Groq, Together, Mistral, DeepSeek, Gemini's OpenAI endpoint, or a local Ollama / vLLM / LM Studio server.",
};

export default function Settings() {
  const { isAdmin, refresh, toast } = useApp();
  const [saved, setSaved] = useState<AssistantSettings | null>(null);
  const [provider, setProvider] = useState<Provider>("openrouter");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    get<AssistantSettings>("/settings/assistant").then((s) => {
      setSaved(s); setProvider(s.provider); setBaseUrl(s.baseUrl); setModel(s.model); setEnabled(s.updatedAt ? s.enabled : true);
    }).catch((e) => toast((e as Error).message, true));
  }, [isAdmin, toast]);

  if (!isAdmin) return <><PageHeader title="Settings" /><Section><EmptyState>Only the Admin can change settings.</EmptyState></Section></>;
  if (!saved) return <><PageHeader title="Settings" /><div className="flex justify-center py-16"><Spinner /></div></>;

  const keyOnFile = saved.provider === provider && saved.hasKey;
  const body = () => ({ provider, baseUrl: provider === "custom" ? baseUrl : "", model, apiKey, enabled });
  const live = saved.enabled && saved.hasKey && !!saved.model;

  async function loadModels() {
    setStatus(null);
    try {
      const r = await post<{ models: string[] }>("/settings/assistant/models", body());
      setModels(r.models);
      setStatus({ ok: true, text: `${r.models.length} models available. Pick one below.` });
    } catch (e) { setStatus({ ok: false, text: (e as Error).message }); }
  }
  async function test() {
    setStatus(null);
    try {
      const r = await post<{ reply: string }>("/settings/assistant/test", body());
      setStatus({ ok: true, text: `Connected. ${model} replied: “${r.reply.slice(0, 200)}”` });
    } catch (e) { setStatus({ ok: false, text: (e as Error).message }); }
  }
  async function save() {
    setStatus(null);
    try {
      const s = await put<AssistantSettings>("/settings/assistant", body());
      setSaved(s); setApiKey("");
      toast(s.enabled ? "Assistant settings saved. Mention @axis in Team chat to use it." : "Assistant settings saved. The assistant is off.");
      await refresh();
    } catch (e) { setStatus({ ok: false, text: (e as Error).message }); }
  }

  return <>
    <PageHeader title="Settings" />
    <Section title="Chat assistant" flush={false}
      description="Team members ask questions in Team chat by mentioning @axis. Each question sends a summary of customers, balances, stock and expense totals to the provider you choose, so pick one you are comfortable sharing that with."
      action={live ? <Badge variant="success">On · {saved.providers[saved.provider]?.name} · {saved.model}</Badge> : <Badge variant="secondary">Off</Badge>}>
      <FieldGroup className="max-w-3xl">
        {saved.keyUnreadable && <Alert variant="destructive"><AlertDescription>The saved API key can no longer be read (the server&apos;s JWT_SECRET changed). Enter the key again.</AlertDescription></Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Provider" htmlFor="a-provider" description={provider === "custom" ? undefined : HELP[provider]}>
            <SelectField id="a-provider" value={provider} options={Object.entries(saved.providers).map(([k, p]) => ({ value: k, label: p.name }))}
              onValueChange={(v) => { setProvider(v as Provider); setModels([]); setStatus(null); setModel(v === saved.provider ? saved.model : ""); }} />
          </FormField>
          {provider === "custom" && (
            <FormField label="Base URL" htmlFor="a-base" description={HELP.custom}>
              <Input id="a-base" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.groq.com/openai/v1" />
            </FormField>
          )}
        </div>
        <FormField label="API key" htmlFor="a-key" description={keyOnFile ? `A key ending ${saved.keyHint} is saved. Leave blank to keep it.` : "Stored encrypted on the server and never shown again."}>
          <Input id="a-key" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off"
            placeholder={keyOnFile ? "••••••••" : provider === "custom" ? "Any value if your server needs none" : ""} />
        </FormField>
        <Field>
          <FieldLabel htmlFor="a-model">Model</FieldLabel>
          <div className="flex gap-2">
            <Input id="a-model" value={model} onChange={(e) => setModel(e.target.value)} className="font-mono"
              placeholder={provider === "openrouter" ? "e.g. anthropic/claude-haiku-5.5" : provider === "anthropic" ? "e.g. claude-opus-5-5" : "model id"} />
            <ActionButton variant="outline" onClick={loadModels}><ListIcon />Load models</ActionButton>
          </div>
          <FieldDescription>Type a model ID, or load the list this key can use and pick one.</FieldDescription>
          {models.length > 0 && (
            <Command className="rounded-md border">
              <CommandInput placeholder={`Search ${models.length} models`} />
              <CommandList className="max-h-64">
                <CommandEmpty>No model matches.</CommandEmpty>
                {models.map((m) => (
                  <CommandItem key={m} value={m} onSelect={() => setModel(m)} className="font-mono text-xs">
                    <CheckIcon className={cn(m === model ? "opacity-100" : "opacity-0")} />{m}
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          )}
        </Field>
        <Field orientation="horizontal">
          <Checkbox id="a-enabled" checked={enabled} onCheckedChange={(v) => setEnabled(v === true)} />
          <FieldLabel htmlFor="a-enabled" className="font-normal">Assistant is on for the team</FieldLabel>
        </Field>
        {status && <Alert variant={status.ok ? "default" : "destructive"}><AlertDescription className={cn(status.ok && "text-success")}>{status.text}</AlertDescription></Alert>}
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton onClick={save}>Save</ActionButton>
          <ActionButton variant="outline" onClick={test}><PlugIcon />Test connection</ActionButton>
          {saved.updatedAt && <span className="text-xs text-muted-foreground">Last saved {ft(saved.updatedAt)}</span>}
        </div>
      </FieldGroup>
    </Section>
  </>;
}
