"use client";

import { useQuery } from "@tanstack/react-query";
import { Check, ExternalLink, FlaskConical } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge, Bar, Callout, Card, cn, Empty, ErrorBox, IconTile, Spinner, StatusBadge, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, ms, num, pct, signedPct, typeLabel, usd } from "@/lib/format";

const MAX = 4;
const REC_TONE: Record<string, "good" | "info" | "bad" | "warn"> = {
  promote_candidate: "good", retain_control: "info", investigate_integrity: "bad", investigate_guardrail: "warn",
};

export function ExperimentCompare({ projectId }: { projectId: string }) {
  const list = useQuery({ queryKey: ["experiments", projectId], queryFn: () => api<any[]>(`/projects/${projectId}/experiments`) });
  const [ids, setIds] = useState<string[] | null>(null);
  const exps = list.data ?? [];
  useEffect(() => {
    if (ids === null && list.data) setIds(list.data.filter((e) => e.status !== "draft").slice(0, 2).map((e) => e.id));
  }, [list.data, ids]);
  const chosen = ids ?? [];
  const cmp = useQuery({
    queryKey: ["comparisons-experiments", projectId, chosen.join(",")], enabled: chosen.length > 0,
    queryFn: () => api<any>(`/projects/${projectId}/comparisons/experiments?ids=${encodeURIComponent(chosen.join(","))}`),
    refetchInterval: 15000,
  });
  const toggle = (id: string) => setIds((s) => {
    const cur = s ?? [];
    return cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= MAX ? cur : [...cur, id];
  });

  if (list.isLoading) return <Spinner />;
  if (list.error) return <ErrorBox error={list.error} />;
  if (!exps.length) return <Empty title="No experiments yet" action={<Link className="text-sm text-accent" href="/experiments/new">Create an experiment</Link>}>Side-by-side comparison needs at least one experiment.</Empty>;

  const data = cmp.data;
  return (
    <div className="space-y-4">
      <Card title="Experiments to compare" subtitle={`Pick up to ${MAX}. Summaries use stored results; Flagsmith is not refreshed from this page.`}>
        <div className="flex flex-wrap gap-2">
          {exps.map((e) => {
            const on = chosen.includes(e.id);
            const full = !on && chosen.length >= MAX;
            return (
              <button key={e.id} type="button" disabled={full} aria-pressed={on} onClick={() => toggle(e.id)}
                className={cn("inline-flex h-[34px] items-center gap-2 rounded-full border px-3 text-[13px] transition disabled:cursor-not-allowed disabled:opacity-40",
                  on ? "border-transparent bg-accent-soft font-medium text-accent" : "bg-panel text-text-2 hover:border-border-strong hover:text-text")}>
                <span className={cn("grid h-4 w-4 place-items-center rounded-[5px] border", on ? "border-accent bg-accent text-white" : "border-border-strong")}>
                  {on && <Check className="h-3 w-3" />}
                </span>
                {e.name}<StatusBadge status={e.status} />
              </button>
            );
          })}
        </div>
      </Card>

      {!chosen.length ? <Empty title="Select experiments">Choose one or more experiments above.</Empty>
        : cmp.isLoading ? <Spinner label="Building summaries…" /> : cmp.error ? <ErrorBox error={cmp.error} /> : data && (
          <>
            {data.comparability.warnings.length > 0 && (
              <Callout tone="warn" title="Read with care">
                <ul className="list-disc space-y-0.5 pl-4 text-xs">{data.comparability.warnings.map((w: string, i: number) => <li key={i}>{w}</li>)}</ul>
              </Callout>
            )}
            <div className={cn("grid gap-4", data.experiments.length > 1 && "2xl:grid-cols-2")}>
              {data.experiments.map((e: any) => <ExperimentColumn key={e.id} e={e} />)}
            </div>
            {Object.keys(data.shared_configs).length > 0 && <SharedConfigs data={data} />}
            <p className="text-xs text-muted">{data.note}</p>
          </>
        )}
    </div>
  );
}

