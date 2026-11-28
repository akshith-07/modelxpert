"use client";

import { useQuery } from "@tanstack/react-query";
import { Plus, Server } from "lucide-react";
import { useMemo, useState } from "react";
import { can, useProject } from "@/components/project-context";
import { ConnectProviderModal } from "@/components/providers/connect-modal";
import { ProviderCard } from "@/components/providers/provider-card";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { CatalogEntry, ModelUsage, ProviderRow, UsageResponse, WINDOWS } from "@/components/providers/types";
import { Badge, Callout, Card, Empty, ErrorBox, IconTile, KpiCard, PageHeader, Segmented, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { num, pct, usd } from "@/lib/format";

const SHORT_WINDOW: Record<string, string> = { "24": "24h", "168": "7d", "720": "30d", "": "All time" };

export default function ProvidersPage() {
  const { me } = useProject();
  const isAdmin = can(me?.role, "admin");
  const [win, setWin] = useState("168");
  const windowHours = win ? Number(win) : null;
  const windowLabel = WINDOWS.find((w) => w.value === win)?.label ?? "All time";
  const [connect, setConnect] = useState<CatalogEntry | null>(null);

  const catalog = useQuery({ queryKey: ["provider-catalog"], queryFn: () => api<CatalogEntry[]>("/provider-catalog"), staleTime: 5 * 60_000 });
  const providers = useQuery({ queryKey: ["providers"], queryFn: () => api<ProviderRow[]>("/providers") });
  const usage = useQuery({
    queryKey: ["provider-usage", win], refetchInterval: 15_000,
    queryFn: () => api<UsageResponse>(`/provider-hub/usage${win ? `?window_hours=${win}` : ""}`),
  });

  const usageByProvider = useMemo(() => new Map((usage.data?.providers ?? []).map((u) => [u.provider_id, u])), [usage.data]);
  const usageByModel = useMemo(() => new Map<string, ModelUsage>((usage.data?.models ?? []).map((u) => [u.model_id, u])), [usage.data]);
  const connectedKinds = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of providers.data ?? []) m.set(p.kind, (m.get(p.kind) ?? 0) + 1);
    return m;
  }, [providers.data]);

  const totals = useMemo(() => {
    const ps = usage.data?.providers ?? [];
    const requests = ps.reduce((a, p) => a + p.requests, 0);
    const errors = ps.reduce((a, p) => a + p.errors, 0);
    const knownRows = ps.filter((p) => p.known_cost_usd !== null);
    const cost = knownRows.length ? knownRows.reduce((a, p) => a + (p.known_cost_usd ?? 0), 0) : null;
    const unpriced = ps.reduce((a, p) => a + p.cost_unknown_requests, 0);
    const models = usage.data?.models ?? [];
    return { requests, errors, cost, unpriced, models: models.length, enabledModels: models.filter((m) => m.enabled).length };
  }, [usage.data]);

  const list = providers.data ?? [];
  const cat = catalog.data ?? [];

  return (
    <div>
      <PageHeader title="Model providers"
        description="Connect any model provider, register its models with capabilities and prices, and watch real usage and health from recorded traces. Keys are stored encrypted and never shown again."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted">Usage window</span>
            <Segmented label="Usage window" value={win} onChange={setWin}
              options={WINDOWS.map((w) => ({ value: w.value, label: SHORT_WINDOW[w.value] ?? w.label, title: w.label }))} />
          </div>
        } />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Connected providers" value={providers.data ? num(list.length) : "—"}
          foot={providers.data ? `${list.filter((p) => p.enabled).length} enabled` : undefined} />
        <KpiCard label="Registered models" value={usage.data ? num(totals.models) : "—"} foot={usage.data ? `${totals.enabledModels} enabled` : undefined} />
        <KpiCard label={`Requests · ${windowLabel.toLowerCase()}`} value={usage.data ? num(totals.requests) : "—"}
          foot={usage.data ? (totals.requests ? `${pct(totals.errors / totals.requests)} errored` : "no data yet") : undefined} />
        <KpiCard label="Known cost" value={usage.data ? (totals.requests ? usd(totals.cost) : "—") : "—"}
          delta={usage.data && totals.unpriced ? `${num(totals.unpriced)} requests have no recorded price` : undefined} deltaTone="warn" />
      </div>

      <section className="mb-8">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-[14.5px] font-semibold tracking-tight">Connected providers</h2>
            <p className="mt-0.5 text-[12.5px] text-muted">
              Health uses model and system errors from traces in the selected window; evaluation failures do not count against a provider.
            </p>
          </div>
          {usage.isFetching && !usage.isLoading && <span className="text-xs text-muted">Refreshing…</span>}
        </div>
        <ErrorBox error={usage.error} />
        {providers.isLoading ? <Spinner /> : providers.error ? <ErrorBox error={providers.error} /> : !list.length ? (
          <Empty title="No providers connected yet">
            {isAdmin ? "Connect a provider from the catalog below, register its models, then build AI configurations from them."
              : "An admin needs to connect a provider before models can be used."}
          </Empty>
        ) : (
          <div className="space-y-4">
            {list.map((p) => (
              <ProviderCard key={p.id} provider={p} usage={usageByProvider.get(p.id)} modelUsage={usageByModel}
                catalog={cat} role={me?.role} windowHours={windowHours} windowLabel={windowLabel} />
            ))}
            {isAdmin && cat.length > 0 && (
              <button type="button" onClick={() => document.getElementById("provider-catalog")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                className="flex w-full flex-col items-center justify-center gap-1.5 rounded-[14px] border border-dashed border-border-strong px-5 py-6 text-center transition hover:border-accent hover:bg-accent-soft">
                <IconTile icon={Plus} size="lg" />
                <span className="text-[13.5px] font-semibold">Connect a provider</span>
                <span className="text-[12.5px] text-muted">{cat.length} provider{cat.length === 1 ? "" : "s"} in the catalog below</span>
              </button>
            )}
          </div>
        )}
        {usage.data?.notes?.length ? (
          <ul className="mt-4 space-y-0.5 text-[11px] text-muted">
            {usage.data.notes.map((n) => <li key={n} className="flex gap-1.5"><Server className="mt-0.5 h-3 w-3 shrink-0" />{n}</li>)}
          </ul>
        ) : null}
      </section>

      <div id="provider-catalog" className="scroll-mt-6">
        <Card title="Provider catalog" subtitle="Pick a provider to connect. You can connect the same provider more than once, e.g. separate keys per team.">
          {catalog.isLoading ? <Spinner /> : catalog.error ? <ErrorBox error={catalog.error} /> : (
            <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(190px,1fr))]">
              {cat.map((c) => {
                const n = connectedKinds.get(c.kind) ?? 0;
                return (
                  <button key={c.kind} type="button" disabled={!isAdmin} onClick={() => setConnect(c)}
                    title={isAdmin ? `Connect ${c.label}` : "Only admins can connect providers"}
                    className="group flex min-w-0 items-center gap-2.5 rounded-[12px] border border-dashed border-border-strong bg-transparent px-3 py-3 text-left transition enabled:hover:border-solid enabled:hover:border-accent enabled:hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-60">
                    <ProviderLogo kind={c.kind} label={c.label} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold">{c.label}</span>
                      <span className="flex flex-wrap items-center gap-1 text-[11px] text-muted">
                        {c.needs_key ? "API key" : "No key needed"}
                        {n > 0 && <Badge tone="good" className="h-[18px] px-1.5 text-[10.5px]">{n} connected</Badge>}
                      </span>
                    </span>
                    {isAdmin && <Plus className="h-4 w-4 flex-none text-muted transition group-hover:text-accent" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          )}
          {!isAdmin && me && <Callout tone="info" className="mt-3">You are a {me.role}. Only admins can connect providers or change models.</Callout>}
        </Card>
      </div>

      <ConnectProviderModal open={!!connect} onClose={() => setConnect(null)} entry={connect ?? undefined} catalog={cat} />
    </div>
  );
}
