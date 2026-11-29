"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Lock, Pause, Play, RefreshCw, Rocket, Scale, ShieldAlert, Square, Trophy, XCircle } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { can, useProject } from "@/components/project-context";
import { TraceDrawer } from "@/components/trace-drawer";
import { Badge, Bar, Button, Card, ErrorBox, LinkButton, Modal, Select, Spinner, Stat, StatusBadge, Table, Tabs, Td, Textarea } from "@/components/ui";
import { useThemeVersion } from "@/components/shell/theme";
import { api, post } from "@/lib/api";
import { ago, ms, num, pct, signedPct, typeLabel, usd } from "@/lib/format";

const REC_TONE: Record<string, "good" | "warn" | "bad" | "info" | "neutral"> = {
  promote_candidate: "good", retain_control: "info", continue: "neutral", investigate_integrity: "bad", investigate_guardrail: "warn",
};

export default function ExperimentDetail() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { me } = useProject();
  const [tab, setTab] = useState("results");
  const [trace, setTrace] = useState<string | null>(null);
  const exp = useQuery({
    queryKey: ["experiment", id], queryFn: () => api<any>(`/experiments/${id}`),
    refetchInterval: (q) => (["running", "validating", "processing"].includes(q.state.data?.status) ? 2000 : false),
  });
  const report = useQuery({
    queryKey: ["report", id], queryFn: () => api<any>(`/experiments/${id}/report`), enabled: !!exp.data && exp.data.status !== "draft",
    refetchInterval: exp.data?.status === "running" ? 4000 : false,
  });
  const invalidate = () => { qc.invalidateQueries({ queryKey: ["experiment", id] }); qc.invalidateQueries({ queryKey: ["report", id] }); };
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: any }) => post(`/experiments/${id}/${path}`, body),
    onSuccess: (_d, v) => { toast.success(`${v.path} done`); invalidate(); },
    onError: (e: any) => toast.error(e.message),
  });
  const refresh = useMutation({
    mutationFn: () => post(`/experiments/${id}/refresh`),
    onSuccess: (d) => { qc.setQueryData(["report", id], d); toast.success("Results refreshed from Flagsmith"); exp.refetch(); },
    onError: (e: any) => toast.error(e.message),
  });
  const [completeOpen, setCompleteOpen] = useState(false);
  const [note, setNote] = useState("");

  if (exp.isLoading) return <Spinner />;
  if (exp.error) return <ErrorBox error={exp.error} />;
  const e = exp.data;
  const r = report.data;
  const pc = e.progress_counts;
  const pf = e.preflight;
  const controlKey = e.variants.find((v: any) => v.is_control)?.key;

  const primary = r?.flagsmith?.metrics?.success;
  const bestKey = r?.decision?.recommendation === "promote_candidate" ? r?.decision?.best_variant : null;
  const pctDone = pc.total ? pc.processed / pc.total : 0;

  return (
    <div>
      <section className="relative overflow-hidden rounded-[20px] border p-6 shadow-card"
        style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--accent) 10%, var(--panel)), var(--panel) 55%)" }}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">{typeLabel[e.type]}</Badge>
          <StatusBadge status={e.status} />
          <span className="mono text-xs text-muted">flag · {e.flag_name}</span>
          {e.flagsmith?.experiment_id && <a className="inline-flex items-center gap-1 text-xs text-accent hover:underline" target="_blank" rel="noreferrer"
            href={`${e.flagsmith_dashboard_url}`}>Open in Flagsmith <ExternalLink className="h-3 w-3" /></a>}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {e.status === "draft" && <>
              <Button size="sm" variant="secondary" loading={act.isPending && act.variables?.path === "preflight"} onClick={() => act.mutate({ path: "preflight" })}>Run preflight</Button>
              <Button size="sm" loading={act.isPending && act.variables?.path === "launch"} onClick={() => act.mutate({ path: "launch" })}><Play className="h-4 w-4" /> Launch</Button>
            </>}
            {e.status === "running" && <Button size="sm" variant="secondary" onClick={() => act.mutate({ path: "pause" })}><Pause className="h-4 w-4" /> Pause worker</Button>}
            {["paused", "analysing"].includes(e.status) && e.mode === "offline" && pc.total && pc.processed < pc.total &&
              <Button size="sm" variant="secondary" onClick={() => act.mutate({ path: "resume" })}><Play className="h-4 w-4" /> Resume</Button>}
            {e.status !== "draft" && <Button size="sm" variant="secondary" loading={refresh.isPending} onClick={() => refresh.mutate()}><RefreshCw className="h-4 w-4" /> Refresh results</Button>}
            {bestKey && <LinkButton href="/deployments" className="h-[30px] px-2.5 text-[12.5px]"><Rocket className="h-4 w-4" /> Request release</LinkButton>}
            {["analysing", "paused", "running"].includes(e.status) && can(me?.role, "admin") &&
              <Button size="sm" variant="secondary" onClick={() => setCompleteOpen(true)}><Square className="h-4 w-4" /> End</Button>}
            {!["completed", "cancelled", "draft"].includes(e.status) && <Button size="sm" variant="ghost" onClick={() => act.mutate({ path: "cancel" })}>Cancel</Button>}
          </div>
        </div>
        <h1 className="mt-3 text-[24px] font-semibold leading-tight tracking-[-0.03em]">{e.name}</h1>
        <div className="mt-3 rounded-[12px] border bg-bg/40 px-4 py-3 text-[13.5px] text-text-2">
          <b className="font-semibold text-text">Hypothesis</b> — {e.hypothesis}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-muted">
          <span>Mode <b className="font-medium text-text-2">{e.mode}</b></span>
          <span>Rollout <b className="font-medium text-text-2">{e.rollout_pct}%</b></span>
          {e.min_effect != null && <span>Minimum lift <b className="font-medium text-text-2">{signedPct(e.min_effect)}</b></span>}
          {e.cost_budget_usd != null && <span>Budget <b className="font-medium text-text-2">${e.cost_budget_usd}</b></span>}
          {e.started_at && <span>Started <b className="font-medium text-text-2">{new Date(e.started_at).toLocaleString()}</b></span>}
          {r && <span>Events <b className="font-medium text-text-2">{num(r.outbox.delivered ?? 0)} delivered · {r.outbox.pending ?? 0} pending</b></span>}
          <span className="flex min-w-[220px] flex-1 items-center gap-3">
            <span className="whitespace-nowrap"><b className="font-medium text-text-2">{num(pc.processed)}</b>{pc.total ? ` / ${num(pc.total)}` : ""} inputs</span>
            <span className="max-w-[260px] flex-1"><Bar value={pctDone} tone={pctDone >= 1 ? "good" : "accent"} /></span>
          </span>
        </div>
      </section>

      {r && <div className="mt-4"><Decision d={r.decision} /></div>}

      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {e.variants.map((v: any) => {
          const fv = primary?.variants?.[v.key];
          const rate = fv && fv.n ? fv.sum / fv.n : null;
          const winner = bestKey === v.key;
          return (
            <div key={v.id} className={`relative rounded-[14px] border bg-panel p-4 shadow-card transition ${winner ? "border-good/60 shadow-[0_0_0_4px_var(--good-soft)]" : "hover:border-border-strong"}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="mono text-[12.5px] font-semibold">{v.key}</span>
                <Badge tone={winner ? "good" : v.is_control ? "neutral" : "info"}>{winner ? "winner" : v.is_control ? "control" : "challenger"} · {v.allocation}%</Badge>
              </div>
              <div className="mt-3 text-[15px] font-semibold tracking-tight">{v.config.model}</div>
              <div className="truncate text-[12.5px] text-muted">{v.config.provider} · {v.config.prompt_name} v{v.config.prompt_version}</div>
              <div className="mt-3 flex items-baseline gap-2">
                <b className={`tabular text-[28px] font-semibold tracking-[-0.04em] ${rate == null ? "text-muted" : winner ? "text-good" : ""}`}>{pct(rate)}</b>
                <span className="text-xs text-muted">{fv ? `success · ${num(fv.sum)} / ${num(fv.n)}` : "no results yet"}</span>
              </div>
            </div>
          );
        })}
      </div>

      {e.error && <div className="mb-4"><ErrorBox error={{ message: e.error }} /></div>}

      <Tabs value={tab} onChange={setTab} tabs={[
        { value: "results", label: "Results" }, { value: "categories", label: "Categories" }, { value: "balance", label: "Input balance" },
        { value: "operations", label: "AI metrics" }, { value: "traces", label: "Traces" }, { value: "preflight", label: "Preflight" },
      ]} />

      {tab === "preflight" && <Preflight pf={pf} />}
      {tab !== "preflight" && e.status === "draft" && <Card><p className="text-sm text-muted">Run preflight, then launch. ModelXpert will create the flag, keyed variants, metrics and the native experiment in Flagsmith, then start sending inputs.</p></Card>}
      {e.status !== "draft" && !r && tab !== "preflight" && <Spinner label="Loading results…" />}
      {r && tab === "results" && <Results r={r} e={e} controlKey={controlKey} />}
      {r && tab === "categories" && <Categories r={r} e={e} />}
      {r && tab === "balance" && <Balance r={r} />}
      {r && tab === "operations" && <Operations r={r} e={e} />}
      {tab === "traces" && <TracesTab expId={id} projectId={e.project_id} onOpen={setTrace} />}
      <TraceDrawer id={trace} onClose={() => setTrace(null)} />

      <Modal open={completeOpen} onClose={() => setCompleteOpen(false)} title="End experiment">
        <p className="mb-3 text-sm text-muted">Ends the native Flagsmith experiment. Results freeze and the flag unlocks. All traces and evidence are kept. Ending does not deploy anything: releasing a configuration is a separate, approved step.</p>
        <Textarea placeholder="Decision note (optional)" value={note} onChange={(x) => setNote(x.target.value)} />
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setCompleteOpen(false)}>Cancel</Button>
          <Button loading={act.isPending} onClick={() => { act.mutate({ path: "complete", body: { note } }); setCompleteOpen(false); }}>End experiment</Button>
        </div>
      </Modal>
    </div>
  );
}

function Decision({ d }: { d: any }) {
  if (!d) return null;
  const tone = REC_TONE[d.recommendation] ?? "neutral";
  const Icon = tone === "good" ? Trophy : tone === "bad" ? XCircle : tone === "info" ? Scale : ShieldAlert;
  const cls = { good: "border-good/40 bg-good-soft", bad: "border-bad/40 bg-bad-soft", warn: "border-warn/40 bg-warn-soft", info: "border-info/40 bg-info-soft", neutral: "bg-panel-2" }[tone];
  const ico = { good: "bg-good text-[#052e22]", bad: "bg-bad text-white", warn: "bg-warn text-[#2b1d00]", info: "bg-info text-white", neutral: "bg-panel-3 text-text-2" }[tone];
  return (
    <div className={`flex gap-4 rounded-[14px] border p-5 ${cls}`}>
      <div className={`grid h-11 w-11 flex-none place-items-center rounded-xl ${ico}`}><Icon className="h-5 w-5" /></div>
      <div className="min-w-0">
        <h3 className={`text-[16px] font-semibold tracking-tight ${tone === "neutral" ? "" : `text-${tone}`}`}>{d.label}</h3>
        {d.reasons?.length > 0 && <ul className="mt-1.5 space-y-1 text-[13px] text-text-2">{d.reasons.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>}
        <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-muted"><Lock className="h-3 w-3" />Recommendation only — promoting a configuration requires an authorized person to approve a release.</p>
      </div>
    </div>
  );
}

function IntervalChart({ primary, keys, controlKey }: { primary: any; keys: string[]; controlKey: string }) {
  useThemeVersion();
  const rows = keys.filter((k) => k !== controlKey).map((k) => ({ k, inf: primary?.inference?.[k] })).filter((x) => x.inf);
  if (!rows.length) return <p className="text-sm text-muted">Intervals appear once Flagsmith has enough data for every variant.</p>;
  const lo = Math.min(-0.1, ...rows.map((r) => r.inf.ci_low)), hi = Math.max(0.1, ...rows.map((r) => r.inf.ci_high));
  // symmetric-log scale so both small (±3%) and very large (+1000%) lifts stay readable
  const t = (v: number) => Math.sign(v) * Math.log10(1 + Math.abs(v) * 10);
  const W = 640, L = 120, R = 28, rowH = 46, top = 26, H = top + rows.length * rowH + 40;
  const x = (v: number) => L + ((t(v) - t(lo)) / (t(hi) - t(lo))) * (W - L - R);
  // 0 and the ends always; halfway ticks only where their labels will not collide on the log scale
  const ticks = [0, lo, hi, lo / 2, hi / 2]
    .reduce<number[]>((kept, v) => (kept.every((k) => Math.abs(x(v) - x(k)) >= 44) ? [...kept, v] : kept), [])
    .sort((a, b) => a - b);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mx-auto block h-auto w-full max-w-[760px]" role="img" aria-label="Lift versus control with 95% credible intervals">
      {ticks.map((v) => (
        <g key={v}>
          <line x1={x(v)} x2={x(v)} y1={top - 6} y2={H - 30} stroke={v === 0 ? "var(--border-strong)" : "var(--grid)"} strokeWidth={v === 0 ? 1.5 : 1} strokeDasharray={v === 0 ? undefined : "3 4"} />
          <text x={x(v)} y={H - 12} textAnchor="middle" fontSize="10.5" fill="var(--muted)" fontFamily="var(--font-mono)">{v === 0 ? "0" : `${v > 0 ? "+" : ""}${Math.round(v * 100).toLocaleString()}%`}</text>
        </g>
      ))}
      <text x={x(0)} y={12} textAnchor="middle" fontSize="10.5" fill="var(--muted)">no effect</text>
      {rows.map((r, i) => {
        const cy = top + 14 + i * rowH;
        const win = r.inf.chance_to_win >= 0.95, lose = r.inf.chance_to_win <= 0.05;
        const color = win ? "var(--good)" : lose ? "var(--bad)" : "var(--accent)";
        return (
          <g key={r.k}>
            <text x={L - 14} y={cy + 4} textAnchor="end" fontSize="12.5" fill="var(--text)" fontFamily="var(--font-mono)">{r.k}</text>
            <rect x={x(r.inf.ci_low)} y={cy - 9} width={Math.max(2, x(r.inf.ci_high) - x(r.inf.ci_low))} height="18" rx="9" fill={color} fillOpacity="0.16" />
            <line x1={x(r.inf.ci_low)} x2={x(r.inf.ci_high)} y1={cy} y2={cy} stroke={color} strokeWidth="2.5" strokeLinecap="round" />
            <circle cx={x(r.inf.lift)} cy={cy} r="7" fill={color} stroke="var(--panel)" strokeWidth="3" />
            <text x={x(r.inf.lift)} y={cy - 15} textAnchor="middle" fontSize="11.5" fontWeight="600" fill={color}>
              {signedPct(r.inf.lift)} · {pct(r.inf.chance_to_win)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function Results({ r, e, controlKey }: { r: any; e: any; controlKey: string }) {
  const fs = r.flagsmith;
  const primary = fs.metrics?.success;
  const keys: string[] = e.variants.map((v: any) => v.key);
  return (
    <div className="space-y-4">
      <Card title="Lift vs control · 95% credible intervals" subtitle="Computed by Flagsmith Experimentation. Each band is the plausible range of the lift; a band that crosses 0 is not yet evidence of a difference.">
        <IntervalChart primary={primary} keys={keys} controlKey={controlKey} />
      </Card>
      <div className="grid gap-4 md:grid-cols-4">
        <Stat label="Exposed identities (Flagsmith)" value={num(Object.values(fs.exposed_identities ?? {}).reduce((a: number, b: any) => a + b, 0) as number)} hint={fs.as_of ? `as of ${ago(fs.as_of)}` : "not refreshed yet"} />
        <Stat label="Sample-ratio check" value={fs.srm_p_value == null ? "n/a" : fs.srm_p_value < 0.001 ? "Mismatch" : "OK"}
          tone={fs.srm_p_value != null && fs.srm_p_value < 0.001 ? "bad" : undefined} hint={fs.srm_p_value == null ? "not reported by Flagsmith for this experiment yet" : `p = ${fs.srm_p_value.toFixed(4)}`} />
        <Stat label="Events delivered" value={num(r.outbox.delivered ?? 0)} hint={`${r.outbox.pending ?? 0} pending · ${r.outbox.failed ?? 0} failed`}
          tone={r.outbox.failed ? "bad" : undefined} />
        <Stat label="Best challenger" value={r.decision.best_variant ?? "—"} hint={r.decision.best_chance_to_win != null ? `${pct(r.decision.best_chance_to_win)} chance to beat control` : ""} />
      </div>
      <Card title="Primary metric: task success (from Flagsmith)" subtitle="Bayesian results computed by Flagsmith Experimentation. Success = the output passed every required evaluator. Reaching 50 identities and 5 conversions per variant only means results are displayed: it is not a significance guarantee.">
        {!primary ? <p className="text-sm text-muted">No results from Flagsmith yet. Use “Refresh results” once events are delivered.</p> : (
          <Table head={["Variant", "Exposed", "Successes", "Success rate", "Lift vs control", "95% credible interval", "Chance to beat control"]}>
            {keys.map((k) => {
              const v = primary.variants?.[k];
              const inf = primary.inference?.[k];
              const rate = v && v.n ? v.sum / v.n : null;
              return (
                <tr key={k}>
                  <Td className="mono font-medium">{k}{k === controlKey && <Badge className="ml-2">control</Badge>}</Td>
                  <Td>{num(v?.n)}</Td><Td>{num(v?.sum)}</Td>
                  <Td><div className="flex items-center gap-2"><span className="w-14">{pct(rate)}</span><div className="w-32"><Bar value={rate} tone="accent" /></div></div></Td>
                  <Td className={inf ? (inf.lift >= 0 ? "text-good" : "text-bad") : ""}>{inf ? signedPct(inf.lift) : k === controlKey ? "baseline" : "—"}</Td>
                  <Td>{inf ? `${signedPct(inf.ci_low)} to ${signedPct(inf.ci_high)}` : "—"}</Td>
                  <Td>{inf ? <span className={inf.chance_to_win >= 0.95 ? "font-semibold text-good" : inf.chance_to_win <= 0.05 ? "text-bad" : ""}>{pct(inf.chance_to_win)}</span> : "—"}</Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      <Card title="Secondary metrics and guardrails (from Flagsmith)" subtitle="ModelXpert only sends a mean metric when the value is known. Flagsmith averages over every exposed identity, so a variant where some identities have no value (unknown cost, failed call) is marked incomplete instead of shown as a lower mean.">
        <Table head={["Metric", ...keys.map((k) => k), "Chance to beat control"]}>
          {(["quality", "latency_ms", "cost_usd", "error"] as const).map((m) => {
            const mm = fs.metrics?.[m];
            const label = { quality: "Quality score (mean, higher is better)", latency_ms: "Model latency (mean, should not increase)", cost_usd: "Cost USD (mean, should not increase)", error: "Errors (occurrence, lower is better)" }[m];
            const cov = fs.coverage?.[m] ?? {};
            // a comparison against control is only meaningful when both arms reported a value for every identity
            const comparable = (k: string) => m === "error" || ((cov[k]?.complete ?? true) && (cov[controlKey]?.complete ?? true));
            return (
              <tr key={m}>
                <Td className="text-xs">{label}</Td>
                {keys.map((k) => {
                  const v = mm?.variants?.[k];
                  const c = cov[k];
                  if (c && c.with_value === 0 && m !== "error") return <Td key={k} className="text-xs text-warn">unknown<div className="text-[10px] text-muted">no values reported</div></Td>;
                  const val = c && m !== "error" ? (v && c.with_value ? v.sum / c.with_value : null) : (v && v.n ? v.sum / v.n : null);
                  return (
                    <Td key={k} className="mono text-xs">
                      {val == null ? "—" : m === "latency_ms" ? ms(val) : m === "cost_usd" ? usd(val, 6) : m === "error" ? pct(val) : val.toFixed(3)}
                      {c && !c.complete && m !== "error" && <div className="text-[10px] text-warn">{c.with_value}/{c.assigned} identities</div>}
                    </Td>
                  );
                })}
                <Td className="text-xs">
                  {mm?.inference ? Object.entries(mm.inference).filter(([, i]: any) => i).map(([k, i]: any) => (
                    <div key={k}>{k}: {!comparable(k) ? <span className="text-warn">not comparable (incomplete values)</span> : pct(i.chance_to_win)}</div>)) : "—"}
                </Td>
              </tr>
            );
          })}
        </Table>
        <p className="mt-2 text-xs text-muted">Values above are averaged over identities that reported a value. Retry back-off from provider rate limits is excluded from model latency and tracked separately as retries.</p>
      </Card>
      {r.decision.integrity_issues?.length > 0 && (
        <Card title="Experiment integrity"><ul className="list-disc space-y-1 pl-5 text-sm text-warn">{r.decision.integrity_issues.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></Card>
      )}
    </div>
  );
}

function Categories({ r, e }: { r: any; e: any }) {
  const keys: string[] = Object.keys(r.categories ?? {});
  const [k, setK] = useState(keys.includes("category") ? "category" : keys[0]);
  const vkeys: string[] = e.variants.map((v: any) => v.key);
  if (!keys.length) return <Card><p className="text-sm text-muted">No sample metadata available. Add metadata (for example category or complexity) to dataset samples to see category-level results.</p></Card>;
  const data = r.categories[k] ?? {};
  return (
    <Card title="Category-level results" subtitle="Success rate per metadata value and variant (ModelXpert traces). Small cells are noisy: use them to find where a variant wins or fails, not as standalone verdicts."
      actions={<Select value={k} onChange={setK} options={keys.map((x) => ({ value: x, label: x }))} />}>
      <Table head={[k, ...vkeys]}>
        {Object.keys(data).sort().map((cat) => (
          <tr key={cat}>
            <Td className="font-medium">{cat}</Td>
            {vkeys.map((vk) => {
              const c = data[cat][vk];
              return <Td key={vk}>{c ? <div className="flex items-center gap-2"><span className="w-12 text-xs">{pct(c.success_rate, 0)}</span><div className="w-24"><Bar value={c.success_rate} tone={c.success_rate >= 0.8 ? "good" : c.success_rate >= 0.5 ? "warn" : "bad"} /></div><span className="text-xs text-muted">n={c.n}</span></div> : <span className="text-xs text-muted">—</span>}</Td>;
            })}
          </tr>
        ))}
      </Table>
    </Card>
  );
}

function Balance({ r }: { r: any }) {
  const b = r.balance;
  return (
    <div className="space-y-4">
      {b.warnings?.length ? (
        <div className="rounded-xl border border-warn/40 bg-warn-soft p-4 text-sm text-warn"><div className="mb-1 font-semibold">Input imbalance warnings</div>
          <ul className="list-disc space-y-1 pl-5">{b.warnings.map((w: string, i: number) => <li key={i}>{w}</li>)}</ul></div>
      ) : <div className="rounded-xl border border-good/40 bg-good-soft p-4 text-sm text-good">No input imbalance detected: every variant received a comparable mix of inputs.</div>}
      {b.complexity_means && <Card title={`Average ${b.complexity_means.field} per variant`} subtitle="easy=1, medium=2, hard=3">
        <div className="flex flex-wrap gap-3">{Object.entries(b.complexity_means.means).map(([k, v]: any) => <Badge key={k}>{k}: {v == null ? "—" : v.toFixed(2)}</Badge>)}</div></Card>}
      {Object.entries(b.fields ?? {}).map(([field, f]: any) => (
        <Card key={field} title={`Distribution of “${field}” by variant`} subtitle={`Chi-square test of independence: p = ${f.p_value.toFixed(4)}${f.p_value < 0.01 ? " (imbalanced)" : ""}`}>
          <Table head={["Variant", ...f.categories]}>
            {Object.entries(f.table).map(([v, row]: any) => {
              const total = Object.values(row).reduce((a: number, b: any) => a + b, 0) as number;
              return <tr key={v}><Td className="mono">{v}</Td>{f.categories.map((c: string) => <Td key={c} className="text-xs">{row[c]} <span className="text-muted">({total ? pct(row[c] / total, 0) : "—"})</span></Td>)}</tr>;
            })}
          </Table>
        </Card>
      ))}
    </div>
  );
}

function Operations({ r, e }: { r: any; e: any }) {
  const keys: string[] = e.variants.map((v: any) => v.key);
  const rows: [string, (m: any) => string][] = [
    ["Inputs assigned", (m) => num(m.n)], ["Passed / failed / unknown / errors", (m) => `${m.passed} / ${m.failed} / ${m.unknown} / ${m.errors}`],
    ["Task success rate (all assigned)", (m) => pct(m.success_rate)], ["Success rate (decided only)", (m) => pct(m.decided_success_rate)],
    ["Mean quality score", (m) => m.quality_mean == null ? "—" : m.quality_mean.toFixed(3)], ["Schema validity", (m) => pct(m.schema_validity)],
    ["Latency mean", (m) => ms(m.latency_mean_ms)], ["Latency P50 / P95 / P99", (m) => `${ms(m.latency_p50_ms)} / ${ms(m.latency_p95_ms)} / ${ms(m.latency_p99_ms)}`],
    ["Tokens in / out", (m) => `${num(m.input_tokens)} / ${num(m.output_tokens)}`], ["Total cost (known)", (m) => usd(m.cost_total_usd, 5)],
    ["Mean cost per request", (m) => usd(m.cost_mean_usd, 6)], ["Requests with unknown cost", (m) => num(m.cost_unknown_count)],
    ["Cost per successful task", (m) => m.cost_per_success_usd == null ? "unknown" : usd(m.cost_per_success_usd, 6)],
    ["Error rate", (m) => pct(m.error_rate)], ["Retries", (m) => num(m.retries)], ["Judge calls (judge cost)", (m) => `${m.judge_calls} (${m.judge_cost_usd == null ? "—" : usd(m.judge_cost_usd, 5)})`],
    ["Unknown evaluations", (m) => num(m.unknown_evaluations)],
  ];
  return (
    <Card title="AI operational metrics (ModelXpert traces)" subtitle="Failed model calls stay in the denominator. Unknown evaluations and unknown costs are counted separately, never as passes, failures or zero.">
      <Table head={["Metric", ...keys]}>
        {rows.map(([label, f]) => <tr key={label}><Td className="text-xs text-muted">{label}</Td>{keys.map((k) => <Td key={k} className="mono text-xs">{r.variants[k] ? f(r.variants[k]) : "—"}</Td>)}</tr>)}
      </Table>
    </Card>
  );
}

function TracesTab({ expId, projectId, onOpen }: { expId: string; projectId: string; onOpen: (id: string) => void }) {
  const [status, setStatus] = useState("");
  const [variant, setVariant] = useState("");
  const q = useQuery({
    queryKey: ["traces", expId, status, variant],
    queryFn: () => api<any>(`/projects/${projectId}/traces?experiment_id=${expId}&limit=100${status ? `&status=${status}` : ""}${variant ? `&variant=${variant}` : ""}`),
    refetchInterval: 5000,
  });
  return (
    <div>
      <div className="mb-3 flex gap-2">
        <Select value={status} onChange={setStatus} placeholder="All statuses" options={["passed", "failed", "unknown", "error", "excluded"].map((s) => ({ value: s, label: s }))} className="w-40" />
        <input placeholder="Variant key" value={variant} onChange={(x) => setVariant(x.target.value)} className="h-9 w-40 rounded-lg border bg-panel px-3 text-sm" />
        <span className="self-center text-xs text-muted">{q.data?.total ?? 0} traces</span>
      </div>
      <Table head={["Trace", "Identity", "Variant", "Status", "Output", "Expected", "Latency", "Cost", "Events"]}>
        {(q.data?.items ?? []).map((t: any) => (
          <tr key={t.id} className="cursor-pointer hover:bg-panel-2" onClick={() => onOpen(t.id)}>
            <Td className="mono text-xs">{t.id}</Td><Td className="mono text-xs text-muted">{t.identity?.split(":")[1]}</Td>
            <Td className="mono text-xs">{t.variant_key}</Td><Td><StatusBadge status={t.status} /></Td>
            <Td className="max-w-48 truncate text-xs">{typeof t.parsed_output === "string" ? t.parsed_output : JSON.stringify(t.parsed_output)}</Td>
            <Td className="max-w-40 truncate text-xs text-muted">{typeof t.expected_output === "string" ? t.expected_output : JSON.stringify(t.expected_output)}</Td>
            <Td className="text-xs">{ms(t.latency_ms)}</Td><Td className="text-xs">{usd(t.cost_usd, 6)}</Td><Td><StatusBadge status={t.events_status} /></Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

function Preflight({ pf }: { pf: any }) {
  if (!pf) return <Card><p className="text-sm text-muted">Preflight has not run yet.</p></Card>;
  return (
    <Card title={pf.ok ? "Preflight passed" : "Preflight blocked the launch"} subtitle={`Checked ${ago(pf.at)}. Any failed check blocks the launch; ModelXpert never substitutes another model or prompt.`}>
      <div className="divide-y">{pf.checks.map((c: any) => (
        <div key={c.id} className="flex items-start gap-3 py-2">
          <StatusBadge status={c.status} />
          <div><div className="text-sm">{c.label}</div>{c.detail && <div className="text-xs text-muted">{c.detail}</div>}</div>
        </div>
      ))}</div>
    </Card>
  );
}
