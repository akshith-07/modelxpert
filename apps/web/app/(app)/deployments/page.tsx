"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, CheckCircle2, ExternalLink, Plus, Power, RefreshCw, RotateCcw, ShieldAlert, ShieldCheck, Trash2, TrendingUp } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { toast } from "sonner";
import { History } from "@/components/deployments/history";
import { ConfigBlock, List, MODE_LABEL, ModeBadge, ReasonModal, RoutingBar, StageStepper, Switch } from "@/components/deployments/parts";
import { ReleaseCard } from "@/components/deployments/release-card";
import { ReleaseForm } from "@/components/deployments/release-form";
import type { ConfigSummary, DeploymentEvent, DeploymentView, Release, Verify } from "@/components/deployments/types";
import { can, useProject } from "@/components/project-context";
import { Badge, Button, Callout, Card, Empty, ErrorBox, Field, IconTile, Input, KpiCard, Modal, PageHeader, SectionLabel, Segmented, Select, Spinner, Td, Table, Textarea, cn } from "@/components/ui";
import { api, del, post } from "@/lib/api";
import { ago } from "@/lib/format";

export default function DeploymentsPage() {
  return <Suspense fallback={<Spinner />}><Deployments /></Suspense>;
}

type Confirm = null | { kind: "kill_on" | "kill_off" | "disable" | "enable" | "rollback" | "promote" | "advance" | "rollout" | "unlink" };

