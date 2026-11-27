"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, Lock, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { can, useProject } from "@/components/project-context";
import { jsonError, ModelPicker, parseJsonObject, PromptVersionPicker } from "@/components/prompts/config-pickers";
import { ProjectGate } from "@/components/prompts/project-gate";
import { AIConfig, AIModel, ConfigCheck, PromptTemplate } from "@/components/prompts/types";
import { Badge, Button, Card, ErrorBox, Field, Input, PageHeader, Select, Spinner, Textarea, cn } from "@/components/ui";
import { api, post } from "@/lib/api";

type Form = {
  name: string; model_id: string; prompt_version_id: string;
  temperature: string; max_tokens: string; top_p: string; seed: string; reasoning_effort: string;
  response_format: "text" | "json"; output_schema: string; strategy: "auto" | "text" | "vision";
};

const EMPTY: Form = {
  name: "", model_id: "", prompt_version_id: "", temperature: "0", max_tokens: "1024", top_p: "", seed: "", reasoning_effort: "",
  response_format: "text", output_schema: "", strategy: "auto",
};

const STRATEGIES: { value: Form["strategy"]; label: string; help: string }[] = [
  { value: "auto", label: "auto", help: "Text is sent as text, documents are converted to text, images are attached for vision models." },
  { value: "text", label: "text", help: "Always convert inputs to text (documents are text-extracted). Works with every model." },
  { value: "vision", label: "vision", help: "Render documents (e.g. PDF pages) as images. Requires a vision-capable model." },
];

const toParams = (f: Form) => {
  const p: Record<string, unknown> = {};
  const n = (s: string) => (s.trim() === "" ? undefined : Number(s));
  if (n(f.temperature) !== undefined) p.temperature = n(f.temperature);
  if (n(f.max_tokens) !== undefined) p.max_tokens = n(f.max_tokens);
  if (n(f.top_p) !== undefined) p.top_p = n(f.top_p);
  if (n(f.seed) !== undefined) p.seed = n(f.seed);
  if (f.reasoning_effort) p.reasoning_effort = f.reasoning_effort;
  return p;
};

export default function NewConfigurationPage() {
  return <Suspense fallback={<Spinner />}><ProjectGate><NewConfiguration /></ProjectGate></Suspense>;
}

