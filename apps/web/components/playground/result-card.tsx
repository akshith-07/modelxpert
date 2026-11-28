"use client";

import { ExternalLink } from "lucide-react";
import { Badge, Button, Callout, Code, cn, IconTile, SectionLabel, StatusBadge } from "@/components/ui";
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
          <li key={r.evaluator_id} className="rounded-[12px] border bg-panel-2 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <StatusBadge status={r.status} />
              <span className="mono font-medium">{r.evaluator_id}</span>
              <span className="text-muted">{r.type}</span>
              <span className="ml-auto mono tabular text-muted">{r.score === null || r.score === undefined ? "score —" : `score ${r.score.toFixed(3)}`}</span>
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
  const modelName: string = config?.model?.display_name ?? config?.name ?? result.config_id ?? "?";
  const costUnknown = result.cost_usd === null && result.status !== "error";
  return (
    <section className="flex min-w-0 flex-col rounded-[14px] border bg-panel p-5 shadow-card">
      <header className="flex items-start gap-3">
        <IconTile tone="accent">{modelName.trim().charAt(0).toUpperCase()}</IconTile>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Badge tone="accent" className="mono">{label}</Badge>
            <span className="truncate text-[13.5px] font-semibold">{config?.name ?? result.config_id}</span>
          </div>
          {config && <div className="mt-0.5 truncate text-xs text-muted"><span className="mono">{config.model.display_name}</span> ({config.model.provider}) · {config.prompt.template_name} v{config.prompt.version}</div>}
        </div>
      </header>

      <div className="mt-3">
        {text ? <Code className="max-h-72 min-h-16 overflow-y-auto">{text}</Code>
          : <div className="mono min-h-16 rounded-[12px] border bg-bg-elev p-3.5 text-[12.5px] text-muted">No output.</div>}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
        <StatusBadge status={result.status} />
        <span className="mono tabular" title="Latency">{ms(result.latency_ms)}</span>
        <span className={cn("mono tabular", costUnknown && "text-warn")} title="Cost">{result.cost_usd === null ? "cost unknown" : usd(result.cost_usd, 6)}</span>
        <span className="mono tabular" title="Tokens in / out">{num(result.input_tokens)} / {num(result.output_tokens)} tok</span>
        <span className="mono tabular" title="Quality score">quality {result.quality_score === null || result.quality_score === undefined ? "—" : result.quality_score.toFixed(3)}</span>
      </div>

      {result.error && <Callout tone="bad" className="mt-3"><span className="break-words">{result.error}</span></Callout>}

      <div className="mt-4">
        <SectionLabel>Evaluation</SectionLabel>
        <EvalList results={result.eval_results} />
      </div>
      <div className="mt-auto flex justify-end pt-3">
        <Button size="sm" variant="ghost" onClick={() => onOpenTrace(result.trace_id)}>
          <ExternalLink className="h-3.5 w-3.5" /> Open trace
        </Button>
      </div>
    </section>
  );
}
