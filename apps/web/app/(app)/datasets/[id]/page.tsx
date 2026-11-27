"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, FileText, GitBranch, Lock, Pencil, Plus, Search, Shuffle, Upload, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ImportWizard } from "@/components/datasets/import-wizard";
import { SampleDrawer } from "@/components/datasets/sample-drawer";
import { BrowseResult, Dataset, DatasetVersion, shortValue, VersionSummary } from "@/components/datasets/shared";
import { AddSampleModal, FreezeModal, SplitModal } from "@/components/datasets/version-modals";
import { can, useProject } from "@/components/project-context";
import {
  Badge, Button, Card, cn, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Stat, StatusBadge, Table, Td, Textarea,
} from "@/components/ui";
import { api, patch, post } from "@/lib/api";
import { ago } from "@/lib/format";

const PAGE = 50;
const CHIP_LIMIT = 12;

type Filters = { q: string; split: string; labelled: string; metaKey: string; metaValue: string };
const NO_FILTERS: Filters = { q: "", split: "", labelled: "", metaKey: "", metaValue: "" };

export default function DatasetDetail() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { me } = useProject();
  const canEdit = can(me?.role, "engineer");

  const ds = useQuery({ queryKey: ["dataset", id], queryFn: () => api<Dataset>(`/datasets/${id}`) });
  const [versionId, setVersionId] = useState<string | null>(null);
  const versions = ds.data?.versions ?? [];
  const version: DatasetVersion | undefined = versions.find((v) => v.id === versionId) ?? versions[versions.length - 1];
  const vid = version?.id;
  const draft = version?.status === "draft";
  const editable = canEdit && draft;

  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [sample, setSample] = useState<string | null>(null);
  const [modal, setModal] = useState<null | "import" | "add" | "split" | "freeze" | "edit">(null);

  useEffect(() => { const t = setTimeout(() => setFilters((f) => (f.q === search ? f : { ...f, q: search })), 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => { setOffset(0); }, [filters, vid]);
  useEffect(() => { setFilters(NO_FILTERS); setSearch(""); }, [vid]);

  const summary = useQuery({
    queryKey: ["ds-summary", vid], enabled: !!vid,
    queryFn: () => api<VersionSummary>(`/dataset-versions/${vid}/summary`),
  });
  const params = useMemo(() => {
    const p = new URLSearchParams({ offset: String(offset), limit: String(PAGE) });
    if (filters.q.trim()) p.set("q", filters.q.trim());
    if (filters.split) p.set("split", filters.split);
    if (filters.labelled) p.set("labelled", filters.labelled);
    if (filters.metaKey) { p.set("meta_key", filters.metaKey); p.set("meta_value", filters.metaValue); }
    return p.toString();
  }, [filters, offset]);
  const browse = useQuery({
    queryKey: ["ds-browse", vid, params], enabled: !!vid, placeholderData: keepPreviousData,
    queryFn: () => api<BrowseResult>(`/dataset-versions/${vid}/browse?${params}`),
  });

  // After deletes the current page can end up past the last sample: step back to the last page.
  const browseTotal = browse.data?.total;
  useEffect(() => {
    if (browseTotal !== undefined && offset > 0 && offset >= browseTotal) setOffset(Math.max(0, Math.floor((browseTotal - 1) / PAGE) * PAGE));
  }, [browseTotal, offset]);

  const refreshVersion = () => {
    qc.invalidateQueries({ queryKey: ["dataset", id] });
    qc.invalidateQueries({ queryKey: ["ds-summary", vid] });
    qc.invalidateQueries({ queryKey: ["ds-browse", vid] });
    qc.invalidateQueries({ queryKey: ["datasets"] });
  };

  const newVersion = useMutation({
    mutationFn: () => post<DatasetVersion>(`/dataset-versions/${vid}/new-version`),
    onSuccess: (nv) => {
      toast.success(`Created draft v${nv.version} with ${nv.sample_count.toLocaleString()} samples copied from v${version?.version}`);
      setVersionId(nv.id);
      qc.invalidateQueries({ queryKey: ["dataset", id] });
      qc.invalidateQueries({ queryKey: ["datasets"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (ds.isLoading) return <Spinner />;
  if (ds.error) return <div className="space-y-3"><BackLink /><ErrorBox error={ds.error} /></div>;
  const d = ds.data!;
  const vLabel = version ? `v${version.version}` : "";
  const filtersActive = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
  const s = summary.data;
  const total = browse.data?.total ?? 0;

  return (
    <div>
      <BackLink />
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{d.name} <Badge>{d.input_type}</Badge>
          {canEdit && <button onClick={() => setModal("edit")} className="rounded p-1 text-muted hover:bg-panel-2" title="Edit name and description"><Pencil className="h-3.5 w-3.5" /></button>}
        </span>}
        description={d.description || undefined}
        actions={version && (
          <>
            <a href={`/api/dataset-versions/${vid}/export`} download
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border bg-panel px-3.5 text-sm font-medium hover:bg-panel-2">
              <Download className="h-4 w-4" /> Export JSONL
            </a>
            {canEdit && <Button variant="secondary" loading={newVersion.isPending} onClick={() => newVersion.mutate()}
              title={`Copy every sample of ${vLabel} into a new draft version`}><GitBranch className="h-4 w-4" /> New version</Button>}
            {editable && <Button variant="secondary" onClick={() => setModal("freeze")}><Lock className="h-4 w-4" /> Freeze</Button>}
          </>
        )} />

      {!version ? <Empty title="This dataset has no versions" /> : (
        <div className="space-y-5">
          <Card>
            <div className="flex flex-wrap items-end gap-4">
              <Field label="Version" className="w-full sm:w-72">
                <Select value={vid} onChange={setVersionId}
                  options={[...versions].reverse().map((v) => ({ value: v.id, label: `v${v.version} · ${v.status} · ${v.sample_count.toLocaleString()} samples` }))} />
              </Field>
              <div className="flex flex-wrap items-center gap-2 pb-1.5 text-xs text-muted">
                <StatusBadge status={version.status} />
                <span>created {ago(version.created_at)}</span>
                {version.frozen_at && <span>· frozen {ago(version.frozen_at)}</span>}
                {version.notes && <span>· {version.notes}</span>}
              </div>
              {editable && (
                <div className="ml-auto flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setModal("add")}><Plus className="h-4 w-4" /> Add sample</Button>
                  <Button variant="secondary" onClick={() => setModal("split")}><Shuffle className="h-4 w-4" /> Splits</Button>
                  <Button onClick={() => setModal("import")}><Upload className="h-4 w-4" /> Import</Button>
                </div>
              )}
            </div>
            <div className={cn("mt-4 flex items-start gap-2 rounded-lg px-3 py-2 text-xs", draft ? "bg-warn-soft text-warn" : "bg-info-soft text-info")}>
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {draft
                ? <span>Draft version: samples can still change. Frozen versions are immutable and required for experiments, so freeze {vLabel} before running one on it.</span>
                : <span>Frozen version: immutable and ready for experiments. Create a new version to add or edit samples.</span>}
            </div>
            {!canEdit && <p className="mt-2 text-xs text-muted">You have read-only access. Engineers and above can import, edit and freeze.</p>}
            {(version.experiments?.length ?? 0) > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted">Used by:</span>
                {version.experiments!.map((e) => (
                  <Link key={e.id} href={`/experiments/${e.id}`} className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 hover:bg-panel-2">
                    {e.name} <StatusBadge status={e.status} />
                  </Link>
                ))}
              </div>
            )}
          </Card>

          {summary.error ? <ErrorBox error={summary.error} /> : !s ? <Spinner /> : (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Stat label="Samples" value={s.total.toLocaleString()} />
                <Stat label="With expected output" value={s.labelled.toLocaleString()} hint={s.unlabelled ? `${s.unlabelled.toLocaleString()} unlabelled` : undefined} />
                <Stat label="Splits" value={["train", "dev", "test"].map((k) => (s.splits[k] ?? 0).toLocaleString()).join(" / ")}
                  hint={s.splits.unassigned ? `train / dev / test · ${s.splits.unassigned.toLocaleString()} unassigned` : "train / dev / test"} />
                <Stat label="Input types" value={Object.keys(s.input_types).length || "—"}
                  hint={Object.entries(s.input_types).map(([k, n]) => `${k} ${n.toLocaleString()}`).join(" · ") || "no samples yet"} />
              </div>
              <MetadataChips summary={s} filters={filters} onPick={(k, v) => setFilters((f) => (f.metaKey === k && f.metaValue === v ? { ...f, metaKey: "", metaValue: "" } : { ...f, metaKey: k, metaValue: v }))} />
            </>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-80">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search id, input or expected output" className="pl-8" />
            </div>
            <Select value={filters.split} onChange={(v) => setFilters((f) => ({ ...f, split: v }))} placeholder="All splits" className="w-36"
              options={[{ value: "train", label: "train" }, { value: "dev", label: "dev" }, { value: "test", label: "test" }, { value: "unassigned", label: "unassigned" }]} />
            <Select value={filters.labelled} onChange={(v) => setFilters((f) => ({ ...f, labelled: v }))} placeholder="Labelled or not" className="w-44"
              options={[{ value: "true", label: "Has expected output" }, { value: "false", label: "No expected output" }]} />
            {filters.metaKey && <Badge tone="accent">{filters.metaKey} = {filters.metaValue}
              <button onClick={() => setFilters((f) => ({ ...f, metaKey: "", metaValue: "" }))} aria-label="Remove filter"><X className="h-3 w-3" /></button></Badge>}
            {filtersActive && <Button variant="ghost" size="sm" onClick={() => { setFilters(NO_FILTERS); setSearch(""); }}>Clear filters</Button>}
          </div>

          {browse.error ? <ErrorBox error={browse.error} /> : browse.isLoading ? <Spinner /> : total === 0 ? (
            filtersActive ? <Empty title="No samples match these filters" action={<Button variant="secondary" onClick={() => { setFilters(NO_FILTERS); setSearch(""); }}>Clear filters</Button>} /> : (
              <Empty title="No samples in this version yet" action={editable ? (
                <div className="flex gap-2"><Button onClick={() => setModal("import")}><Upload className="h-4 w-4" /> Import a file</Button>
                  <Button variant="secondary" onClick={() => setModal("add")}><Plus className="h-4 w-4" /> Add manually</Button></div>) : undefined}>
                {editable ? "Import CSV, XLSX, JSON/JSONL, a ZIP of documents or a single document, or type samples in by hand."
                  : draft ? "An engineer can import samples into this draft." : "This frozen version is empty."}
              </Empty>
            )
          ) : (
            <>
              <Table head={["Sample", "Input", "Expected output", "Metadata", "Split"]} className={cn(browse.isFetching && "opacity-70")}>
                {browse.data!.items.map((r) => (
                  <tr key={r.id} className="cursor-pointer hover:bg-panel-2" onClick={() => setSample(r.id)}>
                    <Td className="mono text-xs whitespace-nowrap">{r.external_id}</Td>
                    <Td className="min-w-64 max-w-xl">
                      <div className="flex items-start gap-1.5">
                        {r.file ? <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" /> : null}
                        <span className="line-clamp-2 break-words text-xs">{r.input_preview || <span className="text-muted">(empty)</span>}</span>
                      </div>
                      {r.input_type !== "text" && <div className="mt-1"><Badge>{r.input_type}{r.mime_type ? ` · ${r.mime_type}` : ""}</Badge></div>}
                    </Td>
                    <Td className="max-w-56 text-xs">{r.expected_preview ? <span className="line-clamp-2 break-words mono">{r.expected_preview}</span> : <span className="text-muted">—</span>}</Td>
                    <Td className="max-w-72">
                      <div className="flex flex-wrap gap-1">
                        {Object.entries(r.metadata).slice(0, 4).map(([k, v]) => <Badge key={k}>{k}: {shortValue(v, 24)}</Badge>)}
                        {Object.keys(r.metadata).length > 4 && <Badge>+{Object.keys(r.metadata).length - 4}</Badge>}
                      </div>
                    </Td>
                    <Td>{r.split ? <Badge tone="info">{r.split}</Badge> : <span className="text-xs text-muted">—</span>}</Td>
                  </tr>
                ))}
              </Table>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span>Showing {(offset + 1).toLocaleString()}–{Math.min(offset + PAGE, total).toLocaleString()} of {total.toLocaleString()}{filtersActive && " matching"} samples</span>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
                  <Button variant="secondary" size="sm" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      <SampleDrawer id={sample} canEdit={canEdit} onClose={() => setSample(null)} onChanged={refreshVersion} />
      {vid && editable && (
        <>
          <ImportWizard open={modal === "import"} versionId={vid} versionLabel={`${d.name} ${vLabel}`} onClose={() => setModal(null)} onImported={refreshVersion} />
          <AddSampleModal open={modal === "add"} versionId={vid} onClose={() => setModal(null)} onAdded={refreshVersion} />
          <SplitModal open={modal === "split"} versionId={vid} summary={s} onClose={() => setModal(null)} onDone={refreshVersion} />
          <FreezeModal open={modal === "freeze"} versionId={vid} versionLabel={vLabel} summary={s} onClose={() => setModal(null)} onFrozen={refreshVersion} />
        </>
      )}
      {canEdit && <EditDatasetModal open={modal === "edit"} dataset={d} onClose={() => setModal(null)} />}
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/datasets" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-text">
      <ArrowLeft className="h-3.5 w-3.5" /> Datasets
    </Link>
  );
}

function MetadataChips({ summary, filters, onPick }: { summary: VersionSummary; filters: Filters; onPick: (k: string, v: string) => void }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const fields = Object.entries(summary.metadata_summary);
  if (!fields.length) {
    return <p className="text-xs text-muted">No metadata yet. Metadata fields (category, complexity, channel…) enable segment analysis in experiment results.</p>;
  }
  return (
    <Card title="Metadata" subtitle="Values per field across this version. Click a value to filter the samples.">
      <div className="space-y-2.5">
        {fields.map(([field, values]) => {
          const entries = Object.entries(values);
          const shown = expanded[field] ? entries : entries.slice(0, CHIP_LIMIT);
          const covered = entries.reduce((a, [, n]) => a + n, 0);
          return (
            <div key={field} className="flex flex-col gap-1.5 sm:flex-row sm:items-start">
              <div className="w-40 shrink-0 pt-0.5 text-xs">
                <span className="font-medium">{field}</span>
                <span className="ml-1 text-muted">{entries.length} value{entries.length === 1 ? "" : "s"}{covered < summary.total ? ` · ${summary.total - covered} missing` : ""}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {shown.map(([v, n]) => {
                  const active = filters.metaKey === field && filters.metaValue === v;
                  return (
                    <button key={v} onClick={() => onPick(field, v)}
                      className={cn("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs transition",
                        active ? "border-accent bg-accent-soft text-accent" : "hover:bg-panel-2")}>
                      <span className="max-w-48 truncate">{v}</span><span className="text-muted">{n.toLocaleString()}</span>
                    </button>
                  );
                })}
                {entries.length > CHIP_LIMIT && (
                  <button className="px-1 text-xs text-accent hover:underline" onClick={() => setExpanded((e) => ({ ...e, [field]: !e[field] }))}>
                    {expanded[field] ? "Show fewer" : `+${entries.length - CHIP_LIMIT} more`}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function EditDatasetModal({ open, dataset, onClose }: { open: boolean; dataset: Dataset; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(dataset.name);
  const [description, setDescription] = useState(dataset.description);
  useEffect(() => { if (open) { setName(dataset.name); setDescription(dataset.description); } }, [open, dataset]);
  const save = useMutation({
    mutationFn: () => patch<Dataset>(`/datasets/${dataset.id}`, { name: name.trim(), description }),
    onSuccess: (d) => {
      qc.setQueryData(["dataset", dataset.id], d);
      qc.invalidateQueries({ queryKey: ["datasets"] });
      toast.success("Dataset updated");
      onClose();
    },
  });
  return (
    <Modal open={open} onClose={onClose} title="Edit dataset">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
        <Field label="Name"><Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-16 font-sans text-sm" /></Field>
        <ErrorBox error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!name.trim()} loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
