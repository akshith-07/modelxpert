"use client";

import { useMutation } from "@tanstack/react-query";
import { FlaskConical } from "lucide-react";
import { useState } from "react";
import { EvalList } from "@/components/playground/result-card";
import { Badge, Button, Callout, Card, ErrorBox, Field, IconTile, Input, Segmented, StatusBadge, Textarea } from "@/components/ui";
import { post } from "@/lib/api";

type DryRunResult = {
  parsed_output: unknown; parse_error: string | null; results: any[]; success: boolean | null; quality_score: number | null;
  status: string; unknown_evaluations: number; needs_review: boolean; note: string;
};

const loose = (t: string): unknown => {
  if (!t.trim()) return null;
  try { return JSON.parse(t); } catch { return t; }
};

/** Runs the suite being edited against a pasted output. No model, judge or webhook call is made. */
export function DryRun({ projectId, suite, canRun }: { projectId: string; suite: Record<string, unknown>; canRun: boolean }) {
  const [output, setOutput] = useState("");
  const [format, setFormat] = useState("text");
  const [expected, setExpected] = useState("");
  const [latency, setLatency] = useState("");
  const [cost, setCost] = useState("");
  const run = useMutation({
    mutationFn: () => post<DryRunResult>(`/projects/${projectId}/suites/dry-run`, {
      suite, output_text: output, response_format: format, expected_output: loose(expected),
      latency_ms: latency === "" ? null : Math.round(Number(latency)), cost_usd: cost === "" ? null : Number(cost),
    }),
  });
  const r = run.data;
  return (
    <Card title={<span className="flex items-center gap-2.5"><IconTile icon={FlaskConical} size="sm" /> Try the suite</span>}
      subtitle="Paste an output to see how the current (unsaved) evaluators score it. Nothing is saved; the judge model and webhooks are not called and report unknown.">
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Model output"><Textarea value={output} onChange={(e) => setOutput(e.target.value)} placeholder="billing" /></Field>
        <Field label="Expected output (optional)" hint="JSON is parsed; anything else is text"><Textarea value={expected} onChange={(e) => setExpected(e.target.value)} placeholder="billing" /></Field>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div>
          <span className="mb-1.5 block text-[12.5px] font-medium text-text-2">Response format</span>
          <Segmented label="Response format" value={format} onChange={setFormat} className="h-9 items-center"
            options={[{ value: "text", label: "text" }, { value: "json", label: "json", title: "Parsed like a JSON configuration" }]} />
          {format === "json" && <span className="mt-1.5 block text-xs text-muted">Parsed like a JSON configuration</span>}
        </div>
        <Field label="Latency (ms, optional)"><Input type="number" min={0} value={latency} onChange={(e) => setLatency(e.target.value)} placeholder="unknown" /></Field>
        <Field label="Cost (USD, optional)"><Input type="number" min={0} step="any" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="unknown" /></Field>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Button variant="secondary" disabled={!canRun || !output.trim()} loading={run.isPending} onClick={() => run.mutate()}
          title={!canRun ? "Requires the engineer role" : undefined}>Run dry run</Button>
        {!canRun && <span className="text-xs text-muted">Requires the engineer role.</span>}
      </div>
      {run.error && <div className="mt-3"><ErrorBox error={run.error} /></div>}
      {r && (
        <div className="mt-4 space-y-3 border-t pt-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">Outcome</span><StatusBadge status={r.status} />
            <Badge className="mono">quality {r.quality_score === null ? "—" : r.quality_score.toFixed(3)}</Badge>
            {r.unknown_evaluations > 0 && <Badge tone="warn">{r.unknown_evaluations} unknown</Badge>}
            {r.parse_error && <Badge tone="bad">{r.parse_error}</Badge>}
          </div>
          <EvalList results={r.results} />
          {r.note && <Callout tone="info" className="text-xs">{r.note}</Callout>}
        </div>
      )}
    </Card>
  );
}
