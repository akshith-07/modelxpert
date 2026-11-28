"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Bell, CheckCircle2, FlaskConical, Info, Rocket, Scale, ShieldAlert, Trophy, XCircle } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { DayPoint, ErrorChart, Legend, REQUESTS_COLOR, RequestsChart, SUCCESS_COLOR } from "@/components/overview/charts";
import { deltaTone, KpiDelta } from "@/components/overview/delta";
import { useProject } from "@/components/project-context";
import { WorkflowStrip } from "@/components/overview/workflow-strip";
import { TraceDrawer } from "@/components/trace-drawer";
import {
  Badge, Bar, Callout, Card, cn, Empty, ErrorBox, IconTile, KpiCard, LinkButton, PageHeader, SectionLabel, Segmented, Spinner,
  StatusBadge, Table, Td, Tile,
} from "@/components/ui";
import { api } from "@/lib/api";
import { ago, ms, num, pct, typeLabel, usd } from "@/lib/format";

type Kpis = {
  requests: number; passed: number; failed: number; errors: number; unknown: number; pending: number; decided: number;
  success_rate: number | null; error_rate: number | null; spend_usd: number | null; cost_known_count: number;
  cost_unknown_count: number; judge_spend_usd: number | null; latency_avg_ms: number | null; latency_p95_ms: number | null;
  input_tokens: number; output_tokens: number;
};

type ModelUsage = {
  provider_id: string; provider: string; provider_kind: string; model_id: string; model: string; model_identifier: string;
  requests: number; passed: number; failed: number; errors: number; success_rate: number | null; error_rate: number | null;
  spend_usd: number | null; cost_known_count: number; cost_unknown_count: number; latency_avg_ms: number | null;
  input_tokens: number; output_tokens: number;
};

type OverviewData = {
  period: { days: number; start: string; end: string; timezone: string; previous_start: string; previous_end: string };
  scope: { project_id: string | null; projects: number; project_name: string | null };
  kpis: Kpis; previous: Kpis;
  deltas: Record<"requests" | "success_rate" | "error_rate" | "spend_usd" | "latency_avg_ms" | "latency_p95_ms", number | null>;
  series: DayPoint[];
  usage: {
    models: ModelUsage[];
    providers: { provider_id: string; provider: string; provider_kind: string; requests: number; spend_usd: number | null; cost_unknown_count: number; models: number; latency_avg_ms: number | null }[];
    by_source: { source: string; requests: number; spend_usd: number | null; cost_known_count: number; cost_unknown_count: number }[];
    unattributed_requests: number;
  };
  top_errors: { message: string; count: number; last_seen: string | null }[];
  active_experiments: {
    id: string; name: string; type: string; mode: string; status: string; project_id: string; project_name: string | null;
    variants: number; started_at: string | null; processed: number; total: number | null; progress: number | null;
    by_status: Record<string, number>; success_rate: number | null;
  }[];
  deployments: {
    total: number; by_status: Record<string, number>; kill_switches_on: number; projects_without_deployment: number;
    pending_release_requests: number;
    items: { id: string; project_id: string; project_name: string | null; status: string; strategy: string; candidate_pct: number;
      kill_switch: boolean; enabled: boolean; stable: { name: string; model: string } | null; candidate: { name: string; model: string } | null;
      pending_releases: number; updated_at: string | null }[];
  };
  recent_requests: {
    id: string; created_at: string | null; source: string; routing: string | null; status: string; variant_key: string | null;
    experiment_id: string | null; project_name: string | null; config_name: string | null; model: string | null; provider: string | null;
    latency_ms: number | null; cost_usd: number | null; error: string | null;
  }[];
  alerts: { open: number; acknowledged: number; items: { id: string; rule_name: string; metric: string; message: string; status: string; value: number; created_at: string; project_name: string | null }[] };
  recommendations: { experiment_id: string; name: string; type: string; project_name: string | null; recommendation: string | null; label: string;
    best_variant: string | null; best_chance_to_win: number | null; reasons: string[]; integrity_issues?: number; last_results_at: string | null }[];
  totals: { requests_all_time: number; experiments: number };
};

