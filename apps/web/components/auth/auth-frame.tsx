"use client";

import { Eye, EyeOff, FlaskConical, Moon, Rocket, Shuffle, Sun } from "lucide-react";
import { ReactNode, useState } from "react";
import { Logo, LogoMark } from "../brand/logo";
import { useTheme } from "../shell/theme";
import { cn } from "../ui";

const STEPS = [
  { icon: Shuffle, title: "Flagsmith assigns traffic", text: "Each input goes to exactly one variant: a model, a prompt, or both." },
  { icon: FlaskConical, title: "Every variant is measured", text: "Success, quality, latency and cost from real events, never guessed." },
  { icon: Rocket, title: "Ship the winner safely", text: "Human-approved canary rollouts with a kill switch." },
];

/** Split screen for sign-in and sign-up: brand story on the left (desktop only), the form on the right. */
export function AuthFrame({ children }: { children: ReactNode }) {
  const [theme, toggle] = useTheme();
  return (
    <div className="grid min-h-dvh bg-bg lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
      <aside className="relative hidden overflow-hidden border-r bg-bg-elev lg:flex lg:flex-col lg:justify-between lg:p-10 xl:p-14">
        <div aria-hidden className="pointer-events-none absolute inset-0 opacity-60 [background-image:linear-gradient(var(--border)_1px,transparent_1px),linear-gradient(90deg,var(--border)_1px,transparent_1px)] [background-size:44px_44px] [mask-image:radial-gradient(ellipse_at_30%_35%,#000_10%,transparent_70%)]" />
        <div aria-hidden className="pointer-events-none absolute -top-40 -left-24 h-[520px] w-[520px] rounded-full bg-[radial-gradient(circle,var(--accent-soft),transparent_65%)] blur-2xl" />
        <div aria-hidden className="pointer-events-none absolute -right-32 -bottom-40 h-[460px] w-[460px] rounded-full bg-[radial-gradient(circle,rgba(63,140,255,.14),transparent_65%)] blur-2xl" />

        <Logo size={36} textClassName="text-[17px]" className="relative" />

        <div className="relative max-w-[520px]">
          <h1 className="text-[34px] leading-[1.1] font-semibold tracking-[-0.03em] xl:text-[40px]">
            Stop guessing which AI is better.{" "}
            <span className="bg-gradient-to-r from-[#9a7bff] to-[#3f8cff] bg-clip-text text-transparent">Prove it.</span>
          </h1>
          <p className="mt-4 max-w-[440px] text-[15px] leading-relaxed text-text-2">
            Run fair A/B/n experiments on models, prompts or both, with any provider and any use case. Then ship the winner with evidence.
          </p>

          <ResultCard />

          <ul className="mt-8 grid gap-4">
            {STEPS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-3">
                <span className="grid h-8 w-8 flex-none place-items-center rounded-[9px] border bg-panel text-accent"><Icon className="h-4 w-4" /></span>
                <span><b className="block text-[13.5px] font-medium">{title}</b><span className="text-[12.5px] text-muted">{text}</span></span>
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-xs text-muted">Experiments, rollouts and kill switch powered by <b className="font-medium text-text-2">Flagsmith</b>.</p>
      </aside>

      <main className="relative flex min-w-0 flex-col px-4 py-5 sm:px-8">
        <div className="flex items-center justify-between">
          <span className="lg:invisible"><Logo size={30} textClassName="text-[15px]" /></span>
          <button onClick={toggle} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            className="grid h-[34px] w-[34px] place-items-center rounded-[9px] border bg-panel text-text-2 transition hover:border-border-strong hover:text-text">
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-[380px] animate-rise">{children}</div>
        </div>
      </main>
    </div>
  );
}

/** A real result from the demo workspace (invoice extraction, Prompt vs Prompt), as computed by Flagsmith. */
function ResultCard() {
  const rows = [
    { label: "Prompt v2", rate: 0.982, n: "55 / 56", win: true },
    { label: "Prompt v1 (control)", rate: 0.078, n: "5 / 64", win: false },
  ];
  return (
    <figure className="mt-8 rounded-[14px] border bg-panel/80 p-4 shadow-card backdrop-blur">
      <figcaption className="mb-3 flex items-center justify-between gap-3 text-[12px]">
        <span className="text-muted">Invoice extraction · Prompt vs Prompt</span>
        <span className="rounded-full bg-good-soft px-2 py-0.5 font-medium whitespace-nowrap text-good">98.3% chance to win</span>
      </figcaption>
      <div className="grid gap-2.5">
        {rows.map((r) => (
          <div key={r.label} className="grid grid-cols-[130px_minmax(0,1fr)_88px] items-center gap-3 text-[12.5px]">
            <span className={cn("truncate", r.win ? "font-medium" : "text-muted")}>{r.label}</span>
            <span className="h-2 overflow-hidden rounded-full bg-panel-2">
              <span className={cn("block h-full rounded-full", r.win ? "bg-gradient-to-r from-[#9a7bff] to-[#3f8cff]" : "bg-border-strong")} style={{ width: `${Math.max(3, r.rate * 100)}%` }} />
            </span>
            <span className="mono text-right tabular"><b className="font-medium">{(r.rate * 100).toFixed(1)}%</b> <span className="text-muted">{r.n}</span></span>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[11.5px] text-muted">Real run from the demo workspace. Bayesian result computed by Flagsmith; no winner is declared automatically.</p>
    </figure>
  );
}

export function AuthHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-7">
      <LogoMark size={40} className="mb-5 drop-shadow-[0_8px_18px_var(--accent-ring)] max-lg:hidden" />
      <h2 className="text-[26px] font-semibold tracking-[-0.025em]">{title}</h2>
      <p className="mt-1.5 text-[14px] text-muted">{subtitle}</p>
    </div>
  );
}

export function PasswordInput({ value, onChange, autoComplete, minLength, id }: {
  value: string; onChange: (v: string) => void; autoComplete: string; minLength?: number; id?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input id={id} type={show ? "text" : "password"} required minLength={minLength} value={value} autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)} className={cn(authInput, "pr-10")} />
      <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}
        className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-[10px] text-muted transition hover:text-text">
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

export const authInput =
  "h-11 w-full rounded-[10px] border bg-panel px-3.5 text-[14px] text-text outline-none transition placeholder:text-muted/70 hover:border-border-strong focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)]";

export function AuthField({ label, htmlFor, children, hint, aside }: { label: string; htmlFor: string; children: ReactNode; hint?: ReactNode; aside?: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <label htmlFor={htmlFor} className="text-[13px] font-medium text-text-2">{label}</label>
        {aside}
      </div>
      {children}
      {hint && <div className="mt-1.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}

export function SubmitButton({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <button type="submit" disabled={busy}
      className="relative inline-flex h-11 w-full items-center justify-center gap-2 rounded-[10px] bg-accent text-[14px] font-medium text-white shadow-[0_10px_28px_-10px_var(--accent-ring)] transition hover:bg-accent-strong active:scale-[.99] disabled:opacity-70">
      {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
      {children}
    </button>
  );
}