function ExperimentColumn({ e }: { e: any }) {
  const d = e.decision;
  return (
    <Card title={<span className="flex items-center gap-2.5"><IconTile icon={FlaskConical} size="sm" />
      <Link href={`/experiments/${e.id}`} className="inline-flex min-w-0 items-center gap-1.5 hover:text-accent">{e.name} <ExternalLink className="h-3.5 w-3.5 flex-none" /></Link></span>}
      subtitle={<span className="line-clamp-2">{e.hypothesis}</span>}
      actions={<StatusBadge status={e.status} />}>
      <div className="mb-3 flex flex-wrap gap-1.5 text-xs">
        <Badge tone="accent">{typeLabel[e.type] ?? e.type}</Badge>
        <Badge>{e.mode}</Badge>
        {e.dataset ? <Badge tone="info">{e.dataset.dataset_name} v{e.dataset.version}</Badge> : <Badge>live traffic</Badge>}
        {e.suite && <Badge>suite: {e.suite.name}</Badge>}
        {e.min_effect != null && <Badge>min. lift {signedPct(e.min_effect)}</Badge>}
      </div>
      <div className="mb-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        <Mini k="Traces" v={num(e.totals.traces)} />
        <Mini k="Assigned" v={num(e.totals.assigned)} />
        <Mini k="Events pending / failed" v={`${num(e.outbox.pending ?? 0)} / ${num(e.outbox.failed ?? 0)}`} warn={!!e.outbox.failed} />
        <Mini k="Flagsmith results" v={e.flagsmith.has_results ? (e.flagsmith.as_of ? ago(e.flagsmith.as_of) : "stored") : "none yet"} warn={!e.flagsmith.has_results} />
      </div>
      {d && (() => {
        const body = <>
          {d.reasons?.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">{d.reasons.slice(0, 3).map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>}
          <p className="mt-1 text-[11px] opacity-80">Recommendation only: releasing a configuration needs human approval.</p>
        </>;
        const tone = REC_TONE[d.recommendation];
        return tone ? <Callout tone={tone} className="mb-3" title={d.label}>{body}</Callout> : (
          <div className="mb-3 rounded-[12px] border bg-panel-2 px-3.5 py-3 text-[13px]"><div className="font-semibold">{d.label}</div><div className="text-text-2">{body}</div></div>
        );
      })()}
      <Table head={["Variant", "Flagsmith success", "Lift vs control", "95% interval", "Chance to beat control", "Pass / fail / unk / err", "P95 latency", "Mean cost"]}>
        {e.variants.map((v: any) => {
          const f = v.flagsmith, m = v.metrics;
          return (
            <tr key={v.key}>
              <Td className="min-w-40">
                <div className="mono text-xs font-medium">{v.key}{v.is_control && <Badge className="ml-1.5">control</Badge>}</div>
                <div className="text-[11px] text-muted">{v.config.name} · {v.allocation}%</div>
              </Td>
              <Td className="min-w-32 whitespace-nowrap text-xs">{f.success_rate == null ? "—" : <>
                <span className="mono tabular">{pct(f.success_rate)}</span> <span className="text-muted">({num(f.conversions)}/{num(f.n)})</span>
                <div className="mt-1 w-20"><Bar value={f.success_rate} tone="accent" /></div>
              </>}</Td>
              <Td className={cn("mono tabular text-xs", f.lift != null && (f.lift >= 0 ? "text-good" : "text-bad"))}>{f.lift != null ? signedPct(f.lift) : v.is_control ? <span className="font-sans text-muted">baseline</span> : "—"}</Td>
              <Td className="whitespace-nowrap mono tabular text-xs">{f.ci_low != null ? `${signedPct(f.ci_low)} to ${signedPct(f.ci_high)}` : "—"}</Td>
              <Td className="min-w-28 text-xs">{f.chance_to_win != null ? <>
                <span className={cn("mono tabular", f.chance_to_win >= 0.95 ? "font-semibold text-good" : f.chance_to_win <= 0.05 ? "text-bad" : "")}>{pct(f.chance_to_win)}</span>
                <div className="mt-1 w-20"><Bar value={f.chance_to_win} tone={f.chance_to_win >= 0.95 ? "good" : f.chance_to_win <= 0.05 ? "bad" : "neutral"} /></div>
              </> : "—"}</Td>
              <Td className="whitespace-nowrap mono tabular text-xs">{m ? `${m.passed} / ${m.failed} / ${m.unknown} / ${m.errors}` : "—"}</Td>
              <Td className="whitespace-nowrap mono tabular text-xs">{m ? ms(m.latency_p95_ms) : "—"}</Td>
              <Td className="whitespace-nowrap text-xs">{m ? <><span className={m.cost_mean_usd == null ? "mono text-warn" : "mono tabular"}>{usd(m.cost_mean_usd, 6)}</span>{m.cost_unknown_count > 0 && <div className="text-[11px] text-warn">{num(m.cost_unknown_count)} unknown</div>}</> : "—"}</Td>
            </tr>
          );
        })}
      </Table>
      {e.balance_warnings.length > 0 && (
        <Callout tone="warn" className="mt-3 text-xs" title="Balance">
          <ul className="list-disc space-y-0.5 pl-4">{e.balance_warnings.map((w: string, i: number) => <li key={i}>{w}</li>)}</ul>
        </Callout>
      )}
    </Card>
  );
}

function SharedConfigs({ data }: { data: any }) {
  const exps: any[] = data.experiments;
  const cfgName = (cid: string) => {
    for (const e of exps) for (const v of e.variants) if (v.config.id === cid) return v.config.name;
    return cid;
  };
  return (
    <Card title="Configurations in more than one experiment" subtitle="The same immutable configuration measured in each experiment. Differences come from the inputs, allocation and timing, not from the configuration.">
      <Table head={["Configuration", ...exps.map((e) => e.name)]}>
        {Object.entries(data.shared_configs).map(([cid]) => (
          <tr key={cid}>
            <Td className="min-w-48 text-xs font-medium">{cfgName(cid)}<div className="mono text-[11px] font-normal text-muted">{cid}</div></Td>
            {exps.map((e) => {
              const v = e.variants.find((x: any) => x.config.id === cid);
              return (
                <Td key={e.id} className="text-xs">
                  {!v ? <span className="text-muted">not in this experiment</span> : <>
                    <div className="mono font-medium">{v.key}</div>
                    <div className="mt-0.5">Flagsmith <span className="mono tabular">{pct(v.flagsmith.success_rate)}</span> <span className="text-muted">(n={num(v.flagsmith.n)})</span></div>
                    {v.flagsmith.success_rate != null && <div className="mt-1 w-24"><Bar value={v.flagsmith.success_rate} tone="accent" /></div>}
                    <div className="mt-1 text-muted">traces <span className="mono tabular">{pct(v.metrics?.success_rate)}</span> (n={num(v.metrics?.n)})</div>
                  </>}
                </Td>
              );
            })}
          </tr>
        ))}
      </Table>
    </Card>
  );
}

function Mini({ k, v, warn }: { k: string; v: string; warn?: boolean }) {
  return (
    <div className="rounded-[12px] border bg-panel-2 px-3 py-2">
      <div className="text-[11px] text-muted">{k}</div>
      <div className={cn("mt-0.5 font-medium tabular", warn && "text-warn")}>{v}</div>
    </div>
  );
}
