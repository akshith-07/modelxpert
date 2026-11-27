"use client";

import { AlertTriangle, ExternalLink } from "lucide-react";
import { Badge, Button, Code, StatusBadge } from "@/components/ui";
import { ms, num, usd } from "@/lib/format";

export type PlaygroundResult = {
  config_id: string; trace_id: string; status: string; output: unknown; raw_output: string | null;
  latency_ms: number | null; input_tokens: number | null; output_tokens: number | null; cost_usd: number | null;
  error: string | null; eval_results: EvalResult[]; quality_score: number | null;
};

export type EvalResult = { evaluator_id: string; type: string; status: string; score: number | null; details: Record<string, unknown> };

export const outputText = (v: unknown): string =>
  v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v, null, 2);

const DETAIL_KEYS = ["reason", "predicted", "expected", "errors", "incorrect_fields", "missing_fields", "critical_failed", "missing", "checks", "latency_ms", "max_ms", "cost_usd", "max_usd", "matched"];

export function EvalList({ results }: { results: EvalResult[] }) {
  if (!results?.length) return <p className="text-xs text-muted">No evaluators ran.</p>;
  return (
    <ul className="space-y-1.5">
      {results.map((r) => {
        const details = DETAIL_KEYS.filter((k) => r.details?.[k] !== undefined && r.details?.[k] !== null &&
          !(Array.isArray(r.details[k]) && (r.details[k] as unknown[]).length === 0));
        return (
          <li key={r.evaluator_id} className="rounded-lg border px-2.5 py-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <StatusBadge status={r.status} />
              <span className="mono font-medium">{r.evaluator_id}</span>
              <span className="text-muted">{r.type}</span>
              <span className="ml-auto mono text-muted">{r.score === null || r.score === undefined ? "score —" : `score ${r.score.toFixed(3)}`}</span>
            </div>
            {details.length > 0 && (
              <div className="mt-1 space-y-0.5 text-[11px] text-muted">
                {details.map((k) => (
                  <div key={k} className="break-words"><span className="font-medium">{k.replaceAll("_", " ")}:</span>{" "}
                    <span className="mono">{typeof r.details[k] === "string" ? (r.details[k] as string) : JSON.stringify(r.details[k])}</span></div>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ResultCard({ label, config, result, onOpenTrace }: {
  label: string; config: any; result: PlaygroundResult; onOpenTrace: (id: string) => void;
}) {
  const text = outputText(result.output ?? result.raw_output);
  return (
    <section className="flex min-w-0 flex-col rounded-xl border bg-panel">
      <header className="flex items-start justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Badge tone="accent" className="mono">{label}</Badge>
            <span className="truncate text-sm font-semibold">{config?.name ?? result.config_id}</span>
          </div>
          {config && <div className="mt-0.5 truncate text-xs text-muted">{config.model.display_name} ({config.model.provider}) · {config.prompt.template_name} v{config.prompt.version}</div>}
        </div>
        <StatusBadge status={result.status} />
      </header>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <Metric k="Latency" v={ms(result.latency_ms)} />
          <Metric k="Tokens in / out" v={`${num(result.input_tokens)} / ${num(result.output_tokens)}`} />
          <Metric k="Cost" v={usd(result.cost_usd, 6)} warn={result.cost_usd === null && result.status !== "error"} />
          <Metric k="Quality" v={result.quality_score === null || result.quality_score === undefined ? "—" : result.quality_score.toFixed(3)} />
        </dl>
        {result.error && (
          <div className="flex gap-2 rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span className="break-words">{result.error}</span>
          </div>
        )}
        <div>
          <div className="mb-1 text-xs font-medium text-muted">Output</div>
          {text ? <Code className="max-h-72 overflow-y-auto">{text}</Code> : <p className="text-xs text-muted">No output.</p>}
        </div>
        <div>
          <div className="mb-1 text-xs font-medium text-muted">Evaluation</div>
          <EvalList results={result.eval_results} />
        </div>
        <div className="mt-auto flex justify-end">
          <Button size="sm" variant="ghost" onClick={() => onOpenTrace(result.trace_id)}>
            <ExternalLink className="h-3.5 w-3.5" /> Open trace
          </Button>
        </div>
      </div>
    </section>
  );
}

function Metric({ k, v, warn }: { k: string; v: string; warn?: boolean }) {
  return (
    <div className="rounded-lg bg-panel-2 px-2 py-1.5">
      <dt className="text-[11px] text-muted">{k}</dt>
      <dd className={warn ? "mono text-warn" : "mono"}>{v}</dd>
    </div>
  );
}
