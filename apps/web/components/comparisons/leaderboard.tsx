"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, FlaskConical, Network, TestTube2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Badge, Bar, Button, Callout, Empty, ErrorBox, IconTile, Segmented, Select, Spinner, StatusBadge, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, ms, num, pct, usd } from "@/lib/format";

type Evidence = "experiment" | "playground" | "gateway";
type Metrics = {
  requests: number; passed: number; failed: number; unknown: number; errors: number; success_rate: number | null;
  decided_success_rate: number | null; error_rate: number | null; quality_mean: number | null; quality_n: number;
  latency_p50_ms: number | null; latency_p95_ms: number | null; cost_total_usd: number | null; cost_mean_usd: number | null;
  cost_unknown_count: number; cost_known_count: number; unknown_evaluations: number; last_at: string | null;
};
type Row = {
  config: { id: string; name: string; archived: boolean; model: { display_name: string; provider: string; priced: boolean }; prompt: { template_name: string; version: number } };
  evidence: Record<Evidence, Metrics | null>; requests: number; unassigned_errors: number; not_assigned: number;
  experiments: { experiment_id: string; name: string; status: string | null; variant_key: string; requests: number }[];
};
type Resp = { evidence_types: Record<Evidence, { label: string; description: string }>; totals: Record<string, number>; configs: Row[]; notes: string[]; generated_at: string };

const SORTS: { value: keyof Metrics; label: string; higherBetter: boolean }[] = [
  { value: "success_rate", label: "Success rate", higherBetter: true },
  { value: "decided_success_rate", label: "Decided success rate", higherBetter: true },
  { value: "quality_mean", label: "Quality score", higherBetter: true },
  { value: "latency_p95_ms", label: "P95 latency", higherBetter: false },
  { value: "cost_mean_usd", label: "Mean cost", higherBetter: false },
  { value: "requests", label: "Requests", higherBetter: true },
];

const SMALL_N = 30;
const ICONS: Record<Evidence, typeof FlaskConical> = { experiment: FlaskConical, playground: TestTube2, gateway: Network };

