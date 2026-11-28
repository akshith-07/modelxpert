"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Database, Lock, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Dataset, DistBar, distField, INPUT_TYPES, VersionStatus, VersionSummary } from "@/components/datasets/shared";
import { can, useProject } from "@/components/project-context";
import { Badge, Button, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, Textarea } from "@/components/ui";
import { api, post } from "@/lib/api";
import { ago } from "@/lib/format";

export default function Datasets() {
  const { project, me, loading } = useProject();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const canEdit = can(me?.role, "engineer");
  const q = useQuery({
    queryKey: ["datasets", project?.id], enabled: !!project,
    queryFn: () => api<Dataset[]>(`/projects/${project!.id}/datasets`),
  });

  const createButton = canEdit && !!project && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> New dataset</Button>;

  return (
    <div>
      <PageHeader title="Datasets"
        description={<>Versioned evaluation data for {project ? <b>{project.name}</b> : "this project"}. Import tables, JSON or documents,
          label expected outputs, then freeze a version to run experiments on it.</>}
        actions={createButton} />
      {!project ? (loading ? <Spinner /> : (
        <Empty title="No projects yet" action={<Button variant="secondary" onClick={() => router.push("/projects")}>Go to projects</Button>}>
          Datasets belong to a project. Create a project first, then add datasets to it.
        </Empty>
      )) : q.isLoading ? <Spinner /> : q.error ? <ErrorBox error={q.error} /> : !q.data?.length ? (
        <Empty title="No datasets yet" action={createButton || undefined}>
          {canEdit ? "Create a dataset, import samples and freeze a version to use it in experiments."
            : "An engineer can create the first dataset for this project."}
        </Empty>
      ) : (
        <Table head={["Dataset", "Input type", "Latest version", "Samples", "Metadata mix", "Status", "Versions", "Created"]}>
          {q.data.map((d) => {
            const latest = d.versions[d.versions.length - 1];
            const frozen = d.versions.filter((v) => v.status === "frozen").length;
            return (
              <tr key={d.id} className="cursor-pointer" onClick={() => router.push(`/datasets/${d.id}`)}>
                <Td className="min-w-56">
                  <Link href={`/datasets/${d.id}`} onClick={(e) => e.stopPropagation()} className="flex items-center gap-2 font-medium hover:text-accent">
                    <Database className="h-4 w-4 flex-none text-muted" />{d.name}
                  </Link>
                  {d.description && <div className="mt-0.5 line-clamp-1 max-w-md text-xs text-muted">{d.description}</div>}
                </Td>
                <Td><Badge>{d.input_type}</Badge></Td>
                <Td className="mono text-xs">{latest ? `v${latest.version}` : "—"}</Td>
                <Td className="mono tabular text-xs">{latest ? latest.sample_count.toLocaleString() : "—"}</Td>
                <Td className="min-w-40">{latest ? <MetadataMix versionId={latest.id} /> : <span className="text-xs text-muted">—</span>}</Td>
                <Td>{latest ? <VersionStatus status={latest.status} /> : "—"}</Td>
                <Td className="text-xs text-muted whitespace-nowrap">
                  <span className="mono tabular">{d.versions.length}</span> total{frozen > 0 && <span className="ml-1 inline-flex items-center gap-0.5"><Lock className="h-3 w-3" /><span className="mono tabular">{frozen}</span> frozen</span>}
                </Td>
                <Td className="text-xs text-muted whitespace-nowrap">{ago(d.created_at)}</Td>
              </tr>
            );
          })}
        </Table>
      )}
      {project && <CreateDatasetModal open={open} projectId={project.id} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Distribution of one metadata field of the latest version, from its stored summary (same query as the detail page). */
function MetadataMix({ versionId }: { versionId: string }) {
  const summary = useQuery({
    queryKey: ["ds-summary", versionId],
    queryFn: () => api<VersionSummary>(`/dataset-versions/${versionId}/summary`),
  });
  const s = summary.data;
  if (summary.isLoading) return <div className="h-2 w-full animate-pulse rounded-full bg-panel-3" aria-label="Loading metadata" />;
  if (summary.error || !s) return <span className="text-xs text-muted">—</span>;
  const field = distField(s.metadata_summary);
  if (!field) return <span className="text-xs text-muted">{s.total ? "no metadata" : "no samples"}</span>;
  const values = s.metadata_summary[field];
  return (
    <div>
      <DistBar values={values} total={s.total} />
      <div className="mt-1 text-[11px] text-muted"><span className="mono">{field}</span> · {Object.keys(values).length} value{Object.keys(values).length === 1 ? "" : "s"}</div>
    </div>
  );
}

function CreateDatasetModal({ open, projectId, onClose }: { open: boolean; projectId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [inputType, setInputType] = useState("text");
  const create = useMutation({
    mutationFn: () => post<Dataset>(`/projects/${projectId}/datasets`, { name: name.trim(), description: description.trim(), input_type: inputType }),
    onSuccess: (d) => {
      toast.success(`Dataset "${d.name}" created with draft v1`);
      qc.invalidateQueries({ queryKey: ["datasets", projectId] });
      onClose();
      router.push(`/datasets/${d.id}`);
    },
  });
  return (
    <Modal open={open} onClose={onClose} title="New dataset">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
        <Field label="Name"><Input autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="e.g. Support tickets" /></Field>
        <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-16 font-sans text-sm"
          placeholder="Where the data comes from and what it covers" /></Field>
        <Field label="Input type" hint="What the samples contain. Experiments check that every model supports it.">
          <Select value={inputType} onChange={setInputType} options={INPUT_TYPES} />
        </Field>
        <ErrorBox error={create.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!name.trim()} loading={create.isPending}>Create dataset</Button>
        </div>
      </form>
    </Modal>
  );
}
