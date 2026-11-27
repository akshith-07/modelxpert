"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Copy, Lock, Plus, Save, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, ErrorBox, Field, Input, Select, StatusBadge, Textarea } from "@/components/ui";
import { post, patch } from "@/lib/api";
import { DryRun } from "./dry-run";
import { EVALUATOR_DEFAULTS, EVALUATOR_HELP, Evaluator, EvaluatorConfigForm, EvaluatorType } from "./evaluator-form";
import { Check, NumInput } from "./fields";

export type SuiteDraft = {
  name: string; description: string; evaluators: Evaluator[]; policy: { min_score?: number | null; [k: string]: unknown };
  judge_model_id: string | null;
};

export type SuiteUsage = {
  suite_id: string; locked: boolean; is_default: boolean; experiments: { id: string; name: string; status: string }[];
  judge_conflicts: { experiment_id: string; experiment_name: string; variant_key: string; config_name: string }[];
};

type Issue = { evaluator_id: string | null; message: string };
type Validation = { ok: boolean; errors: Issue[]; warnings: Issue[] };

export const emptyDraft = (): SuiteDraft => ({ name: "", description: "", evaluators: [], policy: { min_score: 0 }, judge_model_id: null });

export const draftFrom = (s: any): SuiteDraft => ({
  name: s.name ?? "", description: s.description ?? "",
  evaluators: (s.evaluators ?? []).map((e: any) => ({ ...e, id: e.id ?? e.type, config: e.config ?? {} })),
  policy: { min_score: 0, ...(s.policy ?? {}) }, judge_model_id: s.judge_model_id ?? null,
});

const ID_RE = /^[A-Za-z0-9_.-]{1,60}$/;

type Row = Evaluator & { _uid: number };
type Draft = Omit<SuiteDraft, "evaluators"> & { evaluators: Row[] };
let uidSeq = 0;
const withUid = (e: Evaluator): Row => ({ ...e, _uid: ++uidSeq });
const strip = (d: Draft): SuiteDraft => ({
  ...d, evaluators: d.evaluators.map((row) => { const { _uid, ...e } = row; void _uid; return e; }), policy: { ...d.policy, min_score: d.policy.min_score ?? 0 },
});

