"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { FileText, FileUp, Info, Play, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { DiffView } from "@/components/playground/diff";
import { outputText, PlaygroundResult, ResultCard } from "@/components/playground/result-card";
import { SaveSample } from "@/components/playground/save-sample";
import { can, useProject } from "@/components/project-context";
import { TraceDrawer } from "@/components/trace-drawer";
import { Badge, Button, Callout, Card, cn, Empty, ErrorBox, Field, IconTile, PageHeader, Segmented, Select, Spinner, Textarea, Tile } from "@/components/ui";
import { api, post, upload } from "@/lib/api";

const MAX_CONFIGS = 6;
const LABELS = ["A", "B", "C", "D", "E", "F"];

type InputMode = "text" | "json" | "file";
type Uploaded = { id: string; filename: string; mime_type: string; size: number };
type RunResponse = { paired_comparison: boolean; sent_to_flagsmith: boolean; results: PlaygroundResult[] };
type RunSnapshot = { input: Record<string, unknown>; expected: unknown; metadata: Record<string, unknown>; configIds: string[]; data: RunResponse };

function parseJsonLoose(text: string): unknown {
  const t = text.trim();
  if (!t) return undefined;
  try { return JSON.parse(t); } catch { return t; }
}

function parseJsonStrict(text: string): { value?: unknown; error?: string } {
  const t = text.trim();
  if (!t) return {};
  try { return { value: JSON.parse(t) }; } catch (e) { return { error: (e as Error).message }; }
}

