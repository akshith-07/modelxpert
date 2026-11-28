"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { FileArchive, FileJson, FileSpreadsheet, FileText, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Badge, Button, Callout, Code, cn, ErrorBox, Field, KpiCard, Modal, Select, SectionLabel, Spinner } from "@/components/ui";
import { upload } from "@/lib/api";
import { bytes, DROP_STRIPES, dropZoneCls, ImportResult, shortValue } from "./shared";

type Format = "csv" | "xlsx" | "json" | "jsonl" | "zip" | "document";

type DupEstimate = { new: number; duplicates: number; invalid: number };

type Inspection = {
  filename: string; size: number; format: Format; version_status: string; importable: boolean; blockers: string[];
  row_count: number;
  // csv / xlsx
  columns?: string[]; column_stats?: { name: string; non_empty: number; distinct: number; examples: unknown[] }[];
  rows?: Record<string, unknown>[];
  suggested_mapping?: { input_column: string | null; expected_column: string | null; id_column: string | null; metadata_columns: string[] };
  mapping_errors?: string[]; warnings?: string[];
  duplicates_estimate?: DupEstimate | null;
  // json / jsonl
  keys?: Record<string, number>; metadata_keys?: Record<string, number>; labelled?: number; errors?: string[];
  // zip / document
  documents?: { name: string; size: number; mime_type: string }[]; mime_types?: Record<string, number>;
  labels?: { present: boolean; count: number; errors: string[] }; skipped?: number; mime_type?: string;
};

type Mapping = { input: string; expected: string; id: string; meta: string[] };

const FORMAT_INFO: Record<Format, { label: string; icon: typeof FileText; hint: string }> = {
  csv: { label: "CSV table", icon: FileSpreadsheet, hint: "Map columns to input, expected output, id and metadata." },
  xlsx: { label: "Excel workbook", icon: FileSpreadsheet, hint: "The first sheet is imported. Map its columns below." },
  json: { label: "JSON (universal format)", icon: FileJson, hint: "An array of samples, or {\"samples\": [...]}." },
  jsonl: { label: "JSONL (universal format)", icon: FileJson, hint: "One sample per line." },
  zip: { label: "ZIP of documents", icon: FileArchive, hint: "Each file becomes one sample. Optional labels.jsonl adds expected outputs and metadata." },
  document: { label: "Single document", icon: FileText, hint: "The file becomes one sample." },
};

export function detectFormat(name: string): Format {
  const n = name.toLowerCase();
  if (n.endsWith(".jsonl")) return "jsonl";
  if (n.endsWith(".json")) return "json";
  if (n.endsWith(".csv")) return "csv";
  if (n.endsWith(".xlsx") || n.endsWith(".xls")) return "xlsx";
  if (n.endsWith(".zip")) return "zip";
  return "document";
}

const MAX_BYTES = 50 * 1024 * 1024;

