"use client";

import { useQuery } from "@tanstack/react-query";
import { Copy, Pencil, Plus, Search, Sparkles } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { can, useProject } from "@/components/project-context";
import { ProjectGate } from "@/components/prompts/project-gate";
import { CloneTemplateModal, EditTemplateModal, NewTemplateModal } from "@/components/prompts/template-modals";
import { PromptTemplate, VersionCounts } from "@/components/prompts/types";
import { PanelTab, VersionPanel } from "@/components/prompts/version-panel";
import { Badge, Button, Card, Empty, ErrorBox, Input, PageHeader, SectionLabel, Spinner, StatusBadge, Tile, cn } from "@/components/ui";
import { api } from "@/lib/api";
import { ago } from "@/lib/format";

const TABS: PanelTab[] = ["editor", "preview", "compare", "usage"];

export default function PromptsPage() {
  return <Suspense fallback={<Spinner />}><ProjectGate><PromptStudio /></ProjectGate></Suspense>;
}

function PromptStudio() {
  const { project, projects, me, setProjectId } = useProject();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canEdit = can(me?.role, "engineer");
  const pid = project?.id;
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<null | "new" | "clone" | "edit">(null);

  const prompts = useQuery({ queryKey: ["prompts", pid], enabled: !!pid, queryFn: () => api<PromptTemplate[]>(`/projects/${pid}/prompts`) });
  const templates = useMemo(() => prompts.data ?? [], [prompts.data]);

  // URL state: ?t=<template>&v=<version>&tab=<tab>. A bare ?version=<id> (deep link) also works.
  const deepVersion = params.get("version") ?? params.get("v");
  const fromVersion = deepVersion ? templates.find((t) => t.versions.some((v) => v.id === deepVersion)) : undefined;
  const template = templates.find((t) => t.id === params.get("t")) ?? fromVersion ?? templates[0];
  const latest = template ? ([...template.versions].reverse().find((v) => v.status !== "archived") ?? template.versions.at(-1)) : undefined;
  const version = template?.versions.find((v) => v.id === deepVersion) ?? latest;
  const tabParam = params.get("tab") as PanelTab | null;
  const tab: PanelTab = tabParam && TABS.includes(tabParam) ? tabParam : "editor";

  const usage = useQuery({
    queryKey: ["prompt-template-usage", template?.id], enabled: !!template,
    queryFn: () => api<Record<string, VersionCounts>>(`/prompts/${template!.id}/usage`),
  });

  const go = (next: { t?: string; v?: string; tab?: PanelTab }) => {
    const sp = new URLSearchParams();
    const t = next.t ?? template?.id;
    if (t) sp.set("t", t);
    const v = "v" in next ? next.v : version?.id;
    if (v) sp.set("v", v);
    const tb = next.tab ?? tab;
    if (tb !== "editor") sp.set("tab", tb);
    router.replace(`${pathname}?${sp.toString()}`, { scroll: false });
  };

  // Normalise a deep link (?version=) into the canonical params once data is loaded.
  useEffect(() => {
    if (params.get("version") && template && version) go({ t: template.id, v: version.id });
  }, [params.get("version"), template?.id, version?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = async () => {
    await prompts.refetch();
    await usage.refetch();
  };

  const filtered = templates.filter((t) => !search.trim() || `${t.name} ${t.description}`.toLowerCase().includes(search.trim().toLowerCase()));

  if (!project) return <Spinner />;

  return (
    <div>
      <PageHeader title="Prompt Studio"
        description={`Versioned prompt templates for ${project.name}. Drafts can be edited; published versions are immutable so every configuration and experiment that uses them stays reproducible.`}
        actions={canEdit ? <Button onClick={() => setModal("new")}><Plus className="h-4 w-4" /> New template</Button> : undefined} />

      {prompts.isLoading ? <Spinner /> : prompts.error ? <ErrorBox error={prompts.error} /> : !templates.length ? (
        <Empty title="No prompt templates yet"
          action={canEdit ? <Button onClick={() => setModal("new")}><Plus className="h-4 w-4" /> Create the first template</Button> : undefined}>
          A template holds a system prompt, a user message template with {"{{variables}}"} and optional few-shot examples, in numbered versions.
        </Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
          <Card className="self-start">
            <div className="-m-2.5 space-y-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search templates" aria-label="Search templates" className="pl-8" />
              </div>
              <nav aria-label="Prompt templates" className="space-y-1.5">
                {!filtered.length && <p className="px-1 py-2 text-sm text-muted">No templates match.</p>}
                {filtered.map((t) => {
                  const pub = t.versions.filter((v) => v.status === "published").length;
                  const drafts = t.versions.filter((v) => v.status === "draft").length;
                  const on = t.id === template?.id;
                  return (
                    <Tile key={t.id} onClick={() => go({ t: t.id, v: undefined })} active={on}
                      className={cn("px-3 py-2.5", on ? "bg-accent-soft" : "border-transparent bg-transparent hover:bg-panel-2")}>
                      <span className="flex items-center gap-2 text-[13.5px] font-semibold">
                        <Sparkles className={cn("h-3.5 w-3.5 shrink-0", on ? "text-accent" : "text-muted")} /><span className="truncate">{t.name}</span>
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-1 text-[12px] text-muted">
                        <span>{t.versions.length} version{t.versions.length === 1 ? "" : "s"}</span>
                        {pub > 0 && <Badge tone="good">{pub} published</Badge>}
                        {drafts > 0 && <Badge tone="warn">{drafts} draft{drafts === 1 ? "" : "s"}</Badge>}
                      </span>
                    </Tile>
                  );
                })}
              </nav>
            </div>
          </Card>

          {template && version ? (
            <div className="min-w-0 space-y-4">
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-[16px] font-semibold tracking-tight">{template.name}</h2>
                    <p className="mt-0.5 text-[12.5px] text-muted">{template.description || "No description."}</p>
                  </div>
                  {canEdit && (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setModal("edit")}><Pencil className="h-3.5 w-3.5" /> Edit details</Button>
                      <Button size="sm" variant="secondary" onClick={() => setModal("clone")}><Copy className="h-3.5 w-3.5" /> Clone template</Button>
                    </div>
                  )}
                </div>

                <SectionLabel className="mt-4">Version history</SectionLabel>
                <div role="list" aria-label="Versions" className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 md:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
                  {[...template.versions].reverse().map((v) => {
                    const c = usage.data?.[v.id];
                    return (
                      <div role="listitem" key={v.id} className="min-w-0">
                        <Tile onClick={() => go({ v: v.id })} active={v.id === version.id} className="h-full bg-panel px-3 py-2.5 hover:border-border-strong">
                          <span className="flex items-center justify-between gap-2">
                            <span className="mono text-[13px] font-semibold">v{v.version}</span>
                            <StatusBadge status={v.status} />
                          </span>
                          {v.notes && <span className="mt-0.5 line-clamp-2 block text-[11.5px] text-muted">{v.notes}</span>}
                          {v.tags?.length > 0 && (
                            <span className="mt-1 flex flex-wrap gap-1">{v.tags.map((tag) => <Badge key={tag} tone="info">{tag}</Badge>)}</span>
                          )}
                          <span className="mt-1 block text-[11px] text-muted">
                            {ago(v.published_at ?? v.created_at)}
                            {c && (c.configurations > 0 || c.experiments > 0) && ` · ${c.configurations} config${c.configurations === 1 ? "" : "s"} · ${c.experiments} exp`}
                            {c && c.active_experiments > 0 && <span className="text-info"> · {c.active_experiments} active</span>}
                          </span>
                        </Tile>
                      </div>
                    );
                  })}
                </div>
              </Card>

              <VersionPanel projectId={project.id} template={template} version={version} templates={templates}
                counts={usage.data?.[version.id]} canEdit={canEdit} tab={tab} onTab={(t) => go({ tab: t })}
                onChanged={refresh} onSelectVersion={(id) => go({ v: id })} />
            </div>
          ) : <Empty title="Select a template" />}
        </div>
      )}

      <NewTemplateModal open={modal === "new"} onClose={() => setModal(null)} projectId={project.id}
        onCreated={async (t) => { await prompts.refetch(); go({ t: t.id, v: t.versions[0]?.id, tab: "editor" }); }} />
      {template && (
        <>
          <CloneTemplateModal open={modal === "clone"} onClose={() => setModal(null)} template={template}
            projects={projects.map((p) => ({ id: p.id, name: p.name }))} currentProjectId={project.id}
            onCloned={async (t, targetProject) => {
              if (targetProject !== project.id) { setProjectId(targetProject); router.replace(`${pathname}?t=${t.id}`); return; }
              await prompts.refetch(); go({ t: t.id, v: t.versions[0]?.id, tab: "editor" });
            }} />
          <EditTemplateModal open={modal === "edit"} onClose={() => setModal(null)} template={template} onSaved={() => prompts.refetch()} />
        </>
      )}
    </div>
  );
}