function Deployments() {
  const { project, me } = useProject();
  const qc = useQueryClient();
  const params = useSearchParams();
  const pid = project?.id;
  const isAdmin = can(me?.role, "admin");
  const isEngineer = can(me?.role, "engineer");
  const [formOpen, setFormOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [pctDraft, setPctDraft] = useState<number | null>(null);
  const [tab, setTab] = useState("pending");
  const [overrideOpen, setOverrideOpen] = useState(false);

  useEffect(() => {
    if (params.get("experiment") && isEngineer) setFormOpen(true);
  }, [params, isEngineer]);

  const view = useQuery({
    queryKey: ["deployment", pid], enabled: !!pid, refetchInterval: 15000,
    queryFn: () => api<DeploymentView>(`/projects/${pid}/deployment`),
  });
  const releases = useQuery({
    queryKey: ["releases", pid], enabled: !!pid, refetchInterval: 15000,
    queryFn: () => api<Release[]>(`/projects/${pid}/releases`),
  });
  const events = useQuery({
    queryKey: ["deployment-events", pid], enabled: !!pid,
    queryFn: () => api<{ items: DeploymentEvent[]; config_names: Record<string, string> }>(`/projects/${pid}/deployment/events`),
  });
  const verify = useMutation({
    mutationFn: () => api<Verify>(`/projects/${pid}/deployment/flagsmith`),
    onError: (e: Error) => toast.error(e.message),
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["deployment", pid] });
    qc.invalidateQueries({ queryKey: ["deployment-events", pid] });
    qc.invalidateQueries({ queryKey: ["releases", pid] });
    verify.reset();
  };
  const action = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => post<DeploymentView>(`/projects/${pid}/deployment/${path}`, body ?? {}),
    onSuccess: (d, v) => {
      qc.setQueryData(["deployment", pid], d);
      toast.success({ rollout: "Rollout updated in Flagsmith", advance: "Advanced to the next stage", promote: "Candidate promoted to stable",
        rollback: "Rolled back", "kill-switch": "Kill switch updated", enabled: "Project switch updated", sync: "Pushed to Flagsmith",
        "live-experiment": "Live experiment link updated" }[v.path] ?? "Done");
      setConfirm(null); setPctDraft(null); refresh();
    },
    onError: (e: Error) => { toast.error(e.message); refresh(); },
  });

  if (!project) return <Empty title="No project selected">Create or select a project to manage its deployment.</Empty>;
  if (view.isLoading) return <Spinner />;
  if (view.error) return <ErrorBox error={view.error} />;
  const v = view.data!;
  const dep = v.deployment;
  const eff = v.effective;
  const pending = (releases.data ?? []).filter((r) => r.status === "pending");
  const decided = (releases.data ?? []).filter((r) => r.status !== "pending");
  const ro = v.rollout ?? {};
  const percentEditable = !!dep?.candidate_config_id && !ro.segment && isAdmin;
  const shownPct = pctDraft ?? dep?.candidate_pct ?? 0;

  const stableKpi = eff.stable_pct == null ? "—" : `${eff.stable_pct}%`;
  const candidateKpi = eff.candidate_pct == null ? "—" : eff.mode === "segment" ? "segment" : `${eff.candidate_pct}%`;
  const modeMeta = MODE_LABEL[eff.mode] ?? { label: eff.mode, tone: "neutral" as const };
  const killOn = !!dep?.kill_switch;
  const killDisabled = killOn ? !isAdmin : !isEngineer || !dep?.stable_config_id;

  return (
    <div>
      <PageHeader title="Deployment Center"
        description="Release winning configurations to production through Flagsmith. Every change needs a person: requests carry experiment evidence, admins approve, and nothing is promoted automatically."
        actions={<>
          <Button variant="secondary" loading={verify.isPending} disabled={!v.provisioned} onClick={() => verify.mutate()}
            title={v.provisioned ? "Read the routing flags back from Flagsmith" : "The routing flags are created by the first approved release"}>
            <ShieldCheck className="h-4 w-4" /> Verify Flagsmith
          </Button>
          {isAdmin && dep?.stable_config_id && <Button variant="secondary" loading={action.isPending && action.variables?.path === "sync"}
            onClick={() => action.mutate({ path: "sync" })}><RefreshCw className="h-4 w-4" /> Sync</Button>}
          {isEngineer && <Button onClick={() => setFormOpen(true)}><Plus className="h-4 w-4" /> Request release</Button>}
        </>} />

      {v.last_sync && !v.last_sync.ok && (
        <Callout tone="bad" className="mb-4" title={`Last Flagsmith update failed ${ago(v.last_sync.at)}`}>
          {v.last_sync.error}. Routing in Flagsmith may differ from what is shown. {isAdmin ? "Use Sync to push the recorded state again." : "Ask an admin to sync."}
        </Callout>
      )}

      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Routing" value={modeMeta.label} tone={modeMeta.tone === "bad" ? "bad" : modeMeta.tone === "good" ? "good" : undefined}
          foot={dep ? `status ${dep.status.replaceAll("_", " ")} · updated ${ago(dep.updated_at)}` : "no deployment yet"} />
        <KpiCard label="Stable traffic" value={stableKpi} foot={v.stable?.name ?? "no stable configuration"} />
        <KpiCard label="Candidate traffic" value={candidateKpi} foot={v.candidate?.name ?? "no candidate"} />
        <KpiCard label="Pending releases" value={v.pending_releases} tone={v.pending_releases ? "warn" : undefined}
          foot={v.pending_releases ? (isAdmin ? "waiting for your review" : "waiting for an admin") : "nothing waiting"} />
      </div>

      <div className="mb-4 grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card title={<span className="flex flex-wrap items-center gap-2">Effective routing <ModeBadge mode={eff.mode} /></span>} subtitle={eff.summary}
          actions={<>
            <span className="mono hidden text-xs text-muted sm:inline" title="Routing flag">{v.flag_names.route}</span>
            <a className="inline-flex items-center gap-1 text-xs text-accent hover:underline" href={v.flagsmith_dashboard_url} target="_blank" rel="noreferrer">Flagsmith <ExternalLink className="h-3 w-3" /></a>
          </>}>
          <RoutingBar e={eff} stableName={v.stable?.name} candidateName={v.candidate?.name} />
          <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-muted">
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-info" />stable <span className="mono">{eff.stable_pct ?? "—"}%</span></span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-accent" />candidate <span className="mono">{eff.mode === "segment" ? "by segment" : `${eff.candidate_pct ?? "—"}%`}</span></span>
          </div>

          {dep?.candidate_config_id && (
            <div className="mt-5 rounded-[12px] border bg-panel-2 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <SectionLabel className="mb-0.5">Rollout{ro.strategy ? ` · ${ro.strategy}` : ""}</SectionLabel>
                  <p className="text-[12.5px] text-muted">{ro.strategy === "gradual" ? "Gradual rollout: each stage is applied only when an admin advances it." : ro.segment ? "Segment rollout: the candidate serves identities matching the segment." : "Canary: a fixed share of identities gets the candidate."}</p>
                </div>
                {isAdmin && <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setConfirm({ kind: "rollback" })}><RotateCcw className="h-3.5 w-3.5" /> Roll back</Button>
                  <Button size="sm" onClick={() => setConfirm({ kind: "promote" })}><TrendingUp className="h-3.5 w-3.5" /> Promote to stable</Button>
                </div>}
              </div>
              {ro.strategy === "gradual" && ro.stages && (
                <div className="mt-4">
                  <StageStepper stages={ro.stages} pct={dep.candidate_pct ?? 0} />
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    {isAdmin && ro.next_stage != null && (
                      <Button size="sm" onClick={() => setConfirm({ kind: "advance" })}><ArrowUpRight className="h-3.5 w-3.5" /> Advance to {ro.next_stage}%</Button>
                    )}
                    {ro.next_stage == null
                      ? <span className="text-xs text-muted">Final stage reached: promote when ready, or roll back.</span>
                      : <span className="text-xs text-muted">Stages advance only by an explicit, audited action.</span>}
                  </div>
                </div>
              )}
              {!ro.segment && (
                <div className="mt-4">
                  <div className="mb-1 flex items-center justify-between text-xs text-muted">
                    <span>Candidate share</span><span className="mono text-sm text-text">{shownPct}%</span>
                  </div>
                  <input type="range" min={0} max={100} step={1} value={shownPct} disabled={!percentEditable}
                    onChange={(x) => setPctDraft(Number(x.target.value))} className="w-full accent-[var(--accent)] disabled:opacity-60" aria-label="Candidate rollout percentage" />
                  {percentEditable && pctDraft !== null && pctDraft !== dep.candidate_pct && (
                    <div className="mt-2 flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setPctDraft(null)}>Reset</Button>
                      <Button size="sm" onClick={() => setConfirm({ kind: "rollout" })}>Apply {pctDraft}%</Button>
                    </div>
                  )}
                  {!isAdmin && <p className="mt-1 text-xs text-muted">Only admins can change the rollout.</p>}
                </div>
              )}
            </div>
          )}

          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <ConfigBlock c={v.stable} label="Stable configuration" role="stable" />
            <ConfigBlock c={v.candidate} label={`Candidate${ro.strategy ? ` (${ro.strategy})` : ""}`} role="candidate" />
          </div>
          {ro.segment && (
            <Callout tone="info" className="mt-3">
              Segment: {ro.segment.conditions.map((c, i) => <span key={i} className="mono">{i > 0 && " and "}{c.property} {c.operator.toLowerCase()} {c.value ?? ""}</span>)}
            </Callout>
          )}
          {v.live_experiment && (
            <Callout tone="accent" className="mt-3">
              Live experiment <span className="font-medium">{v.live_experiment.name}</span> ({v.live_experiment.status}) receives gateway traffic first for identities Flagsmith enrolls
              (flag <span className="mono">{v.live_experiment.flag_name}</span>).
            </Callout>
          )}
          <div className="mt-4 grid gap-2.5 md:grid-cols-3">
            {(["route", "force_stable", "enabled"] as const).map((k) => (
              <div key={k} className="min-w-0 rounded-[10px] border bg-panel-2 px-3 py-2">
                <small className="block text-[11.5px] text-muted">{{ route: "Routing flag", force_stable: "Kill switch flag", enabled: "Project switch flag" }[k]}</small>
                <div className="mono truncate text-xs" title={v.flag_names[k]}>{v.flag_names[k]}</div>
              </div>
            ))}
          </div>
          {!v.provisioned && <p className="mt-2 text-xs text-muted">The flags are created in Flagsmith when the first release is approved.</p>}
          {verify.data && (
            <Callout tone={verify.data.in_sync ? "good" : "bad"} icon={verify.data.in_sync ? CheckCircle2 : ShieldAlert} className="mt-3"
              title={verify.data.in_sync ? "Flagsmith matches the recorded deployment" : "Flagsmith differs from the recorded deployment"}>
              <List items={verify.data.differences} tone="bad" />
              {verify.data.flagsmith && (
                <div className="mt-1 mono text-xs text-muted">
                  stable={verify.data.flagsmith.stable_value} candidate={verify.data.flagsmith.candidate_value} weight={verify.data.flagsmith.candidate_pct}%
                  {" "}kill_switch={String(verify.data.flagsmith.kill_switch)} enabled={String(verify.data.flagsmith.enabled)}
                </div>
              )}
            </Callout>
          )}
        </Card>

        <Card title="Safety controls" subtitle="Applied in Flagsmith immediately and recorded in the history.">
          <div className="space-y-3">
            <div className={cn("flex items-center gap-3.5 rounded-[14px] border p-4 transition-colors", killOn ? "border-bad/40 bg-bad-soft" : "bg-panel-2")}>
              <IconTile icon={Power} size="lg" style={{ background: "var(--panel-3)", color: "var(--bad)" }} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <b className="text-sm font-semibold">Kill switch</b>
                  <Badge tone={killOn ? "bad" : "neutral"} dot>{killOn ? "on" : "off"}</Badge>
                </div>
                <p className="mt-0.5 text-xs text-muted">Forces every request to the stable configuration, skipping candidates and live experiments. Flag: <span className="mono break-all">{v.flag_names.force_stable}</span></p>
                {killDisabled && <p className="mt-1 text-[11.5px] text-muted">{killOn ? "Turning it off requires an admin." : !isEngineer ? "Requires engineer." : "Available once a stable configuration is deployed."}</p>}
              </div>
              <Switch checked={killOn} label="Kill switch" disabled={killDisabled}
                title={killOn ? (isAdmin ? "" : "Requires admin") : (isEngineer ? "" : "Requires engineer")}
                onClick={() => setConfirm({ kind: killOn ? "kill_off" : "kill_on" })} />
            </div>

            <div className="rounded-[14px] border bg-panel-2 p-4">
              <div className="flex items-center justify-between gap-2">
                <b className="text-sm font-semibold">Gateway for this project</b>
                <Badge tone={dep && !dep.enabled ? "bad" : "good"} dot>{dep && !dep.enabled ? "disabled" : "enabled"}</Badge>
              </div>
              <p className="mt-1 text-xs text-muted">When disabled, the gateway refuses requests with HTTP 503 and makes no model calls.</p>
              {isAdmin && dep?.stable_config_id && (
                <Button className="mt-2.5" size="sm" variant={dep.enabled ? "secondary" : "primary"} onClick={() => setConfirm({ kind: dep.enabled ? "disable" : "enable" })}>
                  {dep.enabled ? "Disable" : "Enable"}
                </Button>
              )}
            </div>

            <LiveExperimentLink projectId={project.id} view={v} isAdmin={isAdmin} loading={action.isPending && action.variables?.path === "live-experiment"}
              onLink={(id) => action.mutate({ path: "live-experiment", body: { experiment_id: id } })} onUnlink={() => setConfirm({ kind: "unlink" })} />
          </div>
        </Card>
      </div>

      {!dep?.candidate_config_id && isAdmin && (v.stable_history?.length ?? 0) > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border bg-panel px-5 py-3.5 text-sm shadow-card">
          <span className="text-muted">Previous stable configuration: <span className="font-medium text-text">{v.stable_history[0].name ?? v.stable_history[0].config_id}</span></span>
          <Button size="sm" variant="secondary" onClick={() => setConfirm({ kind: "rollback" })}><RotateCcw className="h-3.5 w-3.5" /> Roll back to it</Button>
        </div>
      )}

      <div className="mb-4">
        <Overrides projectId={project.id} view={v} isAdmin={isAdmin} open={overrideOpen} setOpen={setOverrideOpen} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card title="Release requests" subtitle="Each request carries a frozen evidence snapshot from its experiment."
          actions={<Segmented label="Release requests" size="sm" value={tab} onChange={setTab} options={[
            { value: "pending", label: <>Pending{pending.length ? <span className="mono text-[11px] opacity-80">{pending.length}</span> : null}</> },
            { value: "decided", label: "Decided" },
          ]} />}>
          {releases.error ? <ErrorBox error={releases.error} /> : releases.isLoading ? <Spinner /> : tab === "pending" ? (!pending.length ? (
            <Empty title="No pending release requests" action={isEngineer ? <Button onClick={() => setFormOpen(true)}><Plus className="h-4 w-4" /> Request release</Button> : undefined}>
              Request a release from an experiment to attach its evidence. An admin then approves or rejects it.
            </Empty>
          ) : <div className="space-y-3">{pending.map((r, i) => <ReleaseCard key={r.id} r={r} projectId={project.id} isAdmin={isAdmin} defaultOpen={i === 0} />)}</div>)
            : !decided.length ? <Empty title="No decided releases yet" /> :
              <div className="space-y-3">{decided.map((r) => <ReleaseCard key={r.id} r={r} projectId={project.id} isAdmin={isAdmin} />)}</div>}
        </Card>
        <Card title="History" subtitle="Audited deployment events">
          {events.isLoading ? <Spinner /> : events.error ? <ErrorBox error={events.error} /> :
            <History items={events.data?.items ?? []} names={events.data?.config_names ?? {}} />}
        </Card>
      </div>

      <ReleaseForm open={formOpen} onClose={() => setFormOpen(false)} projectId={project.id} view={v}
        initial={{ experimentId: params.get("experiment") ?? undefined, configId: params.get("config") ?? undefined }} />

      <ConfirmDialogs confirm={confirm} onClose={() => setConfirm(null)} view={v} pctDraft={pctDraft} loading={action.isPending}
        run={(path, body) => action.mutate({ path, body })} />
    </div>
  );
}

