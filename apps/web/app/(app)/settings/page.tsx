"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, CheckCircle2, Cpu, Database, ExternalLink, Flag as FlagIcon, KeyRound, PlugZap, Server, Users, XCircle, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { ProjectForm } from "@/components/overview/project-form";
import { can, useProject } from "@/components/project-context";
import { Badge, Button, Callout, Card, Empty, ErrorBox, Field, IconTile, Input, LinkButton, PageHeader, SectionLabel, Spinner, Tile } from "@/components/ui";
import { api, patch } from "@/lib/api";
import { ago, num } from "@/lib/format";

type Workspace = {
  id: string; name: string; created_at: string; your_role: string; members: number; projects: number; providers: number;
  models: number; active_api_keys: number;
};

type Environment = {
  api: { name: string; version: string; python: string; platform: string; server_time: string };
  web_origin: string;
  database: { url: string | null; dialect: string };
  queue: { url: string | null };
  security: { encryption_key_configured: boolean; default_secret_key: boolean; session_ttl_hours: number };
  flagsmith: {
    api_url: string; events_api_url: string; dashboard_url: string; organisation_id: number | null; project_id: number | null;
    self_hosted: boolean; environment_key_configured: boolean; server_key_configured: boolean; management_key_configured: boolean;
  };
  provider_keys: Record<string, boolean>;
};

export default function Settings() {
  const { me, project, refetchProjects, environment } = useProject();
  const qc = useQueryClient();
  const isAdmin = can(me?.role, "admin");
  const canEditProject = can(me?.role, "engineer");

  return (
    <div className="space-y-4">
      <PageHeader title="Settings" description="Workspace details, settings for the current project, and the environment this instance runs in." />
      <WorkspaceCard isAdmin={isAdmin} />

      <Card title={project ? `Current project: ${project.name}` : "Current project"}
        subtitle={project ? (canEditProject ? "Changes apply to new requests and experiments. Published prompts and configurations are not affected."
          : "You can view these settings. Engineers and admins can change them.") : undefined}
        actions={<Link href="/projects" className="text-xs font-medium text-accent hover:underline">All projects</Link>}>
        {!me ? <Spinner /> : !project ? (
          <Empty title="No project selected" action={<LinkButton href="/projects">Go to projects</LinkButton>}>Create or select a project to edit its settings.</Empty>
        ) : (
          <ProjectForm key={project.id} project={project} readOnly={!canEditProject}
            onSaved={(p) => { toast.success(`Saved settings for ${p.name}`); refetchProjects(); qc.invalidateQueries({ queryKey: ["overview"] }); }} />
        )}
      </Card>

      {canEditProject && <EnvironmentCard uiEnvironment={environment} />}
    </div>
  );
}

function WorkspaceCard({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const ws = useQuery({ queryKey: ["workspace"], queryFn: () => api<Workspace>("/workspace") });
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (ws.data) setName(ws.data.name); }, [ws.data]);
  const save = useMutation({
    mutationFn: (n: string) => patch<Workspace>("/workspace", { name: n }),
    onSuccess: (w) => {
      qc.setQueryData(["workspace"], w);
      qc.invalidateQueries({ queryKey: ["me"] });
      toast.success("Workspace renamed");
    },
    onError: (e: Error) => setError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const n = name.trim();
    if (!n) { setError("Workspace name cannot be blank."); return; }
    if (n.length > 200) { setError("Workspace name must be 200 characters or fewer."); return; }
    save.mutate(n);
  };
  return (
    <Card title="Workspace" subtitle={isAdmin ? "Admins and owners can rename the workspace." : "Only admins and owners can rename the workspace."}>
      {ws.isLoading ? <Spinner /> : ws.error ? <ErrorBox error={ws.error} /> : ws.data && (
        <div className="grid gap-6 lg:grid-cols-2">
          <form onSubmit={submit} className="space-y-3" noValidate>
            <Field label="Workspace name" hint={error ? <span className="text-bad">{error}</span> : undefined}>
              <Input value={name} maxLength={200} disabled={!isAdmin} onChange={(e) => { setName(e.target.value); setError(null); }} aria-invalid={!!error} />
            </Field>
            {isAdmin && (
              <div className="flex justify-end">
                <Button type="submit" loading={save.isPending} disabled={name.trim() === ws.data.name}>Save name</Button>
              </div>
            )}
            <dl className="grid grid-cols-2 gap-3 border-t pt-3 text-xs">
              <Info k="Workspace id" v={<span className="mono">{ws.data.id}</span>} />
              <Info k="Your role" v={<Badge tone="accent">{ws.data.your_role}</Badge>} />
              <Info k="Created" v={ago(ws.data.created_at)} />
            </dl>
          </form>
          <div className="grid grid-cols-2 gap-2.5 self-start sm:grid-cols-3">
            <Count label="Members" value={ws.data.members} href="/team" icon={Users} />
            <Count label="Projects" value={ws.data.projects} href="/projects" icon={Boxes} />
            <Count label="Providers" value={ws.data.providers} href="/providers" icon={PlugZap} />
            <Count label="Models" value={ws.data.models} href="/providers" icon={Cpu} />
            <Count label="Active API keys" value={ws.data.active_api_keys} href="/api-keys" icon={KeyRound} />
          </div>
        </div>
      )}
    </Card>
  );
}

