"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, ErrorBox, Field, Input } from "@/components/ui";
import { post } from "@/lib/api";

export default function Register() {
  const [f, setF] = useState({ name: "", email: "", password: "", workspace_name: "My Workspace" });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="grid min-h-screen place-items-center px-4">
      <form className="w-full max-w-sm rounded-xl border bg-panel p-6" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await post("/auth/register", f); window.location.href = "/overview"; }
        catch (x) { setErr(x); } finally { setBusy(false); }
      }}>
        <h1 className="mb-4 font-semibold">Create your ModelXpert workspace</h1>
        <div className="space-y-3">
          <Field label="Your name"><Input required value={f.name} onChange={set("name")} /></Field>
          <Field label="Email"><Input type="email" required value={f.email} onChange={set("email")} /></Field>
          <Field label="Password" hint="At least 8 characters"><Input type="password" required minLength={8} value={f.password} onChange={set("password")} /></Field>
          <Field label="Workspace name"><Input required value={f.workspace_name} onChange={set("workspace_name")} /></Field>
          <ErrorBox error={err} />
          <Button type="submit" loading={busy} className="w-full">Create workspace</Button>
        </div>
        <p className="mt-4 text-center text-xs text-muted">Already have an account? <Link className="text-accent" href="/login">Sign in</Link></p>
      </form>
    </div>
  );
}
