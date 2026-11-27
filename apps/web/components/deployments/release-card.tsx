"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, ChevronRight, ShieldAlert, XCircle } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Field, Modal, StatusBadge, Textarea } from "@/components/ui";
import { ApiError, post } from "@/lib/api";
import { ago, ms, pct, signedPct, usd } from "@/lib/format";
import { List } from "./parts";
import { STRATEGY_LABEL, type Release, type VariantMetrics } from "./types";

const REC_TONE: Record<string, "good" | "warn" | "bad" | "info" | "neutral"> = {
  promote_candidate: "good", retain_control: "info", continue: "neutral", investigate_integrity: "bad", investigate_guardrail: "warn",
};

export function planLabel(r: Release) {
  const p = r.plan ?? { strategy: r.strategy };
  if (p.strategy === "canary") return `Canary ${p.target_pct}%`;
  if (p.strategy === "gradual") return `Gradual ${(p.stages ?? []).join(" → ")}%`;
  if (p.strategy === "segment") {
    const c = p.segment?.conditions ?? [];
    return `Segment: ${c.map((x) => `${x.property} ${x.operator.toLowerCase().replaceAll("_", " ")} ${x.value ?? ""}`.trim()).join(" and ")}`;
  }
  return STRATEGY_LABEL[p.strategy] ?? p.strategy;
}

function MetricRow({ label, cand, ctrl, fmt }: { label: string; cand: number | null | undefined; ctrl: number | null | undefined; fmt: (v: number | null | undefined) => string }) {
  return (
    <tr className="border-t">
      <td className="py-1 pr-3 text-muted">{label}</td>
      <td className="py-1 pr-3 mono">{fmt(cand)}</td>
      <td className="py-1 mono">{fmt(ctrl)}</td>
    </tr>
  );
}

function Metrics({ cand, ctrl, candKey, ctrlKey }: { cand: VariantMetrics; ctrl: VariantMetrics; candKey?: string; ctrlKey?: string }) {
  if (!cand && !ctrl) return <p className="text-xs text-muted">No trace metrics in the snapshot.</p>;
  return (
    <table className="w-full text-xs">
      <thead><tr className="text-left text-muted"><th className="pb-1 font-medium">ModelXpert traces</th>
        <th className="pb-1 font-medium mono">{candKey ?? "candidate"}</th><th className="pb-1 font-medium mono">{ctrlKey ?? "control"}</th></tr></thead>
      <tbody>
        <MetricRow label="Inputs" cand={cand?.n} ctrl={ctrl?.n} fmt={(v) => (v == null ? "—" : String(v))} />
        <MetricRow label="Success rate" cand={cand?.success_rate} ctrl={ctrl?.success_rate} fmt={(v) => pct(v)} />
        <MetricRow label="Error rate" cand={cand?.error_rate} ctrl={ctrl?.error_rate} fmt={(v) => pct(v)} />
        <MetricRow label="P95 latency" cand={cand?.latency_p95_ms} ctrl={ctrl?.latency_p95_ms} fmt={ms} />
        <MetricRow label="Mean cost" cand={cand?.cost_mean_usd} ctrl={ctrl?.cost_mean_usd} fmt={(v) => usd(v, 6)} />
        <MetricRow label="Cost unknown for" cand={cand?.cost_unknown_count} ctrl={ctrl?.cost_unknown_count} fmt={(v) => (v == null ? "—" : `${v} requests`)} />
      </tbody>
    </table>
  );
}

