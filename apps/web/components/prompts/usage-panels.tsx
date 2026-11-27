"use client";

import { useQuery } from "@tanstack/react-query";
import { FlaskConical, Rocket, Workflow } from "lucide-react";
import Link from "next/link";
import { Badge, Card, Empty, ErrorBox, LinkButton, Spinner, StatusBadge, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, num, typeLabel } from "@/lib/format";
import { UsageDeployment, UsageExperiment, UsageRelease, VersionUsage } from "./types";

/** One row per experiment, listing the variants that use the referenced configuration(s). */
function groupExperiments(rows: UsageExperiment[]) {
  const map = new Map<string, { e: UsageExperiment; variants: UsageExperiment[] }>();
  for (const r of rows) {
    const g = map.get(r.id) ?? { e: r, variants: [] };
    g.variants.push(r);
    map.set(r.id, g);
  }
  return [...map.values()];
}

export function ExperimentsUsage({ rows, configNames }: { rows: UsageExperiment[]; configNames?: Record<string, string> }) {
  const groups = groupExperiments(rows);
  if (!groups.length) return <p className="text-sm text-muted">Not used by any experiment yet.</p>;
  return (
    <Table head={["Experiment", "Type", "Variants using it", "Status", "Created"]}>
      {groups.map(({ e, variants }) => (
        <tr key={e.id} className="hover:bg-panel-2">
          <Td>
            <Link href={`/experiments/${e.id}`} className="flex items-center gap-2 font-medium hover:text-accent">
              <FlaskConical className="h-4 w-4 text-muted" />{e.name}
            </Link>
          </Td>
          <Td><Badge tone="accent">{typeLabel[e.type] ?? e.type}</Badge></Td>
          <Td>
            <div className="flex flex-wrap gap-1">{variants.map((v) => (
              <Badge key={`${v.variant_key}${v.config_id}`} tone={v.is_control ? "neutral" : "info"}>
                {v.variant_key}{v.is_control ? " (control)" : ""} · {v.allocation}%{configNames?.[v.config_id] ? ` · ${configNames[v.config_id]}` : ""}
              </Badge>))}
            </div>
          </Td>
          <Td><StatusBadge status={e.status} /></Td>
          <Td className="text-xs text-muted">{ago(e.created_at)}</Td>
        </tr>
      ))}
    </Table>
  );
}

export function DeploymentsUsage({ deployments, releases }: { deployments: UsageDeployment[]; releases: UsageRelease[] }) {
  if (!deployments.length && !releases.length) return <p className="text-sm text-muted">Not part of any deployment or release request.</p>;
  return (
    <div className="space-y-2">
      {deployments.map((d) => (
        <div key={d.id} className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <Rocket className="h-4 w-4 text-muted" />
          <Link href="/deployments" className="font-medium hover:text-accent">Deployment</Link>
          {d.roles.map((r) => <Badge key={r} tone={r === "stable" ? "good" : "info"}>{r}</Badge>)}
          <StatusBadge status={d.status} />
          <span className="text-xs text-muted">{d.strategy}{d.roles.includes("candidate") ? ` · candidate at ${d.candidate_pct}%` : ""}</span>
          {d.kill_switch && <Badge tone="bad">kill switch on</Badge>}
        </div>
      ))}
      {releases.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <span className="font-medium">Release request</span>
          <StatusBadge status={r.status} />
          <span className="text-xs text-muted">{r.strategy} to {r.target_pct}% · {ago(r.created_at)}</span>
          {r.experiment_id && <Link href={`/experiments/${r.experiment_id}`} className="text-xs text-accent hover:underline">evidence experiment</Link>}
        </div>
      ))}
    </div>
  );
}

export function VersionUsagePanel({ versionId, canEdit }: { versionId: string; canEdit: boolean }) {
  const q = useQuery({ queryKey: ["prompt-usage", versionId], queryFn: () => api<VersionUsage>(`/prompt-versions/${versionId}/usage`) });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const u = q.data!;
  const names = Object.fromEntries(u.configurations.map((c) => [c.id, c.name]));
  const active = new Set(u.experiments.filter((e) => e.active).map((e) => e.id)).size;
  return (
    <div className="space-y-4">
      {active > 0 && (
        <div className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          {active} active experiment{active === 1 ? "" : "s"} depend{active === 1 ? "s" : ""} on this version. That is why published versions never change.
        </div>
      )}
      <Card title="Configurations" subtitle="Immutable model + prompt + parameter bundles that point at this exact version."
        actions={canEdit ? <LinkButton variant="secondary" href={`/configurations/new?prompt_version=${versionId}`}>
          <Workflow className="h-4 w-4" /> New configuration</LinkButton> : undefined}>
        {!u.configurations.length ? (
          <Empty title="No configurations use this version">Create a configuration to run it in the playground or an experiment.</Empty>
        ) : (
          <Table head={["Configuration", "Model", "Recorded requests", "Created"]}>
            {u.configurations.map((c) => (
              <tr key={c.id} className="hover:bg-panel-2">
                <Td>
                  <Link href={`/configurations?config=${c.id}`} className="font-medium hover:text-accent">{c.name}</Link>
                  {c.archived && <Badge className="ml-2">archived</Badge>}
                </Td>
                <Td className="text-xs">{c.model} <span className="text-muted">· {c.provider}</span></Td>
                <Td className="text-xs">
                  {c.traces.total === 0 ? <span className="text-muted">none yet</span> : (
                    <Link href={`/traces?config_id=${c.id}`} className="hover:text-accent">
                      {num(c.traces.total)}{" "}
                      <span className="text-muted">({Object.entries(c.traces.by_source).map(([k, v]) => `${k} ${num(v)}`).join(", ")})</span>
                    </Link>
                  )}
                </Td>
                <Td className="text-xs text-muted">{ago(c.created_at)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card title="Experiments" subtitle="Regression links: every experiment that measured a configuration built on this version.">
        <ExperimentsUsage rows={u.experiments} configNames={names} />
      </Card>
      <Card title="Deployments and releases">
        <DeploymentsUsage deployments={u.deployments} releases={u.release_requests} />
      </Card>
    </div>
  );
}
