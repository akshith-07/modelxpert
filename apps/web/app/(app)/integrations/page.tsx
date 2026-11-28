"use client";

import { useQuery } from "@tanstack/react-query";
import { BarChart3, CheckCircle2, Database, ExternalLink, Flag, Fingerprint, FlaskConical, Radio, Rocket, Send, XCircle } from "lucide-react";
import Link from "next/link";
import { ReactNode, useMemo } from "react";
import { HealthBadge } from "@/components/providers/health-badge";
import { FlagsmithStatus, IntegrationSummary } from "@/components/providers/integration-types";
import { UsageResponse } from "@/components/providers/types";
import { Badge, Bar, Callout, Card, cn, Empty, ErrorBox, IconTile, KpiCard, LinkButton, PageHeader, SectionLabel, Spinner, StatusBadge, Table, Td, Tile } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, num } from "@/lib/format";

const FEATURES: { icon: typeof Flag; title: string; body: string }[] = [
  { icon: Flag, title: "Multivariate feature flags",
    body: "Each experiment gets its own multivariate flag. The control value and every variant value is an immutable AI configuration id (one model + one prompt version), so the flag says exactly which setup runs." },
  { icon: Fingerprint, title: "Identity-based assignment",
    body: "Every input is evaluated as a Flagsmith identity. Flagsmith assigns it to exactly one variant and keeps that assignment sticky; ModelXpert never picks the variant itself." },
  { icon: FlaskConical, title: "Experiments and rollout",
    body: "Experiments are created through the Management API with a hypothesis, metrics and a rollout percentage, and are started, paused and completed there." },
  { icon: Send, title: "Events API",
    body: "Exposure events ($flag_exposure) and metric events (success, quality, latency, cost, error) are written to an outbox first, then delivered to Flagsmith with retries and a per-event status." },
  { icon: BarChart3, title: "Experiment results",
    body: "Flagsmith computes lift, confidence intervals, chance to win and the sample-ratio check. ModelXpert shows them next to its own traces and never declares a winner automatically." },
  { icon: Rocket, title: "Flag-controlled releases",
    body: "Approved winners are released through flags (stable and candidate configurations, gradual percentages, kill switch), so a release can be rolled back without a code deploy. Releases always need human approval." },
];

const innerTable = "rounded-none border-0 bg-transparent shadow-none";

/** Two-letter tile label from a provider name. */
const initials = (s: string) => {
  const parts = s.split(/[^A-Za-z0-9]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b py-2 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <span className="text-xs text-muted">{label}</span>
      <span className="min-w-0 break-all text-sm sm:text-right">{children}</span>
    </div>
  );
}

function YesNo({ ok, yes = "configured", no = "missing" }: { ok: boolean | null | undefined; yes?: string; no?: string }) {
  if (ok === null || ok === undefined) return <Badge>unknown</Badge>;
  return ok
    ? <Badge tone="good"><CheckCircle2 className="h-3 w-3" />{yes}</Badge>
    : <Badge tone="bad"><XCircle className="h-3 w-3" />{no}</Badge>;
}