export function ImportWizard({ open, versionId, versionLabel, onClose, onImported }: {
  open: boolean; versionId: string; versionLabel: string; onClose: () => void; onImported: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [map, setMap] = useState<Mapping>({ input: "", expected: "", id: "", meta: [] });
  const [result, setResult] = useState<ImportResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = () => { setFile(null); setResult(null); setMap({ input: "", expected: "", id: "", meta: [] }); inspect.reset(); doImport.reset(); };
  const close = () => { reset(); onClose(); };

  const inspect = useMutation({
    mutationFn: (f: File) => { const fd = new FormData(); fd.append("file", f); return upload<Inspection>(`/dataset-versions/${versionId}/inspect`, fd); },
    onSuccess: (d) => {
      const s = d.suggested_mapping;
      if (s) setMap({ input: s.input_column ?? "", expected: s.expected_column ?? "", id: s.id_column ?? "", meta: s.metadata_columns ?? [] });
    },
  });
  const info = inspect.data;
  const tabular = info?.format === "csv" || info?.format === "xlsx";

  // Re-inspect with the chosen mapping so the duplicate estimate and the blockers match what the importer will do.
  const dupes = useQuery({
    queryKey: ["ds-inspect-dupes", versionId, file?.name, file?.size, file?.lastModified, map.input, map.id, map.expected, map.meta.join(",")],
    enabled: !!file && tabular && !!map.input && !result,
    queryFn: () => {
      const fd = new FormData();
      fd.append("file", file!);
      fd.append("input_column", map.input);
      if (map.id) fd.append("id_column", map.id);
      if (map.expected) fd.append("expected_column", map.expected);
      if (map.meta.length) fd.append("metadata_columns", map.meta.join(","));
      return upload<Inspection>(`/dataset-versions/${versionId}/inspect`, fd);
    },
    staleTime: 60_000,
  });

  const doImport = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      fd.append("file", file!);
      if (tabular) {
        fd.append("input_column", map.input);
        if (map.expected) fd.append("expected_column", map.expected);
        if (map.id) fd.append("id_column", map.id);
        if (map.meta.length) fd.append("metadata_columns", map.meta.join(","));
      }
      return upload<ImportResult>(`/dataset-versions/${versionId}/import`, fd);
    },
    onSuccess: (r) => { setResult(r); onImported(); },
  });

  const pick = (f: File | undefined | null) => {
    if (!f) return;
    reset();
    setFile(f);
    if (f.size > MAX_BYTES) return;
    inspect.mutate(f);
  };

  const fmt = file ? detectFormat(file.name) : null;
  const FmtIcon = fmt ? FORMAT_INFO[fmt].icon : Upload;
  // For tables, the re-inspection with the current mapping is authoritative once it has loaded.
  const checked = tabular && map.input ? dupes.data : undefined;
  const mappingErrors = checked?.mapping_errors ?? [];
  const blockers = (checked?.blockers ?? info?.blockers ?? []).filter((b) => !mappingErrors.includes(b));
  const warnings = checked?.warnings ?? [];
  const estimate = tabular ? checked?.duplicates_estimate : info?.duplicates_estimate;
  const mappingPending = tabular && !!map.input && (!dupes.data || dupes.isFetching);
  const canImport = !!info && !result && blockers.length === 0 && mappingErrors.length === 0 && !dupes.error &&
    (!tabular || (!!map.input && !mappingPending));

  return (
    <Modal open={open} onClose={close} title={`Import samples into ${versionLabel}`} wide>
      {result ? (
        <div className="space-y-4">
          <Callout tone="good" title="Import finished" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <KpiCard label="Samples added" value={result.added.toLocaleString()} tone="good" />
            <KpiCard label="Duplicates skipped" value={result.duplicates_skipped.toLocaleString()} tone={result.duplicates_skipped ? "warn" : undefined}
              foot="Same sample id or identical input already in this version" />
            <KpiCard label="Samples in version" value={result.sample_count.toLocaleString()} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={reset}>Import another file</Button>
            <Button onClick={close}>Done</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div role="button" tabIndex={0} aria-label="Choose a file to import"
            onDragEnter={(e) => { e.preventDefault(); setDragging(true); }}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files?.[0]); }}
            onClick={() => inputRef.current?.click()}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inputRef.current?.click(); } }}
            style={DROP_STRIPES}
            className={cn("flex cursor-pointer flex-col items-center justify-center gap-2", dropZoneCls(dragging))}>
            <FmtIcon className="h-7 w-7 text-accent" />
            {file ? (
              <div className="text-sm">
                <b className="block text-[14px] font-semibold">{file.name}</b> <span className="text-muted">{bytes(file.size)}</span>
                {fmt && <div className="mt-2"><Badge tone="accent">{FORMAT_INFO[fmt].label}</Badge></div>}
              </div>
            ) : (
              <div className="text-sm">
                <b className="block text-[14px] font-semibold">Drop a file or click to choose</b>
                <div className="mt-1 text-xs text-muted">CSV, XLSX, JSON, JSONL, a ZIP of documents, or a single document (PDF, DOCX, TXT, image). 50 MB max.</div>
                <div className="mt-3.5 flex flex-wrap justify-center gap-1.5"><Badge>Duplicates skipped</Badge><Badge>Column mapping for tables</Badge></div>
              </div>
            )}
            <input ref={inputRef} type="file" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          </div>

          {file && file.size > MAX_BYTES && <ErrorBox error={new Error("This file is larger than 50 MB. Split it into smaller files.")} />}
          {fmt && <p className="text-xs text-muted">{FORMAT_INFO[fmt].hint}</p>}
          {inspect.isPending && <Spinner label="Inspecting file…" />}
          <ErrorBox error={inspect.error} />

          {info && (
            <>
              {blockers.length > 0 && (
                <Callout tone="bad" title={blockers.length === 1 ? blockers[0] : "This file can't be imported yet"}>
                  {blockers.length > 1 && <ul className="list-disc space-y-0.5 pl-4">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
                </Callout>
              )}
              {tabular && <TableMapping info={info} map={map} setMap={setMap} />}
              {(info.format === "json" || info.format === "jsonl") && <RecordsPreview info={info} />}
              {(info.format === "zip" || info.format === "document") && <DocumentsPreview info={info} />}

              <div className="flex flex-wrap items-center gap-2 rounded-[12px] border bg-panel-2 px-3.5 py-2.5 text-xs">
                <span className="text-muted">Found {info.row_count.toLocaleString()} {info.row_count === 1 ? "item" : "items"}.</span>
                {tabular && !map.input ? <span className="text-warn">Choose the input column to estimate duplicates.</span> :
                  tabular && dupes.isFetching ? <span className="text-muted">Checking duplicates…</span> :
                  estimate ? (
                    <>
                      <Badge tone="good">{estimate.new.toLocaleString()} new</Badge>
                      <Badge tone={estimate.duplicates ? "warn" : "neutral"}>{estimate.duplicates.toLocaleString()} duplicates (will be skipped)</Badge>
                      {estimate.invalid > 0 && <Badge tone="bad">{estimate.invalid.toLocaleString()} invalid (will be skipped)</Badge>}
                    </>
                  ) : info.format === "zip" || info.format === "document" ?
                    <span className="text-muted">Identical files already in this version are skipped as duplicates.</span> : null}
              </div>
              {mappingErrors.map((e) => <ErrorBox key={e} error={new Error(e)} />)}
              {warnings.length > 0 && (
                <Callout tone="warn">
                  {warnings.length === 1 ? warnings[0] : <ul className="list-disc space-y-0.5 pl-4">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
                </Callout>
              )}
              {tabular && <ErrorBox error={dupes.error} />}
            </>
          )}
          <ErrorBox error={doImport.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button disabled={!canImport} loading={doImport.isPending} onClick={() => doImport.mutate()}>
              <Upload className="h-4 w-4" /> Import
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function TableMapping({ info, map, setMap }: { info: Inspection; map: Mapping; setMap: (m: Mapping) => void }) {
  const cols = info.columns ?? [];
  const opts = cols.map((c) => ({ value: c, label: c }));
  const used = new Set([map.input, map.expected, map.id].filter(Boolean));
  const role = (c: string) => (c === map.input ? "input" : c === map.expected ? "expected" : c === map.id ? "id" : map.meta.includes(c) ? "metadata" : null);
  const toggleMeta = (c: string) => setMap({ ...map, meta: map.meta.includes(c) ? map.meta.filter((x) => x !== c) : [...map.meta, c] });
  const setRole = (k: "input" | "expected" | "id", v: string) => setMap({ ...map, [k]: v, meta: map.meta.filter((x) => x !== v) });
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Input column (required)"><Select value={map.input} onChange={(v) => setRole("input", v)} options={opts} placeholder="Choose…" /></Field>
        <Field label="Expected output column"><Select value={map.expected} onChange={(v) => setRole("expected", v)} options={opts} placeholder="None (unlabelled)" /></Field>
        <Field label="Sample id column"><Select value={map.id} onChange={(v) => setRole("id", v)} options={opts} placeholder="Generate ids" /></Field>
      </div>
      <Field label="Metadata columns" hint="Metadata powers segment analysis in experiment results (e.g. category, complexity, channel).">
        <div className="flex flex-wrap gap-1.5">
          {cols.filter((c) => !used.has(c)).map((c) => (
            <button key={c} type="button" aria-pressed={map.meta.includes(c)} onClick={() => toggleMeta(c)}
              className={cn("inline-flex h-[30px] items-center rounded-full border px-3 font-mono text-[12px] transition",
                map.meta.includes(c) ? "border-transparent bg-accent-soft font-medium text-accent" : "bg-panel text-text-2 hover:border-border-strong hover:text-text")}>
              {c}
            </button>
          ))}
          {cols.filter((c) => !used.has(c)).length === 0 && <span className="text-xs text-muted">No remaining columns.</span>}
        </div>
      </Field>
      <div className="overflow-x-auto rounded-[12px] border">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b bg-panel-2 text-left">
              {cols.map((c) => {
                const r = role(c);
                const st = info.column_stats?.find((x) => x.name === c);
                return (
                  <th key={c} className="px-2 py-1.5 align-top font-medium whitespace-nowrap">
                    <div>{c}</div>
                    <div className="mt-0.5 flex items-center gap-1 font-normal text-muted">
                      {r && <Badge tone={r === "input" ? "accent" : r === "expected" ? "good" : r === "id" ? "info" : "neutral"}>{r}</Badge>}
                      {st && <span>{st.distinct} distinct</span>}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y">
            {(info.rows ?? []).map((row, i) => (
              <tr key={i}>
                {cols.map((c) => (
                  <td key={c} className={cn("max-w-64 px-2 py-1.5 align-top", !role(c) && "text-muted")}>
                    <span className="line-clamp-2 break-words">{shortValue(row[c], 120) || <span className="text-muted">—</span>}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted">Showing the first {(info.rows ?? []).length} of {info.row_count.toLocaleString()} rows.</p>
    </div>
  );
}

function RecordsPreview({ info }: { info: Inspection }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <KpiCard label="Records" value={info.row_count.toLocaleString()} />
        <KpiCard label="With expected output" value={(info.labelled ?? 0).toLocaleString()} />
        <KpiCard label="Metadata fields" value={Object.keys(info.metadata_keys ?? {}).length} />
      </div>
      {Object.keys(info.keys ?? {}).length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">Fields:</span>
          {Object.entries(info.keys ?? {}).map(([k, n]) => <Badge key={k} tone={k === "input" ? "accent" : "neutral"}>{k} · {n}</Badge>)}
          {Object.entries(info.metadata_keys ?? {}).map(([k, n]) => <Badge key={`m-${k}`} tone="info">metadata.{k} · {n}</Badge>)}
        </div>
      )}
      {(info.errors?.length ?? 0) > 0 && (
        <Callout tone="warn" title="Problems found">
          <ul className="list-disc space-y-0.5 pl-4">{info.errors!.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </Callout>
      )}
      {(info.rows?.length ?? 0) > 0 && (
        <div>
          <SectionLabel>First {info.rows!.length} records</SectionLabel>
          <Code className="max-h-64 overflow-auto whitespace-pre break-normal">
            {info.rows!.map((r) => JSON.stringify(r)).join("\n")}
          </Code>
        </div>
      )}
    </div>
  );
}

function DocumentsPreview({ info }: { info: Inspection }) {
  return (
    <div className="space-y-3">
      {info.mime_types && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">File types:</span>
          {Object.entries(info.mime_types).map(([m, n]) => <Badge key={m}>{m} · {n}</Badge>)}
        </div>
      )}
      {info.labels && (
        <p className="text-xs">
          {info.labels.present
            ? <span>labels.jsonl found with <b>{info.labels.count}</b> label{info.labels.count === 1 ? "" : "s"}. Unlabelled files are imported without an expected output.</span>
            : <span className="text-muted">No labels.jsonl: documents are imported without expected outputs. Add one line per file such as {"{\"file\": \"a.pdf\", \"expected_output\": …, \"metadata\": {…}}"}.</span>}
        </p>
      )}
      {(info.labels?.errors.length ?? 0) > 0 && (
        <Callout tone="warn" title="labels.jsonl problems">
          <ul className="list-disc space-y-0.5 pl-4">{info.labels!.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </Callout>
      )}
      {!!info.skipped && <p className="text-xs text-muted">{info.skipped} system or unsafe entries will be ignored.</p>}
      <div className="max-h-56 overflow-y-auto rounded-[12px] border">
        <table className="w-full text-xs">
          <tbody className="divide-y">
            {(info.documents ?? []).map((d) => (
              <tr key={d.name}><td className="mono px-2 py-1.5 break-all">{d.name}</td><td className="px-2 py-1.5 text-muted">{d.mime_type}</td>
                <td className="px-2 py-1.5 text-right text-muted whitespace-nowrap">{bytes(d.size)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {(info.documents?.length ?? 0) < info.row_count && <p className="text-xs text-muted">Showing {info.documents?.length} of {info.row_count} documents.</p>}
    </div>
  );
}
