"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ClipboardList, EyeOff, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { can, useProject } from "@/components/project-context";
import { TraceDrawer } from "@/components/trace-drawer";
import { Badge, Button, Callout, Chips, Empty, ErrorBox, KpiCard, PageHeader, Select, Spinner, StatusBadge, Table, Td } from "@/components/ui";
import { api, post } from "@/lib/api";
import { ago, ms, num, usd } from "@/lib/format";

type Facet = { value: string; count: number };
type Facets = {
  total: number; statuses: Facet[]; sources: Facet[]; variants: Facet[];
  experiments: (Facet & { name: string; status: string | null })[];
  configs: (Facet & { name: string; model: string | null })[];
};
type TraceRow = {
  id: string; status: string; source: string; routing: string | null; experiment_id: string | null; variant_key: string | null;
  config_id: string | null; config_name: string | null; identity: string | null; latency_ms: number | null;
  input_tokens: number | null; output_tokens: number | null; cost_usd: number | null; events_status: string;
  quality_score: number | null; error: string | null; created_at: string;
  /** Set by the API for roles that review blind: identifying fields arrive as null (hidden, not zero). */
  blind?: boolean;
};

const FILTER_KEYS = ["status", "source", "experiment_id", "config_id", "variant"] as const;
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>;
const PAGE_SIZES = [25, 50, 100];