function Count({ label, value, href, icon }: { label: string; value: number; href: string; icon: LucideIcon }) {
  return (
    <Tile href={href} className="p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[12px] text-muted">{label}</div>
        <IconTile icon={icon} size="sm" tone="neutral" />
      </div>
      <div className="tabular mt-1 text-[22px] font-semibold leading-tight tracking-[-0.03em]">{num(value)}</div>
    </Tile>
  );
}

function Info({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted">{k}</dt>
      <dd className="mt-0.5 break-all">{v}</dd>
    </div>
  );
}

function Flag({ ok, yes = "configured", no = "not configured", warn }: { ok: boolean; yes?: string; no?: string; warn?: boolean }) {
  return ok ? <Badge tone="good"><CheckCircle2 className="h-3 w-3" />{yes}</Badge>
    : <Badge tone={warn ? "warn" : "neutral"}>{no}</Badge>;
}

function EnvironmentCard({ uiEnvironment }: { uiEnvironment: string }) {
  const env = useQuery({ queryKey: ["settings-environment"], queryFn: () => api<Environment>("/settings/environment") });
  const fsCheck = useMutation({ mutationFn: () => api<{ connected: boolean; error?: string; experiments?: number }>("/integrations/flagsmith") });
  const e = env.data;
  return (
    <Card title="Environment" subtitle="Read-only. Configured through the server environment (.env); secrets are never shown."
      actions={<Button size="sm" variant="secondary" loading={fsCheck.isPending} onClick={() => fsCheck.mutate()}>
        <PlugZap className="h-3.5 w-3.5" /> Check Flagsmith connection</Button>}>
      {env.isLoading ? <Spinner /> : env.error ? <ErrorBox error={env.error} /> : e && (
        <div className="space-y-4">
          {fsCheck.data && (fsCheck.data.connected
            ? <Callout tone="good" icon={CheckCircle2}>
                Connected to Flagsmith{fsCheck.data.experiments !== undefined ? ` · ${fsCheck.data.experiments} experiments visible` : ""}</Callout>
            : <Callout tone="bad" icon={XCircle}>
                Flagsmith is not reachable: {fsCheck.data.error ?? "unknown error"}</Callout>)}
          {fsCheck.error && <ErrorBox error={fsCheck.error} />}
          <div className="grid gap-4 lg:grid-cols-3">
            <Section title="Application" icon={Server}>
              <Info k="API" v={<>{e.api.name} <span className="mono">{e.api.version}</span></>} />
              <Info k="Python" v={`${e.api.python} on ${e.api.platform}`} />
              <Info k="Web origin" v={<span className="mono">{e.web_origin}</span>} />
              <Info k="Flagsmith environment in the UI" v={<span className="capitalize">{uiEnvironment}</span>} />
              <Info k="Server time (UTC)" v={<span className="mono">{new Date(e.api.server_time).toISOString().replace("T", " ").slice(0, 19)}</span>} />
            </Section>
            <Section title="Infrastructure" icon={Database}>
              <Info k={`Database (${e.database.dialect})`} v={<span className="mono">{e.database.url ?? "—"}</span>} />
              <Info k="Job queue" v={<span className="mono">{e.queue.url ?? "—"}</span>} />
              <Info k="Provider key encryption" v={<Flag ok={e.security.encryption_key_configured} warn no="missing: provider keys cannot be saved" />} />
              <Info k="Session signing key" v={e.security.default_secret_key ? <Badge tone="warn">development default</Badge> : <Badge tone="good">custom</Badge>} />
              <Info k="Session lifetime" v={`${e.security.session_ttl_hours} hours`} />
            </Section>
            <Section title="Flagsmith" icon={FlagIcon}>
              <Info k="Deployment" v={<Badge tone="info">{e.flagsmith.self_hosted ? "self-hosted" : "Flagsmith Cloud"}</Badge>} />
              <Info k="API" v={<span className="mono">{e.flagsmith.api_url}</span>} />
              <Info k="Events API" v={<span className="mono">{e.flagsmith.events_api_url}</span>} />
              <Info k="Dashboard" v={<a className="inline-flex items-center gap-1 text-accent hover:underline" href={e.flagsmith.dashboard_url} target="_blank" rel="noreferrer">
                {e.flagsmith.dashboard_url} <ExternalLink className="h-3 w-3" /></a>} />
              <Info k="Organisation / project" v={<span className="mono">{e.flagsmith.organisation_id ?? "—"} / {e.flagsmith.project_id ?? "—"}</span>} />
              <Info k="Environment key" v={<Flag ok={e.flagsmith.environment_key_configured} warn />} />
              <Info k="Server-side key" v={<Flag ok={e.flagsmith.server_key_configured} warn />} />
              <Info k="Management API key" v={<Flag ok={e.flagsmith.management_key_configured} warn />} />
            </Section>
          </div>
          <div>
            <SectionLabel>Default provider keys from the environment (used when seeding providers)</SectionLabel>
            <div className="flex flex-wrap gap-2">
              {Object.entries(e.provider_keys).map(([k, v]) => (
                <Badge key={k} tone={v ? "good" : "neutral"} dot><span className="capitalize">{k}</span>: {v ? "set" : "not set"}</Badge>
              ))}
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

function Section({ title, icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return (
    <Tile>
      <div className="mb-3 flex items-center gap-2.5">
        <IconTile icon={icon} size="sm" />
        <SectionLabel className="mb-0">{title}</SectionLabel>
      </div>
      <dl className="space-y-2.5 text-xs">{children}</dl>
    </Tile>
  );
}
