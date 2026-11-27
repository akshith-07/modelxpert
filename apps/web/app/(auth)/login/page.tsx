"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, ErrorBox, Field, Input } from "@/components/ui";
import { post } from "@/lib/api";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid min-h-screen place-items-center px-4">
      <form className="w-full max-w-sm rounded-xl border bg-panel p-6" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await post("/auth/login", { email, password }); window.location.href = "/overview"; }
        catch (x) { setErr(x); } finally { setBusy(false); }
      }}>
        <div className="mb-5 flex items-center gap-2">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-accent font-bold text-white">M</div>
          <div>
            <div className="font-semibold">ModelXpert</div>
            <div className="text-xs text-muted">Experiment with any AI. Measure what matters. Ship with confidence.</div>
          </div>
        </div>
        <div className="space-y-3">
          <Field label="Email"><Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Password"><Input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <ErrorBox error={err} />
          <Button type="submit" loading={busy} className="w-full">Sign in</Button>
        </div>
        <p className="mt-4 text-center text-xs text-muted">No account? <Link className="text-accent" href="/register">Create a workspace</Link></p>
      </form>
    </div>
  );
}
