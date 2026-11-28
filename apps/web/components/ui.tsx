"use client";

import { clsx } from "clsx";
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode, useEffect, useId } from "react";
import { twMerge } from "tailwind-merge";
import { NAV } from "./shell/nav";

export const cn = (...a: Parameters<typeof clsx>) => twMerge(clsx(...a));

type Tone = "neutral" | "accent" | "good" | "bad" | "warn" | "info" | "outline";

const toneCls: Record<Tone, string> = {
  neutral: "bg-panel-2 text-text-2",
  accent: "bg-accent-soft text-accent",
  good: "bg-good-soft text-good",
  bad: "bg-bad-soft text-bad",
  warn: "bg-warn-soft text-warn",
  info: "bg-info-soft text-info",
  outline: "border bg-transparent text-text-2",
};

export function Badge({ tone = "neutral", children, className, dot }: { tone?: Tone; children: ReactNode; className?: string; dot?: boolean }) {
  return (
    <span className={cn("inline-flex h-[22px] items-center gap-1.5 rounded-full px-2 text-[11.5px] font-medium whitespace-nowrap", toneCls[tone], className)}>
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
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
  const tone = statusTone[status] ?? "neutral";
  return (
    <Badge tone={tone} dot>
      <span className={status === "running" ? "animate-pulse" : undefined}>{status.replaceAll("_", " ")}</span>
    </Badge>
  );
}

const btnBase =
  "inline-flex items-center justify-center gap-2 rounded-[9px] font-medium whitespace-nowrap transition duration-150 active:translate-y-px disabled:opacity-50 disabled:cursor-not-allowed disabled:active:translate-y-0";
const btnVariant = {
  primary: "bg-accent text-white shadow-[0_6px_20px_-8px_var(--accent-ring),inset_0_1px_0_rgba(255,255,255,.18)] hover:bg-accent-strong",
  secondary: "bg-panel border border-border hover:bg-panel-2 hover:border-border-strong",
  ghost: "text-text-2 hover:bg-panel-2 hover:text-text",
  danger: "bg-bad text-white hover:brightness-110",
};

export function Button({
  children, onClick, variant = "primary", size = "md", disabled, loading, type = "button", className, title,
}: {
  children: ReactNode; onClick?: () => void; variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md";
  disabled?: boolean; loading?: boolean; type?: "button" | "submit"; className?: string; title?: string;
}) {
  return (
    <button type={type} title={title} onClick={onClick} disabled={disabled || loading}
      className={cn(btnBase, size === "sm" ? "h-[30px] px-2.5 text-[12.5px]" : "h-9 px-3.5 text-[13.5px]", btnVariant[variant], className)}>
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

export function LinkButton({ href, children, variant = "primary", className, external, size = "md" }: {
  href: string; children: ReactNode; variant?: "primary" | "secondary" | "ghost"; className?: string; external?: boolean; size?: "sm" | "md";
}) {
  const cls = cn(btnBase, size === "sm" ? "h-[30px] px-2.5 text-[12.5px]" : "h-9 px-3.5 text-[13.5px]", btnVariant[variant], className);
  if (external) return <a href={href} target="_blank" rel="noreferrer" className={cls}>{children}</a>;
  return <Link href={href} className={cls}>{children}</Link>;
}

export function Card({ children, className, title, actions, subtitle }: { children: ReactNode; className?: string; title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={cn("min-w-0 rounded-[14px] border bg-panel shadow-card transition-colors", className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4">
          <div className="min-w-0">
            {title && <h3 className="text-[14.5px] font-semibold tracking-tight">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-[12.5px] text-muted">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={title || actions ? "px-5 pt-3 pb-4" : "p-5"}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "good" | "bad" | "warn" }) {
  return (
    <div className="relative overflow-hidden rounded-[14px] border bg-panel p-4 shadow-card">
      <div className="text-[12.5px] text-muted">{label}</div>
      <div className={cn("tabular mt-2 text-[26px] font-semibold leading-tight tracking-[-0.035em]", tone === "good" && "text-good", tone === "bad" && "text-bad", tone === "warn" && "text-warn")}>{value}</div>
      {hint && <div className="mt-1 text-xs text-muted">{hint}</div>}
    </div>
  );
}

/** The section a route belongs to, e.g. "Build" with the Prompt Studio icon. */
export function useSectionEyebrow(): { section: string; icon: LucideIcon } | null {
  const path = usePathname();
  for (const g of NAV) {
    const hit = g.items.find((i) => path === i.href || path.startsWith(i.href + "/"));
    if (hit) return { section: g.section, icon: hit.icon };
  }
  return null;
}

export function PageHeader({ title, description, actions, eyebrow }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode | false }) {
  const auto = useSectionEyebrow();
  const AutoIcon = auto?.icon;
  const eb = eyebrow === false ? null : eyebrow ?? (auto && AutoIcon ? <><AutoIcon className="h-3.5 w-3.5" />{auto.section}</> : null);
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eb && <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-accent">{eb}</div>}
        <h1 className="text-[26px] font-semibold leading-tight tracking-[-0.03em]">{title}</h1>
        {description && <div className="mt-1.5 max-w-3xl text-sm text-muted">{description}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[14px] border border-dashed border-border-strong bg-panel/60 px-6 py-14 text-center">
      <div className="mb-3 grid h-10 w-10 place-items-center rounded-xl bg-accent-soft text-accent">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 13 9 5 9-5" /></svg>
      </div>
      <div className="text-[15px] font-semibold tracking-tight">{title}</div>
      {children && <div className="mt-1 max-w-md text-sm text-muted">{children}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
      <Loader2 className="h-4 w-4 animate-spin text-accent" /> {label ?? "Loading…"}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="rounded-[10px] border border-bad/30 bg-bad-soft px-3 py-2.5 text-sm text-bad">{(error as Error).message ?? String(error)}</div>;
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1.5 block text-[12.5px] font-medium text-text-2">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

const inputCls =
  "w-full rounded-[9px] border border-border bg-panel px-3 py-2 text-sm outline-none transition placeholder:text-muted/70 focus:border-accent focus:ring-[3px] focus:ring-accent-soft disabled:opacity-60";

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn(inputCls, "h-9 py-0", props.className)} />;
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cn(inputCls, "min-h-24 mono text-[13px] leading-relaxed", props.className)} />;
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

export function Table({ head, children, className, bare }: { head: ReactNode[]; children: ReactNode; className?: string; bare?: boolean }) {
  return (
    <div className={cn("max-w-full min-w-0 overflow-x-auto", bare ? "-mx-5" : "rounded-[14px] border bg-panel shadow-card", className)}>
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b text-left text-[11px] uppercase tracking-[0.04em] text-muted">
            {head.map((h, i) => <th key={i} className="px-3.5 py-2.5 font-medium whitespace-nowrap">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-border [&>tr]:transition-colors [&>tr:hover]:bg-panel-2">{children}</tbody>
      </table>
    </div>
  );
}

export function Td({ children, className, colSpan }: { children?: ReactNode; className?: string; colSpan?: number }) {
  return <td colSpan={colSpan} className={cn("px-3.5 py-3 align-middle", className)}>{children}</td>;
}

export function Tabs({ tabs, value, onChange }: { tabs: { value: string; label: ReactNode }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="mb-5 flex gap-1 overflow-x-auto border-b" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} onClick={() => onChange(t.value)}
          className={cn("relative px-3 py-2.5 text-[13.5px] whitespace-nowrap transition-colors",
            value === t.value ? "font-medium text-text after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded after:bg-accent" : "text-muted hover:text-text")}>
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
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 pt-[8vh] backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className={cn("w-full animate-rise rounded-[20px] border bg-bg-elev shadow-pop", wide ? "max-w-3xl" : "max-w-lg")}>
        <div className="flex items-center justify-between px-5 pt-5">
          <h3 className="text-[17px] font-semibold tracking-tight">{title}</h3>
          <button onClick={onClose} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-panel-2 hover:text-text"><X className="h-4 w-4" /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function Code({ children, className }: { children: ReactNode; className?: string }) {
  return <pre className={cn("mono overflow-x-auto whitespace-pre-wrap break-words rounded-[12px] border bg-bg-elev p-3.5 text-[12.5px] leading-relaxed text-text-2", className)}>{children}</pre>;
}

export function Bar({ value, tone = "accent", max = 1 }: { value: number | null | undefined; tone?: Tone; max?: number }) {
  const w = value === null || value === undefined ? 0 : Math.max(0, Math.min(1, value / max)) * 100;
  const c = { accent: "bg-accent", good: "bg-good", bad: "bg-bad", warn: "bg-warn", info: "bg-info", neutral: "bg-muted", outline: "bg-muted" }[tone];
  return <div className="h-1.5 w-full overflow-hidden rounded-full bg-panel-3"><div className={cn("h-full rounded-full transition-[width] duration-700", c)} style={{ width: `${w}%` }} /></div>;
}

/* ------------------------------------------------------------------ prototype patterns */

/** Quiet segmented control: the active option is a raised surface, not a solid accent fill. */
export function Segmented<T extends string | number>({ value, onChange, options, label, size = "md", className }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; title?: string }[]; label: string; size?: "sm" | "md"; className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex max-w-full overflow-x-auto rounded-[10px] border bg-panel-2 p-[3px]", className)}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} title={o.title} onClick={() => onChange(o.value)}
          className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-[7px] font-medium transition",
            size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-[5px] text-[12.5px]",
            o.value === value ? "bg-panel text-text shadow-card" : "text-muted hover:text-text")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Filter chips with optional counts (prototype: rounded pills, accent-soft when on). */
export function Chips<T extends string>({ value, onChange, options, label }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; count?: number }[]; label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}
          className={cn("inline-flex h-[30px] items-center gap-1.5 rounded-full border px-3 text-[12.5px] transition",
            o.value === value ? "border-transparent bg-accent-soft font-medium text-accent" : "bg-panel text-text-2 hover:border-border-strong hover:text-text")}>
          {o.label}
          {o.count !== undefined && <span className="font-mono text-[11px] opacity-80">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

const calloutTone = {
  info: { cls: "bg-info-soft text-info", icon: Info },
  warn: { cls: "bg-warn-soft text-warn", icon: AlertTriangle },
  bad: { cls: "bg-bad-soft text-bad", icon: XCircle },
  good: { cls: "bg-good-soft text-good", icon: CheckCircle2 },
  accent: { cls: "bg-accent-soft text-accent", icon: Info },
  neutral: { cls: "border bg-panel-2 text-text-2", icon: Info },
};

/** Inline notice (prototype: tinted, rounded, leading icon). */
export function Callout({ tone = "info", title, children, icon, className, action }: {
  tone?: keyof typeof calloutTone; title?: ReactNode; children?: ReactNode; icon?: LucideIcon; className?: string; action?: ReactNode;
}) {
  const t = calloutTone[tone];
  const Icon = icon ?? t.icon;
  return (
    <div className={cn("flex items-start gap-2.5 rounded-[12px] px-3.5 py-3 text-[13px]", t.cls, className)}>
      <Icon className="mt-0.5 h-4 w-4 flex-none" />
      <div className="min-w-0 flex-1">
        {title && <div className="font-semibold">{title}</div>}
        {children && <div className={cn(title && "mt-0.5", "[&_a]:underline")}>{children}</div>}
      </div>
      {action && <div className="flex-none">{action}</div>}
    </div>
  );
}

/** Square icon tile used in lists, feeds and provider cards. */
export function IconTile({ icon: Icon, tone = "accent", size = "md", children, style }: {
  icon?: LucideIcon; tone?: Tone; size?: "sm" | "md" | "lg"; children?: ReactNode; style?: React.CSSProperties;
}) {
  const dim = { sm: "h-7 w-7 rounded-[8px]", md: "h-[30px] w-[30px] rounded-[9px]", lg: "h-[38px] w-[38px] rounded-[11px]" }[size];
  return (
    <span className={cn("grid flex-none place-items-center text-[12px] font-bold", dim, !style && toneCls[tone])} style={style}>
      {Icon ? <Icon className={size === "lg" ? "h-[18px] w-[18px]" : "h-4 w-4"} /> : children}
    </span>
  );
}

/** Bordered row/tile inside a card (prototype "exp-mini" / "check" items). */
export function Tile({ children, className, href, onClick, active }: { children: ReactNode; className?: string; href?: string; onClick?: () => void; active?: boolean }) {
  const cls = cn("block rounded-[12px] border bg-panel-2 p-3.5 transition",
    (href || onClick) && "cursor-pointer hover:-translate-y-px hover:border-accent/50",
    active && "border-accent shadow-[0_0_0_3px_var(--accent-soft)]", className);
  if (href) return <Link href={href} className={cls}>{children}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cn(cls, "w-full text-left")}>{children}</button>;
  return <div className={cls}>{children}</div>;
}

/** Small uppercase label above a group of content. */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted", className)}>{children}</div>;
}

/** Inline SVG sparkline from real values (renders nothing for fewer than 2 points). */
export function Sparkline({ values, tone = "accent", className }: { values: (number | null | undefined)[]; tone?: Tone; className?: string }) {
  const id = useId().replace(/:/g, "");
  const pts = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (pts.length < 2) return null;
  const w = 110, h = 36, min = Math.min(...pts), max = Math.max(...pts);
  const xy = pts.map((p, i) => [i * (w / (pts.length - 1)), h - 4 - ((p - min) / (max - min || 1)) * (h - 8)]);
  const d = xy.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");
  const color = `var(--${tone === "neutral" ? "muted" : tone})`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={cn("h-9 w-[110px]", className)} aria-hidden="true">
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".35" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path d={`${d} L${w} ${h} L0 ${h}Z`} fill={`url(#${id})`} />
      <path d={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={xy[xy.length - 1][0]} cy={xy[xy.length - 1][1]} r="2.6" fill={color} />
    </svg>
  );
}

/** KPI card (prototype): label, big value, delta or footnote, optional sparkline of real data. */
export function KpiCard({ label, value, delta, deltaTone, foot, spark, sparkTone = "accent", tone, className }: {
  label: ReactNode; value: ReactNode; delta?: ReactNode; deltaTone?: "good" | "bad" | "warn" | "neutral"; foot?: ReactNode;
  spark?: (number | null | undefined)[]; sparkTone?: Tone; tone?: "good" | "bad" | "warn"; className?: string;
}) {
  return (
    <div className={cn("relative min-w-0 overflow-hidden rounded-[14px] border bg-panel p-4 shadow-card", className)}>
      <div className="text-[12.5px] text-muted">{label}</div>
      <div className={cn("tabular mt-2 text-[28px] font-semibold leading-tight tracking-[-0.035em]", tone && `text-${tone}`)}>{value}</div>
      <div className={cn("relative z-[1] mt-1 space-y-0.5", spark && spark.length > 1 && "pr-[118px]")}>
        {delta && <div className={cn("text-xs font-medium", deltaTone === "good" ? "text-good" : deltaTone === "bad" ? "text-bad" : deltaTone === "warn" ? "text-warn" : "text-muted")}>{delta}</div>}
        {foot && <div className="text-xs text-muted">{foot}</div>}
      </div>
      {spark && <Sparkline values={spark} tone={sparkTone} className="absolute right-3.5 bottom-3.5" />}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-[5px] border bg-panel px-1.5 font-mono text-[10.5px] text-muted">{children}</kbd>;
}

/** On/off switch (prototype kill-switch style). `danger` turns it red when on. */
export function Switch({ checked, onChange, label, disabled, danger, title }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; danger?: boolean; title?: string;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} title={title} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative h-6 w-11 flex-none rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        checked ? (danger ? "border-transparent bg-bad" : "border-transparent bg-accent") : "border-border-strong bg-panel-3")}>
      <span className={cn("absolute top-[2px] left-[2px] h-[18px] w-[18px] rounded-full bg-white shadow transition-transform", checked && "translate-x-5")} />
    </button>
  );
}

/** Gradient initials avatar (same look as the sidebar). */
export function Avatar({ name, size = 30 }: { name?: string | null; size?: number }) {
  const initials = (name ?? "?").split(/\s+/).map((x) => x[0]).join("").slice(0, 2).toUpperCase();
  return (
    <span className="grid flex-none place-items-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4), background: "linear-gradient(135deg, #8b7cf6, #34d3a8)" }}>
      {initials}
    </span>
  );
}

/** Text input with a leading search icon. */
export function SearchInput({ value, onChange, placeholder = "Search…", label, className }: {
  value: string; onChange: (v: string) => void; placeholder?: string; label?: string; className?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <svg className="pointer-events-none absolute top-1/2 left-3 h-[15px] w-[15px] -translate-y-1/2 text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={label ?? placeholder} className="pl-[33px]" />
    </div>
  );
}

/** Hero card with the subtle accent gradient used on detail pages. */
export function Hero({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cn("relative min-w-0 overflow-hidden rounded-[20px] border p-6 shadow-card", className)}
      style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--accent) 10%, var(--panel)), var(--panel) 55%)" }}>
      {children}
    </section>
  );
}

/** Small evidence/stat tile: muted label over a bold tabular value. */
export function MiniStat({ label, value, tone }: { label: ReactNode; value: ReactNode; tone?: "good" | "bad" | "warn" }) {
  return (
    <div className="min-w-0 rounded-[10px] border bg-panel-2 px-3 py-2.5">
      <div className="text-[11.5px] text-muted">{label}</div>
      <div className={cn("tabular text-[15px] font-semibold", tone && `text-${tone}`)}>{value}</div>
    </div>
  );
}