function ConfirmDialogs({ confirm, onClose, view, pctDraft, loading, run }: {
  confirm: Confirm; onClose: () => void; view: DeploymentView; pctDraft: number | null; loading: boolean;
  run: (path: string, body: unknown) => void;
}) {
  const k = confirm?.kind;
  const dep = view.deployment;
  const prev = view.stable_history?.[0];
  const spec: Record<string, { title: string; description: React.ReactNode; label: string; danger?: boolean; min: number; go: (reason: string) => void }> = {
    kill_on: { title: "Turn the kill switch on", label: "Turn on", danger: true, min: 3,
      description: `Every request will be served by ${view.stable?.name ?? "the stable configuration"}. Candidates and live experiments are skipped until an admin turns it off.`,
      go: (reason) => run("kill-switch", { on: true, reason }) },
    kill_off: { title: "Turn the kill switch off", label: "Turn off", min: 3, description: "Normal routing (candidate rollout, overrides, live experiment) resumes.",
      go: (reason) => run("kill-switch", { on: false, reason }) },
    disable: { title: "Disable the gateway for this project", label: "Disable", danger: true, min: 3, description: "All gateway requests will be refused with HTTP 503.",
      go: (reason) => run("enabled", { enabled: false, reason }) },
    enable: { title: "Enable the gateway for this project", label: "Enable", min: 3, description: "Gateway requests will be served again.",
      go: (reason) => run("enabled", { enabled: true, reason }) },
    rollback: { title: "Roll back", label: "Roll back", danger: true, min: 3,
      description: dep?.candidate_config_id ? `Removes the candidate ${view.candidate?.name ?? ""}: all traffic returns to ${view.stable?.name ?? "stable"}.`
        : `Restores the previous stable configuration ${prev?.name ?? prev?.config_id ?? ""}.`,
      go: (reason) => run("rollback", { reason }) },
    promote: { title: "Promote candidate to stable", label: "Promote", min: 0,
      description: `${view.candidate?.name ?? "The candidate"} becomes the stable configuration for 100% of traffic. The current stable is kept for rollback.`,
      go: (reason) => run("promote", { reason }) },
    advance: { title: `Advance rollout to ${view.rollout?.next_stage ?? ""}%`, label: "Advance", min: 0,
      description: "Flagsmith will route the next stage of identities to the candidate.", go: (reason) => run("advance", { reason }) },
    rollout: { title: `Set candidate traffic to ${pctDraft ?? ""}%`, label: "Apply", min: 0,
      description: `Changes the Flagsmith weight from ${dep?.candidate_pct ?? 0}% to ${pctDraft ?? 0}%.`, go: (reason) => run("rollout", { pct: pctDraft, reason }) },
    unlink: { title: "Unlink the live experiment", label: "Unlink", min: 0, description: "Gateway traffic will no longer be routed through the experiment.",
      go: (reason) => run("live-experiment", { experiment_id: null, reason }) },
  };
  const s = k ? spec[k] : null;
  return (
    <ReasonModal open={!!s} onClose={onClose} title={s?.title ?? ""} description={s?.description} confirmLabel={s?.label ?? "Confirm"}
      danger={s?.danger} minLength={s?.min ?? 0} loading={loading} onConfirm={(r) => s?.go(r)} />
  );
}