const fileKind = (mime: string) => (mime.startsWith("image/") ? "image" : "document");
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export default function Playground() {
  const { project, me } = useProject();
  const pid = project?.id;
  const canRun = can(me?.role, "engineer");
  const configs = useQuery({ queryKey: ["configs", pid], enabled: !!pid, queryFn: () => api<any[]>(`/projects/${pid}/configs`) });
  const suites = useQuery({ queryKey: ["suites", pid], enabled: !!pid, queryFn: () => api<any[]>(`/projects/${pid}/suites`) });
  const models = useQuery({ queryKey: ["models"], queryFn: () => api<any[]>("/models") });
  const cfgById = useMemo(() => Object.fromEntries((configs.data ?? []).map((c) => [c.id, c])), [configs.data]);

  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<InputMode>("text");
  const [text, setText] = useState("");
  const [jsonText, setJsonText] = useState("");
  const [file, setFile] = useState<Uploaded | null>(null);
  const [uploading, setUploading] = useState(false);
  const [expectedText, setExpectedText] = useState("");
  const [metaText, setMetaText] = useState("");
  const [suiteId, setSuiteId] = useState<string | null>(null);
  const [run, setRun] = useState<RunSnapshot | null>(null);
  const [trace, setTrace] = useState<string | null>(null);
  const [diffA, setDiffA] = useState(0);
  const [diffB, setDiffB] = useState(1);

  // The project default is only used when it is still one of the project's suites.
  const defaultSuite = (suites.data ?? []).some((s) => s.id === project?.default_suite_id) ? (project?.default_suite_id ?? "") : "";
  const effectiveSuite = suiteId ?? defaultSuite;
  const suite = (suites.data ?? []).find((s) => s.id === effectiveSuite);
  const judge = suite?.judge_model_id ? (models.data ?? []).find((m) => m.id === suite.judge_model_id) : null;
  const judgeClash = judge ? selected.filter((id) => cfgById[id]?.model_id === judge.id) : [];

  const structured = parseJsonStrict(jsonText);
  const meta = parseJsonStrict(metaText);
  const metaError = meta.error ?? (meta.value !== undefined && (typeof meta.value !== "object" || Array.isArray(meta.value) || meta.value === null) ? "Metadata must be a JSON object" : undefined);

  const input: Record<string, unknown> | null =
    mode === "text" ? (text.trim() ? { type: "text", text } : null)
      : mode === "json" ? (structured.value !== undefined ? { type: "structured", structured_data: structured.value } : null)
        : file ? { type: fileKind(file.mime_type), mime_type: file.mime_type, file_id: file.id } : null;

  const visionMissing = input?.type === "image" ? selected.filter((id) => !(cfgById[id]?.model.capabilities ?? []).includes("vision")) : [];

  const blockers: string[] = [];
  if (!selected.length) blockers.push("Pick at least one configuration.");
  if (!input) blockers.push(mode === "file" ? "Upload a file." : mode === "json" ? "Enter valid JSON input." : "Enter an input.");
  if (mode === "json" && structured.error) blockers.push(`Input JSON: ${structured.error}`);
  if (metaError) blockers.push(metaError);
  if (suites.isLoading) blockers.push("Loading evaluation suites…");

  const toggle = (id: string) => setSelected((s) => s.includes(id) ? s.filter((x) => x !== id)
    : s.length >= MAX_CONFIGS ? (toast.error(`Compare at most ${MAX_CONFIGS} configurations at once`), s) : [...s, id]);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 50 * 1024 * 1024) { toast.error("File too large (50 MB max)"); return; }
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", f);
      setFile(await upload<Uploaded>("/files", form));
    } catch (e) { toast.error((e as Error).message); } finally { setUploading(false); }
  };

  const exec = useMutation({
    mutationFn: async () => {
      const expected = parseJsonLoose(expectedText);
      const metadata = (meta.value as Record<string, unknown> | undefined) ?? {};
      const body = { config_ids: selected, input: input!, expected_output: expected ?? null, metadata, suite_id: effectiveSuite || null };
      const data = await post<RunResponse>(`/projects/${pid}/playground`, body);
      return { input: input!, expected, metadata, configIds: [...selected], data } as RunSnapshot;
    },
    onSuccess: (snap) => { setRun(snap); setDiffA(0); setDiffB(snap.configIds.length > 1 ? 1 : 0); },
  });

  if (!project) return <Spinner />;
  const list = configs.data ?? [];
  const results = run?.data.results ?? [];

  return (
    <div>
      <PageHeader title="Playground"
        description={`Run one input on up to ${MAX_CONFIGS} configurations side by side to explore outputs, latency, tokens, cost and evaluation before you design an experiment.`} />

      <Callout tone="warn" icon={Info} className="mb-4" title="Paired comparison, not an experiment. Nothing is sent to Flagsmith.">
        Every selected configuration answers the same hand-picked input. Results are stored as playground traces, are never randomized and never count as experiment evidence. To decide between configurations, run an <Link href="/experiments/new">experiment</Link>.
      </Callout>

      <div className="grid gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-2" title="Configurations" subtitle={`${selected.length} of ${MAX_CONFIGS} selected · each is one immutable model + prompt version`}
          actions={selected.length > 0 ? <Button size="sm" variant="ghost" onClick={() => setSelected([])}>Clear</Button> : undefined}>
          {configs.isLoading ? <Spinner /> : configs.error ? <ErrorBox error={configs.error} /> : !list.length ? (
            <Empty title="No configurations yet" action={<Link className="text-sm text-accent" href="/configurations">Create a configuration</Link>}>A configuration pairs a model with a published prompt version.</Empty>
          ) : (
            <ul className="-mx-1 max-h-[26rem] space-y-2 overflow-y-auto px-1 py-1">
              {list.map((c) => {
                const idx = selected.indexOf(c.id);
                const on = idx >= 0;
                return (
                  <li key={c.id}>
                    <Tile active={on} onClick={() => toggle(c.id)} className="flex items-start gap-3 px-3 py-2.5">
                      <span aria-hidden="true" className={cn("mt-0.5 grid h-5 w-5 flex-none place-items-center rounded-[6px] text-[11px] font-semibold",
                        on ? "bg-accent text-white" : "border border-border-strong bg-panel")}>{on ? LABELS[idx] : ""}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium">{c.name}</span>
                        <span className="block truncate text-xs text-muted"><span className="mono">{c.model.display_name}</span> ({c.model.provider}) · {c.prompt.template_name} v{c.prompt.version}{c.prompt.status !== "published" ? ` (${c.prompt.status})` : ""}</span>
                      </span>
                      <span className="flex shrink-0 flex-wrap justify-end gap-1">
                        {c.response_format === "json" && <Badge tone="info">json</Badge>}
                        {(c.model.capabilities ?? []).includes("vision") && <Badge>vision</Badge>}
                      </span>
                    </Tile>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card className="xl:col-span-3" title="Input"
          actions={<Segmented label="Input type" size="sm" value={mode} onChange={setMode} options={[
            { value: "text", label: "Text" }, { value: "json", label: "Structured JSON" }, { value: "file", label: "File" },
          ]} />}>
          {mode === "text" && <Textarea className="min-h-36" value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the input exactly as your users would send it" />}
          {mode === "json" && <>
            <Textarea className="min-h-36" value={jsonText} onChange={(e) => setJsonText(e.target.value)} placeholder='{"customer": "…", "message": "…"}' />
            {structured.error && <p className="mt-1 text-xs text-bad">Invalid JSON: {structured.error}</p>}
          </>}
          {mode === "file" && (
            <div>
              {file ? (
                <Tile className="flex items-center gap-3 text-sm">
                  <IconTile icon={FileText} />
                  <div className="min-w-0 flex-1"><div className="truncate font-medium">{file.filename}</div><div className="text-xs text-muted"><span className="mono">{file.mime_type}</span> · {kb(file.size)} · sent as {fileKind(file.mime_type)}</div></div>
                  <Button size="sm" variant="ghost" onClick={() => setFile(null)}><X className="h-3.5 w-3.5" /> Remove</Button>
                </Tile>
              ) : (
                <label style={{ backgroundImage: "repeating-linear-gradient(-45deg, transparent 0 10px, var(--grid) 10px 11px)" }}
                  className={cn("flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[14px] border-[1.5px] border-dashed border-border-strong px-6 py-[26px] text-center text-sm transition-colors hover:border-accent hover:bg-accent-soft focus-within:border-accent",
                    (!canRun || uploading) && "pointer-events-none opacity-60")}>
                  {uploading ? <Spinner label="Uploading…" /> : <><FileUp className="h-7 w-7 text-accent" /><b className="text-[14px] font-semibold">Upload a PDF, image, Word, spreadsheet, JSON or text file</b><span className="text-xs text-muted">50 MB max</span></>}
                  <input type="file" className="hidden" disabled={!canRun || uploading} onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
                </label>
              )}
              {visionMissing.length > 0 && <Callout tone="warn" className="mt-3">Images need a vision-capable model. These configurations will return a capability error instead of switching models: {visionMissing.map((id) => cfgById[id]?.name).join(", ")}.</Callout>}
            </div>
          )}

          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <Field label="Expected output (optional)" hint="JSON is parsed; anything else is compared as text">
              <Textarea value={expectedText} onChange={(e) => setExpectedText(e.target.value)} placeholder="billing" />
            </Field>
            <Field label="Metadata (optional JSON object)" hint={metaError ? <span className="text-bad">{metaError}</span> : "Available to prompt templates, kept if you save the sample"}>
              <Textarea value={metaText} onChange={(e) => setMetaText(e.target.value)} placeholder='{"category": "billing"}' />
            </Field>
          </div>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <Field label="Evaluation suite" hint={suites.error ? <span className="text-bad">Could not load suites: {(suites.error as Error).message}</span> : suite ?`${suite.evaluators.length} evaluator(s)${suite.id === project.default_suite_id ? " · project default" : ""}` : "Outputs are not evaluated"}>
              <Select value={effectiveSuite} onChange={(v) => setSuiteId(v)} placeholder="No evaluation"
                options={(suites.data ?? []).map((s) => ({ value: s.id, label: s.name }))} />
            </Field>
          </div>
          {judge && (judgeClash.length ? (
            <Callout tone="warn" className="mt-3">
              This suite calls the judge model <span className="mono">{judge.display_name}</span> for LLM-as-a-judge evaluators. It is also the model of {judgeClash.map((id) => cfgById[id]?.name).join(", ")}: a model grading its own output is biased, so treat those scores with care.
            </Callout>
          ) : (
            <p className="mt-2 text-xs text-muted">This suite calls the judge model <span className="mono">{judge.display_name}</span> for LLM-as-a-judge evaluators.</p>
          ))}

          <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4">
            <Button disabled={!canRun || blockers.length > 0} loading={exec.isPending} onClick={() => exec.mutate()}
              title={!canRun ? "Requires the engineer role" : blockers[0]}>
              <Play className="h-4 w-4" /> Run {selected.length > 1 ? `${selected.length} configurations` : "comparison"}
            </Button>
            {!canRun ? <span className="text-xs text-muted">Running the playground requires the engineer role.</span>
              : blockers.length > 0 ? <span className="text-xs text-muted">{blockers[0]}</span>
                : <span className="text-xs text-muted">Makes exactly one model call per configuration{judge ? ", plus judge calls" : ""}.</span>}
          </div>
          {exec.error && <div className="mt-3"><ErrorBox error={exec.error} /></div>}
        </Card>
      </div>

      <div className="mt-4">
        {exec.isPending ? <Spinner label={`Running ${selected.length} configuration(s)…`} /> : !run ? (
          <Empty title="No results yet">Pick configurations, enter an input and run. Each output appears here with its latency, tokens, cost and evaluation.</Empty>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <Badge tone="info">paired comparison</Badge><Badge>sent to Flagsmith: no</Badge>
              <span>{results.length} result(s) stored as playground traces.</span>
            </div>
            <div className={cn("grid gap-4", results.length > 1 && "md:grid-cols-2", results.length > 2 && "xl:grid-cols-3")}>
              {results.map((r, i) => <ResultCard key={r.trace_id ?? i} label={LABELS[i]} config={cfgById[r.config_id]} result={r} onOpenTrace={setTrace} />)}
            </div>
            {results.length > 1 && (
              <Card title="Output diff" subtitle="Word-level differences between two outputs (JSON is compared pretty-printed)."
                actions={<div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted">A</span>
                  <Select className="w-44" value={String(diffA)} onChange={(v) => setDiffA(Number(v))} options={results.map((r, i) => ({ value: String(i), label: `${LABELS[i]} · ${cfgById[r.config_id]?.name ?? r.config_id}` }))} />
                  <span className="text-muted">vs B</span>
                  <Select className="w-44" value={String(diffB)} onChange={(v) => setDiffB(Number(v))} options={results.map((r, i) => ({ value: String(i), label: `${LABELS[i]} · ${cfgById[r.config_id]?.name ?? r.config_id}` }))} />
                </div>}>
                {diffA === diffB ? <p className="text-sm text-muted">Choose two different outputs to compare.</p>
                  : <DiffView a={outputText(results[diffA]?.output ?? results[diffA]?.raw_output)} b={outputText(results[diffB]?.output ?? results[diffB]?.raw_output)} />}
              </Card>
            )}
            <SaveSample projectId={project.id} input={run.input} expected={run.expected} metadata={run.metadata} canEdit={canRun} />
          </div>
        )}
      </div>
      <TraceDrawer id={trace} onClose={() => setTrace(null)} />
    </div>
  );
}