export default function TracesPage() {
  const { project, me } = useProject();
  const qc = useQueryClient();
  const [filters, setFilters] = useState<Filters>({});
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(50);
  const [live, setLive] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  // Allow deep links such as /traces?experiment_id=exp_123
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const init: Filters = {};
    FILTER_KEYS.forEach((k) => { const v = sp.get(k); if (v) init[k] = v; });
    if (Object.keys(init).length) setFilters(init);
  }, []);

  useEffect(() => { setOffset(0); }, [project?.id]);

  const facets = useQuery({
    queryKey: ["trace-facets", project?.id], enabled: !!project,
    queryFn: () => api<Facets>(`/projects/${project!.id}/traces/facets`),
    refetchInterval: live ? 10000 : false,
  });

  const params = useMemo(() => {
    const p = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    Object.entries(filters).forEach(([k, v]) => v && p.set(k, v));
    return p.toString();
  }, [filters, offset, limit]);

  const list = useQuery({
    queryKey: ["traces", project?.id, params], enabled: !!project,
    queryFn: () => api<{ total: number; blind?: boolean; items: TraceRow[] }>(`/projects/${project!.id}/traces?${params}`),
    refetchInterval: live ? 5000 : false,
    placeholderData: (prev) => prev,
  });

  const queue = useMutation({
    mutationFn: (id: string) => post(`/traces/${id}/review`, { reason: "manually queued from traces" }),
    onSuccess: () => { toast.success("Added to the review queue"); qc.invalidateQueries({ queryKey: ["reviews"] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const setFilter = (k: keyof Filters, v: string) => { setFilters((f) => ({ ...f, [k]: v || undefined })); setOffset(0); };
  const active = Object.entries(filters).filter(([, v]) => v);
  const f = facets.data;
  const expName = (id: string | null) => (id && f?.experiments.find((e) => e.value === id)?.name) || id;
  const statusCount = (s: string) => f?.statuses.find((x) => x.value === s)?.count ?? 0;
  const total = list.data?.total ?? 0;
  const canReview = can(me?.role, "reviewer");

  if (!project) return <div><PageHeader title="Request traces" /><Empty title="No project selected">Create or select a project to see its traces.</Empty></div>;

  return (
    <div>
      <PageHeader title="Request traces"
        description="Every model call in this project: experiment runs, gateway traffic and playground comparisons, with evaluation results, latency and cost."
        actions={<>
          <Button variant={live ? "primary" : "secondary"} onClick={() => setLive((v) => !v)} title="Refresh automatically">
            <RefreshCw className={live ? "h-4 w-4 animate-spin [animation-duration:3s]" : "h-4 w-4"} /> {live ? "Live" : "Paused"}
          </Button>
          <Button variant="secondary" onClick={() => { facets.refetch(); list.refetch(); }}>Refresh</Button>
        </>} />

      {f && f.total > 0 && (
        <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <KpiCard label="All traces" value={num(f.total)} foot="whole project" />
          <KpiCard label="Passed" value={num(statusCount("passed"))} tone={statusCount("passed") ? "good" : undefined} />
          <KpiCard label="Failed" value={num(statusCount("failed"))} tone={statusCount("failed") ? "bad" : undefined} />
          <KpiCard label="Errors" value={num(statusCount("error"))} tone={statusCount("error") ? "bad" : undefined} />
          <KpiCard label="Unknown" value={num(statusCount("unknown"))} foot="never counted as pass or fail" tone={statusCount("unknown") ? "warn" : undefined} />
        </div>
      )}

      <div className="mb-3 space-y-2.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Status</span>
            <Chips label="Filter by status" value={filters.status ?? ""} onChange={(v) => setFilter("status", v)}
              options={[{ value: "", label: "All", count: f?.total }, ...(f?.statuses ?? []).map((s) => ({ value: s.value, label: s.value, count: s.count }))]} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Source</span>
            <Chips label="Filter by source" value={filters.source ?? ""} onChange={(v) => setFilter("source", v)}
              options={[{ value: "", label: "All", count: f?.total }, ...(f?.sources ?? []).map((s) => ({ value: s.value, label: s.value, count: s.count }))]} />
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          <Select value={filters.experiment_id} onChange={(v) => setFilter("experiment_id", v)} placeholder="Any experiment"
            options={(f?.experiments ?? []).map((e) => ({ value: e.value, label: `${e.name} (${e.count})` }))} />
          <Select value={filters.config_id} onChange={(v) => setFilter("config_id", v)} placeholder="Any configuration"
            options={(f?.configs ?? []).map((c) => ({ value: c.value, label: `${c.name}${c.model ? ` · ${c.model}` : ""} (${c.count})` }))} />
          <Select value={filters.variant} onChange={(v) => setFilter("variant", v)} placeholder="Any variant"
            options={(f?.variants ?? []).map((s) => ({ value: s.value, label: `${s.value} (${s.count})` }))} />
        </div>
      </div>
      {active.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-xs">
          {active.map(([k, v]) => (
            <button key={k} onClick={() => setFilter(k as keyof Filters, "")} title="Remove this filter"
              className="inline-flex h-[26px] items-center gap-1 rounded-full border bg-panel px-2.5 transition hover:border-border-strong">
              <span className="text-muted">{k.replace("_id", "")}:</span>
              <span className="max-w-48 truncate">{k === "experiment_id" ? expName(v!) : k === "config_id" ? (f?.configs.find((c) => c.value === v)?.name ?? v) : v}</span>
              <X className="h-3 w-3 text-muted" />
            </button>
          ))}
          <button className="px-1 text-muted hover:text-text" onClick={() => { setFilters({}); setOffset(0); }}>Clear all</button>
        </div>
      )}
      <ErrorBox error={facets.error || list.error} />
      {list.data?.blind && (
        <Callout tone="accent" icon={EyeOff} className="mb-3" title="Blind view">
          Configuration, variant, routing, latency, tokens and cost are hidden in blind review for your role, so outputs are judged without knowing which model produced them.
        </Callout>
      )}

      {list.isLoading ? <Spinner label="Loading traces…" /> : !list.data?.items.length ? (
        <Empty title={active.length ? "No traces match these filters" : "No traces yet"}>
          {active.length ? "Try removing a filter." : "Traces appear here when experiments run, the gateway serves requests or the playground is used."}
        </Empty>
      ) : (
        <>
          <Table head={["Trace", "Status", "Source", "Experiment / variant", "Configuration", "Latency", "Tokens in/out", "Cost", "Events", "When", ""]}>
            {list.data.items.map((t) => {
              const blind = !!(t.blind ?? list.data.blind);
              return (
                <tr key={t.id} className="cursor-pointer" onClick={() => setOpen(t.id)}>
                  <Td><span className="mono text-[12.5px]">{t.id}</span>
                    {t.error && <div className="mt-0.5 line-clamp-1 max-w-56 text-xs text-bad" title={t.error}>{t.error}</div>}</Td>
                  <Td><StatusBadge status={t.status} /></Td>
                  <Td className="whitespace-nowrap text-xs">
                    <div className="flex items-center gap-1.5">
                      <Badge className="border bg-transparent">{t.source}</Badge>
                      {t.routing && <span className="text-muted">{t.routing}</span>}
                    </div>
                    {t.source === "playground" && <div className="mt-0.5 text-[11px] text-muted">paired, not sent to Flagsmith</div>}</Td>
                  <Td className="text-xs">
                    {t.experiment_id ? <div className="max-w-48 truncate" title={expName(t.experiment_id) ?? ""}>{expName(t.experiment_id)}</div> : <span className="text-muted">—</span>}
                    {t.variant_key && <Badge tone="info" className="mono mt-0.5">{t.variant_key}</Badge>}
                  </Td>
                  <Td className="max-w-56 text-xs">{blind ? <Hidden /> : <span className="line-clamp-2">{t.config_name ?? "—"}</span>}</Td>
                  <Td className="whitespace-nowrap mono text-xs">{blind ? <Hidden /> : ms(t.latency_ms)}</Td>
                  <Td className="whitespace-nowrap mono text-xs">{blind ? <Hidden /> : <>{t.input_tokens ?? "—"} / {t.output_tokens ?? "—"}</>}</Td>
                  <Td className={blind ? "whitespace-nowrap text-xs" : t.cost_usd == null ? "whitespace-nowrap text-xs text-warn" : "whitespace-nowrap mono text-xs"}>{blind ? <Hidden /> : usd(t.cost_usd, 6)}</Td>
                  <Td>{t.events_status === "none" ? <span className="text-xs text-muted">—</span> : <StatusBadge status={t.events_status} />}</Td>
                  <Td className="whitespace-nowrap text-xs text-muted"><span title={new Date(t.created_at).toLocaleString()}>{ago(t.created_at)}</span></Td>
                  <Td>
                    {canReview && (
                      <span onClick={(e) => e.stopPropagation()}>
                        <Button size="sm" variant="ghost" title="Send to the human review queue" loading={queue.isPending && queue.variables === t.id}
                          onClick={() => queue.mutate(t.id)}><ClipboardList className="h-3.5 w-3.5" /> Review</Button>
                      </span>
                    )}
                  </Td>
                </tr>
              );
            })}
          </Table>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
            <span>{num(offset + 1)}–{num(Math.min(offset + limit, total))} of {num(total)} traces{list.isFetching && " · updating…"}</span>
            <div className="flex items-center gap-2">
              <span>Rows</span>
              <Select className="w-20" value={String(limit)} onChange={(v) => { setLimit(Number(v)); setOffset(0); }}
                options={PAGE_SIZES.map((n) => ({ value: String(n), label: String(n) }))} />
              <Button size="sm" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>
                <ChevronLeft className="h-3.5 w-3.5" /> Prev</Button>
              <Button size="sm" variant="secondary" disabled={offset + limit >= total} onClick={() => setOffset(offset + limit)}>
                Next <ChevronRight className="h-3.5 w-3.5" /></Button>
            </div>
          </div>
        </>
      )}
      <TraceDrawer id={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function Hidden() {
  return <span className="font-sans text-[11px] italic text-muted" title="Hidden in blind review">hidden</span>;
}