function LiveExperimentLink({ projectId, view, isAdmin, loading, onLink, onUnlink }: {
  projectId: string; view: DeploymentView; isAdmin: boolean; loading: boolean; onLink: (id: string) => void; onUnlink: () => void;
}) {
  const [choice, setChoice] = useState("");
  const exps = useQuery({ queryKey: ["experiments", projectId], queryFn: () => api<any[]>(`/projects/${projectId}/experiments`) });
  const live = (exps.data ?? []).filter((e) => e.mode === "live" && e.status === "running");
  return (
    <div className="rounded-[14px] border bg-panel-2 p-4">
      <b className="text-sm font-semibold">Live experiment</b>
      <p className="mt-1 text-xs text-muted">Optionally route gateway traffic through a running live experiment first. Flagsmith decides enrollment and the variant.</p>
      {view.live_experiment ? (
        <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
          <span className="flex min-w-0 items-center gap-2"><span className="truncate font-medium">{view.live_experiment.name}</span> <Badge tone={view.live_experiment.status === "running" ? "info" : "warn"} dot>{view.live_experiment.status}</Badge></span>
          {isAdmin && <Button size="sm" variant="ghost" onClick={onUnlink}>Unlink</Button>}
        </div>
      ) : !isAdmin ? <p className="mt-2 text-xs text-muted">None linked.</p> : !live.length ? (
        <p className="mt-2 text-xs text-muted">No running live-mode experiment in this project.</p>
      ) : (
        <div className="mt-2.5 flex gap-2">
          <Select value={choice} onChange={setChoice} placeholder="Choose experiment" options={live.map((e) => ({ value: e.id, label: e.name }))} />
          <Button size="sm" disabled={!choice} loading={loading} onClick={() => onLink(choice)}>Link</Button>
        </div>
      )}
    </div>
  );
}

