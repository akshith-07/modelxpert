"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Wand2 } from "lucide-react";
import { FormEvent, useMemo, useState } from "react";
import type { Project } from "@/components/project-context";
import { Button, cn, ErrorBox, Field, Input, Select, Textarea, Tile } from "@/components/ui";
import { api, patch, post } from "@/lib/api";

export const TASK_TYPES = [
  { value: "classification", label: "Classification" },
  { value: "extraction", label: "Extraction" },
  { value: "generation", label: "Generation" },
  { value: "summarization", label: "Summarization" },
  { value: "qa", label: "Question answering" },
  { value: "other", label: "Other" },
];

export const taskTypeLabel = (t: string) => TASK_TYPES.find((x) => x.value === t)?.label ?? t;

type SchemaState = { text: string; error: string | null; warning: string | null; checked: boolean };

const toText = (v: unknown) => (v === null || v === undefined ? "" : JSON.stringify(v, null, 2));

/** Parse a schema editor's text locally. Empty means "no schema". */
function parseSchema(text: string): { value: Record<string, unknown> | null; error: string | null } {
  if (!text.trim()) return { value: null, error: null };
  try {
    const v = JSON.parse(text);
    if (v === null || typeof v !== "object" || Array.isArray(v)) return { value: null, error: "A JSON Schema must be a JSON object." };
    return { value: v, error: null };
  } catch (e) {
    return { value: null, error: `Invalid JSON: ${(e as Error).message}` };
  }
}

async function remoteCheck(schema: Record<string, unknown>): Promise<{ error: string | null; warning: string | null }> {
  const r = await post<{ valid: boolean; error?: string; path?: string; warnings?: string[] }>("/projects/schema-check", { schema });
  if (!r.valid) return { error: `Not a valid JSON Schema at ${r.path}: ${r.error}`, warning: null };
  return { error: null, warning: r.warnings?.[0] ?? null };
}

function SchemaEditor({ label, hint, state, onChange, disabled }: {
  label: string; hint: string; state: SchemaState; onChange: (s: SchemaState) => void; disabled?: boolean;
}) {
  const [checking, setChecking] = useState(false);
  const local = parseSchema(state.text);
  const error = local.error ?? state.error;
  const check = async () => {
    if (local.error || !local.value) { onChange({ ...state, error: local.error, warning: null, checked: !local.error }); return; }
    setChecking(true);
    try {
      const r = await remoteCheck(local.value);
      onChange({ ...state, ...r, checked: true });
    } catch (e) {
      onChange({ ...state, error: (e as Error).message, warning: null, checked: false });
    } finally { setChecking(false); }
  };
  return (
    <Field label={label} hint={hint}>
      <div className="relative">
        <Textarea value={state.text} disabled={disabled} spellCheck={false} placeholder='{"type": "object", "properties": {}}'
          aria-invalid={!!error}
          className={cn("min-h-36", error && "border-bad focus:ring-bad/40")}
          onChange={(e) => onChange({ text: e.target.value, error: null, warning: null, checked: false })}
          onBlur={() => { if (state.text.trim() && !state.checked) void check(); }} />
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="min-h-4 text-xs">
          {error ? <span className="flex items-center gap-1 text-bad"><AlertCircle className="h-3.5 w-3.5" />{error}</span>
            : state.warning ? <span className="flex items-center gap-1 text-warn"><AlertCircle className="h-3.5 w-3.5" />{state.warning}</span>
            : state.checked && state.text.trim() ? <span className="flex items-center gap-1 text-good"><CheckCircle2 className="h-3.5 w-3.5" />Valid JSON Schema</span>
            : !state.text.trim() ? <span className="text-muted">No schema: outputs are not validated against one.</span> : null}
        </div>
        {!disabled && (
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" disabled={!!local.error || !local.value}
              onClick={() => local.value && onChange({ ...state, text: JSON.stringify(local.value, null, 2) })}>
              <Wand2 className="h-3.5 w-3.5" /> Format
            </Button>
            <Button size="sm" variant="secondary" loading={checking} disabled={!state.text.trim()} onClick={check}>Validate</Button>
          </div>
        )}
      </div>
    </Field>
  );
}

