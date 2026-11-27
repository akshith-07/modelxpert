"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, PlugZap, XCircle } from "lucide-react";
import Link from "next/link";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { ProjectForm } from "@/components/overview/project-form";
import { can, useProject } from "@/components/project-context";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, LinkButton, PageHeader, Spinner } from "@/components/ui";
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
        actions={<Link href="/projects" className="text-xs text-accent hover:underline">All projects</Link>}>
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
            <dl className="grid grid-cols-2 gap-3 text-xs">
              <Info k="Workspace id" v={<span className="mono">{ws.data.id}</span>} />
              <Info k="Your role" v={<Badge tone="accent">{ws.data.your_role}</Badge>} />
              <Info k="Created" v={ago(ws.data.created_at)} />
            </dl>
          </form>
          <div className="grid grid-cols-2 gap-2 self-start sm:grid-cols-3">
            <Count label="Members" value={ws.data.members} href="/team" />
            <Count label="Projects" value={ws.data.projects} href="/projects" />
            <Count label="Providers" value={ws.data.providers} href="/providers" />
            <Count label="Models" value={ws.data.models} href="/providers" />
            <Count label="Active API keys" value={ws.data.active_api_keys} href="/api-keys" />
          </div>
        </div>
      )}
    </Card>
  );
}

function Count({ label, value, href }: { label: string; value: number; href: string }) {
  return (
    <Link href={href} className="rounded-lg border px-3 py-2 hover:bg-panel-2">
      <div className="text-lg font-semibold tabular-nums">{num(value)}</div>
      <div className="text-[11px] text-muted">{label}</div>
    </Link>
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
            ? <div className="flex items-center gap-2 rounded-lg bg-good-soft px-3 py-2 text-sm text-good"><CheckCircle2 className="h-4 w-4" />
                Connected to Flagsmith{fsCheck.data.experiments !== undefined ? ` · ${fsCheck.data.experiments} experiments visible` : ""}</div>
            : <div className="flex items-center gap-2 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad"><XCircle className="h-4 w-4" />
                Flagsmith is not reachable: {fsCheck.data.error ?? "unknown error"}</div>)}
          {fsCheck.error && <ErrorBox error={fsCheck.error} />}
          <div className="grid gap-4 lg:grid-cols-3">
            <Section title="Application">
              <Info k="API" v={`${e.api.name} ${e.api.version}`} />
              <Info k="Python" v={`${e.api.python} on ${e.api.platform}`} />
              <Info k="Web origin" v={<span className="mono">{e.web_origin}</span>} />
              <Info k="Flagsmith environment in the UI" v={<span className="capitalize">{uiEnvironment}</span>} />
              <Info k="Server time (UTC)" v={new Date(e.api.server_time).toISOString().replace("T", " ").slice(0, 19)} />
            </Section>
            <Section title="Infrastructure">
              <Info k={`Database (${e.database.dialect})`} v={<span className="mono">{e.database.url ?? "—"}</span>} />
              <Info k="Job queue" v={<span className="mono">{e.queue.url ?? "—"}</span>} />
              <Info k="Provider key encryption" v={<Flag ok={e.security.encryption_key_configured} warn no="missing: provider keys cannot be saved" />} />
              <Info k="Session signing key" v={e.security.default_secret_key ? <Badge tone="warn">development default</Badge> : <Badge tone="good">custom</Badge>} />
              <Info k="Session lifetime" v={`${e.security.session_ttl_hours} hours`} />
            </Section>
            <Section title="Flagsmith">
              <Info k="Deployment" v={<Badge tone="info">{e.flagsmith.self_hosted ? "self-hosted" : "Flagsmith Cloud"}</Badge>} />
              <Info k="API" v={<span className="mono">{e.flagsmith.api_url}</span>} />
              <Info k="Events API" v={<span className="mono">{e.flagsmith.events_api_url}</span>} />
              <Info k="Dashboard" v={<a className="inline-flex items-center gap-1 text-accent hover:underline" href={e.flagsmith.dashboard_url} target="_blank" rel="noreferrer">
                {e.flagsmith.dashboard_url} <ExternalLink className="h-3 w-3" /></a>} />
              <Info k="Organisation / project" v={`${e.flagsmith.organisation_id ?? "—"} / ${e.flagsmith.project_id ?? "—"}`} />
              <Info k="Environment key" v={<Flag ok={e.flagsmith.environment_key_configured} warn />} />
              <Info k="Server-side key" v={<Flag ok={e.flagsmith.server_key_configured} warn />} />
              <Info k="Management API key" v={<Flag ok={e.flagsmith.management_key_configured} warn />} />
            </Section>
          </div>
          <div>
            <div className="mb-1.5 text-xs font-medium text-muted">Default provider keys from the environment (used when seeding providers)</div>
            <div className="flex flex-wrap gap-2">
              {Object.entries(e.provider_keys).map(([k, v]) => (
                <Badge key={k} tone={v ? "good" : "neutral"}><span className="capitalize">{k}</span>: {v ? "set" : "not set"}</Badge>
              ))}
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">{title}</div>
      <dl className="space-y-2 text-xs">{children}</dl>
    </div>
  );
}