function Overrides({ projectId, view, isAdmin, open, setOpen }: { projectId: string; view: DeploymentView; isAdmin: boolean; open: boolean; setOpen: (b: boolean) => void }) {
  const qc = useQueryClient();
  const [identity, setIdentity] = useState("");
  const [configId, setConfigId] = useState("");
  const [note, setNote] = useState("");
  const configs = useQuery({ queryKey: ["configs", projectId], enabled: open, queryFn: () => api<ConfigSummary[]>(`/projects/${projectId}/configs`) });
  const done = (d: DeploymentView) => { qc.setQueryData(["deployment", projectId], d); qc.invalidateQueries({ queryKey: ["deployment-events", projectId] }); };
  const add = useMutation({
    mutationFn: () => post<DeploymentView>(`/projects/${projectId}/deployment/overrides`, { identity, config_id: configId, note }),
    onSuccess: (d) => { done(d); toast.success("Identity override set in Flagsmith"); setOpen(false); setIdentity(""); setConfigId(""); setNote(""); },
  });
  const remove = useMutation({
    mutationFn: (ident: string) => del<DeploymentView>(`/projects/${projectId}/deployment/overrides?identity=${encodeURIComponent(ident)}`),
    onSuccess: (d) => { done(d); toast.success("Override removed"); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Card title="Identity overrides" subtitle="Pin specific identities (for example internal testers) to a configuration with Flagsmith identity overrides. They take priority over rollout percentages."
      actions={isAdmin && view.provisioned ? <Button size="sm" variant="secondary" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" /> Add override</Button> : undefined}>
      {!view.overrides.length ? <p className="text-sm text-muted">{view.provisioned ? "No identity overrides." : "Available after the first release is approved."}</p> : (
        <Table head={["Identity", "Configuration", "Note", "Set by", ""]} className="shadow-none">
          {view.overrides.map((o) => (
            <tr key={o.identity}>
              <Td className="mono text-xs">{o.identity}</Td><Td className="text-xs font-medium">{o.config_name ?? o.config_id}</Td>
              <Td className="text-xs text-muted">{o.note || "—"}</Td><Td className="text-xs text-muted">{o.by_name ?? "—"} · {ago(o.at)}</Td>
              <Td className="text-right">{isAdmin && <Button size="sm" variant="ghost" loading={remove.isPending && remove.variables === o.identity}
                onClick={() => remove.mutate(o.identity)}><Trash2 className="h-3.5 w-3.5" /></Button>}</Td>
            </tr>
          ))}
        </Table>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="Add identity override">
        <div className="space-y-3">
          <Field label="Identity" hint="The identity value your application sends to the gateway."><Input value={identity} onChange={(x) => setIdentity(x.target.value)} /></Field>
          <Field label="Configuration">
            <Select value={configId} onChange={setConfigId} placeholder="Select a configuration" options={(configs.data ?? []).map((c) => ({ value: c.id, label: c.name }))} />
          </Field>
          <Field label="Note (optional)"><Textarea value={note} onChange={(x) => setNote(x.target.value)} className="min-h-16 font-sans text-sm" /></Field>
          <ErrorBox error={add.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!identity.trim() || !configId} loading={add.isPending} onClick={() => add.mutate()}>Set override</Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}