type FormState = {
  name: string; description: string; task_type: string; budget: string; retention: string; store_payloads: boolean;
  default_suite_id: string; input: SchemaState; output: SchemaState;
};

const initial = (p?: Project): FormState => ({
  name: p?.name ?? "", description: p?.description ?? "", task_type: p?.task_type ?? "classification",
  budget: p?.budget_usd != null ? String(p.budget_usd) : "",
  retention: p?.data_retention_days != null ? String(p.data_retention_days) : "",
  store_payloads: p?.store_payloads ?? true, default_suite_id: p?.default_suite_id ?? "",
  input: { text: toText(p?.input_schema), error: null, warning: null, checked: false },
  output: { text: toText(p?.output_schema), error: null, warning: null, checked: false },
});

/**
 * Create or edit a project. Uses POST /projects and PATCH /projects/{id}; the PATCH always sends every field,
 * so clearing an optional field (budget, retention, schema) really clears it.
 */
export function ProjectForm({ project, onSaved, onCancel, readOnly, submitLabel }: {
  project?: Project; onSaved: (p: Project) => void; onCancel?: () => void; readOnly?: boolean; submitLabel?: string;
}) {
  const [f, setF] = useState<FormState>(() => initial(project));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<unknown>(null);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => { setF((s) => ({ ...s, [k]: v })); setErrors((e) => ({ ...e, [k]: "" })); };

  const suites = useQuery({
    queryKey: ["suites", project?.id], enabled: !!project,
    queryFn: () => api<{ id: string; name: string }[]>(`/projects/${project!.id}/suites`),
  });
  const suiteOptions = useMemo(() => (suites.data ?? []).map((s) => ({ value: s.id, label: s.name })), [suites.data]);
  const dirty = useMemo(() => JSON.stringify({ ...f, input: f.input.text, output: f.output.text }) !==
    JSON.stringify({ ...initial(project), input: initial(project).input.text, output: initial(project).output.text }), [f, project]);

  const validate = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (!f.name.trim()) e.name = "Name is required.";
    else if (f.name.trim().length > 200) e.name = "Name must be 200 characters or fewer.";
    if (!TASK_TYPES.some((t) => t.value === f.task_type)) e.task_type = "Choose a task type.";
    if (f.budget.trim()) {
      const b = Number(f.budget);
      if (!Number.isFinite(b) || b < 0) e.budget = "Budget must be zero or more US dollars.";
    }
    if (f.retention.trim()) {
      const r = Number(f.retention);
      if (!Number.isInteger(r) || r < 1 || r > 3650) e.retention = "Retention must be a whole number of days between 1 and 3650.";
    }
    return e;
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (readOnly) return;
    setServerError(null);
    const e = validate();
    const inp = parseSchema(f.input.text);
    const out = parseSchema(f.output.text);
    if (inp.error) e.input = inp.error;
    if (out.error) e.output = out.error;
    setF((s) => ({ ...s, input: { ...s.input, error: inp.error }, output: { ...s.output, error: out.error } }));
    if (Object.values(e).some(Boolean)) { setErrors(e); return; }
    setSaving(true);
    try {
      // validate schemas on the server (JSON Schema meta-schema) before saving
      for (const [key, parsed] of [["input", inp], ["output", out]] as const) {
        if (!parsed.value) continue;
        const r = await remoteCheck(parsed.value);
        if (r.error) {
          setF((s) => ({ ...s, [key]: { ...s[key], error: r.error, checked: false } }));
          setErrors((x) => ({ ...x, [key]: r.error! }));
          return;
        }
      }
      const body = {
        name: f.name.trim(), description: f.description.trim(), task_type: f.task_type,
        input_schema: inp.value, output_schema: out.value,
        budget_usd: f.budget.trim() ? Number(f.budget) : null,
        data_retention_days: f.retention.trim() ? Number(f.retention) : null,
        store_payloads: f.store_payloads,
        default_suite_id: f.default_suite_id || null,
      };
      const saved = project ? await patch<Project>(`/projects/${project.id}`, body) : await post<Project>("/projects", body);
      onSaved(saved);
    } catch (err) {
      setServerError(err);
    } finally { setSaving(false); }
  };

  const err = (k: string) => errors[k] ? <span className="text-bad">{errors[k]}</span> : undefined;

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" hint={err("name")}>
          <Input value={f.name} disabled={readOnly} maxLength={200} required placeholder="Support ticket routing"
            onChange={(e) => set("name", e.target.value)} aria-invalid={!!errors.name} />
        </Field>
        <Field label="Task type" hint={err("task_type") ?? "Guides which evaluators and processors fit this project."}>
          <Select value={f.task_type} disabled={readOnly} onChange={(v) => set("task_type", v)} options={TASK_TYPES} />
        </Field>
      </div>
      <Field label="Description">
        <Textarea value={f.description} disabled={readOnly} className="min-h-16 font-sans text-sm"
          placeholder="What the AI does in this project and who relies on it." onChange={(e) => set("description", e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Budget (USD)" hint={err("budget") ?? "Optional, for reference. Spend is not capped automatically."}>
          <Input type="number" min={0} step="0.01" inputMode="decimal" value={f.budget} disabled={readOnly} placeholder="No budget"
            onChange={(e) => set("budget", e.target.value)} aria-invalid={!!errors.budget} />
        </Field>
        <Field label="Data retention (days)" hint={err("retention") ?? "Recorded as the project's policy. Traces are not purged automatically yet."}>
          <Input type="number" min={1} max={3650} step={1} inputMode="numeric" value={f.retention} disabled={readOnly} placeholder="Keep forever"
            onChange={(e) => set("retention", e.target.value)} aria-invalid={!!errors.retention} />
        </Field>
        <Field label="Default evaluation suite"
          hint={!project ? "Create suites after the project exists, then pick one here." : suites.error ? <span className="text-bad">Could not load suites.</span>
            : suites.data && !suites.data.length ? "This project has no evaluation suites yet." : "Preselected in the playground and used for gateway requests outside an experiment."}>
          <Select value={f.default_suite_id} disabled={readOnly || !project || suites.isLoading} placeholder="None"
            onChange={(v) => set("default_suite_id", v)} options={suiteOptions} />
        </Field>
      </div>
      <Tile active={f.store_payloads && !readOnly} className="p-0">
        <label className={cn("flex items-start gap-3 p-3.5 text-sm", !readOnly && "cursor-pointer")}>
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--accent)]" checked={f.store_payloads} disabled={readOnly}
            onChange={(e) => set("store_payloads", e.target.checked)} />
          <span>
            <span className="font-medium">Store request payloads</span>
            <span className="mt-0.5 block text-xs text-muted">Keep inputs, rendered prompts and raw outputs on gateway traces. Turn off for sensitive production data: metrics and evaluations are still recorded. Experiment and playground traces always keep their payloads.</span>
          </span>
        </label>
      </Tile>
      <div className="grid gap-4 lg:grid-cols-2">
        <SchemaEditor label="Input JSON Schema" hint="Optional. Describes the structured input this project receives."
          state={f.input} disabled={readOnly} onChange={(s) => { setF((x) => ({ ...x, input: s })); setErrors((e) => ({ ...e, input: "" })); }} />
        <SchemaEditor label="Output JSON Schema" hint="Optional. Used by the JSON Schema evaluator and structured output processors."
          state={f.output} disabled={readOnly} onChange={(s) => { setF((x) => ({ ...x, output: s })); setErrors((e) => ({ ...e, output: "" })); }} />
      </div>
      <ErrorBox error={serverError} />
      {!readOnly && (
        <div className="flex justify-end gap-2 border-t pt-4">
          {onCancel && <Button variant="secondary" onClick={onCancel}>Cancel</Button>}
          <Button type="submit" loading={saving} disabled={!!project && !dirty}>{submitLabel ?? (project ? "Save changes" : "Create project")}</Button>
        </div>
      )}
    </form>
  );
}
