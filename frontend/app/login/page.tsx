"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { get, post } from "@/lib/api";
import { FormField, SelectField } from "@/components/app-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

type Mode = "loading" | "setup" | "login" | "register";

const COPY: Record<Exclude<Mode, "loading">, { title: string; description: string; action: string }> = {
  setup: {
    title: "Set up Axis Accounts",
    description: "This is a new installation. The account you create now is the Admin: it approves expenses, manages branches and decides who else gets access. Everyone after you requests access or is added by you.",
    action: "Create Admin account",
  },
  login: { title: "Sign in", description: "Use the username and password for your Axis Accounts account.", action: "Sign in" },
  register: { title: "Request access", description: "Choose a username and your designation. The Admin has to approve you before you can see any accounts data.", action: "Request access" },
};

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("loading");
  const [codeRequired, setCodeRequired] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get<{ needsSetup: boolean; codeRequired: boolean }>("/auth/setup")
      .then((s) => { setCodeRequired(s.codeRequired); setMode(s.needsSetup ? "setup" : "login"); })
      .catch(() => { setErr("Could not reach Axis Accounts. Refresh to try again."); setMode("login"); });
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const creds = { username: fd.get("username"), password: fd.get("password") };
    setBusy(true); setErr("");
    try {
      if (mode !== "login" && fd.get("password") !== fd.get("confirm")) throw new Error("The two passwords do not match.");
      if (mode === "login") await post("/auth/login", creds);
      else if (mode === "setup") await post("/auth/setup", { ...creds, setupCode: fd.get("setupCode") || "" });
      else await post("/auth/register", { ...creds, designation: fd.get("designation") });
      router.replace("/");
    } catch (x) {
      setErr((x as Error).message); setBusy(false);
    }
  }

  const switchTo = (m: Mode) => { setErr(""); setMode(m); };

  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 p-4">
      <div className="flex items-baseline gap-2">
        <span className="text-xl font-semibold tracking-tight">Axis Accounts</span>
        <span className="text-xs uppercase tracking-widest text-muted-foreground">Axis Industry</span>
      </div>
      <Card className="w-full max-w-sm">
        {mode === "loading" ? (
          <CardContent className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">{err || <><Spinner />Connecting…</>}</CardContent>
        ) : (
          <form onSubmit={submit} key={mode} className="grid gap-6">
            <CardHeader>
              <CardTitle>{COPY[mode].title}</CardTitle>
              <CardDescription>{COPY[mode].description}</CardDescription>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <FormField label="Username" htmlFor="l-user"><Input id="l-user" name="username" required minLength={mode === "login" ? 1 : 2} maxLength={40} autoComplete="username" autoFocus /></FormField>
                <FormField label="Password" htmlFor="l-pw" description={mode === "login" ? undefined : "At least 8 characters."}>
                  <Input id="l-pw" name="password" type="password" required minLength={mode === "login" ? 1 : 8} autoComplete={mode === "login" ? "current-password" : "new-password"} />
                </FormField>
                {mode !== "login" && <FormField label="Confirm password" htmlFor="l-confirm"><Input id="l-confirm" name="confirm" type="password" required minLength={8} autoComplete="new-password" /></FormField>}
                {mode === "register" && (
                  <FormField label="Designation" htmlFor="l-desig">
                    <SelectField id="l-desig" name="designation" defaultValue="acct" options={[{ value: "acct", label: "Accountant" }, { value: "head", label: "Head of Accounts" }]} />
                  </FormField>
                )}
                {mode === "setup" && codeRequired && <FormField label="Setup code" htmlFor="l-code" description="Set by whoever installed Axis Accounts."><Input id="l-code" name="setupCode" required autoComplete="off" /></FormField>}
                {err && <FieldError>{err}</FieldError>}
              </FieldGroup>
            </CardContent>
            <CardFooter className="flex-col items-stretch gap-3">
              <Button type="submit" disabled={busy}>{busy && <Spinner />}{COPY[mode].action}</Button>
              {mode !== "setup" && (
                <div className="text-center text-sm text-muted-foreground">
                  {mode === "login"
                    ? <>New to the team? <Button type="button" variant="link" className="h-auto p-0" onClick={() => switchTo("register")}>Request access</Button>
                        <div className="mt-1 text-xs">Forgot your password? Ask the Admin to reset it.</div></>
                    : <>Already have an account? <Button type="button" variant="link" className="h-auto p-0" onClick={() => switchTo("login")}>Sign in</Button></>}
                </div>
              )}
            </CardFooter>
          </form>
        )}
      </Card>
    </div>
  );
}
