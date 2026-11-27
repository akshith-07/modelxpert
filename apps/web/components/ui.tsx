"use client";

import { clsx } from "clsx";
import { Loader2, X } from "lucide-react";
import Link from "next/link";
import { ReactNode, useEffect } from "react";
import { twMerge } from "tailwind-merge";

export const cn = (...a: Parameters<typeof clsx>) => twMerge(clsx(...a));

type Tone = "neutral" | "accent" | "good" | "bad" | "warn" | "info";

const toneCls: Record<Tone, string> = {
  neutral: "bg-panel-2 text-muted",
  accent: "bg-accent-soft text-accent",
  good: "bg-good-soft text-good",
  bad: "bg-bad-soft text-bad",
  warn: "bg-warn-soft text-warn",
  info: "bg-info-soft text-info",
};

export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", toneCls[tone], className)}>
      {children}
    </span>
  );
}

const statusTone: Record<string, Tone> = {
  passed: "good", ok: "good", running: "info", completed: "good", connected: "good", published: "good", frozen: "info",
  delivered: "good", active: "good", approved: "good",
  failed: "bad", error: "bad", fail: "bad", errored: "bad", cancelled: "neutral", rejected: "bad",
  unknown: "warn", warn: "warn", paused: "warn", pending: "warn", analysing: "accent", validating: "info",
  draft: "neutral", excluded: "neutral", archived: "neutral", open: "bad", acknowledged: "warn", resolved: "good",
};

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <Badge>—</Badge>;
  return <Badge tone={statusTone[status] ?? "neutral"}>{status.replaceAll("_", " ")}</Badge>;
}

export function Button({
  children, onClick, variant = "primary", size = "md", disabled, loading, type = "button", className, title,
}: {
  children: ReactNode; onClick?: () => void; variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md";
  disabled?: boolean; loading?: boolean; type?: "button" | "submit"; className?: string; title?: string;
}) {
  const v = {
    primary: "bg-accent text-white hover:opacity-90",
    secondary: "bg-panel border hover:bg-panel-2",
    ghost: "hover:bg-panel-2",
    danger: "bg-bad text-white hover:opacity-90",
  }[variant];
  return (
    <button type={type} title={title} onClick={onClick} disabled={disabled || loading}
      className={cn("inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition disabled:opacity-50 disabled:cursor-not-allowed",
        size === "sm" ? "h-7 px-2.5 text-xs" : "h-9 px-3.5 text-sm", v, className)}>
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

export function LinkButton({ href, children, variant = "primary", className }: { href: string; children: ReactNode; variant?: "primary" | "secondary"; className?: string }) {
  return (
    <Link href={href} className={cn("inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition",
      variant === "primary" ? "bg-accent text-white hover:opacity-90" : "bg-panel border hover:bg-panel-2", className)}>
      {children}
    </Link>
  );
}

export function Card({ children, className, title, actions, subtitle }: { children: ReactNode; className?: string; title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={cn("rounded-xl border bg-panel", className)}>
      {(title || actions) && (
        <header className="flex items-start justify-between gap-3 border-b px-4 py-3">
          <div>
            {title && <h3 className="text-sm font-semibold">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "good" | "bad" | "warn" }) {
  return (
    <div className="rounded-xl border bg-panel p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className={cn("mt-1 text-2xl font-semibold tracking-tight", tone === "good" && "text-good", tone === "bad" && "text-bad", tone === "warn" && "text-warn")}>{value}</div>
      {hint && <div className="mt-1 text-xs text-muted">{hint}</div>}
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-panel px-6 py-12 text-center">
      <div className="text-sm font-medium">{title}</div>
      {children && <div className="mt-1 max-w-md text-sm text-muted">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-8 text-sm text-muted justify-center">
      <Loader2 className="h-4 w-4 animate-spin" /> {label ?? "Loading…"}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">{(error as Error).message ?? String(error)}</div>;
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

const inputCls = "w-full rounded-lg border bg-panel px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-accent/40";

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn(inputCls, "h-9 py-0", props.className)} />;
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cn(inputCls, "min-h-24 mono text-[13px]", props.className)} />;
}

export function Select({ value, onChange, options, placeholder, className, disabled }: {
  value: string | undefined | null; onChange: (v: string) => void; options: { value: string; label: string }[];
  placeholder?: string; className?: string; disabled?: boolean;
}) {
  return (
    <select disabled={disabled} value={value ?? ""} onChange={(e) => onChange(e.target.value)} className={cn(inputCls, "h-9 py-0", className)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Table({ head, children, className }: { head: ReactNode[]; children: ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-x-auto rounded-xl border bg-panel", className)}>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-panel-2 text-left text-xs text-muted">
            {head.map((h, i) => <th key={i} className="px-3 py-2 font-medium whitespace-nowrap">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y">{children}</tbody>
      </table>
    </div>
  );
}

export function Td({ children, className, colSpan }: { children?: ReactNode; className?: string; colSpan?: number }) {
  return <td colSpan={colSpan} className={cn("px-3 py-2 align-top", className)}>{children}</td>;
}

export function Tabs({ tabs, value, onChange }: { tabs: { value: string; label: ReactNode }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="mb-4 flex gap-1 border-b">
      {tabs.map((t) => (
        <button key={t.value} onClick={() => onChange(t.value)}
          className={cn("-mb-px border-b-2 px-3 py-2 text-sm", value === t.value ? "border-accent font-medium text-text" : "border-transparent text-muted hover:text-text")}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-[8vh]" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className={cn("w-full rounded-xl border bg-panel shadow-xl", wide ? "max-w-3xl" : "max-w-lg")}>
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button onClick={onClose} className="rounded p-1 hover:bg-panel-2"><X className="h-4 w-4" /></button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

export function Code({ children, className }: { children: ReactNode; className?: string }) {
  return <pre className={cn("mono overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-panel-2 p-3 text-xs", className)}>{children}</pre>;
}

export function Bar({ value, tone = "accent", max = 1 }: { value: number | null | undefined; tone?: Tone; max?: number }) {
  const w = value === null || value === undefined ? 0 : Math.max(0, Math.min(1, value / max)) * 100;
  const c = { accent: "bg-accent", good: "bg-good", bad: "bg-bad", warn: "bg-warn", info: "bg-info", neutral: "bg-muted" }[tone];
  return <div className="h-2 w-full overflow-hidden rounded-full bg-panel-2"><div className={cn("h-full rounded-full", c)} style={{ width: `${w}%` }} /></div>;
}
