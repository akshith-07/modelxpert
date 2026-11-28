"use client";

import { Check } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Field, Modal, Textarea, cn } from "@/components/ui";
import type { ConfigSummary, Effective } from "./types";

/** `role` picks the dot colour that matches the routing bar segment (stable = info tint, candidate = accent tint). */
export function ConfigBlock({ c, label, role }: { c: ConfigSummary | null; label: string; role?: "stable" | "candidate" }) {
  return (
    <div className="min-w-0 rounded-[12px] border bg-panel-2 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
          <span className={cn("h-2 w-2 flex-none rounded-full", role === "stable" ? "bg-info" : role === "candidate" ? "bg-accent" : "bg-muted")} />
          {label}
        </span>
        {c && <span className="mono truncate text-[11px] text-muted">{c.id}</span>}
      </div>
      {!c ? <div className="mt-1 text-sm text-muted">None</div> : (
        <>
          <div className="mt-1 truncate text-sm font-medium">{c.name}</div>
          {c.model && <div className="truncate text-xs text-muted">{c.model.display_name} ({c.model.provider}){c.prompt ? ` · ${c.prompt.template_name} v${c.prompt.version}` : ""}</div>}
        </>
      )}
    </div>
  );
}

const SEG_STABLE = "color-mix(in srgb, var(--info) 18%, var(--panel))";
const SEG_CANDIDATE = "color-mix(in srgb, var(--accent) 24%, var(--panel))";
const SEG_KILLED = "color-mix(in srgb, var(--bad) 18%, var(--panel))";

/** Effective traffic split that was last pushed to Flagsmith: stable and candidate as proportional, labelled segments. */
export function RoutingBar({ e, stableName, candidateName }: { e: Effective; stableName?: string | null; candidateName?: string | null }) {
  const frame = "flex h-[54px] w-full overflow-hidden rounded-[14px] border";
  if (e.stable_pct === null || e.candidate_pct === null) {
    return <div className={cn(frame, "items-center justify-center border-dashed border-border-strong text-xs text-muted")}>No traffic is routed yet</div>;
  }
  if (e.mode === "disabled") {
    return <div className={cn(frame, "items-center px-4 text-[13px] font-medium text-bad")} style={{ background: SEG_KILLED }} title="Disabled">Disabled</div>;
  }
  const killed = e.mode === "kill_switch";
  const segment = e.mode === "segment";
  const seg = (pct: number) => cn("relative flex min-w-0 flex-col justify-center transition-[flex-basis] duration-700", pct < 12 ? "px-2" : "px-4");
  return (
    <div className={cn(frame, "bg-panel-2")} role="img"
      aria-label={killed ? `kill switch on: stable ${e.stable_pct}%` : `stable ${e.stable_pct}%, candidate ${segment ? "by segment" : `${e.candidate_pct}%`}`}>
      {e.stable_pct > 0 && (
        <div className={seg(e.stable_pct)} style={{ flexBasis: `${e.stable_pct}%`, background: killed ? SEG_KILLED : SEG_STABLE }}
          title={`Stable${stableName ? ` · ${stableName}` : ""} · ${e.stable_pct}%`}>
          <b className={cn("truncate text-[13px] font-semibold", killed && "text-bad")}>
            {killed ? `Kill switch · all traffic on ${stableName ?? "stable"}` : `Stable${stableName ? ` · ${stableName}` : ""}`}
          </b>
          <small className="mono truncate text-[11.5px] opacity-85">{e.stable_pct}%</small>
        </div>
      )}
      {!killed && e.candidate_pct > 0 && (
        <div className={cn(seg(e.candidate_pct), "border-l border-border-strong")} style={{ flexBasis: `${e.candidate_pct}%`, background: SEG_CANDIDATE }}
          title={`Candidate${candidateName ? ` · ${candidateName}` : ""} · ${segment ? "by segment" : `${e.candidate_pct}%`}`}>
          <b className="truncate text-[13px] font-semibold">Candidate{candidateName ? ` · ${candidateName}` : ""}</b>
          <small className="mono truncate text-[11.5px] opacity-85">{segment ? "segment" : `${e.candidate_pct}%`}</small>
        </div>
      )}
    </div>
  );
}

