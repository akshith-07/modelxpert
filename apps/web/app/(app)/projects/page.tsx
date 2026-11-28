"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, Check, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ProjectForm, taskTypeLabel } from "@/components/overview/project-form";
import { can, Project, useProject } from "@/components/project-context";
import { Badge, Button, Callout, Empty, ErrorBox, IconTile, Modal, PageHeader, Spinner, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, num } from "@/lib/format";

export default function Projects() {
  const { me, project: current, setProjectId, refetchProjects } = useProject();
  // same query key as the project context, so the list is shared and refreshed together
  const pq = useQuery({ queryKey: ["projects"], queryFn: () => api<Project[]>("/projects"), enabled: !!me });
  const projects = pq.data ?? [];
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  const canEdit = can(me?.role, "engineer");
  const loading = !me || pq.isLoading;

  const saved = (p: Project, created: boolean) => {
    toast.success(created ? `Project "${p.name}" created and selected` : `Project "${p.name}" saved`);
    if (created) setProjectId(p.id);
    refetchProjects();
    qc.invalidateQueries({ queryKey: ["overview"] });
    setEditing(null);
  };

  const newButton = canEdit
    ? <Button onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> New project</Button>
    : undefined;

  return (
    <div>
      <PageHeader title="Projects"
        description="A project is one AI use case: its prompts, configurations, datasets, evaluation suites, experiments and deployments live inside it."
        actions={newButton} />
      {pq.error ? <ErrorBox error={pq.error} /> : loading ? <Spinner /> : projects.length === 0 ? (
        <Empty title="No projects yet" action={newButton}>
          {canEdit ? "Create a project for the first AI task you want to measure, for example ticket routing or invoice extraction."
            : "Ask an engineer or admin to create the first project."}
        </Empty>
      ) : (
        <Table head={["Project", "Task type", "Experiments", "Requests", "Budget", "Retention", "Payloads", "Created", ""]}>
          {projects.map((p) => {
            const isCurrent = current?.id === p.id;
            return (
              <tr key={p.id} className={isCurrent ? "bg-accent-soft/40" : undefined}>
                <Td>
                  <div className="flex items-start gap-3">
                    <IconTile icon={Boxes} size="sm" tone={isCurrent ? "accent" : "neutral"} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 font-medium">{p.name}
                        {isCurrent && <Badge tone="accent" dot>current</Badge>}</div>
                      {p.description && <div className="mt-0.5 line-clamp-1 max-w-md text-xs text-muted">{p.description}</div>}
                      <div className="mono mt-0.5 text-[11px] text-muted">{p.slug}</div>
                    </div>
                  </div>
                </Td>
                <Td><Badge tone="info">{taskTypeLabel(p.task_type)}</Badge></Td>
                <Td className="mono">{num(p.experiments)}</Td>
                <Td className="mono">{num(p.requests)}</Td>
                <Td className="mono whitespace-nowrap">{p.budget_usd != null ? `$${p.budget_usd.toLocaleString()}` : <span className="font-sans text-muted">none</span>}</Td>
                <Td className="whitespace-nowrap">{p.data_retention_days != null ? `${p.data_retention_days} days` : <span className="text-muted">not set</span>}</Td>
                <Td>{p.store_payloads ? <Badge tone="neutral">stored</Badge> : <Badge tone="warn">metrics only</Badge>}</Td>
                <Td className="whitespace-nowrap text-xs text-muted">{ago((p as Project & { created_at?: string }).created_at)}</Td>
                <Td>
                  <div className="flex justify-end gap-1.5">
                    {isCurrent ? (
                      <Button size="sm" variant="ghost" disabled><Check className="h-3.5 w-3.5" /> Selected</Button>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={() => { setProjectId(p.id); toast.success(`Switched to ${p.name}`); }}>Use</Button>
                    )}
                    {canEdit && <Button size="sm" variant="ghost" title="Edit project" onClick={() => setEditing(p)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>}
                  </div>
                </Td>
              </tr>
            );
          })}
        </Table>
      )}
      {projects.length > 0 && (
        <Callout tone="info" className="mt-4">The current project is used by Build, Experiment and Operate pages. Change project-level settings for it on the{" "}
          <Link href="/settings" className="font-medium">Settings</Link> page as well.</Callout>
      )}

      <Modal wide open={editing !== null} onClose={() => setEditing(null)}
        title={editing === "new" ? "New project" : editing ? `Edit ${editing.name}` : ""}>
        {editing !== null && (
          <ProjectForm key={editing === "new" ? "new" : editing.id} project={editing === "new" ? undefined : editing}
            onCancel={() => setEditing(null)} onSaved={(p) => saved(p, editing === "new")} />
        )}
      </Modal>
    </div>
  );
}