export function Leaderboard({ projectId }: { projectId: string }) {
  const [evidence, setEvidence] = useState<Evidence>("experiment");
  const [days, setDays] = useState("");
  const [sort, setSort] = useState<keyof Metrics>("success_rate");
  const [desc, setDesc] = useState(true);
  const q = useQuery({
    queryKey: ["comparisons-configs", projectId, days],
    queryFn: () => api<Resp>(`/projects/${projectId}/comparisons/configs${days ? `?days=${days}` : ""}`),
    refetchInterval: 15000,
  });

  const { withData, without } = useMemo(() => {
    const rows = q.data?.configs ?? [];
    const withData = rows.filter((r) => r.evidence[evidence]);
    const without = rows.filter((r) => !r.evidence[evidence]);
    withData.sort((a, b) => {
      const x = a.evidence[evidence]![sort] as number | null, y = b.evidence[evidence]![sort] as number | null;
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return desc ? y - x : x - y;
    });
    return { withData, without };
  }, [q.data, evidence, sort, desc]);

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const meta = d.evidence_types[evidence];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Evidence type" value={evidence} onChange={setEvidence}
          options={(Object.keys(d.evidence_types) as Evidence[]).map((k) => {
            const Icon = ICONS[k];
            return {
              value: k, title: d.evidence_types[k].description,
              label: <><Icon className="h-3.5 w-3.5" />{d.evidence_types[k].label}<span className="mono tabular text-[11px] opacity-70">{num(d.totals[k] ?? 0)}</span></>,
            };
          })} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Select className="w-36" value={days} onChange={setDays} options={[{ value: "", label: "All time" }, { value: "1", label: "Last 24 hours" }, { value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }]} />
          <Select className="w-48" value={sort} onChange={(v) => { setSort(v as keyof Metrics); setDesc(SORTS.find((s) => s.value === v)?.higherBetter ?? true); }}
            options={SORTS.map((s) => ({ value: s.value, label: `Sort: ${s.label}` }))} />
          <Button variant="secondary" className="w-9 px-0" onClick={() => setDesc(!desc)} title={desc ? "Descending" : "Ascending"}>
            {desc ? <ArrowDown className="h-4 w-4" /> : <ArrowUp className="h-4 w-4" />}
          </Button>
        </div>
      </div>

      <Callout tone={evidence === "experiment" ? "good" : "warn"} icon={ICONS[evidence]} title={meta.label}>
        {meta.description}{evidence !== "experiment" ? " These numbers are kept apart from experiment evidence and never combined with it." : " Ordering is a sort, not a winner declaration: decide per experiment, then request an approved release."}
      </Callout>

      {!withData.length ? (
        <Empty title={`No ${meta.label.toLowerCase()} yet`}>
          {evidence === "experiment" ? <>Launch an <Link className="text-accent" href="/experiments/new">experiment</Link> to collect randomized evidence.</>
            : evidence === "playground" ? <>Run configurations side by side in the <Link className="text-accent" href="/playground">playground</Link>.</>
              : <>Send traffic through the <Link className="text-accent" href="/gateway">gateway</Link>.</>}
        </Empty>
      ) : (
        <Table head={["Configuration", "Requests", "Passed / failed / unknown / errors", "Success rate", "Decided", "Quality", "Latency P50 / P95", "Cost (known)", "Unknown cost", evidence === "experiment" ? "Experiments" : "Last request"]}>
          {withData.map((r) => {
            const m = r.evidence[evidence]!;
            return (
              <tr key={r.config.id}>
                <Td className="min-w-64">
                  <div className="flex items-start gap-2.5">
                    <IconTile size="sm" tone="neutral">{r.config.model.display_name.trim().charAt(0).toUpperCase()}</IconTile>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium">{r.config.name}{r.config.archived && <Badge>archived</Badge>}</div>
                      <div className="text-xs text-muted"><span className="mono">{r.config.model.display_name}</span> ({r.config.model.provider}) · {r.config.prompt.template_name} v{r.config.prompt.version}</div>
                      <div className="mono text-[11px] text-muted">{r.config.id}</div>
                    </div>
                  </div>
                </Td>
                <Td className="mono tabular whitespace-nowrap">
                  {num(m.requests)}
                  {m.requests < SMALL_N && <div><Badge tone="warn" className="mt-1">small sample</Badge></div>}
                </Td>
                <Td className="whitespace-nowrap mono text-xs">
                  <span className="text-good">{m.passed}</span> / <span className="text-bad">{m.failed}</span> / <span className="text-warn">{m.unknown}</span> / <span className="text-bad">{m.errors}</span>
                  {m.unknown_evaluations > 0 && <div className="text-[11px] text-muted">{num(m.unknown_evaluations)} unknown evaluations</div>}
                </Td>
                <Td className="min-w-36">
                  <div className="flex items-center gap-2"><span className="mono tabular w-12 text-xs">{pct(m.success_rate)}</span><div className="w-20"><Bar value={m.success_rate} tone="accent" /></div></div>
                  <div className="mt-0.5 text-[11px] text-muted">error rate <span className="mono tabular">{pct(m.error_rate)}</span></div>
                </Td>
                <Td className="min-w-28">
                  <div className="mono tabular text-xs">{pct(m.decided_success_rate)}</div>
                  {m.decided_success_rate !== null && <div className="mt-1 w-20"><Bar value={m.decided_success_rate} tone="info" /></div>}
                </Td>
                <Td className="min-w-28 whitespace-nowrap text-xs">
                  <span className="mono tabular">{m.quality_mean === null ? "—" : m.quality_mean.toFixed(3)}</span>{m.quality_n > 0 && <span className="text-muted"> (n={num(m.quality_n)})</span>}
                  {m.quality_mean !== null && <div className="mt-1 w-20"><Bar value={m.quality_mean} tone="accent" /></div>}
                </Td>
                <Td className="whitespace-nowrap mono tabular text-xs">{ms(m.latency_p50_ms)} / {ms(m.latency_p95_ms)}</Td>
                <Td className="whitespace-nowrap text-xs">
                  <div className={m.cost_known_count ? "mono tabular" : "mono text-warn"}>{m.cost_known_count ? usd(m.cost_total_usd, 5) : "unknown"}</div>
                  {m.cost_known_count > 0 && <div className="text-[11px] text-muted">mean {usd(m.cost_mean_usd, 6)} · n={num(m.cost_known_count)}</div>}
                </Td>
                <Td className="text-xs">{m.cost_unknown_count ? <span className="text-warn"><span className="mono tabular">{num(m.cost_unknown_count)}</span>{!r.config.model.priced && " · model has no pricing"}</span> : <span className="text-muted">0</span>}</Td>
                <Td className="text-xs">
                  {evidence === "experiment" ? (
                    <div className="flex max-w-64 flex-wrap gap-1">{r.experiments.map((e) => (
                      <Link key={`${e.experiment_id}-${e.variant_key}`} href={`/experiments/${e.experiment_id}`} className="inline-flex items-center gap-1 rounded-full border bg-panel-2 px-2 py-0.5 transition hover:border-border-strong hover:text-accent" title={`variant ${e.variant_key}`}>
                        {e.name} · {num(e.requests)} {e.status && <StatusBadge status={e.status} />}
                      </Link>))}</div>
                  ) : <span className="text-muted">{ago(m.last_at)}</span>}
                </Td>
              </tr>
            );
          })}
        </Table>
      )}

      {evidence === "experiment" && withData.some((r) => r.experiments.length > 1) && (
        <Callout tone="warn">Some configurations pooled results from more than one experiment. Different experiments may use different datasets or allocations: compare within one experiment on the side-by-side tab before deciding.</Callout>
      )}
      {evidence === "experiment" && (d.totals.unassigned ?? 0) > 0 && (
        <Callout tone="warn">{num(d.totals.unassigned)} experiment request(s) were never assigned a variant (assignment errors). They are not counted in any column above.</Callout>
      )}
      {without.length > 0 && withData.length > 0 && (
        <p className="text-xs text-muted">No {meta.label.toLowerCase()} for: {without.map((r) => r.config.name).join(", ")}.</p>
      )}
      <ul className="space-y-0.5 text-xs text-muted">{d.notes.map((n, i) => <li key={i}>• {n}</li>)}</ul>
      <p className="text-[11px] text-muted">Computed {ago(d.generated_at)} from ModelXpert traces.</p>
    </div>
  );
}
