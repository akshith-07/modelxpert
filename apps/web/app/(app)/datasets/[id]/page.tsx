"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, FileText, GitBranch, Lock, Pencil, Plus, Search, Shuffle, Upload, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ImportWizard } from "@/components/datasets/import-wizard";
import { SampleDrawer } from "@/components/datasets/sample-drawer";
import { BrowseResult, Dataset, DatasetVersion, DistBar, shortValue, VersionStatus, VersionSummary } from "@/components/datasets/shared";
import { AddSampleModal, FreezeModal, SplitModal } from "@/components/datasets/version-modals";
import { can, useProject } from "@/components/project-context";
import {
  Badge, Button, Callout, Card, Chips, cn, Empty, ErrorBox, Field, Input, KpiCard, Modal, SectionLabel, Segmented, Select, Spinner, StatusBadge, Table, Td, Textarea,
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

  const splitCount = (k: string) => s?.splits[k] ?? undefined;

  return (
    <div>
      <BackLink />
      <section className="relative overflow-hidden rounded-[20px] border p-6 shadow-card"
        style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--accent) 10%, var(--panel)), var(--panel) 55%)" }}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">{d.input_type}</Badge>
          {version && <><span className="mono text-xs text-muted">{vLabel}</span><VersionStatus status={version.status} /></>}
          {version && (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <a href={`/api/dataset-versions/${vid}/export`} download
                className="inline-flex h-[30px] items-center gap-1.5 rounded-[9px] border bg-panel px-2.5 text-[12.5px] font-medium transition hover:border-border-strong hover:bg-panel-2">
                <Download className="h-4 w-4" /> Export JSONL
              </a>
              {canEdit && <Button size="sm" variant="secondary" loading={newVersion.isPending} onClick={() => newVersion.mutate()}
                title={`Copy every sample of ${vLabel} into a new draft version`}><GitBranch className="h-4 w-4" /> New version</Button>}
              {editable && <Button size="sm" variant="secondary" onClick={() => setModal("freeze")}><Lock className="h-4 w-4" /> Freeze</Button>}
            </div>
          )}
        </div>
        <h1 className="mt-3 flex flex-wrap items-center gap-2 text-[24px] font-semibold leading-tight tracking-[-0.03em]">
          {d.name}
          {canEdit && <button onClick={() => setModal("edit")} className="grid h-7 w-7 place-items-center rounded-[8px] text-muted transition hover:bg-panel-2 hover:text-text" title="Edit name and description"><Pencil className="h-3.5 w-3.5" /></button>}
        </h1>
        {d.description && <p className="mt-1.5 max-w-3xl text-sm text-text-2">{d.description}</p>}
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-muted">
          <span><b className="font-medium text-text-2">{versions.length}</b> version{versions.length === 1 ? "" : "s"}</span>
          {version && <span><b className="font-medium text-text-2">{version.sample_count.toLocaleString()}</b> samples in {vLabel}</span>}
          {version && <span>created <b className="font-medium text-text-2">{ago(version.created_at)}</b></span>}
          {version?.frozen_at && <span>frozen <b className="font-medium text-text-2">{ago(version.frozen_at)}</b></span>}
          <span>dataset created <b className="font-medium text-text-2">{ago(d.created_at)}</b></span>
        </div>
      </section>

      {!version ? <div className="mt-4"><Empty title="This dataset has no versions" /></div> : (
        <div className="mt-4 space-y-4">
          <Callout tone={draft ? "warn" : "info"} icon={Lock} title={draft ? "Draft version: samples can still change" : "Frozen version: immutable"}>
            {draft
              ? <>Frozen versions are immutable and required for experiments, so freeze {vLabel} before running one on it.</>
              : <>Ready for experiments. Create a new version to add or edit samples.</>}
          </Callout>

          <Card title="Version" subtitle={version.notes || undefined}
            actions={editable && (
              <>
                <Button size="sm" variant="secondary" onClick={() => setModal("add")}><Plus className="h-4 w-4" /> Add sample</Button>
                <Button size="sm" variant="secondary" onClick={() => setModal("split")}><Shuffle className="h-4 w-4" /> Splits</Button>
                <Button size="sm" onClick={() => setModal("import")}><Upload className="h-4 w-4" /> Import</Button>
              </>
            )}>
            <div className="flex flex-wrap items-end gap-4">
              <Field label="Version" className="w-full sm:w-72">
                <Select value={vid} onChange={setVersionId}
                  options={[...versions].reverse().map((v) => ({ value: v.id, label: `v${v.version} · ${v.status} · ${v.sample_count.toLocaleString()} samples` }))} />
              </Field>
              <div className="flex flex-wrap items-center gap-2 pb-1.5 text-xs text-muted">
                <StatusBadge status={version.status} />
                <span>created {ago(version.created_at)}</span>
                {version.frozen_at && <span>· frozen {ago(version.frozen_at)}</span>}
              </div>
            </div>
            {!canEdit && <p className="mt-3 text-xs text-muted">You have read-only access. Engineers and above can import, edit and freeze.</p>}
            {(version.experiments?.length ?? 0) > 0 && (
              <div className="mt-3">
                <SectionLabel>Used by</SectionLabel>
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {version.experiments!.map((e) => (
                    <Link key={e.id} href={`/experiments/${e.id}`} className="inline-flex h-[30px] items-center gap-1.5 rounded-full border bg-panel px-3 transition hover:border-border-strong hover:text-accent">
                      {e.name} <StatusBadge status={e.status} />
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </Card>

          {summary.error ? <ErrorBox error={summary.error} /> : !s ? <Spinner /> : (
            <>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <KpiCard label="Samples" value={s.total.toLocaleString()} />
                <KpiCard label="With expected output" value={s.labelled.toLocaleString()}
                  delta={s.unlabelled ? `${s.unlabelled.toLocaleString()} unlabelled` : undefined} deltaTone="warn" />
                <KpiCard label="Splits" value={["train", "dev", "test"].map((k) => (s.splits[k] ?? 0).toLocaleString()).join(" / ")}
                  foot={s.splits.unassigned ? `train / dev / test · ${s.splits.unassigned.toLocaleString()} unassigned` : "train / dev / test"} />
                <KpiCard label="Input types" value={Object.keys(s.input_types).length || "—"}
                  foot={Object.entries(s.input_types).map(([k, n]) => `${k} ${n.toLocaleString()}`).join(" · ") || "no samples yet"} />
              </div>
              <MetadataChips summary={s} filters={filters} onPick={(k, v) => setFilters((f) => (f.metaKey === k && f.metaValue === v ? { ...f, metaKey: "", metaValue: "" } : { ...f, metaKey: k, metaValue: v }))} />
            </>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Chips label="Split" value={filters.split as string} onChange={(v) => setFilters((f) => ({ ...f, split: v }))}
              options={[
                { value: "", label: "All splits", count: s?.total },
                { value: "train", label: "train", count: splitCount("train") },
                { value: "dev", label: "dev", count: splitCount("dev") },
                { value: "test", label: "test", count: splitCount("test") },
                { value: "unassigned", label: "unassigned", count: splitCount("unassigned") },
              ]} />
            <Segmented label="Expected output" size="sm" value={filters.labelled} onChange={(v) => setFilters((f) => ({ ...f, labelled: v }))}
              options={[
                { value: "", label: "All" },
                { value: "true", label: <>Has expected output{s && <span className="mono text-[11px] opacity-80">{s.labelled.toLocaleString()}</span>}</> },
                { value: "false", label: <>No expected output{s && <span className="mono text-[11px] opacity-80">{s.unlabelled.toLocaleString()}</span>}</> },
              ]} />
            {filters.metaKey && <Badge tone="accent"><span className="mono">{filters.metaKey}</span> = {filters.metaValue}
              <button onClick={() => setFilters((f) => ({ ...f, metaKey: "", metaValue: "" }))} aria-label="Remove filter"><X className="h-3 w-3" /></button></Badge>}
            {filtersActive && <Button variant="ghost" size="sm" onClick={() => { setFilters(NO_FILTERS); setSearch(""); }}>Clear filters</Button>}
            <div className="relative w-full sm:ml-auto sm:w-80">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search id, input or expected output" className="pl-8" />
            </div>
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
                  <tr key={r.id} className="cursor-pointer" onClick={() => setSample(r.id)}>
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
                <span className="tabular">Showing {(offset + 1).toLocaleString()}–{Math.min(offset + PAGE, total).toLocaleString()} of {total.toLocaleString()}{filtersActive && " matching"} samples</span>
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
    return <Callout tone="info">No metadata yet. Metadata fields (category, complexity, channel…) enable segment analysis in experiment results.</Callout>;
  }
  return (
    <Card title="Metadata" subtitle="Values per field across this version. Click a value to filter the samples.">
      <div className="space-y-4">
        {fields.map(([field, values]) => {
          const entries = Object.entries(values);
          const shown = expanded[field] ? entries : entries.slice(0, CHIP_LIMIT);
          const covered = entries.reduce((a, [, n]) => a + n, 0);
          return (
            <div key={field} className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-4">
              <div className="w-full shrink-0 sm:w-44">
                <div className="text-xs">
                  <span className="mono font-medium">{field}</span>
                  <span className="ml-1 text-muted">{entries.length} value{entries.length === 1 ? "" : "s"}{covered < summary.total ? ` · ${summary.total - covered} missing` : ""}</span>
                </div>
                <DistBar values={values} total={summary.total} className="mt-2" />
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Chips label={`Filter by ${field}`} value={filters.metaKey === field ? filters.metaValue : ""} onChange={(v) => onPick(field, v)}
                  options={shown.map(([v, n]) => ({ value: v, label: <span className="max-w-48 truncate">{v}</span>, count: n }))} />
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