// Same rule as the API: these requests never produced a billable model response, so a missing cost is not "unknown".
const NO_CALL_STATUSES = ["error", "excluded", "pending"];

const PERIOD_KEY = "mx.overview.days";
const SCOPE_KEY = "mx.overview.scope";

const REC_TONE: Record<string, "good" | "warn" | "bad" | "info" | "neutral"> = {
  promote_candidate: "good", retain_control: "info", continue: "neutral", investigate_integrity: "bad", investigate_guardrail: "warn",
};

const REC_ICON = { good: Trophy, info: Scale, warn: AlertTriangle, bad: XCircle, neutral: ShieldAlert } as const;

/** Two-letter tile label from a model or provider name, e.g. "gpt-oss-20b" → "GO". */
const initials = (s: string) => {
  const parts = s.split(/[^A-Za-z0-9]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
};

/** Daily values for a KPI sparkline; undefined unless at least two real points exist (no reserved space otherwise). */
const sparkOf = (values: (number | null | undefined)[]) =>
  values.filter((v) => typeof v === "number" && Number.isFinite(v)).length >= 2 ? values : undefined;

const cardLink = "text-xs font-medium text-accent hover:underline";

function readPref<T>(key: string, allowed: T[], fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    const v = (raw !== null && typeof fallback === "number" ? Number(raw) : raw) as T;
    return allowed.includes(v) ? v : fallback;
  } catch { return fallback; }
}

function writePref(key: string, v: string | number) {
  try { localStorage.setItem(key, String(v)); } catch { /* storage unavailable */ }
}

