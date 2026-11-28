"use client";

import Link from "next/link";
import { useState } from "react";
import { AuthField, AuthHeader, PasswordInput, SubmitButton, authInput } from "@/components/auth/auth-frame";
import { ErrorBox, cn } from "@/components/ui";
import { post } from "@/lib/api";

const LEVELS = [
  { label: "Too short", cls: "bg-bad", text: "text-bad" },
  { label: "Weak", cls: "bg-bad", text: "text-bad" },
  { label: "Fair", cls: "bg-warn", text: "text-warn" },
  { label: "Good", cls: "bg-good", text: "text-good" },
  { label: "Strong", cls: "bg-good", text: "text-good" },
];

function strength(pw: string): number {
  if (pw.length < 8) return 0;
  let s = 1;
  if (pw.length >= 12) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  return s;
}

export default function Register() {
  const [f, setF] = useState({ name: "", email: "", password: "", workspace_name: "" });
  const [wsTouched, setWsTouched] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const first = f.name.trim().split(/\s+/)[0];
  const suggested = first ? `${first}'s workspace` : "My workspace";
  const workspace = wsTouched ? f.workspace_name : suggested;
  const level = strength(f.password);

  return (
    <>
      <AuthHeader title="Create your workspace" subtitle="Compare models, prompts or both, and ship the winner with evidence." />
      <form className="grid gap-4" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await post("/auth/register", { ...f, workspace_name: workspace.trim() || "My workspace" }); window.location.href = "/overview"; }
        catch (x) { setErr(x); setBusy(false); }
      }}>
        <AuthField label="Your name" htmlFor="name">
          <input id="name" required autoFocus autoComplete="name" placeholder="Ada Lovelace" value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })} className={authInput} />
        </AuthField>
        <AuthField label="Work email" htmlFor="email">
          <input id="email" type="email" required autoComplete="email" placeholder="you@company.com" value={f.email}
            onChange={(e) => setF({ ...f, email: e.target.value })} className={authInput} />
        </AuthField>
        <AuthField label="Password" htmlFor="password"
          aside={f.password && <span className={cn("text-xs font-medium", LEVELS[level].text)}>{LEVELS[level].label}</span>}
          hint={
            <span className="grid gap-1.5">
              <span className="grid grid-cols-4 gap-1" aria-hidden>
                {[1, 2, 3, 4].map((i) => <span key={i} className={cn("h-1 rounded-full transition-colors", f.password && level >= i ? LEVELS[level].cls : "bg-panel-2")} />)}
              </span>
              At least 8 characters. Longer, with mixed case, numbers and symbols, is stronger.
            </span>
          }>
          <PasswordInput id="password" value={f.password} onChange={(v) => setF({ ...f, password: v })} autoComplete="new-password" minLength={8} />
        </AuthField>
        <AuthField label="Workspace name" htmlFor="workspace" hint="Your projects, experiments and teammates live here. You can rename it later.">
          <input id="workspace" required autoComplete="organization" value={workspace}
            onChange={(e) => { setWsTouched(true); setF({ ...f, workspace_name: e.target.value }); }} className={authInput} />
        </AuthField>
        <ErrorBox error={err} />
        <SubmitButton busy={busy}>{busy ? "Creating workspace…" : "Create workspace"}</SubmitButton>
      </form>
      <p className="mt-6 text-center text-[13px] text-muted">
        Already have an account? <Link className="font-medium text-accent hover:underline" href="/login">Sign in</Link>
      </p>
    </>
  );
}
