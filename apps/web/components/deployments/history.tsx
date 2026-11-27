"use client";

import { AlertTriangle, ArrowUpRight, CheckCircle2, CircleDot, FileText, GitBranch, Power, RefreshCw, RotateCcw, ShieldOff, ShieldAlert, UserCog, XCircle } from "lucide-react";
import { Badge, Empty, cn } from "@/components/ui";
import { ago } from "@/lib/format";
import type { DeploymentEvent } from "./types";

const META: Record<string, { label: string; icon: typeof CircleDot; tone: string }> = {
  request: { label: "Release requested", icon: FileText, tone: "text-muted" },
  approve: { label: "Release approved", icon: CheckCircle2, tone: "text-good" },
  reject: { label: "Release rejected", icon: XCircle, tone: "text-bad" },
  rollout: { label: "Routing changed", icon: GitBranch, tone: "text-info" },
  advance: { label: "Rollout advanced", icon: ArrowUpRight, tone: "text-info" },
  promote: { label: "Candidate promoted to stable", icon: CheckCircle2, tone: "text-good" },
  rollback: { label: "Rolled back", icon: RotateCcw, tone: "text-warn" },
  kill_switch_on: { label: "Kill switch on", icon: ShieldAlert, tone: "text-bad" },
  kill_switch_off: { label: "Kill switch off", icon: ShieldOff, tone: "text-good" },
  enable: { label: "Project enabled", icon: Power, tone: "text-good" },
  disable: { label: "Project disabled", icon: Power, tone: "text-bad" },
  override_set: { label: "Identity override set", icon: UserCog, tone: "text-info" },
  override_removed: { label: "Identity override removed", icon: UserCog, tone: "text-muted" },
  live_experiment_linked: { label: "Live experiment linked", icon: GitBranch, tone: "text-accent" },
  live_experiment_unlinked: { label: "Live experiment unlinked", icon: GitBranch, tone: "text-muted" },
  sync: { label: "Pushed to Flagsmith", icon: RefreshCw, tone: "text-muted" },
  sync_failed: { label: "Flagsmith update failed", icon: AlertTriangle, tone: "text-bad" },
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
    <ol className="relative space-y-4 border-l pl-5">
      {items.map((e) => {
        const m = META[e.action] ?? { label: e.action.replaceAll("_", " "), icon: CircleDot, tone: "text-muted" };
        const Icon = m.icon;
        return (
          <li key={e.id} className="relative">
            <span className={cn("absolute -left-[29px] top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-panel", m.tone)}>
              <Icon className="h-4 w-4" />
            </span>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">{m.label}</span>
              {e.details?.release_id && <Badge className="mono">{e.details.release_id}</Badge>}
              <span className="text-xs text-muted">{e.actor_name ?? (e.actor_id ? "unknown user" : "system")} · {ago(e.created_at)}</span>
            </div>
            {describe(e, names).map((line, i) => <div key={i} className="mt-0.5 break-words text-xs text-muted">{line}</div>)}
          </li>
        );
      })}
    </ol>
  );
}