function NewConfiguration() {
  const { project, me } = useProject();
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const pid = project?.id;
  const canEdit = can(me?.role, "engineer");
  const [f, setF] = useState<Form>(EMPTY);
  const [nameTouched, setNameTouched] = useState(false);
  const [ackDraft, setAckDraft] = useState(false);
  const [check, setCheck] = useState<ConfigCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const prefilled = useRef(false);

  const models = useQuery({ queryKey: ["models"], queryFn: () => api<AIModel[]>("/models") });
  const prompts = useQuery({ queryKey: ["prompts", pid], enabled: !!pid, queryFn: () => api<PromptTemplate[]>(`/projects/${pid}/prompts`) });
  const configs = useQuery({ queryKey: ["configs", pid, "all"], enabled: !!pid, queryFn: () => api<AIConfig[]>(`/projects/${pid}/configs?include_archived=true`) });

  const model = (models.data ?? []).find((m) => m.id === f.model_id);
  const templates = prompts.data ?? [];
  const pvOwner = templates.find((t) => t.versions.some((v) => v.id === f.prompt_version_id));
  const pv = pvOwner?.versions.find((v) => v.id === f.prompt_version_id);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));

  // Prefill from ?from=<config> (duplicate) or ?prompt_version=<id> (from Prompt Studio).
  useEffect(() => {
    // A failed configurations request must not block the ?prompt_version= prefill.
    if (prefilled.current || !prompts.data || (!configs.data && !configs.isError)) return;
    prefilled.current = true;
    const from = params.get("from");
    const src = from ? (configs.data ?? []).find((c) => c.id === from) : undefined;
    if (from && !src) toast.error("The configuration to duplicate was not found in this project.");
    if (src) {
      const p = src.params ?? {};
      const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));
      setF({
        name: `${src.name} (copy)`, model_id: src.model_id, prompt_version_id: src.prompt_version_id,
        temperature: s(p.temperature), max_tokens: s(p.max_tokens), top_p: s(p.top_p), seed: s(p.seed), reasoning_effort: s(p.reasoning_effort),
        response_format: src.response_format, output_schema: src.output_schema ? JSON.stringify(src.output_schema, null, 2) : "",
        strategy: (["auto", "text", "vision"].includes(src.processor?.strategy ?? "") ? src.processor.strategy : "auto") as Form["strategy"],
      });
      setNameTouched(true);
      return;
    }
    const pvParam = params.get("prompt_version");
    if (pvParam && prompts.data.some((t) => t.versions.some((v) => v.id === pvParam))) set("prompt_version_id", pvParam);
  }, [configs.data, configs.isError, prompts.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Suggested name: "<model> · <template> vN" until the user types their own.
  useEffect(() => {
    if (nameTouched) return;
    const parts = [model?.display_name, pvOwner && pv ? `${pvOwner.name} v${pv.version}` : undefined].filter(Boolean);
    set("name", parts.join(" · "));
  }, [model?.id, pv?.id, nameTouched]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setAckDraft(false); }, [f.prompt_version_id]);

  const schemaErr = jsonError(f.output_schema);
  const body = useMemo(() => ({
    name: f.name.trim(), model_id: f.model_id, prompt_version_id: f.prompt_version_id, params: toParams(f),
    response_format: f.response_format, output_schema: parseJsonObject(f.output_schema) ?? null,
    processor: { strategy: f.strategy, version: 1 },
  }), [f]);
  const bodyKey = JSON.stringify(body);

  // Server-side validation, debounced. Configurations are immutable, so problems are surfaced before creation.
  useEffect(() => {
    if (!pid || !canEdit || schemaErr) { setCheck(null); return; }
    let cancelled = false;
    setChecking(true);
    const t = setTimeout(async () => {
      try {
        const r = await post<ConfigCheck>(`/projects/${pid}/configs/validate`, body);
        if (!cancelled) { setCheck(r); setCheckErr(null); }
      } catch (e) {
        if (!cancelled) setCheckErr(e);
      } finally {
        if (!cancelled) setChecking(false);
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(t); };
  }, [bodyKey, pid, canEdit, schemaErr]); // eslint-disable-line react-hooks/exhaustive-deps

  const needsAck = pv?.status === "draft";
  const ready = canEdit && !checking && !!check?.ok && !schemaErr && (!needsAck || ackDraft);

  const create = async () => {
    setBusy(true); setErr(null);
    try {
      const c = await post<AIConfig>(`/projects/${pid}/configs`, body);
      toast.success(`Created ${c.name}`);
      qc.invalidateQueries({ queryKey: ["configs", pid] });
      router.push(`/configurations?config=${c.id}`);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  if (!project) return <Spinner />;
  if (!canEdit) {
    return (
      <div className="max-w-3xl">
        <PageHeader title="New AI configuration" />
        <ErrorBox error={new Error("You need the engineer role or higher to create configurations.")} />
      </div>
    );
  }

  const loading = models.isLoading || prompts.isLoading || configs.isLoading;
  return (
    <div className="max-w-4xl">
      <PageHeader title="New AI configuration"
        description={`Project: ${project.name}. A configuration cannot be edited after it is created: experiments and Flagsmith variants refer to it by id, so its behaviour must never change.`} />
      {loading ? <Spinner /> : models.error || prompts.error ? <ErrorBox error={models.error ?? prompts.error} /> : (
        <div className="space-y-4">
          <Card title="1. Model" subtitle="Grouped by provider. Prices come from the model settings; unset prices are shown as unknown.">
            <ModelPicker models={models.data ?? []} value={f.model_id} onChange={(id) => set("model_id", id)} />
          </Card>

          <Card title="2. Prompt version" subtitle="Published versions are recommended because they are immutable.">
            <PromptVersionPicker templates={templates} value={f.prompt_version_id} onChange={(id) => set("prompt_version_id", id)} />
            {needsAck && (
              <div className="mt-3 rounded-lg border border-warn/30 bg-warn-soft p-3 text-xs text-warn">
                <div className="flex items-center gap-1.5 font-medium"><AlertTriangle className="h-3.5 w-3.5" /> This prompt version is a draft</div>
                <p className="mt-1">Drafts can still be edited, which would silently change how this configuration behaves. Publish it in{" "}
                  <Link href={`/prompts?version=${pv?.id}`} className="underline">Prompt Studio</Link> first for experiments and releases.</p>
                <label className="mt-2 flex items-center gap-2 text-text">
                  <input type="checkbox" checked={ackDraft} onChange={(e) => setAckDraft(e.target.checked)} />
                  I understand; use the draft for exploration only.
                </label>
              </div>
            )}
          </Card>

          <Card title="3. Parameters" subtitle="Leave a field empty to use the provider default.">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Temperature" hint="0 to 2. 0 is the most deterministic.">
                <Input type="number" min={0} max={2} step={0.1} value={f.temperature} onChange={(e) => set("temperature", e.target.value)} />
              </Field>
              <Field label="Max output tokens" hint={model?.context_window ? `Model context window: ${model.context_window.toLocaleString()}` : "Whole number, at least 1."}>
                <Input type="number" min={1} step={1} value={f.max_tokens} onChange={(e) => set("max_tokens", e.target.value)} />
              </Field>
              <Field label="Top p" hint="Greater than 0, at most 1.">
                <Input type="number" min={0} max={1} step={0.05} value={f.top_p} onChange={(e) => set("top_p", e.target.value)} placeholder="default" />
              </Field>
              <Field label="Seed" hint="Whole number; improves repeatability where supported.">
                <Input type="number" step={1} value={f.seed} onChange={(e) => set("seed", e.target.value)} placeholder="none" />
              </Field>
              <Field label="Reasoning effort" hint="Only for reasoning models; others ignore or reject it.">
                <Select value={f.reasoning_effort} onChange={(v) => set("reasoning_effort", v)} placeholder="Not set"
                  options={["minimal", "low", "medium", "high"].map((x) => ({ value: x, label: x }))} />
              </Field>
            </div>
          </Card>

          <Card title="4. Output">
            <div className="space-y-3">
              <Field label="Response format">
                <div className="flex flex-wrap gap-2">
                  {(["text", "json"] as const).map((rf) => (
                    <button key={rf} type="button" onClick={() => set("response_format", rf)}
                      className={cn("rounded-lg border px-3 py-2 text-left text-sm", f.response_format === rf ? "border-accent bg-accent-soft" : "hover:bg-panel-2")}>
                      <div className="font-medium">{rf}</div>
                      <div className="text-xs text-muted">{rf === "text" ? "Free-form text (e.g. a single label)." : "A JSON object, parsed before evaluation."}</div>
                    </button>
                  ))}
                </div>
                {f.response_format === "json" && model && !model.capabilities.includes("json_mode") && (
                  <p className="mt-1 text-xs text-warn">{model.display_name} does not list json_mode; JSON is extracted from the text answer.</p>
                )}
              </Field>
              <Field label="Output JSON schema (optional)"
                hint={<>Used by schema evaluators and available to prompts as {"{{output_schema}}"}.{pv?.variables.includes("output_schema") ? " This prompt version uses it." : ""}</>}>
                <Textarea value={f.output_schema} onChange={(e) => set("output_schema", e.target.value)} className="min-h-32"
                  placeholder='{"type": "object", "properties": {"label": {"type": "string"}}, "required": ["label"]}' />
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                {schemaErr && <span className="text-xs text-bad">{schemaErr}</span>}
                {!!project.output_schema && (
                  <Button size="sm" variant="secondary" onClick={() => set("output_schema", JSON.stringify(project.output_schema, null, 2))}>
                    Use the project output schema
                  </Button>
                )}
                {f.output_schema.trim() && !schemaErr && (
                  <Button size="sm" variant="ghost" onClick={() => set("output_schema", JSON.stringify(JSON.parse(f.output_schema), null, 2))}>Format</Button>
                )}
              </div>
            </div>
          </Card>

          <Card title="5. Input processing" subtitle="Part of the frozen configuration, so every variant in an experiment processes inputs identically unless this is the variable under test.">
            <div className="grid gap-2 md:grid-cols-3">
              {STRATEGIES.map((s) => {
                const blocked = s.value === "vision" && !!model && !model.capabilities.includes("vision");
                return (
                  <button key={s.value} type="button" onClick={() => set("strategy", s.value)}
                    className={cn("rounded-lg border p-3 text-left text-sm", f.strategy === s.value ? "border-accent bg-accent-soft" : "hover:bg-panel-2")}>
                    <div className="flex items-center gap-2 font-medium">{s.label}{blocked && <Badge tone="bad">needs vision</Badge>}</div>
                    <div className="mt-1 text-xs text-muted">{s.help}</div>
                  </button>
                );
              })}
            </div>
          </Card>

          <Card title="6. Name and create">
            <div className="space-y-3">
              <Field label="Name" hint="Shown in experiments, deployments and traces.">
                <Input value={f.name} onChange={(e) => { setNameTouched(true); set("name", e.target.value); }} placeholder="e.g. gpt-oss-20b · Ticket router v2" />
              </Field>

              <div className="rounded-lg border p-3 text-sm">
                <div className="mb-1 flex items-center gap-2 text-xs font-medium text-muted">
                  Checks {checking && <Loader2 className="h-3 w-3 animate-spin" />}
                </div>
                {checkErr ? <ErrorBox error={checkErr} /> : !check ? (
                  <p className="text-xs text-muted">{schemaErr ? "Fix the output schema JSON to run the checks." : "Checks run as you fill in the form."}</p>
                ) : (
                  <div className="space-y-1">
                    {check.errors.map((e) => <div key={e} className="flex items-start gap-1.5 text-xs text-bad"><XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{e}</div>)}
                    {check.warnings.map((w) => <div key={w} className="flex items-start gap-1.5 text-xs text-warn"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{w}</div>)}
                    {check.duplicate_of && (
                      <Link href={`/configurations?config=${check.duplicate_of.id}`} className="text-xs text-accent hover:underline">Open “{check.duplicate_of.name}”</Link>
                    )}
                    {check.ok && !check.warnings.length && <div className="flex items-center gap-1.5 text-xs text-good"><CheckCircle2 className="h-3.5 w-3.5" /> Ready to create.</div>}
                  </div>
                )}
              </div>

              <p className="flex items-start gap-1.5 text-xs text-muted"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                After creation the model, prompt version, parameters, format, schema and processor are fixed. To change anything later, duplicate the configuration.</p>
              <ErrorBox error={err} />
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={() => router.push("/configurations")}>Cancel</Button>
                <Button disabled={!ready} loading={busy} onClick={create}>Create configuration</Button>
              </div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