function uniqueId(base: string, taken: string[]) {
  if (!taken.includes(base)) return base;
  let i = 2;
  while (taken.includes(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

export function SuiteBuilder({ projectId, suite, initial, usage, types, models, configs, canEdit, onSaved, onDuplicate }: {
  projectId: string; suite: any | null; initial: SuiteDraft; usage: SuiteUsage | undefined; types: EvaluatorType[];
  models: any[]; configs: any[]; canEdit: boolean; onSaved: (s: any) => void; onDuplicate: (d: SuiteDraft) => void;
}) {
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(() => ({ ...initial, evaluators: initial.evaluators.map(withUid) }));
  const [addType, setAddType] = useState("");
  const [validation, setValidation] = useState<Validation | null>(null);
  const locked = !!usage?.locked;
  const readOnly = locked || !canEdit;
  const payload = useMemo(() => strip(d), [d]);
  const dirty = useMemo(() => JSON.stringify(payload) !== JSON.stringify(strip({ ...initial, evaluators: initial.evaluators.map((e) => ({ ...e, _uid: 0 })) })), [payload, initial]);
  const typeMeta = useMemo(() => Object.fromEntries(types.map((t) => [t.type, t])), [types]);

  // Live server-side validation while editing (debounced).
  useEffect(() => {
    if (readOnly) return;
    const t = setTimeout(() => {
      post<Validation>(`/projects/${projectId}/suites/validate`, payload).then(setValidation).catch(() => { /* surfaced on save */ });
    }, 600);
    return () => clearTimeout(t);
  }, [payload, projectId, readOnly]);

  const save = useMutation({
    mutationFn: async () => {
      const v = await post<Validation>(`/projects/${projectId}/suites/validate`, payload);
      setValidation(v);
      if (!v.ok) throw new Error(`Fix ${v.errors.length} problem(s) before saving.`);
      return suite ? patch(`/suites/${suite.id}`, payload) : post(`/projects/${projectId}/suites`, payload);
    },
    onSuccess: (s) => {
      toast.success(suite ? "Suite saved" : "Suite created");
      qc.invalidateQueries({ queryKey: ["suites", projectId] });
      qc.invalidateQueries({ queryKey: ["suite-usage", projectId] });
      onSaved(s);
    },
  });

  const setEv = (i: number, patchEv: Partial<Evaluator>) => setD((x) => ({ ...x, evaluators: x.evaluators.map((e, k) => (k === i ? { ...e, ...patchEv } : e)) }));
  const move = (i: number, dir: -1 | 1) => setD((x) => {
    const ev = [...x.evaluators];
    const j = i + dir;
    if (j < 0 || j >= ev.length) return x;
    [ev[i], ev[j]] = [ev[j], ev[i]];
    return { ...x, evaluators: ev };
  });
  const remove = (i: number) => setD((x) => {
    const ev = x.evaluators.filter((_, k) => k !== i);
    const stillJudge = ev.some((e) => e.type === "llm_judge");
    return { ...x, evaluators: ev, judge_model_id: stillJudge ? x.judge_model_id : null };
  });
  const add = (type: string) => {
    if (!type) return;
    setD((x) => ({
      ...x, evaluators: [...x.evaluators, withUid({
        id: uniqueId(type, x.evaluators.map((e) => e.id)), type, required: !["human_review"].includes(type), weight: 1,
        config: { ...(EVALUATOR_DEFAULTS[type] ?? {}) },
      })],
    }));
    setAddType("");
  };

  const issuesFor = (id: string | null) => ({
    errors: (validation?.errors ?? []).filter((e) => e.evaluator_id === id),
    warnings: (validation?.warnings ?? []).filter((e) => e.evaluator_id === id),
  });
  const general = issuesFor(null);
  const idCounts = d.evaluators.reduce<Record<string, number>>((a, e) => ({ ...a, [e.id]: (a[e.id] ?? 0) + 1 }), {});
  const minScore = d.policy.min_score;

  return (
    <div className="space-y-4">
      {locked && (
        <div className="flex flex-wrap items-start gap-3 rounded-xl border border-warn/40 bg-warn-soft px-4 py-3 text-sm text-warn">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">Read-only: used by a launched experiment</div>
            <p className="mt-0.5 text-xs">Changing it would make results irreproducible. Duplicate it to make a new suite.</p>
            <div className="mt-1 flex flex-wrap gap-1.5">{usage!.experiments.filter((e) => e.status !== "draft").map((e) => (
              <Link key={e.id} href={`/experiments/${e.id}`} className="inline-flex items-center gap-1 rounded-md bg-panel px-1.5 py-0.5 text-xs text-text hover:text-accent">{e.name} <StatusBadge status={e.status} /></Link>))}</div>
          </div>
          {canEdit && <Button size="sm" variant="secondary" onClick={() => onDuplicate({ ...payload, name: `${d.name} (copy)` })}><Copy className="h-3.5 w-3.5" /> Duplicate</Button>}
        </div>
      )}
      {!canEdit && !locked && <div className="rounded-xl border bg-panel-2 px-4 py-2 text-xs text-muted">You can view suites. Editing requires the engineer role.</div>}
      {usage?.judge_conflicts?.length ? (
        <div className="rounded-xl border border-bad/40 bg-bad-soft px-4 py-3 text-xs text-bad">
          <div className="mb-1 text-sm font-semibold">The judge model is also a compared model</div>
          {usage.judge_conflicts.map((c, i) => <div key={i}>{c.experiment_name}: variant {c.variant_key} ({c.config_name}) uses the judge model, so it grades its own outputs.</div>)}
        </div>
      ) : null}

      <Card title={suite ? "Suite" : "New suite"} subtitle="Every variant of an experiment is scored by the same frozen suite, so evaluation never biases a comparison."
        actions={!readOnly && <Button loading={save.isPending} disabled={!dirty && !!suite} onClick={() => save.mutate()}><Save className="h-4 w-4" /> {suite ? "Save changes" : "Create suite"}</Button>}>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Name"><Input disabled={readOnly} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Extraction accuracy" /></Field>
          <NumInput disabled={readOnly} label="Policy: minimum quality score (0–1)" min={0} max={1} step="0.05" value={minScore}
            onChange={(v) => setD({ ...d, policy: { ...d.policy, min_score: v ?? 0 } })}
            hint="Success = every required evaluator passed and the weighted quality score ≥ this value. Unknown required results make the outcome unknown, never a pass or fail." />
          <Field label="Description" className="md:col-span-2"><Textarea className="min-h-16 font-sans" disabled={readOnly} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} placeholder="What counts as a successful output" /></Field>
        </div>
        {(general.errors.length > 0 || general.warnings.length > 0) && (
          <ul className="mt-3 space-y-1 text-xs">
            {general.errors.map((e, i) => <li key={`e${i}`} className="text-bad">• {e.message}</li>)}
            {general.warnings.map((e, i) => <li key={`w${i}`} className="text-warn">• {e.message}</li>)}
          </ul>
        )}
        {save.error && <div className="mt-3"><ErrorBox error={save.error} /></div>}
      </Card>

      <div className="space-y-3">
        {d.evaluators.length === 0 && (
          <div className="rounded-xl border border-dashed bg-panel px-4 py-6 text-center text-sm text-muted">No evaluators yet. Add one below: without evaluators every output that is produced counts as a success.</div>
        )}
        {d.evaluators.map((ev, i) => {
          const meta = typeMeta[ev.type];
          const iss = issuesFor(ev.id);
          const idBad = !ID_RE.test(ev.id) || idCounts[ev.id] > 1;
          return (
            <section key={ev._uid} className="rounded-xl border bg-panel">
              <header className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
                <Badge tone="accent">{meta?.label ?? ev.type}</Badge>
                {meta?.needs_reference && <Badge tone="info">needs expected output</Badge>}
                {["latency", "cost"].includes(ev.type) && <Badge>operational gate</Badge>}
                <span className="ml-auto flex items-center gap-1">
                  {!readOnly && <>
                    <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} title="Move up"><ArrowUp className="h-3.5 w-3.5" /></Button>
                    <Button size="sm" variant="ghost" disabled={i === d.evaluators.length - 1} onClick={() => move(i, 1)} title="Move down"><ArrowDown className="h-3.5 w-3.5" /></Button>
                    <Button size="sm" variant="ghost" onClick={() => remove(i)} title="Remove"><Trash2 className="h-3.5 w-3.5 text-bad" /></Button>
                  </>}
                </span>
              </header>
              <div className="space-y-3 p-4">
                <p className="text-xs text-muted">{EVALUATOR_HELP[ev.type]}</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Evaluator id" hint={idBad ? <span className="text-bad">Unique; letters, digits, _ - . only</span> : "Shown in traces and reports"}>
                    <Input className="mono text-[13px]" disabled={readOnly} value={ev.id} onChange={(e) => setEv(i, { id: e.target.value })} />
                  </Field>
                  <NumInput disabled={readOnly || ["latency", "cost"].includes(ev.type)} label="Weight in quality score" min={0} step="0.5" value={ev.weight ?? 1}
                    onChange={(v) => setEv(i, { weight: v ?? 1 })} hint={["latency", "cost"].includes(ev.type) ? "Operational checks never count toward quality" : undefined} />
                  <div className="pt-6">
                    <Check disabled={readOnly} label="Required" hint="A required evaluator must pass for success" checked={ev.required !== false} onChange={(v) => setEv(i, { required: v })} />
                  </div>
                </div>
                <EvaluatorConfigForm ev={ev} disabled={readOnly} onChange={(config) => setEv(i, { config })}
                  judgeModelId={d.judge_model_id} onJudgeChange={(id) => setD((x) => ({ ...x, judge_model_id: id }))} models={models} configs={configs} />
                {(iss.errors.length > 0 || iss.warnings.length > 0) && (
                  <ul className="space-y-0.5 text-xs">
                    {iss.errors.map((e, k) => <li key={`e${k}`} className="text-bad">• {e.message}</li>)}
                    {iss.warnings.map((e, k) => <li key={`w${k}`} className="text-warn">• {e.message}</li>)}
                  </ul>
                )}
              </div>
            </section>
          );
        })}
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed bg-panel px-4 py-3">
            <Plus className="h-4 w-4 text-muted" />
            <Select className="w-64" value={addType} onChange={add} placeholder="Add an evaluator…"
              options={types.map((t) => ({ value: t.type, label: `${t.label}${t.needs_reference ? " (needs expected output)" : ""}` }))} />
            <span className="text-xs text-muted">{types.length} evaluator types available</span>
          </div>
        )}
      </div>

      <DryRun projectId={projectId} suite={payload} canRun={canEdit} />
    </div>
  );
}
