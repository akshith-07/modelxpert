"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, DatabaseZap, EyeOff, History, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { TraceDrawer } from "@/components/trace-drawer";
import { Badge, Button, Callout, Card, Code, Field, Segmented, Select, StatusBadge, Textarea, cn } from "@/components/ui";
import { post } from "@/lib/api";
import { ago, ms, usd } from "@/lib/format";
import { inputText, Review, sameValue, show, Taxonomy } from "./types";

export type DraftVersion = { id: string; label: string };

const SCORES: { value: number | null; label: string }[] = [
  { value: null, label: "No score" }, { value: 0, label: "0" }, { value: 0.25, label: "0.25" },
  { value: 0.5, label: "0.5" }, { value: 0.75, label: "0.75" }, { value: 1, label: "1" },
];

export function ReviewDetail({ review, taxonomy, drafts, canDecide, onDecided }: {
  review: Review; taxonomy: Taxonomy | undefined; drafts: DraftVersion[]; canDecide: boolean; onDecided: () => void;
}) {
  const qc = useQueryClient();
  const t = review.trace;
  const [showRaw, setShowRaw] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);

  const initialCorrection = review.corrected_output ?? t?.parsed_output ?? t?.raw_output ?? "";
  const [correct, setCorrect] = useState(review.corrected_output !== null && review.corrected_output !== undefined);
  const [mode, setMode] = useState<"text" | "json">(typeof initialCorrection === "string" ? "text" : "json");
  const [draftText, setDraftText] = useState(show(initialCorrection) === "—" ? "" : show(initialCorrection));
  const [score, setScore] = useState<number | null>(review.score);
  const [reason, setReason] = useState(review.failure_reason ?? "");
  const [note, setNote] = useState("");
  const [pickedVersion, setVersion] = useState("");
  const version = drafts.some((d) => d.id === pickedVersion) ? pickedVersion : drafts[0]?.id ?? "";

  const jsonError = useMemo(() => {
    if (!correct || mode !== "json") return null;
    try { JSON.parse(draftText); return null; } catch (e) { return (e as Error).message; }
  }, [correct, mode, draftText]);

  const hasExpected = t?.expected_output !== null && t?.expected_output !== undefined;
  const matches = hasExpected && sameValue(t?.parsed_output, t?.expected_output);
  const reasonMeta = taxonomy?.failure_reasons.find((r) => r.key === reason);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["reviews"] });

  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") => {
      const body: Record<string, unknown> = { decision, score, note };
      if (reason && (decision === "reject" || reason === "expected_wrong")) body.failure_reason = reason;
      if (correct) body.corrected_output = mode === "json" ? JSON.parse(draftText) : draftText;
      return post<Review>(`/reviews/${review.id}/decide`, body);
    },
    onSuccess: (r) => { toast.success(`Review ${r.status}`); invalidate(); onDecided(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const toDataset = useMutation({
    mutationFn: () => post<{ dataset: string; version: number; sample_count: number }>(`/reviews/${review.id}/to-dataset`, { dataset_version_id: version }),
    onSuccess: (r) => { toast.success(`Added to ${r.dataset} v${r.version} (${r.sample_count} samples)`); invalidate(); qc.invalidateQueries({ queryKey: ["datasets"] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const rejectBlocked = !reason ? "Pick a failure reason to reject" : reason === "other" && !note.trim() ? "Explain 'Other' in the note" : null;
  const approveBlocked = reason && reason !== "expected_wrong" ? "Clear the failure reason to approve (or choose 'Expected output is wrong')" : null;
  const corrBlocked: string | null = !correct ? null
    : jsonError ? "Fix the JSON in the corrected output" : !draftText.trim() ? "Corrected output is empty" : null;
  const alreadyAdded = review.history.some((h) => h.action === "added_to_dataset" && h.sample_id);

  if (!t) return <Callout tone="warn" title="Trace not found">The trace for this review no longer exists.</Callout>;

  return (
    <div className="space-y-4">
      <Card
        title={<span className="flex flex-wrap items-center gap-2">Review <span className="mono text-xs text-muted">{review.id}</span> <StatusBadge status={review.status} /></span>}
        subtitle={<span>Queued {ago(review.created_at)} · reason: {review.reason}{review.reviewer_name && ` · reviewed by ${review.reviewer_name} ${ago(review.reviewed_at)}`}</span>}
        actions={review.blind
          ? <Badge tone="accent"><EyeOff className="h-3 w-3" /> Blind review</Badge>
          : <Button size="sm" variant="secondary" onClick={() => setTraceOpen(true)}>Open full trace</Button>}>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted">Automatic evaluation:</span> <StatusBadge status={t.status} />
          {t.quality_score != null && <Badge>quality {t.quality_score.toFixed(3)}</Badge>}
          <Badge>{t.source}</Badge>
          {Object.entries(t.sample_meta ?? {}).slice(0, 6).map(([k, v]) => <Badge key={k}><span className="mono">{k}</span>: {String(v)}</Badge>)}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 rounded-[12px] border border-dashed bg-panel-2/50 p-3.5 sm:grid-cols-4">
          <Info k="Configuration" v={t.config?.name ?? "—"} hidden={review.blind} />
          <Info k="Model" v={t.config ? `${t.config.model} (${t.config.provider})` : "—"} hidden={review.blind} />
          <Info k="Prompt" v={t.config ? `${t.config.prompt_name} v${t.config.prompt_version}` : "—"} hidden={review.blind} />
          <Info k="Variant" v={t.variant_key ?? "—"} mono hidden={review.blind} />
          <Info k="Experiment" v={t.experiment_name ?? "—"} hidden={review.blind} />
          <Info k="Latency" v={ms(t.latency_ms)} mono hidden={review.blind} />
          <Info k="Cost" v={usd(t.cost_usd, 6)} mono hidden={review.blind} warn={t.cost_usd == null} />
          <Info k="Tokens in/out" v={`${t.input_tokens ?? "—"} / ${t.output_tokens ?? "—"}`} mono hidden={review.blind} />
        </div>
      </Card>

      <Card title="Input">
        <Code className="max-h-64 overflow-y-auto">{inputText(t.input_payload)}</Code>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Model output"
          actions={<Segmented size="sm" label="Output view" value={showRaw ? "raw" : "parsed"} onChange={(v) => setShowRaw(v === "raw")}
            options={[{ value: "parsed", label: "Parsed" }, { value: "raw", label: "Raw" }]} />}>
          {t.error && <Code className="mb-2 text-bad">{t.error}</Code>}
          <Code className="max-h-72 overflow-y-auto">{showRaw ? (t.raw_output ?? "—") : show(t.parsed_output)}</Code>
        </Card>
        <Card title="Expected output"
          actions={!hasExpected ? <Badge>no reference</Badge> : matches ? <Badge tone="good">matches output</Badge> : <Badge tone="bad">differs from output</Badge>}>
          <Code className="max-h-72 overflow-y-auto">{hasExpected ? show(t.expected_output) : "This input has no expected output. Judge the output on its own merits."}</Code>
        </Card>
      </div>

      <Card title="Evaluation results" subtitle="From the evaluation suite when the trace was recorded. Unknown results are not counted as passes or failures.">
        {!(t.eval_results ?? []).length ? <p className="text-sm text-muted">No evaluator results were recorded for this trace.</p> : (
          <div className="space-y-2">
            {(t.eval_results ?? []).map((r) => (
              <details key={r.evaluator_id} className="rounded-[12px] border bg-panel-2 p-3 transition hover:border-border-strong">
                <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-sm">
                  <StatusBadge status={r.status} /><span className="mono text-[12.5px] font-medium">{r.evaluator_id}</span>
                  <span className="text-xs text-muted">{r.type}</span>{r.score != null && <Badge>score {r.score}</Badge>}
                </summary>
                <Code className="mt-2">{JSON.stringify(r.details, null, 2)}</Code>
              </details>
            ))}
          </div>
        )}
      </Card>

      {canDecide ? (
        <Card title={review.status === "pending" ? "Your decision" : "Change decision"}
          subtitle="Decisions are recorded with your name and time. The trace itself is never edited; corrections are stored on the review.">
          <div className="space-y-4">
            <div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="accent-accent" checked={correct} onChange={(e) => setCorrect(e.target.checked)} />
                Provide a corrected output
              </label>
              {correct && (
                <div className="mt-2 space-y-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-muted">Format</span>
                    <Segmented size="sm" label="Corrected output format" value={mode} onChange={setMode}
                      options={[{ value: "text", label: "TEXT" }, { value: "json", label: "JSON" }]} />
                  </div>
                  <Textarea value={draftText} onChange={(e) => setDraftText(e.target.value)} rows={6} aria-label="Corrected output" />
                  {jsonError && <p className="text-xs text-bad">Invalid JSON: {jsonError}</p>}
                </div>
              )}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Failure reason" hint={reasonMeta?.description ?? "Required when rejecting."}>
                <Select value={reason} onChange={setReason} placeholder="None"
                  options={(taxonomy?.failure_reasons ?? []).map((r) => ({ value: r.key, label: r.label }))} />
              </Field>
              <Field label="Score (0 = unusable, 1 = perfect)">
                <Segmented label="Score" value={String(score)} onChange={(v) => setScore(SCORES.find((s) => String(s.value) === v)?.value ?? null)}
                  options={SCORES.map((s) => ({ value: String(s.value), label: s.label }))} />
              </Field>
            </div>
            <Field label="Note (optional)">
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="min-h-0 font-sans" maxLength={2000} />
            </Field>
            <div className="flex flex-wrap items-center gap-2 border-t pt-4">
              <Button onClick={() => decide.mutate("approve")} loading={decide.isPending && decide.variables === "approve"}
                disabled={!!approveBlocked || !!corrBlocked} title={approveBlocked ?? corrBlocked ?? undefined}><Check className="h-4 w-4" /> Approve</Button>
              <Button variant="danger" onClick={() => decide.mutate("reject")} loading={decide.isPending && decide.variables === "reject"}
                disabled={!!rejectBlocked || !!corrBlocked} title={rejectBlocked ?? corrBlocked ?? undefined}><X className="h-4 w-4" /> Reject</Button>
              <span className="text-xs text-muted">{approveBlocked ?? rejectBlocked ?? corrBlocked ?? ""}</span>
            </div>
          </div>
        </Card>
      ) : (
        <Callout tone="info">You need the reviewer role or higher to record decisions.</Callout>
      )}

      {canDecide && (
        <Card title="Add to a dataset" subtitle="Saves the input with the corrected output (or the approved model output) as a new sample in a draft dataset version.">
          {review.status === "pending" ? <p className="text-sm text-muted">Approve or reject this output first.</p>
            : !drafts.length ? (
              <p className="text-sm text-muted">No draft dataset versions in this project. Frozen versions cannot change; create a new version in{" "}
                <Link href="/datasets" className="text-accent hover:underline">Datasets</Link>.</p>
            ) : (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Draft version" className="min-w-56 flex-1">
                  <Select value={version} onChange={setVersion} options={drafts.map((d) => ({ value: d.id, label: d.label }))} />
                </Field>
                <Button variant="secondary" onClick={() => toDataset.mutate()} loading={toDataset.isPending}
                  disabled={!version || (review.status === "rejected" && review.corrected_output == null)}
                  title={review.status === "rejected" && review.corrected_output == null ? "Rejected outputs need a corrected output first" : undefined}>
                  <DatabaseZap className="h-4 w-4" /> Add sample
                </Button>
                {review.status === "rejected" && review.corrected_output == null &&
                  <p className="w-full text-xs text-muted">Rejected outputs need a saved corrected output before they can become a sample.</p>}
                {alreadyAdded && <p className="w-full text-xs text-muted">Already added to at least one dataset version (see history).</p>}
              </div>
            )}
        </Card>
      )}

      <Card title={<span className="flex items-center gap-1.5"><History className="h-4 w-4" /> History</span>}>
        {!review.history.length ? <p className="text-sm text-muted">No activity recorded yet.</p> : (
          <ol className="space-y-2 text-sm">
            {[...review.history].reverse().map((h, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-l-2 pl-3">
                <span className="font-medium">{h.action === "decide" ? `Marked ${h.decision}` : h.action === "added_to_dataset" ? `Added to ${h.dataset}` : h.action === "queued" ? "Queued" : h.action}</span>
                <span className="text-xs text-muted">{h.by_name ?? "system"} · {ago(h.at)}</span>
                {h.failure_reason && <Badge tone="bad">{h.failure_reason}</Badge>}
                {h.score != null && <Badge>score {h.score}</Badge>}
                {h.corrected && <Badge tone="info">corrected</Badge>}
                {h.expected_origin && <Badge>{h.expected_origin.replaceAll("_", " ")}</Badge>}
                {(h.note || h.reason) && <span className="w-full text-xs text-muted">{h.note || h.reason}</span>}
              </li>
            ))}
          </ol>
        )}
      </Card>
      {!review.blind && <TraceDrawer id={traceOpen ? t.id : null} onClose={() => setTraceOpen(false)} />}
    </div>
  );
}

function Info({ k, v, mono, hidden, warn }: { k: string; v: string; mono?: boolean; hidden?: boolean; warn?: boolean }) {
  return (
    <div className="min-w-0">
      <small className="block text-[11.5px] text-muted">{k}</small>
      {hidden ? <span className="text-xs italic text-muted">hidden in blind review</span>
        : <b className={cn("block text-[13px] font-medium break-words", mono && "mono text-[12.5px]", warn && "text-warn")}>{v}</b>}
    </div>
  );
}
