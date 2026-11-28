"use client";

import { useQuery } from "@tanstack/react-query";
import { EyeOff, X } from "lucide-react";
import { ReactNode, useEffect } from "react";
import { api } from "@/lib/api";
import { ms, usd } from "@/lib/format";
import { Badge, Code, ErrorBox, SectionLabel, Spinner, StatusBadge, cn } from "./ui";

const HIDDEN = "hidden in blind review";

export function TraceDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ["trace", id], queryFn: () => api<any>(`/traces/${id}`), enabled: !!id });
  useEffect(() => {
    if (!id) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [id, onClose]);
  if (!id) return null;
  const t = q.data;
  const blind = !!t?.blind;
  const timings: [string, number][] = t?.timings ? Object.entries(t.timings as Record<string, number>) : [];

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-[rgba(5,6,10,.55)] backdrop-blur-[4px] transition-opacity duration-200 starting:opacity-0" onClick={onClose} aria-hidden="true" />
      <aside role="dialog" aria-modal="true" aria-label="Trace detail"
        className="absolute top-0 right-0 flex h-dvh w-[min(640px,100vw)] flex-col border-l bg-bg-elev shadow-pop transition-transform duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] starting:translate-x-full">
        <div className="sticky top-0 z-[1] flex items-center gap-2.5 border-b bg-bg-elev px-5 py-4">
          <span className="mono min-w-0 truncate text-[13px]">{id}</span>
          {t && <StatusBadge status={t.status} />}
          {blind && <Badge tone="accent"><EyeOff className="h-3 w-3" /> Blind review</Badge>}
          <span className="flex-1" />
          <button onClick={onClose} aria-label="Close" className="grid h-8 w-8 flex-none place-items-center rounded-lg text-muted hover:bg-panel-2 hover:text-text"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {q.error ? <div className="p-5"><ErrorBox error={q.error} /></div> : !t ? <Spinner /> : (
            <div className="grid gap-[18px] p-5 text-sm">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <KV k="Source" v={t.source} />
                <KV k="Routing" v={t.routing} hidden={blind} />
                <KV k="Identity" v={t.identity} mono hidden={blind} />
                <KV k="Variant" v={t.variant_key} mono hidden={blind} />
                <KV k="Configuration" v={t.config ? t.config.name : null} hidden={blind} />
                <KV k="Model" v={t.config ? `${t.config.model} (${t.config.provider})` : null} hidden={blind} />
                <KV k="Prompt" v={t.config ? `${t.config.prompt_name} v${t.config.prompt_version}` : null} hidden={blind} />
                <KV k="Latency" v={ms(t.latency_ms)} mono hidden={blind} />
                <KV k="Tokens in/out" v={`${t.input_tokens ?? "—"} / ${t.output_tokens ?? "—"}`} mono hidden={blind} />
                <KV k="Cost" v={usd(t.cost_usd, 6)} mono hidden={blind} tone={t.cost_usd == null ? "warn" : undefined} />
                <KV k="Retries" v={String(t.retries)} mono />
                <KV k="Judge calls" v={`${t.judge_calls}${t.judge_cost_usd != null ? ` (${usd(t.judge_cost_usd, 6)})` : ""}`} mono />
                <KV k="Quality score" v={t.quality_score == null ? "—" : t.quality_score.toFixed(3)} mono />
              </div>

              {timings.length > 0 ? (
                <Section title="Timeline"><Waterfall timings={timings} latency={t.latency_ms} /></Section>
              ) : blind ? (
                <Section title="Timeline"><p className="text-xs text-muted">Timing breakdown is {HIDDEN} (it can identify the provider).</p></Section>
              ) : null}

              {t.error && <Section title="Error"><Code className="text-bad">{t.error}</Code></Section>}
              <Section title="Input"><Code>{t.input_payload?.text ?? JSON.stringify(t.input_payload, null, 2)}</Code></Section>
              <Section title="Rendered prompt"><Code>{(t.rendered_prompt ?? []).map((m: any) => `[${m.role}]\n${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`).join("\n\n")}</Code></Section>
              <Section title="Model output"><Code>{t.raw_output ?? "—"}</Code></Section>
              <Section title="Parsed output vs expected">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <div className="mb-1 text-[11.5px] text-muted">Parsed output</div>
                    <Code>{typeof t.parsed_output === "string" ? t.parsed_output : JSON.stringify(t.parsed_output, null, 2)}</Code>
                  </div>
                  <div className="min-w-0">
                    <div className="mb-1 text-[11.5px] text-muted">Expected output</div>
                    <Code>{t.expected_output == null ? "—" : typeof t.expected_output === "string" ? t.expected_output : JSON.stringify(t.expected_output, null, 2)}</Code>
                  </div>
                </div>
              </Section>

              <Section title="Evaluations">
                {!(t.eval_results ?? []).length ? <p className="text-xs text-muted">No evaluator results were recorded for this trace.</p> : (
                  <div className="grid gap-2">{(t.eval_results ?? []).map((r: any) => (
                    <div key={r.evaluator_id} className="rounded-[12px] border bg-panel-2 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge status={r.status} /><span className="mono text-[12.5px] font-medium">{r.evaluator_id}</span>
                        <span className="text-xs text-muted">{r.type}</span>{r.score != null && <Badge>score {r.score}</Badge>}
                      </div>
                      <Code className="mt-2">{JSON.stringify(r.details, null, 2)}</Code>
                    </div>))}
                  </div>
                )}
              </Section>

              <Section title="Flagsmith events">
                <div className="grid gap-1.5">
                  {(t.events ?? []).map((e: any) => (
                    <div key={e.id} className="flex min-w-0 items-center gap-2 text-[12.5px]">
                      <StatusBadge status={e.status} />
                      <span className="mono min-w-0 truncate" title={e.event}>{e.event}</span>
                      {blind ? <span className="text-xs text-muted">value {HIDDEN}</span>
                        : <span className="mono min-w-0 truncate text-muted">{e.value_text ?? e.value ?? ""}</span>}
                      <span className="flex-1" />
                      <span className="tabular whitespace-nowrap text-muted">attempts {e.attempts}</span>
                    </div>))}
                  {(!t.events || t.events.length === 0) && <p className="text-xs text-muted">No experiment events (playground and direct runs are never sent to Flagsmith).</p>}
                </div>
              </Section>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

/** Sequential phases laid end to end, each bar proportional to its share of the total. */
function Waterfall({ timings, latency }: { timings: [string, number][]; latency: number | null | undefined }) {
  const sum = timings.reduce((a, [, v]) => a + (Number(v) || 0), 0);
  const total = Math.max(1, sum, latency ?? 0);
  let off = 0;
  return (
    <div className="grid gap-1.5">
      {timings.map(([k, v]) => {
        const val = Number(v) || 0;
        const left = (off / total) * 100;
        const width = Math.min(100 - left, Math.max(1.5, (val / total) * 100));
        off += val;
        return (
          <div key={k} className="grid grid-cols-[110px_minmax(0,1fr)_64px] items-center gap-2.5 text-xs sm:grid-cols-[130px_minmax(0,1fr)_64px]">
            <span className="truncate text-muted" title={k}>{k.replace("_ms", "").replaceAll("_", " ")}</span>
            <div className="relative h-2.5 rounded-full bg-panel-2">
              <div className="absolute inset-y-0 rounded-full bg-accent" style={{ left: `${left}%`, width: `${width}%` }} />
            </div>
            <span className="mono text-right">{ms(v)}</span>
          </div>
        );
      })}
    </div>
  );
}

function KV({ k, v, mono, hidden, tone }: { k: string; v: string | null | undefined; mono?: boolean; hidden?: boolean; tone?: "warn" }) {
  return (
    <div className="min-w-0">
      <small className="block text-[11.5px] text-muted">{k}</small>
      {hidden ? <span className="text-[12.5px] italic text-muted">{HIDDEN}</span>
        : <b className={cn("block text-[13.5px] font-medium break-words", mono && "mono text-[12.5px] break-all", tone === "warn" && "text-warn")}>{v ?? "—"}</b>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <div className="min-w-0"><SectionLabel>{title}</SectionLabel>{children}</div>;
}
