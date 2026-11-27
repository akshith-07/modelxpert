"use client";

import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { api } from "@/lib/api";
import { ms, usd } from "@/lib/format";
import { Badge, Code, Spinner, StatusBadge } from "./ui";

export function TraceDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ["trace", id], queryFn: () => api<any>(`/traces/${id}`), enabled: !!id });
  if (!id) return null;
  const t = q.data;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <div className="h-full w-full max-w-2xl overflow-y-auto border-l bg-panel shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 flex items-center justify-between border-b bg-panel px-5 py-3">
          <div className="flex items-center gap-2"><span className="mono text-sm">{id}</span>{t && <StatusBadge status={t.status} />}</div>
          <button onClick={onClose} className="rounded p-1 hover:bg-panel-2"><X className="h-4 w-4" /></button>
        </div>
        {!t ? <Spinner /> : (
          <div className="space-y-5 p-5 text-sm">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <Info k="Source" v={`${t.source}${t.routing ? ` · ${t.routing}` : ""}`} />
              <Info k="Identity" v={t.identity} mono />
              <Info k="Variant" v={t.variant_key ?? "—"} mono />
              <Info k="Configuration" v={t.config ? `${t.config.name}` : "—"} />
              <Info k="Model" v={t.config ? `${t.config.model} (${t.config.provider})` : "—"} />
              <Info k="Prompt" v={t.config ? `${t.config.prompt_name} v${t.config.prompt_version}` : "—"} />
              <Info k="Latency" v={ms(t.latency_ms)} /><Info k="Tokens in/out" v={`${t.input_tokens ?? "—"} / ${t.output_tokens ?? "—"}`} />
              <Info k="Cost" v={usd(t.cost_usd, 6)} /><Info k="Retries" v={String(t.retries)} />
              <Info k="Judge calls" v={`${t.judge_calls}${t.judge_cost_usd != null ? ` (${usd(t.judge_cost_usd, 6)})` : ""}`} />
              <Info k="Quality score" v={t.quality_score == null ? "—" : t.quality_score.toFixed(3)} />
            </div>
            {t.timings && Object.keys(t.timings).length > 0 && (
              <Section title="Timeline">
                <div className="space-y-1">{Object.entries(t.timings).map(([k, v]: any) => (
                  <div key={k} className="flex items-center gap-3 text-xs"><span className="w-40 text-muted">{k.replace("_ms", "").replaceAll("_", " ")}</span>
                    <div className="h-2 flex-1 rounded bg-panel-2"><div className="h-2 rounded bg-accent" style={{ width: `${Math.min(100, (v / Math.max(1, t.latency_ms ?? v)) * 100)}%` }} /></div>
                    <span className="w-16 text-right mono">{ms(v)}</span></div>))}</div>
              </Section>
            )}
            {t.error && <Section title="Error"><Code className="text-bad">{t.error}</Code></Section>}
            <Section title="Input"><Code>{t.input_payload?.text ?? JSON.stringify(t.input_payload, null, 2)}</Code></Section>
            <Section title="Rendered prompt"><Code>{(t.rendered_prompt ?? []).map((m: any) => `[${m.role}]\n${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`).join("\n\n")}</Code></Section>
            <Section title="Model output"><Code>{t.raw_output ?? "—"}</Code></Section>
            <div className="grid grid-cols-2 gap-3">
              <Section title="Parsed output"><Code>{typeof t.parsed_output === "string" ? t.parsed_output : JSON.stringify(t.parsed_output, null, 2)}</Code></Section>
              <Section title="Expected output"><Code>{t.expected_output == null ? "—" : typeof t.expected_output === "string" ? t.expected_output : JSON.stringify(t.expected_output, null, 2)}</Code></Section>
            </div>
            <Section title="Evaluations">
              <div className="space-y-2">{(t.eval_results ?? []).map((r: any) => (
                <div key={r.evaluator_id} className="rounded-lg border p-2">
                  <div className="flex items-center gap-2"><StatusBadge status={r.status} /><span className="font-medium">{r.evaluator_id}</span>
                    <span className="text-xs text-muted">{r.type}</span>{r.score != null && <Badge>score {r.score}</Badge>}</div>
                  <Code className="mt-1">{JSON.stringify(r.details, null, 2)}</Code>
                </div>))}</div>
            </Section>
            <Section title="Flagsmith events">
              <div className="space-y-1">{(t.events ?? []).map((e: any) => (
                <div key={e.id} className="flex items-center gap-2 text-xs"><StatusBadge status={e.status} /><span className="mono">{e.event}</span>
                  <span className="text-muted">{e.value_text ?? e.value ?? ""}</span><span className="ml-auto text-muted">attempts {e.attempts}</span></div>))}
                {(!t.events || t.events.length === 0) && <p className="text-xs text-muted">No experiment events (playground and direct runs are never sent to Flagsmith).</p>}</div>
            </Section>
          </div>
        )}
      </div>
    </div>
  );
}

function Info({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return <div><div className="text-muted">{k}</div><div className={mono ? "mono break-all" : ""}>{v}</div></div>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{title}</div>{children}</div>;
}
