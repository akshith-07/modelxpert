"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Eye, Image as ImageIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, Code, Empty, ErrorBox, Field, Input, Select, Spinner, Textarea } from "@/components/ui";
import { api, post } from "@/lib/api";
import { AIConfig, asText, FewShot, PromptVersion, RenderResult } from "./types";

type Source = "text" | "sample";
type DatasetLite = { id: string; name: string; versions: { id: string; version: number; sample_count: number; status: string }[] };
type SampleLite = { id: string; external_id: string; input: { type?: string; text?: string; mime_type?: string } | null };

export function RenderPreview({ projectId, version, draft }: {
  projectId: string;
  version: PromptVersion;
  /** Unsaved editor content for drafts; omitted when there are no unsaved changes. */
  draft?: { system_prompt: string; user_template: string; few_shot: FewShot[] };
}) {
  const [source, setSource] = useState<Source>("text");
  const [text, setText] = useState("");
  const [dvId, setDvId] = useState("");
  const [sampleQ, setSampleQ] = useState("");
  const [sampleId, setSampleId] = useState("");
  const [configId, setConfigId] = useState("");
  const [strategy, setStrategy] = useState("");
  const [metadata, setMetadata] = useState("");
  const [extra, setExtra] = useState("");
  const [jsonErr, setJsonErr] = useState<string | null>(null);

  const datasets = useQuery({ queryKey: ["datasets", projectId], queryFn: () => api<DatasetLite[]>(`/projects/${projectId}/datasets`) });
  const configs = useQuery({ queryKey: ["configs", projectId], queryFn: () => api<AIConfig[]>(`/projects/${projectId}/configs`) });
  const samples = useQuery({
    queryKey: ["samples", dvId, sampleQ], enabled: source === "sample" && !!dvId,
    queryFn: () => api<{ items: SampleLite[]; total: number }>(`/dataset-versions/${dvId}/samples?limit=50${sampleQ ? `&q=${encodeURIComponent(sampleQ)}` : ""}`),
  });
  const dvOptions = useMemo(() => (datasets.data ?? []).flatMap((d) => d.versions.map((v) => ({
    value: v.id, label: `${d.name} v${v.version} · ${v.sample_count} samples`,
  }))), [datasets.data]);
  useEffect(() => { if (!dvId && dvOptions.length) setDvId(dvOptions[0].value); }, [dvOptions, dvId]);

  const render = useMutation({
    mutationFn: (body: Record<string, unknown>) => post<RenderResult>(`/prompt-versions/${version.id}/render`, body),
  });
  // A new version or new unsaved content invalidates the last preview.
  useEffect(() => { render.reset(); }, [version.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const parseObj = (s: string, label: string): Record<string, unknown> | undefined => {
    if (!s.trim()) return undefined;
    const v = JSON.parse(s);
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`${label} must be a JSON object.`);
    return v;
  };

  const run = () => {
    setJsonErr(null);
    let meta: Record<string, unknown> | undefined, vars: Record<string, unknown> | undefined;
    try {
      meta = parseObj(metadata, "Metadata");
      vars = parseObj(extra, "Extra variables");
    } catch (e) {
      setJsonErr(e instanceof SyntaxError ? `Invalid JSON: ${e.message}` : (e as Error).message);
      return;
    }
    const body: Record<string, unknown> = { metadata: meta ?? {}, variables: vars ?? {} };
    if (source === "sample") {
      if (!sampleId) { setJsonErr("Choose a sample."); return; }
      body.sample_id = sampleId;
    } else body.input = text;
    if (configId) body.config_id = configId;
    if (strategy) body.strategy = strategy;
    if (draft) Object.assign(body, draft);
    render.mutate(body);
  };

  const r = render.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-info-soft px-3 py-2 text-xs text-info">
        <Eye className="h-3.5 w-3.5" />
        Render preview only: no model is called, nothing is stored and nothing is sent to Flagsmith.
        {draft && <Badge tone="warn">previewing unsaved changes</Badge>}
      </div>

      <Card title="Input">
        <div className="space-y-3">
          <div className="flex gap-2">
            {(["text", "sample"] as Source[]).map((s) => (
              <button key={s} onClick={() => setSource(s)}
                className={`rounded-lg border px-3 py-1.5 text-sm ${source === s ? "border-accent bg-accent-soft" : ""}`}>
                {s === "text" ? "Free text" : "Dataset sample"}
              </button>
            ))}
          </div>
          {source === "text" ? (
            <Field label="Input text" hint="Becomes {{input}}.">
              <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste an example input" />
            </Field>
          ) : datasets.isLoading ? <Spinner /> : !dvOptions.length ? (
            <p className="text-sm text-muted">This project has no datasets yet. Use free text, or add a dataset first.</p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Dataset version">
                <Select value={dvId} onChange={(v) => { setDvId(v); setSampleId(""); }} options={dvOptions} />
              </Field>
              <Field label="Find sample by id">
                <Input value={sampleQ} onChange={(e) => setSampleQ(e.target.value)} placeholder="e.g. t0042" />
              </Field>
              <Field label="Sample" className="md:col-span-2"
                hint={samples.data ? `Showing ${samples.data.items.length} of ${samples.data.total}. Sample metadata is merged into the context.` : undefined}>
                {samples.isLoading ? <Spinner /> : (
                  <Select value={sampleId} onChange={setSampleId} placeholder="Choose a sample"
                    options={(samples.data?.items ?? []).map((s) => ({
                      value: s.id,
                      label: `${s.external_id} · ${(s.input?.text ?? s.input?.mime_type ?? s.input?.type ?? "").toString().slice(0, 90)}`,
                    }))} />
                )}
              </Field>
            </div>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Apply configuration (optional)" hint="Uses its output schema and input processor strategy.">
              <Select value={configId} onChange={setConfigId} placeholder="None"
                options={(configs.data ?? []).map((c) => ({ value: c.id, label: c.name }))} />
            </Field>
            <Field label="Processor strategy" hint="Overrides the configuration's strategy for this preview.">
              <Select value={strategy} onChange={setStrategy} placeholder="Default (configuration or auto)"
                options={[{ value: "auto", label: "auto" }, { value: "text", label: "text" }, { value: "vision", label: "vision" }]} />
            </Field>
            <Field label="Metadata JSON (optional)" hint='Available as {{metadata.key}}, e.g. {"channel": "email"}'>
              <Textarea value={metadata} onChange={(e) => setMetadata(e.target.value)} className="min-h-16" placeholder="{}" />
            </Field>
            <Field label="Extra variables JSON (optional)" hint="Overrides any other variable with the same name.">
              <Textarea value={extra} onChange={(e) => setExtra(e.target.value)} className="min-h-16" placeholder="{}" />
            </Field>
          </div>
          {jsonErr && <p className="text-xs text-bad">{jsonErr}</p>}
          <ErrorBox error={render.error} />
          <Button onClick={run} loading={render.isPending}><Eye className="h-4 w-4" /> Render preview</Button>
        </div>
      </Card>

      {!r ? (
        <Empty title="No preview yet">Choose an input and render to see the exact messages a model would receive.</Empty>
      ) : (
        <>
          {r.warnings.length > 0 && (
            <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
              <div className="mb-1 flex items-center gap-1.5 font-medium"><AlertTriangle className="h-3.5 w-3.5" /> Check before using</div>
              <ul className="list-disc pl-5">{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}
          <Card title="Variables" subtitle={`Context keys available: ${r.context_keys.join(", ")}`}>
            {!r.variables.length ? <p className="text-sm text-muted">This version uses no {"{{variables}}"}.</p> : (
              <div className="space-y-1.5">
                {r.variables.map((v) => (
                  <div key={v.name} className="flex flex-wrap items-center gap-2 text-sm">
                    <code className="mono rounded bg-panel-2 px-1.5 py-0.5 text-xs">{`{{${v.name}}}`}</code>
                    <Badge tone={v.resolved ? "good" : "warn"}>{v.resolved ? "resolved" : "empty"}</Badge>
                    {v.source && <span className="text-xs text-muted">from {v.source.replace("_", " ")}</span>}
                    {v.preview && <span className="line-clamp-1 max-w-md text-xs text-muted">= {v.preview}</span>}
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card title="Rendered messages"
            subtitle={`${r.messages.length} messages · ${r.character_count.toLocaleString()} characters · ${r.few_shot_count} few-shot examples · input: ${r.input_modality} · strategy: ${r.strategy}`}
            actions={r.sample ? <Badge tone="info">{r.sample.dataset} v{r.sample.dataset_version} · {r.sample.external_id}</Badge> : undefined}>
            <div className="space-y-2">
              {r.messages.map((m, i) => (
                <div key={i} className={`rounded-lg border p-3 ${m.role === "system" ? "bg-panel-2" : m.role === "assistant" ? "bg-accent-soft/40" : ""}`}>
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted">{m.role}</div>
                  {typeof m.content === "string" ? (
                    <pre className="mono whitespace-pre-wrap break-words text-xs">{m.content || <span className="text-muted">(empty)</span>}</pre>
                  ) : (
                    <div className="space-y-1">{m.content.map((part, j) => part.type === "text"
                      ? <pre key={j} className="mono whitespace-pre-wrap break-words text-xs">{part.text}</pre>
                      : <div key={j} className="flex items-center gap-1 text-xs text-muted"><ImageIcon className="h-3.5 w-3.5" /> image attachment</div>)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Card>
          {r.sample && r.expected_output !== null && r.expected_output !== undefined && (
            <Card title="Expected output (reference)"><Code>{asText(r.expected_output)}</Code></Card>
          )}
        </>
      )}
    </div>
  );
}
