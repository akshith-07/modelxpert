"use client";

import { useState } from "react";
import { Badge, Button, Field, Modal, Textarea, cn } from "@/components/ui";
import type { ConfigSummary, Effective } from "./types";

export function ConfigBlock({ c, label, tone }: { c: ConfigSummary | null; label: string; tone?: "good" | "info" }) {
  return (
    <div className={cn("rounded-lg border p-3", tone === "good" && "border-good/40", tone === "info" && "border-info/40")}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted">{label}</span>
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

/** Stacked bar of the traffic split that was last pushed to Flagsmith. */
export function RoutingBar({ e }: { e: Effective }) {
  if (e.stable_pct === null || e.candidate_pct === null) {
    return <div className="h-3 w-full rounded-full border border-dashed" />;
  }
  if (e.mode === "disabled") {
    return <div className="h-3 w-full rounded-full bg-bad-soft" title="Disabled" />;
  }
  return (
    <div className="flex h-3 w-full overflow-hidden rounded-full bg-panel-2" role="img"
      aria-label={`stable ${e.stable_pct}%, candidate ${e.candidate_pct}%`}>
      <div className={cn("h-full", e.mode === "kill_switch" ? "bg-bad" : "bg-good")} style={{ width: `${e.stable_pct}%` }} />
      <div className="h-full bg-info" style={{ width: `${e.candidate_pct}%` }} />
    </div>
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
  return <Badge tone={m.tone}>{m.label}</Badge>;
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
