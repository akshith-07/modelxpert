"use client";

import Link from "next/link";
import { useState } from "react";
import { AuthField, AuthHeader, PasswordInput, SubmitButton, authInput } from "@/components/auth/auth-frame";
import { ErrorBox } from "@/components/ui";
import { post } from "@/lib/api";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <AuthHeader title="Welcome back" subtitle="Sign in to your ModelXpert workspace." />
      <form className="grid gap-4" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await post("/auth/login", { email, password }); window.location.href = "/overview"; }
        catch (x) { setErr(x); setBusy(false); }
      }}>
        <AuthField label="Email" htmlFor="email">
          <input id="email" type="email" required autoFocus autoComplete="email" placeholder="you@company.com"
            value={email} onChange={(e) => setEmail(e.target.value)} className={authInput} />
        </AuthField>
        <AuthField label="Password" htmlFor="password">
          <PasswordInput id="password" value={password} onChange={setPassword} autoComplete="current-password" />
        </AuthField>
        <ErrorBox error={err} />
        <SubmitButton busy={busy}>{busy ? "Signing in…" : "Sign in"}</SubmitButton>
      </form>
      <p className="mt-6 text-center text-[13px] text-muted">
        New to ModelXpert? <Link className="font-medium text-accent hover:underline" href="/register">Create a workspace</Link>
      </p>
    </>
  );
}
