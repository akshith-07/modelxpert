"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DatabaseZap, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Card, ErrorBox, Field, IconTile, Input, Modal, Select, Spinner } from "@/components/ui";
import { api, post } from "@/lib/api";

type Props = {
  projectId: string;
  input: Record<string, unknown>;
  expected: unknown;
  metadata: Record<string, unknown>;
  canEdit: boolean;
};

/** Adds the playground input (with its expected output and metadata) to a draft dataset version. */
export function SaveSample({ projectId, input, expected, metadata, canEdit }: Props) {
  const qc = useQueryClient();
  const datasets = useQuery({ queryKey: ["datasets", projectId], queryFn: () => api<any[]>(`/projects/${projectId}/datasets`) });
  const drafts = (datasets.data ?? []).flatMap((d) => d.versions.filter((v: any) => v.status === "draft")
    .map((v: any) => ({ value: v.id, label: `${d.name} v${v.version} · ${v.sample_count} samples` })));
  const [versionId, setVersionId] = useState("");
  const [externalId, setExternalId] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const chosen = versionId || drafts[0]?.value || "";

  const save = useMutation({
    mutationFn: () => post<{ added: number; duplicates_skipped: number; sample_count: number }>(`/dataset-versions/${chosen}/samples`, {
      samples: [{ ...(externalId.trim() ? { id: externalId.trim() } : {}), input, expected_output: expected ?? null, metadata }],
    }),
    onSuccess: (r) => {
      if (r.added) toast.success(`Saved as a sample (${r.sample_count} in this version)`);
      else toast.warning("Not added: this version already has a sample with the same input or id.");
      qc.invalidateQueries({ queryKey: ["datasets", projectId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const create = useMutation({
    mutationFn: () => post<any>(`/projects/${projectId}/datasets`, { name: newName.trim(), input_type: String(input.type ?? "text") }),
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ["datasets", projectId] });
      const v = d.versions?.[0];
      if (v) setVersionId(v.id);
      setNewOpen(false); setNewName("");
      toast.success(`Dataset “${d.name}” created with a draft v1`);
    },
  });

  return (
    <Card title={<span className="flex items-center gap-2.5"><IconTile icon={DatabaseZap} size="sm" /> Save as dataset sample</span>}
      subtitle="Keep this input for a future experiment. Only draft versions accept samples; frozen versions stay reproducible.">
      {datasets.isLoading ? <Spinner /> : datasets.error ? <ErrorBox error={datasets.error} /> : (
        <div className="space-y-3">
          {drafts.length === 0 ? (
            <p className="text-sm text-muted">No draft dataset versions in this project. Create a dataset here, or open a new version of an existing one on the <Link className="text-accent" href="/datasets">Datasets</Link> page.</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Draft version"><Select value={chosen} onChange={setVersionId} options={drafts} /></Field>
              <Field label="Sample id (optional)" hint="Generated when empty"><Input value={externalId} onChange={(e) => setExternalId(e.target.value)} placeholder="e.g. ticket-0042" /></Field>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={!canEdit || !chosen} loading={save.isPending} onClick={() => save.mutate()}
              title={!canEdit ? "Requires the engineer role" : undefined}>Save sample</Button>
            <Button variant="secondary" disabled={!canEdit} onClick={() => setNewOpen(true)}><Plus className="h-4 w-4" /> New dataset</Button>
            {expected === undefined || expected === null ? <span className="text-xs text-warn">No expected output: evaluators that need a reference will be unknown for this sample.</span> : null}
          </div>
        </div>
      )}
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="New dataset">
        <div className="space-y-3">
          <Field label="Name"><Input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Playground keepers" /></Field>
          <ErrorBox error={create.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button disabled={!newName.trim()} loading={create.isPending} onClick={() => create.mutate()}>Create</Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}
