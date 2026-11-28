"use client";

import { Badge, Empty, cn } from "@/components/ui";
import { ago } from "@/lib/format";
import type { DeploymentEvent } from "./types";

type Dot = "good" | "bad" | "warn" | "info" | "accent" | "muted";

const META: Record<string, { label: string; tone: Dot }> = {
  request: { label: "Release requested", tone: "muted" },
  approve: { label: "Release approved", tone: "good" },
  reject: { label: "Release rejected", tone: "bad" },
  rollout: { label: "Routing changed", tone: "info" },
  advance: { label: "Rollout advanced", tone: "info" },
  promote: { label: "Candidate promoted to stable", tone: "good" },
  rollback: { label: "Rolled back", tone: "warn" },
  kill_switch_on: { label: "Kill switch on", tone: "bad" },
  kill_switch_off: { label: "Kill switch off", tone: "good" },
  enable: { label: "Project enabled", tone: "good" },
  disable: { label: "Project disabled", tone: "bad" },
  override_set: { label: "Identity override set", tone: "info" },
  override_removed: { label: "Identity override removed", tone: "muted" },
  live_experiment_linked: { label: "Live experiment linked", tone: "accent" },
  live_experiment_unlinked: { label: "Live experiment unlinked", tone: "muted" },
  sync: { label: "Pushed to Flagsmith", tone: "muted" },
  sync_failed: { label: "Flagsmith update failed", tone: "bad" },
};

const DOT: Record<Dot, string> = {
  good: "border-good", bad: "border-bad", warn: "border-warn", info: "border-info", accent: "border-accent", muted: "border-muted",
};

function describe(e: DeploymentEvent, names: Record<string, string>): string[] {
  const d = e.details ?? {};
  const n = (id?: string | null) => (id ? names[id] ?? id : "none");
  const out: string[] = [];
  switch (e.action) {
    case "request":
    case "approve":
      if (d.config_id) out.push(`${n(d.config_id)} · ${d.strategy ?? ""}`);
      if (d.override) out.push(`Override: ${d.override_note}`);
      break;
    case "reject":
      out.push(n(d.config_id));
      break;
    case "rollout":
      if (d.after) out.push(`stable ${n(d.after.stable)} · candidate ${n(d.after.candidate)} at ${d.after.candidate_pct ?? 0}%`);
      if (d.candidate_pct_after !== undefined) out.push(`candidate ${n(d.candidate)}: ${d.candidate_pct_before}% → ${d.candidate_pct_after}%`);
      break;
    case "advance":
      out.push(`candidate ${n(d.candidate)}: ${d.candidate_pct_before}% → ${d.candidate_pct_after}%`);
      break;
    case "promote":
      out.push(`${n(d.previous_stable)} → ${n(d.stable)}`);
      break;
    case "rollback":
      out.push(d.kind === "candidate_removed" ? `candidate ${n(d.candidate)} removed (was ${d.candidate_pct_before}%)` : `stable ${n(d.from)} → ${n(d.to)}`);
      break;
    case "override_set":
    case "override_removed":
      out.push(`${d.identity} → ${n(d.config_id)}`);
      break;
    case "live_experiment_linked":
    case "live_experiment_unlinked":
      out.push(d.experiment_id ?? `was ${d.previous ?? "none"}`);
      break;
    case "sync_failed":
      out.push(String(d.error ?? ""));
      break;
  }
  if (d.reason) out.push(`Reason: ${d.reason}`);
  if (d.note && e.action !== "request") out.push(`Note: ${d.note}`);
  return out.filter(Boolean);
}

export function History({ items, names }: { items: DeploymentEvent[]; names: Record<string, string> }) {
  if (!items.length) return <Empty title="No deployment history yet">Release requests, approvals, rollouts and rollbacks appear here.</Empty>;
  return (
    <ol className="relative pl-[22px] before:absolute before:top-1.5 before:bottom-1.5 before:left-[7px] before:w-0.5 before:rounded-full before:bg-border">
      {items.map((e) => {
        const m = META[e.action] ?? { label: e.action.replaceAll("_", " "), tone: "muted" as Dot };
        return (
          <li key={e.id} className="relative pb-[18px] last:pb-0">
            <span aria-hidden className={cn("absolute top-[5px] -left-[19px] h-2.5 w-2.5 rounded-full border-2 bg-panel", DOT[m.tone])} />
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <b className="text-[13.5px] font-semibold">{m.label}</b>
              {e.details?.release_id && <Badge className="mono">{e.details.release_id}</Badge>}
            </div>
            <div className="mt-0.5 text-xs text-muted">{e.actor_name ?? (e.actor_id ? "unknown user" : "system")} · {ago(e.created_at)}</div>
            {describe(e, names).map((line, i) => <div key={i} className="mt-0.5 break-words text-[12.5px] text-muted">{line}</div>)}
          </li>
        );
      })}
    </ol>
  );
}
