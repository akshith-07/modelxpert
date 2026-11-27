"use client";

import { AlertTriangle } from "lucide-react";
import { Field, Select, Textarea } from "@/components/ui";
import { Check, JsonInput, ListInput, NumInput, TextInput } from "./fields";

export type Evaluator = { id: string; type: string; config: Record<string, any>; required?: boolean; weight?: number };
export type EvaluatorType = { type: string; label: string; needs_reference: boolean };

export const EVALUATOR_HELP: Record<string, string> = {
  json_schema: "Output must be JSON that validates against a schema (or the configuration's output schema).",
  exact: "Output (or one field of it) must equal the expected value exactly.",
  normalized: "Like exact match, after lower-casing, Unicode normalization and whitespace/punctuation cleanup.",
  field_accuracy: "Compares fields of a JSON output with the expected object. Score = share of correct fields.",
  numeric_tolerance: "Numeric fields must match the expected values within an absolute or relative tolerance.",
  classification: "Predicted label must equal the expected label, optionally restricted to an allowed set.",
  regex: "Output must (or must not) match a regular expression.",
  keyword_coverage: "Share of keywords that appear in the output must reach a threshold.",
  llm_judge: "A separate judge model scores the output against a rubric from 0 to 1.",
  human_review: "Queues outputs for a person to review. Unknown until reviewed.",
  webhook: "POSTs output, expected output and input to your HTTPS endpoint, which returns {score, passed}.",
  latency: "Operational gate: latency must stay under a limit. Never part of the quality score.",
  cost: "Operational gate: cost must stay under a limit. Unknown when the model has no pricing.",
};

export const EVALUATOR_DEFAULTS: Record<string, Record<string, any>> = {
  json_schema: {}, exact: {}, normalized: {},
  field_accuracy: { threshold: 1, abs_tol: 0.01 },
  numeric_tolerance: { abs_tol: 0.01, rel_tol: 0 },
  classification: {},
  regex: { pattern: "", must_match: true },
  keyword_coverage: { threshold: 0.8 },
  llm_judge: { rubric: "", threshold: 0.7 },
  human_review: {},
  webhook: { url: "https://", timeout_s: 10 },
  latency: { max_ms: 5000 },
  cost: { max_usd: 0.01 },
};

type Props = {
  ev: Evaluator;
  onChange: (config: Record<string, any>) => void;
  disabled?: boolean;
  judgeModelId: string | null;
  onJudgeChange: (id: string | null) => void;
  models: any[];
  configs: any[];
};