/** Gradual rollout stages: stages already passed are done, the stage the candidate is on now is current. */
export function StageStepper({ stages, pct }: { stages: number[]; pct: number }) {
  let current = -1;
  stages.forEach((s, i) => { if (pct >= s) current = i; });
  return (
    <ol className="flex items-start" aria-label="Rollout stages">
      {stages.map((s, i) => {
        const done = i < current, now = i === current;
        return (
          <li key={s} aria-current={now ? "step" : undefined}
            className={cn("relative flex flex-1 flex-col items-center gap-2 text-xs", now ? "font-semibold text-text" : "text-muted")}>
            {i > 0 && <span aria-hidden className={cn("absolute top-[13px] right-1/2 -left-1/2 h-0.5", i <= current ? "bg-accent" : "bg-border-strong")} />}
            <span className={cn("relative z-[1] grid h-7 w-7 place-items-center rounded-full border-2 text-[11px] font-semibold transition",
              done ? "border-accent bg-accent text-white" : now ? "border-accent bg-panel text-accent shadow-[0_0_0_5px_var(--accent-soft)]" : "border-border-strong bg-panel")}>
              {done ? <Check className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <span className="mono">{s}%</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Switch-style toggle (prototype ".switch"); "on" is the bad colour because it is used for safety overrides. */
export function Switch({ checked, onClick, disabled, label, title }: { checked: boolean; onClick: () => void; disabled?: boolean; label: string; title?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} title={title} disabled={disabled} onClick={onClick}
      className={cn("relative h-6 w-11 flex-none rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "border-transparent bg-bad" : "border-border-strong bg-panel-3")}>
      <span className={cn("absolute top-[2px] left-[2px] h-[18px] w-[18px] rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,.3)] transition-transform", checked && "translate-x-5")} />
    </button>
  );
}

export const MODE_LABEL: Record<string, { label: string; tone: "good" | "warn" | "bad" | "info" | "neutral" | "accent" }> = {
  not_deployed: { label: "Not deployed", tone: "neutral" },
  disabled: { label: "Disabled", tone: "bad" },
  kill_switch: { label: "Kill switch on", tone: "bad" },
  rollout: { label: "Rolling out", tone: "info" },
  segment: { label: "Segment rollout", tone: "info" },
  stable: { label: "Stable", tone: "good" },
};

export function ModeBadge({ mode }: { mode: string }) {
  const m = MODE_LABEL[mode] ?? { label: mode, tone: "neutral" as const };
  return <Badge tone={m.tone} dot>{m.label}</Badge>;
}

/** Confirmation dialog that collects a reason (required when minLength > 0). */
export function ReasonModal({ open, onClose, title, description, confirmLabel, danger, minLength = 0, loading, onConfirm, children }: {
  open: boolean; onClose: () => void; title: string; description?: React.ReactNode; confirmLabel: string; danger?: boolean;
  minLength?: number; loading?: boolean; onConfirm: (reason: string) => void; children?: React.ReactNode;
}) {
  const [reason, setReason] = useState("");
  const tooShort = reason.trim().length < minLength;
  return (
    <Modal open={open} onClose={onClose} title={title}>
      {description && <div className="mb-3 text-sm text-muted">{description}</div>}
      {children}
      <Field label={minLength > 0 ? "Reason (required)" : "Reason (optional)"} hint="Saved in the deployment history and the audit log.">
        <Textarea value={reason} onChange={(x) => setReason(x.target.value)} className="min-h-20 font-sans text-sm" />
      </Field>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant={danger ? "danger" : "primary"} disabled={tooShort} loading={loading}
          onClick={() => { onConfirm(reason.trim()); setReason(""); }}>{confirmLabel}</Button>
      </div>
    </Modal>
  );
}

export function List({ items, tone }: { items: string[] | undefined; tone?: "warn" | "bad" | "muted" }) {
  if (!items?.length) return null;
  return (
    <ul className={cn("list-disc space-y-0.5 pl-5 text-xs", tone === "warn" && "text-warn", tone === "bad" && "text-bad", tone === "muted" && "text-muted")}>
      {items.map((x, i) => <li key={i}>{x}</li>)}
    </ul>
  );
}
