"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Callout, Field, Input, Modal, Select } from "@/components/ui";
import { patch, post } from "@/lib/api";

export type MetricDef = { key: string; label: string; unit: "ratio" | "ms" | "usd" | "count"; default_comparator: "lt" | "gt"; description: string };

export type AlertRule = {
  id: string; project_id: string; name: string; metric: string; metric_label: string; unit: MetricDef["unit"] | null;
  comparator: "lt" | "gt"; threshold: number; window_minutes: number; min_requests: number; enabled: boolean;
  webhook_url: string | null; created_at: string; event_count: number;
  active_event: { id: string; status: string; value: number; created_at: string } | null;
  current?: { value: number | null; requests: number; insufficient_data: boolean; breached: boolean; formatted: string; error?: string };
};

export const UNIT_SUFFIX: Record<string, string> = { ratio: "%", ms: "ms", usd: "USD", count: "events" };

/** Converts the stored threshold to what the form shows (rates are edited as percentages). */
const toDisplay = (unit: string | undefined | null, v: number) => (unit === "ratio" ? +(v * 100).toFixed(4) : v);
const fromDisplay = (unit: string | undefined | null, v: number) => (unit === "ratio" ? v / 100 : v);

export function formatThreshold(unit: string | null | undefined, v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  if (unit === "ratio") return `${(v * 100).toFixed(1)}%`;
  if (unit === "ms") return `${Math.round(v)} ms`;
  if (unit === "usd") return `$${v.toFixed(6)}`;
  return String(v);
}

const WINDOWS = [5, 15, 30, 60, 180, 360, 720, 1440, 10080];
const windowLabel = (m: number) => (m < 60 ? `${m} min` : m < 1440 ? `${m / 60} h` : `${m / 1440} d`);

export function RuleForm({ open, onClose, projectId, metrics, rule, onSaved }: {
  open: boolean; onClose: () => void; projectId: string; metrics: MetricDef[]; rule?: AlertRule | null; onSaved: () => void;
}) {
  const first = metrics[0];
  const initialMetric = rule?.metric ?? first?.key ?? "success_rate";
  const initialUnit = metrics.find((m) => m.key === initialMetric)?.unit;
  const [name, setName] = useState(rule?.name ?? "");
  const [metric, setMetric] = useState(initialMetric);
  const [comparator, setComparator] = useState<"lt" | "gt">(rule?.comparator ?? first?.default_comparator ?? "lt");
  const [threshold, setThreshold] = useState(rule ? String(toDisplay(initialUnit, rule.threshold)) : "");
  const [windowMin, setWindowMin] = useState(String(rule?.window_minutes ?? 60));
  const [minReq, setMinReq] = useState(String(rule?.min_requests ?? 20));
  const [webhook, setWebhook] = useState(rule?.webhook_url ?? "");
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const def = metrics.find((m) => m.key === metric);

  const errors: string[] = [];
  const thr = Number(threshold);
  if (!name.trim()) errors.push("Name is required.");
  if (threshold.trim() === "" || !Number.isFinite(thr)) errors.push("Threshold must be a number.");
  else if (def?.unit === "ratio" && (thr < 0 || thr > 100)) errors.push("Rate thresholds must be between 0 and 100%.");
  else if (thr < 0) errors.push("Threshold cannot be negative.");
  const w = Number(windowMin), mr = Number(minReq);
  if (!Number.isInteger(w) || w < 1 || w > 10080) errors.push("Window must be 1–10080 minutes.");
  if (!Number.isInteger(mr) || mr < 1) errors.push("Minimum requests must be a whole number of at least 1.");
  if (webhook.trim() && !/^https:\/\/[^\s/]+/i.test(webhook.trim())) errors.push("Webhook URL must start with https://");

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(), metric, comparator, threshold: fromDisplay(def?.unit, thr), window_minutes: w, min_requests: mr,
        enabled, webhook_url: webhook.trim() || null,
      };
      return rule ? patch(`/alert-rules/${rule.id}`, body) : post(`/projects/${projectId}/alert-rules`, body);
    },
    onSuccess: () => { toast.success(rule ? "Alert rule updated" : "Alert rule created"); onSaved(); onClose(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const pickMetric = (k: string) => {
    const m = metrics.find((x) => x.key === k);
    if (m && m.unit !== def?.unit) setThreshold("");
    setMetric(k);
    if (!rule && m) setComparator(m.default_comparator);
  };

  return (
    <Modal open={open} onClose={onClose} title={rule ? "Edit alert rule" : "New alert rule"} wide>
      <div className="space-y-4">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="e.g. Gateway success rate dropped" /></Field>
        <Field label="Metric" hint={def?.description}>
          <Select value={metric} onChange={pickMetric} options={metrics.map((m) => ({ value: m.key, label: m.label }))} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-[160px_minmax(0,1fr)]">
          <Field label="Fire when value is">
            <Select value={comparator} onChange={(v) => setComparator(v as "lt" | "gt")}
              options={[{ value: "lt", label: "below (<)" }, { value: "gt", label: "above (>)" }]} />
          </Field>
          <Field label={`Threshold (${UNIT_SUFFIX[def?.unit ?? "count"]})`}
            hint={def?.unit === "ratio" ? "Enter a percentage, e.g. 95 for 95%." : def?.unit === "usd" ? "Average cost per request in US dollars." : undefined}>
            <Input type="number" step="any" min={0} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Window" hint="Metric is computed over requests in this trailing window.">
            <Select value={windowMin} onChange={setWindowMin}
              options={[...new Set([...WINDOWS, w].filter((x) => Number.isInteger(x) && x > 0))].sort((a, b) => a - b)
                .map((m) => ({ value: String(m), label: windowLabel(m) }))} />
          </Field>
          <Field label="Minimum requests" hint="Below this many requests in the window the rule reports “insufficient data” and never fires.">
            <Input type="number" min={1} step={1} value={minReq} onChange={(e) => setMinReq(e.target.value)} />
          </Field>
        </div>
        <Field label="Webhook URL (optional)" hint="An https endpoint that receives a JSON POST when the alert fires. Private and local addresses are blocked.">
          <Input value={webhook} onChange={(e) => setWebhook(e.target.value)} placeholder="https://hooks.example.com/…" maxLength={500} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-accent" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled
        </label>
        {errors.length > 0 && (
          <Callout tone="bad"><ul className="list-inside list-disc text-xs">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Callout>
        )}
        <div className="flex justify-end gap-2 border-t pt-4">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={errors.length > 0} loading={save.isPending}>{rule ? "Save changes" : "Create rule"}</Button>
        </div>
      </div>
    </Modal>
  );
}