export function EvaluatorConfigForm({ ev, onChange, disabled, judgeModelId, onJudgeChange, models, configs }: Props) {
  const c = ev.config ?? {};
  const set = (k: string, v: unknown) => {
    const next = { ...c };
    if (v === undefined) delete next[k]; else next[k] = v;
    onChange(next);
  };
  const paths = (
    <div className="grid gap-3 sm:grid-cols-2">
      <TextInput mono disabled={disabled} label="Output field (optional)" hint="Dotted path, e.g. result.label" value={c.output_field} onChange={(v) => set("output_field", v)} />
      <TextInput mono disabled={disabled} label="Expected field (optional)" hint="Path inside the expected output" value={c.expected_field} onChange={(v) => set("expected_field", v)} />
    </div>
  );

  switch (ev.type) {
    case "json_schema":
      return <JsonInput disabled={disabled} label="JSON schema (draft 2020-12)" value={c.schema} onChange={(v) => set("schema", v)}
        hint="Leave empty to use each configuration's own output schema." placeholder='{"type": "object", "required": ["label"]}' />;
    case "exact":
    case "normalized":
      return paths;
    case "field_accuracy":
      return (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <ListInput disabled={disabled} label="Fields" hint="Empty = every key of the expected output" value={c.fields} onChange={(v) => set("fields", v)} placeholder="invoice_number, total, vendor.name" />
            <ListInput disabled={disabled} label="Critical fields" hint="Must be correct for a pass, whatever the score" value={c.critical_fields} onChange={(v) => set("critical_fields", v)} placeholder="total" />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <NumInput disabled={disabled} label="Pass threshold (0–1)" min={0} max={1} step="0.05" value={c.threshold} onChange={(v) => set("threshold", v)} placeholder="1" />
            <NumInput disabled={disabled} label="Absolute tolerance" min={0} value={c.abs_tol} onChange={(v) => set("abs_tol", v)} placeholder="0.01" hint="For numeric values" />
            <NumInput disabled={disabled} label="Relative tolerance" min={0} value={c.rel_tol} onChange={(v) => set("rel_tol", v)} placeholder="0" />
          </div>
          <Check disabled={disabled} label="Report unexpected fields" checked={c.report_unexpected !== false} onChange={(v) => set("report_unexpected", v ? undefined : false)} />
        </div>
      );
    case "numeric_tolerance":
      return (
        <div className="space-y-3">
          <ListInput disabled={disabled} label="Numeric fields" hint="Required: dotted paths compared in output and expected" value={c.fields} onChange={(v) => set("fields", v)} placeholder="total, tax" />
          <div className="grid gap-3 sm:grid-cols-2">
            <NumInput disabled={disabled} label="Absolute tolerance" min={0} value={c.abs_tol} onChange={(v) => set("abs_tol", v)} placeholder="0.01" />
            <NumInput disabled={disabled} label="Relative tolerance" min={0} value={c.rel_tol} onChange={(v) => set("rel_tol", v)} placeholder="0" hint="0.01 = 1%" />
          </div>
        </div>
      );
    case "classification":
      return (
        <div className="space-y-3">
          <ListInput disabled={disabled} multiline label="Allowed labels" hint="One per line or comma-separated. A label outside the set fails." value={c.labels} onChange={(v) => set("labels", v)} placeholder={"billing\nshipping\nrefund_request"} />
          {paths}
        </div>
      );
    case "regex":
      return (
        <div className="space-y-3">
          <TextInput mono disabled={disabled} label="Pattern (Python syntax)" value={c.pattern} onChange={(v) => set("pattern", v ?? "")} placeholder="^[A-Z]{3}-\d+$" />
          <TextInput mono disabled={disabled} label="Output field (optional)" value={c.output_field} onChange={(v) => set("output_field", v)} />
          <div className="flex flex-wrap gap-6">
            <Check disabled={disabled} label="Must match" hint="Uncheck to fail outputs that match (e.g. forbidden content)" checked={c.must_match !== false} onChange={(v) => set("must_match", v)} />
            <Check disabled={disabled} label="Ignore case" checked={!!c.ignore_case} onChange={(v) => set("ignore_case", v || undefined)} />
          </div>
        </div>
      );
    case "keyword_coverage":
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <ListInput disabled={disabled} label="Keywords" hint="Empty = read from expected_output.keywords on each sample" value={c.keywords} onChange={(v) => set("keywords", v)} placeholder="refund, 5 business days" />
          </div>
          <NumInput disabled={disabled} label="Coverage threshold (0–1)" min={0} max={1} step="0.05" value={c.threshold} onChange={(v) => set("threshold", v)} placeholder="0.8" />
        </div>
      );
    case "llm_judge":
      return <JudgeForm c={c} set={set} disabled={disabled} judgeModelId={judgeModelId} onJudgeChange={onJudgeChange} models={models} configs={configs} />;
    case "webhook":
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <TextInput mono disabled={disabled} label="HTTPS URL" value={c.url} onChange={(v) => set("url", v)} placeholder="https://example.com/evaluate"
              hint={c.url && !String(c.url).startsWith("https://") ? <span className="text-bad">Must start with https://</span> : "Receives {output, expected, input}; returns {score, passed}"} />
          </div>
          <NumInput disabled={disabled} label="Timeout (s)" min={1} max={60} value={c.timeout_s} onChange={(v) => set("timeout_s", v)} placeholder="10" />
        </div>
      );
    case "latency":
      return <NumInput disabled={disabled} label="Maximum latency (ms)" min={1} step="1" value={c.max_ms} onChange={(v) => set("max_ms", v)} placeholder="5000" />;
    case "cost":
      return <NumInput disabled={disabled} label="Maximum cost per request (USD)" min={0} value={c.max_usd} onChange={(v) => set("max_usd", v)} placeholder="0.01"
        hint="Unknown for models without pricing: never treated as $0." />;
    case "human_review":
      return <p className="text-xs text-muted">No configuration. Outputs stay “unknown” for this evaluator until a reviewer scores them on the Reviews page.</p>;
    default:
      return <p className="text-xs text-bad">Unknown evaluator type {ev.type}.</p>;
  }
}

function JudgeForm({ c, set, disabled, judgeModelId, onJudgeChange, models, configs }: {
  c: Record<string, any>; set: (k: string, v: unknown) => void; disabled?: boolean; judgeModelId: string | null;
  onJudgeChange: (id: string | null) => void; models: any[]; configs: any[];
}) {
  const clashing = judgeModelId ? configs.filter((x) => x.model_id === judgeModelId) : [];
  return (
    <div className="space-y-3">
      <Field label="Rubric" hint="What a good response looks like. Specific, checkable criteria give more stable scores.">
        <Textarea disabled={disabled} value={c.rubric ?? ""} onChange={(e) => set("rubric", e.target.value)}
          placeholder="Is the routing label correct for the ticket? Is the response free of invented details?" />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Judge model (shared by the suite)">
          <Select disabled={disabled} value={judgeModelId} onChange={(v) => onJudgeChange(v || null)} placeholder="Choose a judge model"
            options={models.filter((m) => m.enabled || m.id === judgeModelId).map((m) => ({ value: m.id, label: `${m.display_name} (${m.provider_name})` }))} />
        </Field>
        <NumInput disabled={disabled} label="Pass threshold (0–1)" min={0} max={1} step="0.05" value={c.threshold} onChange={(v) => set("threshold", v)} placeholder="0.7" />
      </div>
      <div className="flex gap-2 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-xs text-warn">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <div>
          The judge must not be one of the models being compared: a model grading its own outputs biases the result.
          {clashing.length > 0 && <> This model is used by {clashing.length} configuration(s) in this project ({clashing.slice(0, 3).map((x) => x.name).join(", ")}{clashing.length > 3 ? ", …" : ""}). Do not use this suite in experiments that include them.</>}
          {" "}Every judged output costs one extra model call.
        </div>
      </div>
    </div>
  );
}
