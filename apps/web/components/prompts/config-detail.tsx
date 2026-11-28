"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Copy, Lock } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { Badge, Button, Callout, Code, cn, ErrorBox, LinkButton, Modal, SectionLabel, Spinner, StatusBadge } from "@/components/ui";
import { api, post } from "@/lib/api";
import { ago, num } from "@/lib/format";
import { AIConfig, ConfigUsage, priceLabel, AIModel } from "./types";
import { DeploymentsUsage, ExperimentsUsage } from "./usage-panels";

export const PARAM_LABELS: Record<string, string> = {
  temperature: "temperature", max_tokens: "max tokens", top_p: "top p", seed: "seed", reasoning_effort: "reasoning", stop: "stop",
};

export function ParamChips({ params }: { params: Record<string, unknown> }) {
  const entries = Object.entries(params ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!entries.length) return <span className="text-xs text-muted">provider defaults</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {entries.map(([k, v]) => <Badge key={k}>{PARAM_LABELS[k] ?? k} {typeof v === "object" ? JSON.stringify(v) : String(v)}</Badge>)}
    </div>
  );
}

export function ConfigDetailModal({ config, model, open, onClose, canEdit, onArchived }: {
  config: AIConfig | undefined; model?: AIModel; open: boolean; onClose: () => void; canEdit: boolean; onArchived: () => void;
}) {
  const [confirmArchive, setConfirmArchive] = useState(false);
  const qc = useQueryClient();
  const usage = useQuery({
    queryKey: ["config-usage", config?.id], enabled: open && !!config,
    queryFn: () => api<ConfigUsage>(`/configs/${config!.id}/usage`),
  });
  const archive = useMutation({
    mutationFn: () => post(`/configs/${config!.id}/archive`),
    onSuccess: () => {
      toast.success(`Archived ${config!.name}`); setConfirmArchive(false);
      // Other pages (playground, experiments, evaluators) list active configurations under ["configs", projectId].
      qc.invalidateQueries({ queryKey: ["configs", config!.project_id] });
      qc.invalidateQueries({ queryKey: ["prompt-usage", config!.prompt_version_id] });
      onArchived();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!config) return null;
  const u = usage.data;
  const activeExperiments = new Set((u?.experiments ?? []).filter((e) => e.active).map((e) => e.id)).size;
  const liveDeployment = (u?.deployments ?? []).some((d) => d.status !== "inactive");

  return (
    <Modal open={open} onClose={() => { setConfirmArchive(false); onClose(); }} title={config.name} wide>
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <code className="mono rounded-[6px] border bg-bg-elev px-1.5 py-0.5 text-xs">{config.id}</code>
          {config.archived ? <Badge>archived</Badge> : <Badge tone="good">active</Badge>}
          <span className="flex items-center gap-1 text-xs text-muted"><Lock className="h-3 w-3" /> immutable · created {ago(config.created_at)}</span>
        </div>
        <Callout tone="info" icon={Lock}>
          This id is the value stored in Flagsmith variants. Configurations never change after creation; to try different settings, duplicate it into a new configuration.
        </Callout>

        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[140px_1fr]">
          <dt className="text-muted">Model</dt>
          <dd>
            <div className="flex items-center gap-2">
              <ProviderLogo kind={config.model.provider_kind} label={config.model.provider} size="sm" />
              <div className="min-w-0">
                <div>{config.model.display_name} <span className="text-muted">· {config.model.provider}</span></div>
                <div className="mono text-[11px] text-muted">{config.model.model_id}</div>
              </div>
            </div>
            <div className="mt-1 flex flex-wrap gap-1">{config.model.capabilities.map((c) => <Badge key={c}>{c}</Badge>)}</div>
            {model && <div className={cn("mt-1 text-xs", model.input_cost_per_mtok === null || model.output_cost_per_mtok === null ? "text-warn" : "text-muted")}>{priceLabel(model)}</div>}
          </dd>
          <dt className="text-muted">Prompt version</dt>
          <dd>
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/prompts?version=${config.prompt.id}`} className="hover:text-accent">{config.prompt.template_name} <span className="mono">v{config.prompt.version}</span></Link>
              <StatusBadge status={config.prompt.status} />
            </div>
            {config.prompt.status === "draft" && <Callout tone="warn" className="mt-2">Draft prompts can still change; results may not be reproducible.</Callout>}
          </dd>
          <dt className="text-muted">Parameters</dt>
          <dd><ParamChips params={config.params} /></dd>
          <dt className="text-muted">Response format</dt>
          <dd><Badge tone={config.response_format === "json" ? "accent" : "neutral"}>{config.response_format}</Badge></dd>
          <dt className="text-muted">Input processor</dt>
          <dd><Badge className="mono">{config.processor?.strategy ?? "auto"}</Badge> <span className="text-xs text-muted">version {config.processor?.version ?? 1}</span></dd>
          <dt className="text-muted">Output schema</dt>
          <dd>{config.output_schema ? <Code className="max-h-56 overflow-y-auto">{JSON.stringify(config.output_schema, null, 2)}</Code> : <span className="text-muted">none</span>}</dd>
        </dl>

        <div className="space-y-3 border-t pt-4">
          <SectionLabel className="mb-0">Usage</SectionLabel>
          {usage.isLoading ? <Spinner /> : usage.error ? <ErrorBox error={usage.error} /> : u && (
            <>
              <div className="tabular text-xs">
                Recorded requests:{" "}
                {u.traces.total === 0 ? <span className="text-muted">none yet</span> : (
                  <Link href={`/traces?config_id=${config.id}`} className="hover:text-accent">
                    {num(u.traces.total)} <span className="text-muted">({Object.entries(u.traces.by_source).map(([k, v]) => `${k} ${num(v)}`).join(", ")})</span>
                  </Link>
                )}
              </div>
              <ExperimentsUsage rows={u.experiments} />
              <DeploymentsUsage deployments={u.deployments} releases={u.release_requests} />
            </>
          )}
        </div>

        {confirmArchive && (
          <Callout tone="warn" title="Archive this configuration?">
            <div className="space-y-1.5">
              <p>Archiving hides this configuration from new experiments and pickers. Its traces, experiments and history are kept.</p>
              {activeExperiments > 0 && <p className="font-medium">{activeExperiments} active experiment(s) use it. Archiving does not stop them.</p>}
              {liveDeployment && <p className="font-medium">A deployment references it. Archiving does not change what is served.</p>}
              <div className="flex justify-end gap-2 pt-1">
                <Button size="sm" variant="secondary" onClick={() => setConfirmArchive(false)}>Cancel</Button>
                <Button size="sm" variant="danger" loading={archive.isPending} onClick={() => archive.mutate()}>Archive configuration</Button>
              </div>
            </div>
          </Callout>
        )}

        <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
          {canEdit && <LinkButton variant="secondary" href={`/configurations/new?from=${config.id}`}><Copy className="h-4 w-4" /> Duplicate as new</LinkButton>}
          {canEdit && !config.archived && !confirmArchive && (
            <Button variant="ghost" onClick={() => setConfirmArchive(true)}><Archive className="h-4 w-4" /> Archive</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
