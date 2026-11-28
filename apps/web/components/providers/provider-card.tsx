"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, KeyRound, Pencil, Plus, Power, Radar, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { can } from "@/components/project-context";
import { TraceDrawer } from "@/components/trace-drawer";
import { Badge, Button, Callout, Card, cn, ErrorBox, Modal, SectionLabel, Select, Spinner, StatusBadge, Table, Td, Tile } from "@/components/ui";
import { api, del, patch, post } from "@/lib/api";
import { ago, ms, num, pct, usd } from "@/lib/format";
import { ConnectProviderModal } from "./connect-modal";
import { DiscoverModal } from "./discover-modal";
import { HealthBadge } from "./health-badge";
import { ModelModal } from "./model-modal";
import { ProviderLogo } from "./provider-logo";
import { CAPABILITIES, CatalogEntry, ModelRow, ModelUsage, ProviderHealthResponse, ProviderRow, ProviderUsage, pricePerM, tokens } from "./types";

const capLabel = (c: string) => CAPABILITIES.find((x) => x.value === c)?.label ?? c;

const toneText = { bad: "text-bad", warn: "text-warn", good: "text-good" } as const;

function errTone(rate: number | null | undefined): "bad" | "warn" | undefined {
  if (rate === null || rate === undefined) return undefined;
  return rate >= 0.5 ? "bad" : rate >= 0.05 ? "warn" : undefined;
}

type Props = {
  provider: ProviderRow; usage: ProviderUsage | undefined; modelUsage: Map<string, ModelUsage>;
  catalog: CatalogEntry[]; role: string | undefined; windowHours: number | null; windowLabel: string;
};