export function EvidencePanel({ r }: { r: Release }) {
  const ev = r.evidence ?? ({} as Release["evidence"]);
  if (!ev.experiment) {
    return (
      <div className="rounded-lg border border-warn/40 bg-warn-soft p-3 text-xs text-warn">
        No experiment evidence is attached. Approval requires an explicit justification.
        {ev.request_note && <div className="mt-1 text-text">Requester note: {ev.request_note}</div>}
      </div>
    );
  }
  const d = ev.decision;
  const tone = d ? REC_TONE[d.recommendation] ?? "neutral" : "neutral";
  const inf = ev.flagsmith?.primary_inference;
  const exposed = ev.sample_size?.exposed_identities ?? {};
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted">Experiment</span>
        <Link className="font-medium text-accent hover:underline" href={`/experiments/${ev.experiment.id}`}>{ev.experiment.name}</Link>
        <StatusBadge status={ev.experiment.status} />
        {ev.variant && <Badge tone="info">variant {ev.variant.key}</Badge>}
        <span className="text-muted">snapshot {ago(ev.captured_at)}{ev.results_at ? ` · Flagsmith results ${ago(ev.results_at)}` : " · Flagsmith results never refreshed"}</span>
      </div>
      {d && (
        <div className="rounded-lg border p-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Badge tone={tone}>{d.recommendation.replaceAll("_", " ")}</Badge>{d.label}
          </div>
          <div className="mt-1"><List items={d.reasons} tone="muted" /></div>
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border p-3">
          <div className="mb-1 text-xs font-medium">Primary metric (Flagsmith)</div>
          {inf ? (
            <div className="grid grid-cols-2 gap-1 text-xs">
              <span className="text-muted">Chance to beat control</span><span className="mono">{pct(inf.chance_to_win)}</span>
              <span className="text-muted">Lift</span><span className="mono">{signedPct(inf.lift)}</span>
              <span className="text-muted">95% interval</span><span className="mono">{signedPct(inf.ci_low)} to {signedPct(inf.ci_high)}</span>
            </div>
          ) : <p className="text-xs text-muted">No Flagsmith inference for this variant in the snapshot.</p>}
          <div className="mt-2 text-xs text-muted">
            Sample: {ev.sample_size?.assigned ?? 0} assigned inputs
            {Object.keys(exposed).length > 0 && <> · exposed {Object.entries(exposed).map(([k, v]) => `${k} ${v}`).join(", ")}</>}
          </div>
          {ev.flagsmith?.srm_p_value != null && <div className="text-xs text-muted">Sample-ratio p = {ev.flagsmith.srm_p_value.toFixed(4)}</div>}
        </div>
        <div className="rounded-lg border p-3">
          <Metrics cand={ev.metrics?.candidate ?? null} ctrl={ev.metrics?.control ?? null} candKey={ev.variant?.key} ctrlKey={ev.control?.key} />
        </div>
      </div>
      {(ev.integrity_issues?.length ?? 0) > 0 && (
        <div className="rounded-lg border border-bad/30 bg-bad-soft p-3">
          <div className="mb-1 flex items-center gap-1 text-xs font-medium text-bad"><ShieldAlert className="h-3.5 w-3.5" /> Integrity issues (block approval without an override)</div>
          <List items={ev.integrity_issues} tone="bad" />
        </div>
      )}
      {(ev.guardrail_violations?.length ?? 0) > 0 && (
        <div className="rounded-lg border border-warn/30 bg-warn-soft p-3">
          <div className="mb-1 text-xs font-medium text-warn">Guardrails</div>
          <List items={ev.guardrail_violations} tone="warn" />
        </div>
      )}
      <List items={ev.warnings} tone="warn" />
      {ev.request_note && <p className="text-xs text-muted">Requester note: {ev.request_note}</p>}
    </div>
  );
}

export function ReleaseCard({ r, projectId, isAdmin, defaultOpen }: { r: Release; projectId: string; isAdmin: boolean; defaultOpen?: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(!!defaultOpen);
  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [note, setNote] = useState("");
  const [override, setOverride] = useState(false);
  const [overrideNote, setOverrideNote] = useState("");
  const [blocked, setBlocked] = useState<string[] | null>(null);
  const needsOverride = !r.experiment_id || (r.evidence?.integrity_issues?.length ?? 0) > 0 || (blocked?.length ?? 0) > 0;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["deployment", projectId] });
    qc.invalidateQueries({ queryKey: ["releases", projectId] });
    qc.invalidateQueries({ queryKey: ["deployment-events", projectId] });
  };
  const approve = useMutation({
    mutationFn: () => post(`/releases/${r.id}/approve`, { note, override_integrity: override, override_note: overrideNote }),
    onSuccess: () => { toast.success("Release approved and applied in Flagsmith"); setApproveOpen(false); refresh(); },
    onError: (e: unknown) => {
      const d = e instanceof ApiError ? (e.detail as { integrity_issues?: string[] } | null) : null;
      if (d && Array.isArray(d.integrity_issues)) setBlocked(d.integrity_issues);
      toast.error((e as Error).message);
    },
  });
  const reject = useMutation({
    mutationFn: () => post(`/releases/${r.id}/reject`, { note }),
    onSuccess: () => { toast.success("Release rejected"); setRejectOpen(false); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="rounded-lg border">
      <button onClick={() => setOpen(!open)} className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left hover:bg-panel-2">
        {open ? <ChevronDown className="h-4 w-4 text-muted" /> : <ChevronRight className="h-4 w-4 text-muted" />}
        <span className="text-sm font-medium">{r.config?.name ?? r.config_id}</span>
        <Badge tone="accent">{planLabel(r)}</Badge>
        <StatusBadge status={r.status} />
        {!r.experiment_id && <Badge tone="warn">no evidence</Badge>}
        {(r.evidence?.integrity_issues?.length ?? 0) > 0 && <Badge tone="bad">{r.evidence.integrity_issues.length} integrity issue(s)</Badge>}
        <span className="ml-auto text-xs text-muted">requested by {r.requested_by_name ?? "unknown"} · {ago(r.created_at)}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t p-3">
          <EvidencePanel r={r} />
          {r.status !== "pending" && (
            <div className="rounded-lg bg-panel-2 p-3 text-xs">
              <div className="flex items-center gap-1 font-medium">
                {r.status === "approved" ? <CheckCircle2 className="h-3.5 w-3.5 text-good" /> : <XCircle className="h-3.5 w-3.5 text-bad" />}
                {r.status === "approved" ? "Approved" : "Rejected"} by {r.decided_by_name ?? "unknown"} {ago(r.decided_at)}
              </div>
              {r.decision_note && <div className="mt-1">Note: {r.decision_note}</div>}
              {r.evidence?.approval?.override && <div className="mt-1 text-warn">Override: {r.evidence.approval.override_note}</div>}
              {r.evidence?.approval?.self_approved && <div className="mt-1 text-muted">Approved by the requester.</div>}
            </div>
          )}
          {r.status === "pending" && (
            isAdmin ? (
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="secondary" onClick={() => { setNote(""); setRejectOpen(true); }}>Reject</Button>
                <Button onClick={() => { setNote(""); setBlocked(null); setOverride(false); setOverrideNote(""); setApproveOpen(true); }}>Review and approve</Button>
              </div>
            ) : <p className="text-right text-xs text-muted">An admin must approve or reject this release.</p>
          )}
        </div>
      )}

      <Modal open={approveOpen} onClose={() => setApproveOpen(false)} title="Approve and apply release" wide>
        <p className="mb-3 text-sm text-muted">
          Approving updates the Flagsmith routing flags for this project right away ({planLabel(r)}). The change is written
          to the deployment history and audit log. Nothing is promoted to stable automatically after this step.
        </p>
        {(blocked ?? r.evidence?.integrity_issues ?? []).length > 0 && (
          <div className="mb-3 rounded-lg border border-bad/30 bg-bad-soft p-3"><List items={blocked ?? r.evidence.integrity_issues} tone="bad" /></div>
        )}
        {!r.experiment_id && <div className="mb-3 rounded-lg border border-warn/30 bg-warn-soft p-3 text-xs text-warn">No experiment evidence is attached to this release.</div>}
        <Field label="Approval note (optional)"><Textarea value={note} onChange={(x) => setNote(x.target.value)} className="min-h-16 font-sans text-sm" /></Field>
        {needsOverride && (
          <div className="mt-3 rounded-lg border p-3">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={override} onChange={(x) => setOverride(x.target.checked)} />
              <span>I have reviewed the issues above and approve this release anyway.</span>
            </label>
            {override && (
              <Field label="Override justification (at least 10 characters)" className="mt-2">
                <Textarea value={overrideNote} onChange={(x) => setOverrideNote(x.target.value)} className="min-h-16 font-sans text-sm" />
              </Field>
            )}
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setApproveOpen(false)}>Cancel</Button>
          <Button loading={approve.isPending} disabled={needsOverride && (!override || overrideNote.trim().length < 10)}
            onClick={() => approve.mutate()}>Approve and apply</Button>
        </div>
      </Modal>

      <Modal open={rejectOpen} onClose={() => setRejectOpen(false)} title="Reject release">
        <Field label="Reason (required)"><Textarea value={note} onChange={(x) => setNote(x.target.value)} className="min-h-20 font-sans text-sm" /></Field>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRejectOpen(false)}>Cancel</Button>
          <Button variant="danger" loading={reject.isPending} disabled={note.trim().length < 3} onClick={() => reject.mutate()}>Reject</Button>
        </div>
      </Modal>
    </div>
  );
}