export default function Overview() {
  const { project, projects } = useProject();
  const [days, setDays] = useState<7 | 30>(7);
  const [scope, setScope] = useState<"workspace" | "project">("workspace");
  const [trace, setTrace] = useState<string | null>(null);
  useEffect(() => {
    setDays(readPref<7 | 30>(PERIOD_KEY, [7, 30], 7));
    setScope(readPref<"workspace" | "project">(SCOPE_KEY, ["workspace", "project"], "workspace"));
  }, []);

  const projectId = scope === "project" ? project?.id : undefined;
  const q = useQuery({
    queryKey: ["overview", days, projectId ?? "all"],
    queryFn: () => api<OverviewData>(`/overview?days=${days}${projectId ? `&project_id=${encodeURIComponent(projectId)}` : ""}`),
    refetchInterval: 15000,
    placeholderData: (prev) => prev,
  });
  const d = q.data;
  const prevLabel = `vs previous ${days} days`;

  const header = (
    <PageHeader title="Overview"
      description={scope === "project" && project ? `AI performance for ${project.name}.` : "AI performance across every project in this workspace."}
      actions={<>
        <Segmented label="Scope" value={scope} onChange={(v) => { setScope(v); writePref(SCOPE_KEY, v); }}
          options={[{ value: "workspace", label: "All projects" }, { value: "project", label: project ? project.name : "Current project" }]} />
        <Segmented label="Period" value={days} onChange={(v) => { setDays(v); writePref(PERIOD_KEY, v); }}
          options={[{ value: 7, label: "7 days" }, { value: 30, label: "30 days" }]} />
      </>} />
  );

  if (q.isLoading) return <div>{header}<Spinner label="Loading overview…" /></div>;
  if (q.error && !d) return <div>{header}<ErrorBox error={q.error} /></div>;
  if (!d) return <div>{header}</div>;

  if (projects.length === 0 && d.scope.projects === 0) {
    return (
      <div>{header}
        <Empty title="No projects yet" action={<LinkButton href="/projects">Create a project</LinkButton>}>
          A project groups the prompts, configurations, datasets and experiments for one AI use case. Metrics appear here once requests run.
        </Empty>
      </div>
    );
  }

  const k = d.kpis;
  const noTraffic = k.requests === 0;
  const series = d.series;
  const spendNotComparable = k.cost_unknown_count || d.previous.cost_unknown_count;

  return (
    <div className="space-y-4">
      {header}
      {q.error && <ErrorBox error={q.error} />}
      {project && <WorkflowStrip project={project} />}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Requests" value={num(k.requests)}
          delta={<KpiDelta value={d.deltas.requests} suffix={prevLabel} />} deltaTone={deltaTone(d.deltas.requests)}
          spark={sparkOf(series.map((p) => p.requests))} sparkTone="accent" />
        <KpiCard label="Task success rate" value={pct(k.success_rate)}
          delta={<KpiDelta value={d.deltas.success_rate} kind="points" better="up" suffix={prevLabel} />}
          deltaTone={deltaTone(d.deltas.success_rate, "points", "up")}
          foot={<>{num(k.passed)} passed of {num(k.decided)} evaluated{k.unknown ? ` · ${num(k.unknown)} not evaluated` : ""}</>}
          spark={sparkOf(series.map((p) => p.success_rate))} sparkTone="good" />
        <KpiCard label="Known spend" value={k.spend_usd === null ? (k.cost_unknown_count ? "unknown" : "—") : usd(k.spend_usd)}
          tone={k.cost_unknown_count ? "warn" : undefined}
          delta={<KpiDelta value={d.deltas.spend_usd} better="down"
            empty={spendNotComparable ? "not comparable: some costs unknown" : "no previous data"}
            suffix={d.deltas.spend_usd !== null ? prevLabel : undefined} />}
          deltaTone={deltaTone(d.deltas.spend_usd, "relative", "down")}
          foot={k.cost_unknown_count > 0 ? <span className="text-warn">{num(k.cost_unknown_count)} requests with unknown cost (not included)</span> : undefined}
          spark={sparkOf(series.map((p) => p.spend_usd))} sparkTone="info" />
        <KpiCard label="Average latency" value={ms(k.latency_avg_ms)}
          delta={<KpiDelta value={d.deltas.latency_avg_ms} better="down" suffix={prevLabel} />}
          deltaTone={deltaTone(d.deltas.latency_avg_ms, "relative", "down")}
          foot={<>P95 {ms(k.latency_p95_ms)}</>}
          spark={sparkOf(series.map((p) => p.latency_avg_ms))} sparkTone="warn" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card title="Requests over time"
          subtitle={`Daily totals, UTC days · ${num(d.totals.requests_all_time)} requests all time`}
          actions={<Legend items={[{ label: "Requests", color: REQUESTS_COLOR }, { label: "Successful", color: SUCCESS_COLOR }]} />}>
          {noTraffic ? <NoData>No requests in the last {days} days. Run an experiment, the playground or the gateway to see traffic.</NoData>
            : <RequestsChart data={series} />}
        </Card>
        <ActiveExperiments items={d.active_experiments} />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Recommendations items={d.recommendations} />
        <Deployments dep={d.deployments} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <ProviderUsage usage={d.usage} />
        <CostDistribution usage={d.usage} kpis={k} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Error trend" subtitle="Requests that ended in an error, per UTC day">
          <KpiCard className="mb-3 border-0 bg-transparent p-0 shadow-none" label="Error rate" value={pct(k.error_rate)}
            tone={k.error_rate && k.error_rate > 0.05 ? "bad" : undefined}
            delta={<KpiDelta value={d.deltas.error_rate} kind="points" better="down" suffix={prevLabel} />}
            deltaTone={deltaTone(d.deltas.error_rate, "points", "down")}
            foot={<>{num(k.errors)} errored requests</>} />
          {noTraffic ? <NoData>No requests in this period.</NoData> : k.errors === 0
            ? <NoData tone="good">No errors in the last {days} days.</NoData> : <ErrorChart data={series} />}
        </Card>
        <Card title="Top errors" subtitle={`Most frequent error messages, last ${days} days`}>
          {d.top_errors.length === 0 ? <NoData tone={noTraffic ? undefined : "good"}>{noTraffic ? "No requests in this period." : "No errors recorded."}</NoData> : (
            <ul className="space-y-2">
              {d.top_errors.map((e) => (
                <li key={e.message}>
                  <Tile className="p-3">
                    <div className="flex items-start justify-between gap-2">
                      <span className="mono line-clamp-2 break-all text-xs text-text-2">{e.message}</span>
                      <Badge tone="bad" className="tabular">{num(e.count)}</Badge>
                    </div>
                    <div className="mt-1 text-[11.5px] text-muted">last seen {ago(e.last_seen)}</div>
                  </Tile>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <RecentAlerts alerts={d.alerts} />
      </div>

      <Card title="Recent requests" subtitle="The 10 latest traces. Select one to inspect it."
        actions={<Link href="/traces" className={cardLink}>All traces</Link>}>
        {d.recent_requests.length === 0 ? <NoData>No requests have been recorded yet.</NoData> : (
          <Table className="rounded-none border-0 bg-transparent shadow-none" head={["Request", "Status", "Source", "Configuration", "Latency", "Cost", "When"]}>
            {d.recent_requests.map((t) => (
              <tr key={t.id} className="cursor-pointer" onClick={() => setTrace(t.id)}
                tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setTrace(t.id); }}>
                <Td><span className="mono text-xs">{t.id}</span>
                  {d.scope.projects > 1 && t.project_name && <div className="text-[11px] text-muted">{t.project_name}</div>}</Td>
                <Td><StatusBadge status={t.status} /></Td>
                <Td className="text-xs"><span className="capitalize">{t.source}</span>{t.variant_key && <div className="mono text-[11px] text-muted">{t.variant_key}</div>}</Td>
                <Td className="text-xs">{t.config_name ?? <span className="text-muted">{t.error ? "not assigned" : "—"}</span>}
                  {t.model && <div className="text-[11px] text-muted">{t.model} · {t.provider}</div>}</Td>
                <Td className="mono whitespace-nowrap text-xs">{ms(t.latency_ms)}</Td>
                <Td className={cn("mono whitespace-nowrap text-xs", t.cost_usd === null && "text-muted")}>{t.cost_usd === null && NO_CALL_STATUSES.includes(t.status) ? "—" : usd(t.cost_usd, 6)}</Td>
                <Td className="whitespace-nowrap text-xs text-muted">{ago(t.created_at)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <TraceDrawer id={trace} onClose={() => setTrace(null)} />
    </div>
  );
}

function NoData({ children, tone }: { children: React.ReactNode; tone?: "good" }) {
  return (
    <div className={cn("flex min-h-32 items-center justify-center gap-2 rounded-[12px] border border-dashed border-border-strong px-4 py-8 text-center text-[13px]",
      tone === "good" ? "text-good" : "text-muted")}>
      {tone === "good" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <Info className="h-4 w-4 shrink-0" />}<span>{children}</span>
    </div>
  );
}

function ActiveExperiments({ items }: { items: OverviewData["active_experiments"] }) {
  return (
    <Card title="Active experiments" subtitle="Running, paused or awaiting analysis"
      actions={<Link href="/experiments" className={cardLink}>All experiments</Link>}>
      {items.length === 0 ? (
        <NoData>No active experiments. <Link className="text-accent hover:underline" href="/experiments/new">Start one</Link></NoData>
      ) : (
        <ul className="space-y-2.5">
          {items.map((e) => (
            <li key={e.id}>
              <Tile href={`/experiments/${e.id}`}>
                <div className="flex items-center gap-2">
                  <FlaskConical className="h-4 w-4 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{e.name}</span>
                  <StatusBadge status={e.status} />
                </div>
                <div className="mt-1 mb-2.5 text-xs text-muted">{typeLabel[e.type] ?? e.type} · {e.variants} variants · {e.mode}
                  {e.project_name ? ` · ${e.project_name}` : ""}</div>
                <Bar value={e.progress} tone={e.status === "running" ? "info" : "accent"} />
                <div className="mt-2 flex justify-between gap-2 text-xs text-muted">
                  <span className="mono">{num(e.processed)}{e.total !== null ? ` / ${num(e.total)}` : ""} inputs{e.progress !== null ? ` (${pct(e.progress, 0)})` : ""}</span>
                  <span>success {pct(e.success_rate)}</span>
                </div>
              </Tile>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ProviderUsage({ usage }: { usage: OverviewData["usage"] }) {
  return (
    <Card title="Usage by provider and model" subtitle="Requests attributed to a configuration in this period"
      actions={<Link href="/providers" className={cardLink}>Providers</Link>}>
      {usage.models.length === 0 ? <NoData>No model calls in this period.</NoData> : (
        <>
          <Table className="rounded-none border-0 bg-transparent shadow-none" head={["Model", "Provider", "Requests", "Task success", "Errors", "Avg latency", "Known spend"]}>
            {usage.models.map((m) => (
              <tr key={m.model_id}>
                <Td>
                  <div className="flex items-center gap-2.5">
                    <IconTile size="sm">{initials(m.model)}</IconTile>
                    <div className="min-w-0">
                      <div className="font-medium">{m.model}</div>
                      <div className="mono text-[11px] text-muted">{m.model_identifier}</div>
                    </div>
                  </div>
                </Td>
                <Td className="text-xs">{m.provider}</Td>
                <Td className="mono">{num(m.requests)}</Td>
                <Td className="min-w-32">
                  <div className="mono">{pct(m.success_rate)}</div>
                  <div className="mt-1"><Bar value={m.success_rate} tone="good" /></div>
                  <div className="mt-1 text-[11px] text-muted">{num(m.passed)} / {num(m.passed + m.failed)}</div>
                </Td>
                <Td className={cn("mono", m.errors > 0 && "text-bad")}>{num(m.errors)}</Td>
                <Td className="mono whitespace-nowrap">{ms(m.latency_avg_ms)}</Td>
                <Td className="whitespace-nowrap">
                  <span className={cn("mono", m.spend_usd === null && "text-warn")}>{usd(m.spend_usd)}</span>
                  {m.cost_unknown_count > 0 && <div className="text-[11px] text-warn">{num(m.cost_unknown_count)} unknown cost</div>}
                </Td>
              </tr>
            ))}
          </Table>
          {usage.providers.length > 1 && (
            <div className="mt-4">
              <SectionLabel>By provider</SectionLabel>
              <div className="grid gap-2 sm:grid-cols-2">
                {usage.providers.map((p) => (
                  <Tile key={p.provider_id} className="flex items-center gap-2.5 p-3">
                    <IconTile size="sm" tone="neutral">{initials(p.provider)}</IconTile>
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium">{p.provider}</div>
                      <div className="text-xs text-muted"><span className="mono">{num(p.requests)}</span> requests · <span className="mono">{usd(p.spend_usd)}</span> · <span className="mono">{ms(p.latency_avg_ms)}</span></div>
                    </div>
                  </Tile>
                ))}
              </div>
            </div>
          )}
          {usage.unattributed_requests > 0 && (
            <p className="mt-3 text-xs text-muted">{num(usage.unattributed_requests)} requests are not attributed to a configuration (they failed before a variant was assigned).</p>
          )}
        </>
      )}
    </Card>
  );
}

function CostDistribution({ usage, kpis }: { usage: OverviewData["usage"]; kpis: Kpis }) {
  const known = usage.models.filter((m) => m.spend_usd !== null);
  const total = known.reduce((s, m) => s + (m.spend_usd ?? 0), 0);
  const unknownModels = usage.models.filter((m) => m.spend_usd === null);
  return (
    <Card title="Cost distribution" subtitle="Share of known spend by model">
      {usage.models.length === 0 ? <NoData>No model calls in this period.</NoData> : (
        <div className="space-y-4">
          {known.length === 0 ? (
            <Callout tone="warn">No request in this period has a known cost. Add pricing to the models to track spend.</Callout>
          ) : (
            <ul className="space-y-3">
              {known.sort((a, b) => (b.spend_usd ?? 0) - (a.spend_usd ?? 0)).map((m) => {
                const share = total > 0 ? (m.spend_usd ?? 0) / total : null;
                return (
                  <li key={m.model_id}>
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                      <span className="flex min-w-0 items-center gap-2">
                        <IconTile size="sm">{initials(m.model)}</IconTile>
                        <span className="truncate font-medium">{m.model}</span>
                      </span>
                      <span className="mono whitespace-nowrap text-muted">{usd(m.spend_usd)} · {pct(share, 0)}</span>
                    </div>
                    <Bar value={share} />
                  </li>
                );
              })}
            </ul>
          )}
          {unknownModels.length > 0 && (
            <Callout tone="warn">
              Cost unknown for {unknownModels.map((m) => m.model).join(", ")} ({num(unknownModels.reduce((s, m) => s + m.cost_unknown_count, 0))} requests).
              These are excluded from spend, not counted as $0.
            </Callout>
          )}
          {usage.by_source.length > 0 && (
            <div>
              <SectionLabel>By source</SectionLabel>
              <div className="divide-y rounded-[12px] border bg-panel-2 text-xs">
                {usage.by_source.map((s) => (
                  <div key={s.source} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="capitalize">{s.source}</span>
                    <span className="text-muted"><span className="mono">{num(s.requests)}</span> requests · <span className="mono">{usd(s.spend_usd)}</span>
                      {s.cost_unknown_count > 0 && <span className="text-warn">{` (+${num(s.cost_unknown_count)} unknown)`}</span>}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {kpis.judge_spend_usd !== null && (
            <p className="text-xs text-muted">LLM judge spend (not included above): <span className="mono">{usd(kpis.judge_spend_usd)}</span></p>
          )}
        </div>
      )}
    </Card>
  );
}

function RecentAlerts({ alerts }: { alerts: OverviewData["alerts"] }) {
  return (
    <Card title={<span className="flex flex-wrap items-center gap-2">Open alerts
      {alerts.open > 0 && <Badge tone="bad">{alerts.open} open</Badge>}
      {alerts.acknowledged > 0 && <Badge tone="warn">{alerts.acknowledged} acknowledged</Badge>}</span>}
      actions={<Link href="/alerts" className={cardLink}>Alerts</Link>}>
      {alerts.items.length === 0 ? <NoData tone="good">No open alerts.</NoData> : (
        <ul className="space-y-2">
          {alerts.items.map((a) => (
            <li key={a.id}>
              <Tile className="flex gap-3 p-3">
                <IconTile icon={Bell} size="sm" tone={a.status === "open" ? "bad" : "warn"} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">{a.rule_name}<StatusBadge status={a.status} /></div>
                  <div className="mt-0.5 text-xs text-muted">{a.message}</div>
                  <div className="mt-0.5 text-[11px] text-muted">{a.project_name ? `${a.project_name} · ` : ""}{ago(a.created_at)}</div>
                </div>
              </Tile>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Recommendations({ items }: { items: OverviewData["recommendations"] }) {
  return (
    <Card title="Decision feed"
      subtitle="Experiment recommendations for experiments awaiting analysis, from the latest stored Flagsmith results. Recommendations only: releases need human approval.">
      {items.length === 0 ? <NoData>No experiments are awaiting analysis.</NoData> : (
        <ul>
          {items.map((r) => {
            const tone = r.recommendation ? REC_TONE[r.recommendation] ?? "neutral" : "warn";
            return (
              <li key={r.experiment_id} className="border-b border-dashed last:border-b-0">
                <Link href={`/experiments/${r.experiment_id}`} className="group -mx-2 flex gap-3 rounded-[10px] px-2 py-3 transition hover:bg-panel-2">
                  <IconTile icon={REC_ICON[tone]} tone={tone} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="min-w-0 truncate text-[13.5px] font-medium group-hover:text-accent">{r.name}</span>
                      <Badge tone={tone} className="h-auto max-w-full py-0.5 whitespace-normal">{r.label}</Badge>
                    </div>
                    <p className="mt-0.5 text-[12.5px] text-muted">{typeLabel[r.type] ?? r.type}{r.project_name ? ` · ${r.project_name}` : ""}
                      {` · results ${r.last_results_at ? ago(r.last_results_at) : "not fetched yet"}`}</p>
                    {r.best_variant && r.best_chance_to_win !== null && (
                      <p className="mt-1 text-[12.5px] text-text-2">Best challenger <span className="mono">{r.best_variant}</span>: <span className="tabular font-medium">{pct(r.best_chance_to_win)}</span> chance to beat control</p>
                    )}
                    {r.reasons.length > 0 && <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs text-muted">
                      {r.reasons.map((x, i) => <li key={i} className="line-clamp-2">{x}</li>)}</ul>}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function Deployments({ dep }: { dep: OverviewData["deployments"] }) {
  return (
    <Card title="Deployments" subtitle="What each project serves in production"
      actions={<Link href="/deployments" className={cardLink}>Deployments</Link>}>
      <div className="mb-3 grid grid-cols-3 gap-2">
        <MiniStat label="Deployments" value={num(dep.total)} />
        <MiniStat label="Pending releases" value={num(dep.pending_release_requests)} tone={dep.pending_release_requests ? "warn" : undefined} />
        <MiniStat label="Kill switches on" value={num(dep.kill_switches_on)} tone={dep.kill_switches_on ? "bad" : undefined} />
      </div>
      {dep.items.length === 0 ? (
        <NoData>Nothing is deployed yet{dep.projects_without_deployment ? ` (${dep.projects_without_deployment} projects without a deployment)` : ""}. Release a configuration from an experiment once a human approves it.</NoData>
      ) : (
        <ul className="space-y-2">
          {dep.items.map((x) => (
            <li key={x.id}>
              <Tile className="flex gap-3 p-3 text-xs">
                <IconTile icon={Rocket} size="sm" tone={x.kill_switch ? "bad" : "accent"} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium">{x.project_name ?? x.project_id}</span>
                    <span className="flex gap-1">{x.kill_switch && <Badge tone="bad">kill switch</Badge>}<StatusBadge status={x.status} /></span>
                  </div>
                  <div className="mt-1 text-muted">Stable: {x.stable ? <>{x.stable.name} (<span className="mono">{x.stable.model}</span>)</> : "none"}</div>
                  {x.candidate && <div className="text-muted">Candidate: {x.candidate.name} (<span className="mono">{x.candidate.model}</span>) at <span className="tabular">{x.candidate_pct}%</span> · {x.strategy}</div>}
                  {x.pending_releases > 0 && <div className="mt-1 text-warn">{x.pending_releases} release request{x.pending_releases > 1 ? "s" : ""} awaiting approval</div>}
                </div>
              </Tile>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function MiniStat({ label, value, tone }: { label: string; value: string; tone?: "warn" | "bad" }) {
  return (
    <Tile className="px-3 py-2.5">
      <div className={cn("tabular text-[20px] font-semibold leading-tight tracking-[-0.03em]", tone === "warn" && "text-warn", tone === "bad" && "text-bad")}>{value}</div>
      <div className="mt-0.5 text-[11.5px] text-muted">{label}</div>
    </Tile>
  );
}