export default function IntegrationsPage() {
  const fs = useQuery({ queryKey: ["integrations", "flagsmith"], queryFn: () => api<FlagsmithStatus>("/integrations/flagsmith"), refetchInterval: 30_000 });
  const summary = useQuery({ queryKey: ["integrations", "summary"], queryFn: () => api<IntegrationSummary>("/integrations/summary"), refetchInterval: 15_000 });
  const usage = useQuery({ queryKey: ["provider-usage", "24"], queryFn: () => api<UsageResponse>("/provider-hub/usage?window_hours=24") });

  const f = fs.data;
  const s = summary.data;
  const warehouses = f?.warehouse ?? [];
  const eventsReceived = warehouses.length && warehouses.some((w) => w.total_events_received !== null)
    ? warehouses.reduce((a, w) => a + (w.total_events_received ?? 0), 0) : null;
  const lastEventAt = warehouses.map((w) => w.last_event_received_at).filter((v): v is string => !!v).sort().at(-1) ?? null;
  const dashboard = f?.dashboard_url?.replace(/\/$/, "");
  const featuresLink = dashboard && f?.project_id && f?.environment_key
    ? `${dashboard}/project/${f.project_id}/environment/${f.environment_key}/features` : null;
  const healthCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of usage.data?.providers ?? []) m.set(p.health.status, (m.get(p.health.status) ?? 0) + 1);
    return m;
  }, [usage.data]);

  return (
    <div>
      <PageHeader title="Integrations"
        description="How ModelXpert connects to Flagsmith for assignment, events and statistics, and to your model providers. Everything below is read live."
        actions={dashboard ? (
          <a href={dashboard} target="_blank" rel="noreferrer"
            className="inline-flex h-9 items-center justify-center gap-2 rounded-[9px] bg-accent px-3.5 text-[13.5px] font-medium whitespace-nowrap text-white shadow-[0_6px_20px_-8px_var(--accent-ring),inset_0_1px_0_rgba(255,255,255,.18)] transition duration-150 hover:bg-accent-strong active:translate-y-px">
            Open Flagsmith <ExternalLink className="h-3.5 w-3.5" />
          </a>
        ) : undefined} />

      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Flagsmith" value={fs.isLoading ? "…" : f?.connected ? "Connected" : "Unreachable"} tone={f ? (f.connected ? "good" : "bad") : undefined}
          foot={f ? (f.self_hosted ? "Self-hosted" : "Flagsmith Cloud") : undefined} />
        <KpiCard label="Flagsmith experiments" value={f?.experiments ?? "—"} foot={s ? `${s.flags.length} flags created by ModelXpert` : undefined} />
        <KpiCard label="Events received by Flagsmith" value={num(eventsReceived)}
          foot={lastEventAt ? `last ${ago(lastEventAt)}` : fs.isLoading ? undefined : warehouses.length ? "none yet" : "no warehouse connection"} />
        <KpiCard label="Events waiting to send" value={s ? num(s.outbox.pending) : "—"} tone={s && s.outbox.failed ? "bad" : undefined}
          foot={s ? `${num(s.outbox.delivered)} delivered · ${num(s.outbox.failed)} failed` : undefined} />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Flagsmith connection" subtitle="Configured through environment variables on the API server."
          actions={f && <StatusBadge status={f.connected ? "connected" : "error"} />}>
          {fs.isLoading ? <Spinner /> : fs.error ? <ErrorBox error={fs.error} /> : f && (
            <div>
              {!f.connected && f.error && <div className="mb-3"><ErrorBox error={new Error(f.error)} /></div>}
              <Row label="Deployment">{f.self_hosted ? <Badge tone="info">Self-hosted</Badge> : <Badge tone="accent">Flagsmith Cloud</Badge>}</Row>
              <Row label="Version">{s?.flagsmith.version ?? <span className="text-muted">unknown</span>}</Row>
              <Row label="Experimentation">
                <YesNo ok={s?.flagsmith.experimentation_enabled} yes="enabled" no="disabled" />
              </Row>
              <Row label="Project">
                {s?.flagsmith.project_name ?? <span className="text-muted">unknown</span>}
                {f.project_id !== null && <span className="text-muted"> · id <span className="mono">{f.project_id}</span></span>}
              </Row>
              <Row label="Environment">{s?.flagsmith.environment_name ?? <span className="text-muted">unknown</span>}</Row>
              <Row label="Flags in project">{s?.flagsmith.feature_count ?? <span className="text-muted">unknown</span>}</Row>
              <Row label="API URL"><span className="mono text-xs">{f.api_url}</span></Row>
              <Row label="Events API URL"><span className="mono text-xs">{f.events_api_url}</span></Row>
              <Row label="Management API key"><YesNo ok={f.management_key_configured} /></Row>
              <Row label="Server-side environment key"><YesNo ok={f.server_key_configured} /></Row>
              {s?.flagsmith.errors?.length ? (
                <Callout tone="warn" className="mt-3">Some details could not be read: {s.flagsmith.errors.join(" · ")}</Callout>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {dashboard && <a href={dashboard} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">Dashboard <ExternalLink className="h-3 w-3" /></a>}
                {featuresLink && <a href={featuresLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">Flags in this environment <ExternalLink className="h-3 w-3" /></a>}
              </div>
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card title="Experiment warehouse" subtitle="Where Flagsmith stores the events it uses to compute experiment results.">
            {fs.isLoading ? <Spinner /> : !warehouses.length ? (
              <Empty title={f?.connected ? "No warehouse connection" : "Warehouse status unavailable"}>
                {f?.connected
                  ? "Without a warehouse connection Flagsmith rejects experiment events. On self-hosted Flagsmith, connect the environment to the Flagsmith database."
                  : "Flagsmith must be reachable to read the warehouse status."}
              </Empty>
            ) : (
              <div className="space-y-2">
                {warehouses.map((w) => (
                  <Tile key={w.id} className="flex gap-3 p-3">
                    <IconTile icon={Database} size="sm" tone="info" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[13px] font-medium">{w.name}</div>
                        <StatusBadge status={w.status} />
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                        <span>type <span className="mono">{w.warehouse_type}</span></span>
                        {typeof w.config?.source === "string" && <span>source <span className="mono">{w.config.source as string}</span></span>}
                        <span><span className="tabular">{num(w.total_events_received)}</span> events received</span>
                        <span>last event {ago(w.last_event_received_at)}</span>
                      </div>
                    </div>
                  </Tile>
                ))}
              </div>
            )}
          </Card>

          <Card title="Event delivery from ModelXpert" subtitle="Every event goes to an outbox first and is retried until Flagsmith accepts it.">
            {summary.isLoading ? <Spinner /> : summary.error ? <ErrorBox error={summary.error} /> : s && (
              s.outbox.total === 0 ? <Empty title="No events yet">Events appear once an experiment processes inputs.</Empty> : (
                <div>
                  <div className="grid grid-cols-3 gap-2">
                    <OutboxStat label="Delivered" value={s.outbox.delivered} total={s.outbox.total} tone="good" />
                    <OutboxStat label="Pending" value={s.outbox.pending} total={s.outbox.total} tone={s.outbox.pending ? "warn" : undefined} />
                    <OutboxStat label="Failed" value={s.outbox.failed} total={s.outbox.total} tone={s.outbox.failed ? "bad" : undefined} />
                  </div>
                  <div className="mt-3 text-xs text-muted">
                    Last delivery {ago(s.outbox.last_delivered_at)}{s.outbox.oldest_pending_at && <> · oldest pending event queued {ago(s.outbox.oldest_pending_at)}</>}
                  </div>
                  {s.outbox.last_error && (
                    <Callout tone="warn" className="mt-3">
                      Most recent delivery error ({ago(s.outbox.last_error_at)}): <span className="mono break-all">{s.outbox.last_error}</span>
                      {" "}<span>(retried automatically)</span>
                    </Callout>
                  )}
                </div>
              )
            )}
          </Card>
        </div>
      </div>

      <Card className="mt-4" title="Flags managed by ModelXpert" subtitle="Flagsmith flags this workspace created for experiments and releases.">
        {summary.isLoading ? <Spinner /> : summary.error ? <ErrorBox error={summary.error} /> : !s?.flags.length ? (
          <Empty title="No flags yet" action={<LinkButton href="/experiments/new" variant="secondary">Create an experiment</LinkButton>}>
            Launching an experiment creates its multivariate flag, variants and metrics in Flagsmith.
          </Empty>
        ) : (
          <Table className={innerTable} head={["Flag", "Used by", "Project", "Flagsmith experiment", "Metrics", "Status"]}>
            {s.flags.map((fl) => (
              <tr key={`${fl.kind}-${fl.id}-${fl.feature_name}`}>
                <Td>
                  <span className="flex items-center gap-2.5">
                    <IconTile icon={fl.kind === "experiment" ? Flag : Rocket} size="sm" tone={fl.kind === "experiment" ? "accent" : "info"} />
                    <span className="mono text-xs">{fl.feature_name}</span>
                  </span>
                </Td>
                <Td>
                  {fl.kind === "experiment"
                    ? <Link href={`/experiments/${fl.id}`} className="font-medium hover:text-accent">{fl.name}</Link>
                    : <Link href="/deployments" className="font-medium hover:text-accent">Deployment · {fl.name}</Link>}
                </Td>
                <Td className="text-xs text-muted">{fl.project_name ?? fl.project_id}</Td>
                <Td className="mono text-xs">{fl.flagsmith_experiment_id ?? "—"}</Td>
                <Td className="mono text-xs">{fl.metrics || "—"}</Td>
                <Td><StatusBadge status={fl.status} /></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="mt-4" title="What ModelXpert uses Flagsmith for"
        subtitle="Playground runs are paired side-by-side comparisons and are never sent to Flagsmith. Only experiments and releases are.">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {FEATURES.map(({ icon, title, body }) => (
            <Tile key={title} className="flex gap-3">
              <IconTile icon={icon} />
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium">{title}</div>
                <p className="mt-1 text-xs leading-relaxed text-muted">{body}</p>
              </div>
            </Tile>
          ))}
        </div>
      </Card>

      <Card className="mt-4" title="Model provider connections" subtitle="Health over the last 24 hours, from recorded traces."
        actions={<LinkButton href="/providers" variant="secondary">Manage providers</LinkButton>}>
        {summary.isLoading || usage.isLoading ? <Spinner /> : summary.error ? <ErrorBox error={summary.error} /> : s && (
          s.providers.total === 0 ? (
            <Empty title="No providers connected" action={<LinkButton href="/providers">Connect a provider</LinkButton>}>
              Connect at least one model provider to build AI configurations.
            </Empty>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2 text-xs">
                <Badge tone="info"><Radio className="h-3 w-3" />{s.providers.enabled} of {s.providers.total} enabled</Badge>
                <Badge>{s.providers.with_key} with a stored key</Badge>
                <Badge>{s.providers.models_enabled} of {s.providers.models} models enabled</Badge>
                {[...healthCounts.entries()].map(([k, n]) => <Badge key={k}>{n} {k}</Badge>)}
              </div>
              <ErrorBox error={usage.error} />
              {usage.data && (
                <Table className={innerTable} head={["Provider", "Health", "Requests (24h)", "Last connection test"]}>
                  {usage.data.providers.map((p) => (
                    <tr key={p.provider_id}>
                      <Td>
                        <div className="flex items-center gap-2.5">
                          <IconTile size="sm" tone="neutral">{initials(p.name)}</IconTile>
                          <div className="min-w-0"><div className="font-medium">{p.name}</div><div className="mono text-[11px] text-muted">{p.kind}</div></div>
                        </div>
                      </Td>
                      <Td><HealthBadge health={p.health} /><div className="mt-0.5 max-w-xs text-[11px] text-muted">{p.health.reason}</div></Td>
                      <Td className="mono text-xs">{p.requests ? num(p.requests) : <span className="font-sans text-muted">no data yet</span>}</Td>
                      <Td className="text-xs"><StatusBadge status={p.last_test_status ?? "untested"} />{p.last_test_at && <span className="ml-1 text-muted">{ago(p.last_test_at)}</span>}</Td>
                    </tr>
                  ))}
                </Table>
              )}
            </div>
          )
        )}
      </Card>
    </div>
  );
}

function OutboxStat({ label, value, total, tone }: { label: string; value: number; total: number; tone?: "good" | "warn" | "bad" }) {
  return (
    <Tile className="p-3">
      <SectionLabel className="mb-1">{label}</SectionLabel>
      <div className={cn("tabular text-[20px] font-semibold leading-tight tracking-[-0.03em]", tone === "good" && "text-good", tone === "warn" && "text-warn", tone === "bad" && "text-bad")}>{num(value)}</div>
      <div className="mt-2"><Bar value={total ? value / total : null} tone={tone ?? "neutral"} /></div>
    </Tile>
  );
}
