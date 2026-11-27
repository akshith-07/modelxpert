"use client";

import { useQuery } from "@tanstack/react-query";
import { Check, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useProject } from "@/components/project-context";
import { Badge, Button, Card, ErrorBox, Field, Input, PageHeader, Select, Spinner, Textarea } from "@/components/ui";
import { api, post } from "@/lib/api";
import { typeLabel } from "@/lib/format";

const STEPS = ["Details", "Data", "Variants", "Metrics", "Traffic", "Limits", "Review"];
type V = { key: string; config_id: string; allocation: number; is_control: boolean };

export default function NewExperiment() {
  const { project } = useProject();
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [f, setF] = useState({
    name: "", description: "", type: "model_vs_model", hypothesis: "", mode: "offline", dataset_version_id: "",
    suite_id: "", rollout_pct: 100, min_effect: "", sample_target: "", cost_budget_usd: "", concurrency: 2,
    guardrails: { latency_p95_ms_max: "", cost_mean_usd_max: "", max_latency_increase_pct: "", max_cost_increase_pct: "" },
  });
  const [variants, setVariants] = useState<V[]>([
    { key: "control", config_id: "", allocation: 50, is_control: true },
    { key: "variant_b", config_id: "", allocation: 50, is_control: false },
  ]);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const pid = project?.id;
  const datasets = useQuery({ queryKey: ["datasets", pid], enabled: !!pid, queryFn: () => api<any[]>(`/projects/${pid}/datasets`) });
  const suites = useQuery({ queryKey: ["suites", pid], enabled: !!pid, queryFn: () => api<any[]>(`/projects/${pid}/suites`) });
  const configs = useQuery({ queryKey: ["configs", pid], enabled: !!pid, queryFn: () => api<any[]>(`/projects/${pid}/configs`) });
  const cfgById = useMemo(() => Object.fromEntries((configs.data ?? []).map((c) => [c.id, c])), [configs.data]);
  const dvOptions = (datasets.data ?? []).flatMap((d) => d.versions.map((v: any) => ({
    value: v.id, label: `${d.name} v${v.version} · ${v.sample_count} samples · ${v.status}`, frozen: v.status === "frozen", count: v.sample_count })));
  const selectedDv = dvOptions.find((o) => o.value === f.dataset_version_id);
  const total = variants.reduce((a, v) => a + Number(v.allocation || 0), 0);
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));

  const typeIssues = useMemo(() => {
    const cs = variants.map((v) => cfgById[v.config_id]).filter(Boolean);
    if (cs.length < variants.length) return ["Choose a configuration for every variant."];
    const models = new Set(cs.map((c) => c.model_id)), prompts = new Set(cs.map((c) => c.prompt_version_id));
    const out: string[] = [];
    if (new Set(variants.map((v) => v.config_id)).size !== variants.length) out.push("Each variant must use a different configuration.");
    if (f.type === "prompt_vs_prompt" && models.size !== 1) out.push("Prompt vs Prompt: all variants must use the same model.");
    if (f.type === "prompt_vs_prompt" && prompts.size !== cs.length) out.push("Prompt vs Prompt: every variant needs a different prompt version.");
    if (f.type === "model_vs_model" && prompts.size !== 1) out.push("Model vs Model: all variants must use the same prompt version.");
    if (f.type === "model_vs_model" && models.size !== cs.length) out.push("Model vs Model: every variant needs a different model.");
    return out;
  }, [variants, cfgById, f.type]);

  const stepValid = [
    f.name.trim().length > 2 && f.hypothesis.trim().length >= 10,
    f.mode === "live" || (!!f.dataset_version_id && !!selectedDv?.frozen),
    typeIssues.length === 0 && variants.length >= 2,
    !!f.suite_id,
    Math.abs(total - 100) < 0.01 && f.rollout_pct > 0,
    true, true,
  ];

  const create = async () => {
    setBusy(true); setErr(null);
    try {
      const g = Object.fromEntries(Object.entries(f.guardrails).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)]));
      const body = {
        ...f, guardrails: g, dataset_version_id: f.mode === "offline" ? f.dataset_version_id : null,
        min_effect: f.min_effect === "" ? null : Number(f.min_effect) / 100,
        sample_target: f.sample_target === "" ? null : Number(f.sample_target),
        cost_budget_usd: f.cost_budget_usd === "" ? null : Number(f.cost_budget_usd),
        variants: variants.map((v) => ({ ...v, allocation: Number(v.allocation) })),
      };
      const e = await post(`/projects/${pid}/experiments`, body);
      router.push(`/experiments/${e.id}`);
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };

  if (!project) return <Spinner />;
  const perVariant = selectedDv ? variants.map((v) => ({ key: v.key, n: Math.floor(((f.sample_target ? Math.min(Number(f.sample_target), selectedDv.count) : selectedDv.count) * v.allocation / 100) * f.rollout_pct / 100) })) : [];

  return (
    <div className="max-w-4xl">
      <PageHeader title="New experiment" description={`Project: ${project.name}. Flagsmith will assign every input to exactly one variant; each input gets exactly one primary AI call.`} />
      <div className="mb-6 flex flex-wrap gap-2">
        {STEPS.map((s, i) => (
          <button key={s} onClick={() => i <= step && setStep(i)} className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${i === step ? "border-accent bg-accent-soft text-accent" : i < step ? "text-good" : "text-muted"}`}>
            {i < step ? <Check className="h-3 w-3" /> : <span>{i + 1}</span>} {s}
          </button>
        ))}
      </div>

      {step === 0 && <Card title="1. Experiment details">
        <div className="space-y-3">
          <Field label="Name"><Input value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="Ticket routing: model comparison" /></Field>
          <Field label="Experiment type">
            <div className="grid gap-2 md:grid-cols-3">{Object.entries(typeLabel).map(([k, label]) => (
              <button key={k} onClick={() => set("type", k)} className={`rounded-lg border p-3 text-left text-sm ${f.type === k ? "border-accent bg-accent-soft" : ""}`}>
                <div className="font-medium">{label}</div>
                <div className="mt-1 text-xs text-muted">{k === "prompt_vs_prompt" ? "Same model, different prompts." : k === "model_vs_model" ? "Different models, same prompt." : "Different model + prompt combinations (measures whole configurations)."}</div>
              </button>))}</div>
          </Field>
          <Field label="Hypothesis" hint="Write it before you see results: what change, which metric, by how much.">
            <Textarea value={f.hypothesis} onChange={(e) => set("hypothesis", e.target.value)} placeholder="Grok 4 Fast routes tickets more accurately than Grok 3 Mini with the same prompt, raising routing accuracy by at least 5 points without increasing P95 latency." />
          </Field>
          <Field label="Description (optional)"><Input value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
        </div>
      </Card>}

      {step === 1 && <Card title="2. Dataset or live traffic">
        <div className="space-y-3">
          <div className="flex gap-2">
            {["offline", "live"].map((m) => <button key={m} onClick={() => set("mode", m)} className={`rounded-lg border px-3 py-2 text-sm ${f.mode === m ? "border-accent bg-accent-soft" : ""}`}>
              {m === "offline" ? "Offline randomized (frozen dataset)" : "Live production traffic (gateway)"}</button>)}
          </div>
          {f.mode === "offline" ? <Field label="Frozen dataset version" hint="Only frozen versions can be used so the experiment is reproducible.">
            <Select value={f.dataset_version_id} onChange={(v) => set("dataset_version_id", v)} placeholder="Choose a dataset version" options={dvOptions} />
            {selectedDv && !selectedDv.frozen && <p className="mt-1 text-xs text-bad">This version is not frozen. Freeze it in Datasets first.</p>}
          </Field> : <p className="text-sm text-muted">Live experiments enrol real users through the AI Gateway using their stable identity. Outcomes can arrive later through the events endpoint.</p>}
        </div>
      </Card>}

      {step === 2 && <Card title="3. Variants" subtitle="One immutable configuration (model + prompt version + parameters) per variant. Exactly one control.">
        {configs.isLoading ? <Spinner /> : <div className="space-y-2">
          {variants.map((v, i) => (
            <div key={i} className="grid grid-cols-12 items-end gap-2">
              <Field label="Key" className="col-span-3"><Input value={v.key} disabled={v.is_control} onChange={(e) => setVariants(variants.map((x, j) => j === i ? { ...x, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") } : x))} /></Field>
              <Field label="Configuration" className="col-span-7"><Select value={v.config_id} placeholder="Choose configuration" onChange={(val) => setVariants(variants.map((x, j) => j === i ? { ...x, config_id: val } : x))}
                options={(configs.data ?? []).map((c) => ({ value: c.id, label: `${c.model.display_name} · ${c.prompt.template_name} v${c.prompt.version}${c.prompt.status !== "published" ? " (draft prompt)" : ""}` }))} /></Field>
              <div className="col-span-2 flex items-center gap-1 pb-1">
                {v.is_control ? <Badge>control</Badge> : <Button variant="ghost" size="sm" onClick={() => setVariants(variants.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>}
              </div>
            </div>
          ))}
          {variants.length < 6 && <Button variant="secondary" size="sm" onClick={() => {
            const n = variants.length + 1;
            setVariants([...variants, { key: `variant_${String.fromCharCode(96 + n)}`, config_id: "", allocation: 0, is_control: false }]);
          }}><Plus className="h-3.5 w-3.5" /> Add variant</Button>}
          {typeIssues.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-bad">{typeIssues.map((x) => <li key={x}>{x}</li>)}</ul>}
          {f.type === "combination" && <p className="text-xs text-warn">Combination experiments measure complete configurations. They cannot isolate whether the model or the prompt caused a difference.</p>}
        </div>}
      </Card>}

      {step === 3 && <Card title="4. Evaluation and metrics" subtitle="The suite is frozen with the experiment and applied identically to every variant.">
        <div className="space-y-3">
          <Field label="Evaluation suite (defines task success)">
            <Select value={f.suite_id} onChange={(v) => set("suite_id", v)} placeholder="Choose a suite" options={(suites.data ?? []).map((s) => ({ value: s.id, label: `${s.name} (${s.evaluators.length} evaluators)` }))} />
          </Field>
          <div className="rounded-lg bg-panel-2 p-3 text-xs text-muted">
            ModelXpert creates these native Flagsmith metrics with experiment-specific event names:
            <ul className="mt-1 list-disc pl-5">
              <li><b>success</b>: occurrence, primary, sent only when the output passes every required evaluator</li>
              <li><b>quality</b>: mean evaluator score, sent only when known</li>
              <li><b>latency_ms</b>, <b>cost_usd</b>: guardrails (should not increase); cost only when known</li>
              <li><b>error</b>: occurrence, sent only when a model call fails</li>
            </ul>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="P95 latency guardrail (ms)"><Input type="number" value={f.guardrails.latency_p95_ms_max} onChange={(e) => set("guardrails", { ...f.guardrails, latency_p95_ms_max: e.target.value })} /></Field>
            <Field label="Mean cost guardrail (USD)"><Input type="number" step="0.0001" value={f.guardrails.cost_mean_usd_max} onChange={(e) => set("guardrails", { ...f.guardrails, cost_mean_usd_max: e.target.value })} /></Field>
            <Field label="Max latency increase vs control (%)"><Input type="number" value={f.guardrails.max_latency_increase_pct} onChange={(e) => set("guardrails", { ...f.guardrails, max_latency_increase_pct: e.target.value })} /></Field>
            <Field label="Max cost increase vs control (%)"><Input type="number" value={f.guardrails.max_cost_increase_pct} onChange={(e) => set("guardrails", { ...f.guardrails, max_cost_increase_pct: e.target.value })} /></Field>
          </div>
        </div>
      </Card>}

      {step === 4 && <Card title="5. Traffic" subtitle="Flagsmith allocates identities deterministically: the same input always gets the same variant.">
        <div className="space-y-3">
          {variants.map((v, i) => (
            <div key={i} className="flex items-center gap-3">
              <span className="mono w-28 text-sm">{v.key}</span>
              <Input type="number" min={0} max={100} value={v.allocation} className="w-28" onChange={(e) => setVariants(variants.map((x, j) => j === i ? { ...x, allocation: Number(e.target.value) } : x))} />
              <span className="text-xs text-muted">%</span>
            </div>
          ))}
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => { const n = variants.length; const even = Math.floor((100 / n) * 100) / 100; setVariants(variants.map((v, i) => ({ ...v, allocation: i === 0 ? Math.round((100 - even * (n - 1)) * 100) / 100 : even }))); }}>Split evenly</Button>
            <span className={`self-center text-xs ${Math.abs(total - 100) < 0.01 ? "text-good" : "text-bad"}`}>Total {total}%</span>
          </div>
          <Field label="Experiment rollout (% of identities enrolled)" hint="Identities outside the rollout keep normal behaviour and are not counted."><Input type="number" value={f.rollout_pct} onChange={(e) => set("rollout_pct", Number(e.target.value))} className="w-28" /></Field>
        </div>
      </Card>}

      {step === 5 && <Card title="6. Limits">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Sample target (optional)" hint="Use at most this many inputs from the dataset."><Input type="number" value={f.sample_target} onChange={(e) => set("sample_target", e.target.value)} /></Field>
          <Field label="Cost budget USD (optional)" hint="The worker stops when known spend reaches the budget."><Input type="number" step="0.01" value={f.cost_budget_usd} onChange={(e) => set("cost_budget_usd", e.target.value)} /></Field>
          <Field label="Minimum meaningful lift (%)" hint="A winner below this target is not recommended for release."><Input type="number" value={f.min_effect} onChange={(e) => set("min_effect", e.target.value)} /></Field>
          <Field label="Worker concurrency"><Input type="number" min={1} max={16} value={f.concurrency} onChange={(e) => set("concurrency", Number(e.target.value))} /></Field>
        </div>
        {perVariant.length > 0 && <div className="mt-4 rounded-lg bg-panel-2 p-3 text-xs">
          Expected inputs per variant: {perVariant.map((p) => <Badge key={p.key} tone={p.n < 50 ? "warn" : "neutral"} className="ml-1">{p.key}: ~{p.n}</Badge>)}
          <div className="mt-1 text-muted">Flagsmith displays results from 50 identities and 5 conversions per variant. That is a reporting threshold, not a guarantee of significance.</div>
        </div>}
      </Card>}

      {step === 6 && <Card title="7. Review and create">
        <dl className="grid grid-cols-3 gap-y-2 text-sm">
          <dt className="text-muted">Name</dt><dd className="col-span-2">{f.name}</dd>
          <dt className="text-muted">Type</dt><dd className="col-span-2">{typeLabel[f.type]}</dd>
          <dt className="text-muted">Hypothesis</dt><dd className="col-span-2">{f.hypothesis}</dd>
          <dt className="text-muted">Data</dt><dd className="col-span-2">{f.mode === "offline" ? selectedDv?.label : "Live gateway traffic"}</dd>
          <dt className="text-muted">Variants</dt><dd className="col-span-2 space-y-1">{variants.map((v) => <div key={v.key}><span className="mono">{v.key}</span> ({v.allocation}%): {cfgById[v.config_id]?.name}</div>)}</dd>
          <dt className="text-muted">Suite</dt><dd className="col-span-2">{suites.data?.find((s) => s.id === f.suite_id)?.name}</dd>
        </dl>
        <p className="mt-4 text-xs text-muted">Creating saves a draft. On the next page, run preflight and launch: ModelXpert then creates the flag, keyed variants, metrics and the native experiment in Flagsmith and starts it.</p>
      </Card>}

      <div className="mt-4"><ErrorBox error={err} /></div>
      <div className="mt-4 flex justify-between">
        <Button variant="secondary" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</Button>
        {step < STEPS.length - 1
          ? <Button disabled={!stepValid[step]} onClick={() => setStep(step + 1)}>Continue</Button>
          : <Button loading={busy} onClick={create}>Create experiment</Button>}
      </div>
    </div>
  );
}