export function ProviderCard({ provider: p, usage, modelUsage, catalog, role, windowHours, windowLabel }: Props) {
  const qc = useQueryClient();
  const isAdmin = can(role, "admin");
  const isEngineer = can(role, "engineer");
  const [editOpen, setEditOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [modelModal, setModelModal] = useState<{ open: boolean; model?: ModelRow }>({ open: false });
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [traceId, setTraceId] = useState<string | null>(null);
  const enabledModels = p.models.filter((m) => m.enabled);
  const [testModelChoice, setTestModel] = useState<string>("");
  // Always name the model explicitly: without one, the API tests the first registered model even if it is disabled.
  const testModel = enabledModels.some((m) => m.id === testModelChoice) ? testModelChoice : (enabledModels[0]?.id ?? "");
  const label = catalog.find((c) => c.kind === p.kind)?.label ?? p.kind;

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["providers"] });
    qc.invalidateQueries({ queryKey: ["provider-usage"] });
    qc.invalidateQueries({ queryKey: ["provider-health", p.id] });
  };

  const test = useMutation({
    mutationFn: () => post<{ status: string; message: string }>(
      `/providers/${p.id}/test${testModel ? `?model_id=${encodeURIComponent(testModel)}` : ""}`),
    onSuccess: (r) => {
      if (r.status === "ok") toast.success(r.message || "Connection OK");
      else if (r.status === "error") toast.error(r.message || "Connection test failed");
      else toast.message(r.message || "Test inconclusive");
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleProvider = useMutation({
    mutationFn: () => patch(`/providers/${p.id}`, { name: p.name, kind: p.kind, enabled: !p.enabled }),
    onSuccess: () => { toast.success(p.enabled ? `${p.name} disabled` : `${p.name} enabled`); invalidate(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: () => del<{ ok: boolean; disabled_instead_of_deleted: boolean }>(`/providers/${p.id}`),
    onSuccess: (r) => {
      toast.success(r.disabled_instead_of_deleted
        ? `${p.name} is used by configurations, so it was disabled instead of deleted. History is kept.`
        : `${p.name} removed`);
      setConfirmRemove(false);
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleModel = useMutation({
    mutationFn: (m: ModelRow) => patch(`/models/${m.id}`, { enabled: !m.enabled }),
    onSuccess: (_d, m) => { toast.success(`${m.display_name} ${m.enabled ? "disabled. Its traces and configurations are kept." : "enabled"}`); invalidate(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const health = useQuery({
    queryKey: ["provider-health", p.id, windowHours], enabled: showErrors,
    queryFn: () => api<ProviderHealthResponse>(`/providers/${p.id}/health?${windowHours ? `window_hours=${windowHours}` : "all_time=true"}`),
  });

  const s = usage;
  const spendHint = [
    p.spend_limit_usd !== null ? `limit $${p.spend_limit_usd.toLocaleString()}` : null,
    s && s.cost_unknown_requests > 0 ? `${num(s.cost_unknown_requests)} req. without price` : null,
  ].filter(Boolean).join(" · ") || undefined;
  const overLimit = p.spend_limit_usd !== null && s?.known_cost_usd !== null && s?.known_cost_usd !== undefined && s.known_cost_usd >= p.spend_limit_usd;

  const stats: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "bad" | "warn" | "good" }[] = [
    { label: `Requests · ${windowLabel.toLowerCase()}`, value: s ? num(s.requests) : "—",
      hint: s && Object.keys(s.sources).length ? Object.entries(s.sources).map(([k, v]) => `${k} ${num(v)}`).join(" · ") : "no data yet" },
    { label: "Error rate", value: s?.requests ? pct(s.error_rate) : "—", tone: errTone(s?.error_rate),
      hint: s?.rate_limited ? `${num(s.rate_limited)} rate limited` : s?.requests ? `${num(s.errors)} errors` : undefined },
    { label: "Known cost", value: s?.requests ? usd(s.known_cost_usd) : "—", hint: spendHint, tone: overLimit ? "bad" : undefined },
    { label: "Avg latency", value: ms(s?.avg_latency_ms), hint: s?.p95_latency_ms !== null && s?.p95_latency_ms !== undefined ? `p95 ${ms(s.p95_latency_ms)}` : undefined },
    { label: "Tokens in / out", value: s?.requests ? `${tokens(s.input_tokens)} / ${tokens(s.output_tokens)}` : "—",
      hint: s?.retries ? `${num(s.retries)} retries` : undefined },
    { label: "Last request", value: s?.last_request_at ? ago(s.last_request_at) : "—", hint: s?.last_error_at ? `last error ${ago(s.last_error_at)}` : undefined },
  ];

  return (
    <Card className={cn(!p.enabled && "opacity-80")}>
      <div className="space-y-4">
        <header className="flex flex-wrap items-start gap-3">
          <ProviderLogo kind={p.kind} label={label} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[14.5px] font-semibold tracking-tight">{p.name}</h3>
              <HealthBadge health={s?.health} />
              {!p.enabled && <Badge>disabled</Badge>}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-muted">
              <Badge>{label}</Badge>
              {p.has_key ? <Badge tone="info"><KeyRound className="h-3 w-3" />key stored</Badge> : <Badge>no key</Badge>}
              <span>{p.models.length} model{p.models.length === 1 ? "" : "s"} · {enabledModels.length} enabled</span>
              {p.base_url && <span>· <span className="mono">{p.base_url}</span></span>}
              <span>· timeout {p.timeout_s}s · {p.max_retries} retries</span>
            </div>
            {s?.health.reason && <div className="mt-1 text-[12px] text-muted">{s.health.reason}</div>}
          </div>
          {isAdmin && (
            <div className="flex flex-wrap items-center gap-1">
              <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)} title="Edit connection"><Pencil className="h-3.5 w-3.5" /></Button>
              <Button size="sm" variant="ghost" loading={toggleProvider.isPending} onClick={() => toggleProvider.mutate()}
                title={p.enabled ? "Disable provider" : "Enable provider"}><Power className={cn("h-3.5 w-3.5", p.enabled ? "text-good" : "text-muted")} /></Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(true)} title="Remove provider"><Trash2 className="h-3.5 w-3.5 text-bad" /></Button>
            </div>
          )}
        </header>

        <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-y py-3 sm:grid-cols-3 xl:grid-cols-6">
          {stats.map((x) => (
            <div key={x.label} className="min-w-0">
              <div className="truncate text-[11px] text-muted">{x.label}</div>
              <div className={cn("tabular truncate text-[14px] font-semibold", x.tone && toneText[x.tone])}>{x.value}</div>
              {x.hint && <div className="truncate text-[11px] text-muted" title={typeof x.hint === "string" ? x.hint : undefined}>{x.hint}</div>}
            </div>
          ))}
        </div>
        {overLimit && (
          <Callout tone="bad">
            Known spend in this window has reached the ${p.spend_limit_usd!.toLocaleString()} limit set on this connection.
          </Callout>
        )}

        <Tile className="flex flex-wrap items-center gap-2 py-2.5">
          <span className="text-xs font-medium">Connection test</span>
          <StatusBadge status={p.last_test_status ?? "untested"} />
          <span className="min-w-0 flex-1 truncate text-xs text-muted" title={p.last_test_message ?? undefined}>
            {p.last_test_at ? `${ago(p.last_test_at)} · ${p.last_test_message ?? ""}` : "Never tested"}
          </span>
          {isEngineer && (
            <div className="flex flex-wrap items-center gap-1.5">
              {enabledModels.length > 0 && (
                <Select className="h-[30px] w-44 text-xs" value={testModel} onChange={setTestModel}
                  options={enabledModels.map((m) => ({ value: m.id, label: m.display_name }))} />
              )}
              <Button size="sm" variant="secondary" loading={test.isPending} disabled={p.models.length > 0 && !testModel} onClick={() => test.mutate()}
                title={p.models.length ? (testModel ? "Sends one real request to the model (counts against provider rate limits)" : "Enable a model to test with") : "Lists the provider's models"}>
                Test connection
              </Button>
            </div>
          )}
        </Tile>
        {isEngineer && (
          <p className="-mt-2 text-[11px] text-muted">
            {!p.models.length ? "With no models registered, the test only lists the provider's models."
              : enabledModels.length ? "The test sends one short real request to the selected model."
                : "All models on this connection are disabled. Enable one to run a test request."}
          </p>
        )}

        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <SectionLabel className="mb-0">Models · {p.models.length}</SectionLabel>
            <div className="flex flex-wrap items-center gap-1.5">
              {isEngineer && <Button size="sm" variant="secondary" onClick={() => setDiscoverOpen(true)}><Radar className="h-3.5 w-3.5" />Discover</Button>}
              {isAdmin && <Button size="sm" variant="secondary" onClick={() => setModelModal({ open: true })}><Plus className="h-3.5 w-3.5" />Model</Button>}
            </div>
          </div>
          {!p.models.length ? (
            <div className="rounded-[12px] border border-dashed border-border-strong px-4 py-6 text-center text-sm text-muted">
              No models registered on this connection yet. {isEngineer ? "Discover them or add a model id manually." : "Ask an admin to add models."}
            </div>
          ) : (
            <Table className="shadow-none" head={["Model", "Capabilities", "Context", "$ / 1M in · out", "Requests", "Error rate", "Known cost", "Avg latency", "Configs", "Enabled", ""]}>
              {p.models.map((m) => {
                const u = modelUsage.get(m.id);
                return (
                  <tr key={m.id} className={cn(!m.enabled && "text-muted")}>
                    <Td>
                      <div className="font-medium">{m.display_name}</div>
                      <div className="mono text-[11px] text-muted">{m.model_id}</div>
                    </Td>
                    <Td><div className="flex max-w-56 flex-wrap gap-1">{(m.capabilities ?? []).map((c) => <Badge key={c}>{capLabel(c)}</Badge>)}</div></Td>
                    <Td className="tabular whitespace-nowrap text-xs">{m.context_window ? tokens(m.context_window) : "unknown"}</Td>
                    <Td className={cn("tabular whitespace-nowrap text-xs", (m.input_cost_per_mtok === null || m.output_cost_per_mtok === null) && "text-warn")}>
                      {pricePerM(m.input_cost_per_mtok)} · {pricePerM(m.output_cost_per_mtok)}
                    </Td>
                    <Td className="tabular text-xs">{u?.requests ? num(u.requests) : <span className="text-muted">no data yet</span>}</Td>
                    <Td className={cn("tabular text-xs", errTone(u?.error_rate) && toneText[errTone(u?.error_rate)!])}>
                      {u?.requests ? pct(u.error_rate) : "—"}
                    </Td>
                    <Td className="tabular whitespace-nowrap text-xs">
                      {u?.requests ? usd(u.known_cost_usd) : "—"}
                      {u && u.requests > 0 && u.cost_unknown_requests > 0 && <div className="text-[11px] text-muted">{num(u.cost_unknown_requests)} unpriced</div>}
                    </Td>
                    <Td className="tabular whitespace-nowrap text-xs">
                      {ms(u?.avg_latency_ms)}
                      {u?.p95_latency_ms !== null && u?.p95_latency_ms !== undefined && <div className="text-[11px] text-muted">p95 {ms(u.p95_latency_ms)}</div>}
                    </Td>
                    <Td className="tabular text-xs">{u ? num(u.configurations.active) : "—"}</Td>
                    <Td>
                      <button type="button" role="switch" aria-checked={m.enabled} aria-label={`${m.display_name} enabled`} disabled={!isAdmin || toggleModel.isPending}
                        onClick={() => toggleModel.mutate(m)}
                        title={isAdmin ? (m.enabled ? "Disable (history is kept)" : "Enable") : "Only admins can change this"}
                        className={cn("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-60",
                          m.enabled ? "bg-good" : "border bg-panel-3")}>
                        <span className={cn("inline-block h-4 w-4 rounded-full bg-white shadow transition", m.enabled ? "translate-x-4" : "translate-x-0.5")} />
                      </button>
                    </Td>
                    <Td>{isAdmin && <Button size="sm" variant="ghost" onClick={() => setModelModal({ open: true, model: m })} title="Edit model"><Pencil className="h-3.5 w-3.5" /></Button>}</Td>
                  </tr>
                );
              })}
            </Table>
          )}
        </div>

        <div>
          <button type="button" onClick={() => setShowErrors((v) => !v)} aria-expanded={showErrors}
            className="flex items-center gap-1 text-xs font-medium text-muted hover:text-text">
            {showErrors ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            Recent errors · {windowLabel.toLowerCase()}
          </button>
          {showErrors && (
            <div className="mt-2">
              {health.isLoading ? <Spinner /> : health.error ? <ErrorBox error={health.error} /> : !health.data?.recent_errors.length ? (
                <div className="rounded-[12px] bg-panel-2 px-3.5 py-2.5 text-xs text-muted">No model errors recorded in this window.</div>
              ) : (
                <ul className="divide-y overflow-hidden rounded-[12px] border bg-panel-2">
                  {health.data.recent_errors.map((e) => (
                    <li key={e.trace_id} className="px-3.5 py-2.5 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="bad">{e.model}</Badge><Badge>{e.source}</Badge>
                        <span className="text-muted">{ago(e.created_at)}</span>
                        <button type="button" onClick={() => setTraceId(e.trace_id)} className="mono text-accent hover:underline">{e.trace_id}</button>
                      </div>
                      <div className="mono mt-1 break-words text-muted">{e.error}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>

      <TraceDrawer id={traceId} onClose={() => setTraceId(null)} />
      <ConnectProviderModal open={editOpen} onClose={() => setEditOpen(false)} provider={p} catalog={catalog} />
      <DiscoverModal open={discoverOpen} onClose={() => setDiscoverOpen(false)} provider={p} canAdd={isAdmin} />
      <ModelModal open={modelModal.open} onClose={() => setModelModal({ open: false })} provider={p} model={modelModal.model} />
      <Modal open={confirmRemove} onClose={() => setConfirmRemove(false)} title={`Remove ${p.name}?`}>
        <div className="space-y-3 text-sm">
          <p>If any AI configuration uses one of this provider&apos;s models, the provider is <b>disabled</b> instead, so experiment history and traces stay intact.</p>
          <p className="text-muted">Otherwise the connection, its stored key and its {p.models.length} registered model{p.models.length === 1 ? "" : "s"} are deleted.</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirmRemove(false)}>Cancel</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove</Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}
