"use client";

import { useQuery } from "@tanstack/react-query";
import { Plus, Server } from "lucide-react";
import { useMemo, useState } from "react";
import { can, useProject } from "@/components/project-context";
import { ConnectProviderModal } from "@/components/providers/connect-modal";
import { ProviderCard } from "@/components/providers/provider-card";
import { CatalogEntry, ModelUsage, ProviderRow, UsageResponse, WINDOWS } from "@/components/providers/types";
import { Badge, Button, Empty, ErrorBox, PageHeader, Select, Spinner, Stat } from "@/components/ui";
import { api } from "@/lib/api";
import { num, pct, usd } from "@/lib/format";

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
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted">Usage window</span>
            <Select className="w-40" value={win} onChange={setWin} options={WINDOWS} />
          </div>
        } />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Connected providers" value={providers.data ? num(list.length) : "—"}
          hint={providers.data ? `${list.filter((p) => p.enabled).length} enabled` : undefined} />
        <Stat label="Registered models" value={usage.data ? num(totals.models) : "—"} hint={usage.data ? `${totals.enabledModels} enabled` : undefined} />
        <Stat label={`Requests · ${windowLabel.toLowerCase()}`} value={usage.data ? num(totals.requests) : "—"}
          hint={usage.data ? (totals.requests ? `${pct(totals.errors / totals.requests)} errored` : "no data yet") : undefined} />
        <Stat label="Known cost" value={usage.data ? (totals.requests ? usd(totals.cost) : "—") : "—"}
          hint={usage.data && totals.unpriced ? `${num(totals.unpriced)} requests have no recorded price` : undefined} />
      </div>

      <section className="mb-8">
        <h2 className="mb-1 text-sm font-semibold">Provider catalog</h2>
        <p className="mb-3 text-xs text-muted">Pick a provider to connect. You can connect the same provider more than once, e.g. separate keys per team.</p>
        {catalog.isLoading ? <Spinner /> : catalog.error ? <ErrorBox error={catalog.error} /> : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {cat.map((c) => {
              const n = connectedKinds.get(c.kind) ?? 0;
              return (
                <div key={c.kind} className="flex items-center justify-between gap-3 rounded-xl border bg-panel p-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-sm font-semibold text-accent">
                      {c.label.slice(0, 1)}
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{c.label}</div>
                      <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted">
                        {c.needs_key ? "API key" : "No key needed"}
                        {n > 0 && <Badge tone="good">{n} connected</Badge>}
                      </div>
                    </div>
                  </div>
                  <Button size="sm" variant={n ? "secondary" : "primary"} disabled={!isAdmin} onClick={() => setConnect(c)}
                    title={isAdmin ? undefined : "Only admins can connect providers"}>
                    <Plus className="h-3.5 w-3.5" />Connect
                  </Button>
                </div>
              );
            })}
          </div>
        )}
        {!isAdmin && me && <p className="mt-2 text-xs text-muted">You are a {me.role}. Only admins can connect providers or change models.</p>}
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Connected providers</h2>
            <p className="text-xs text-muted">
              Health uses model and system errors from traces in the selected window; evaluation failures do not count against a provider.
            </p>
          </div>
          {usage.isFetching && !usage.isLoading && <span className="text-xs text-muted">Refreshing…</span>}
        </div>
        <ErrorBox error={usage.error} />
        {providers.isLoading ? <Spinner /> : providers.error ? <ErrorBox error={providers.error} /> : !list.length ? (
          <Empty title="No providers connected yet">
            {isAdmin ? "Connect a provider from the catalog above, register its models, then build AI configurations from them."
              : "An admin needs to connect a provider before models can be used."}
          </Empty>
        ) : (
          <div className="space-y-4">
            {list.map((p) => (
              <ProviderCard key={p.id} provider={p} usage={usageByProvider.get(p.id)} modelUsage={usageByModel}
                catalog={cat} role={me?.role} windowHours={windowHours} windowLabel={windowLabel} />
            ))}
          </div>
        )}
        {usage.data?.notes?.length ? (
          <ul className="mt-4 space-y-0.5 text-[11px] text-muted">
            {usage.data.notes.map((n) => <li key={n} className="flex gap-1.5"><Server className="mt-0.5 h-3 w-3 shrink-0" />{n}</li>)}
          </ul>
        ) : null}
      </section>

      <ConnectProviderModal open={!!connect} onClose={() => setConnect(null)} entry={connect ?? undefined} catalog={cat} />
    </div>
  );
}
