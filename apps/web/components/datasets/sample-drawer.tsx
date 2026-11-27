"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, ExternalLink, FileText, Lock, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Code, ErrorBox, Select, Spinner, StatusBadge } from "@/components/ui";
import { api, del, patch } from "@/lib/api";
import { ago } from "@/lib/format";
import {
  bytes, fromKV, KeyValueEditor, KV, modeFor, parseValue, SampleDetail, SPLIT_OPTIONS, toKV, ValueEditor, ValueMode, valueText,
} from "./shared";

export function SampleDrawer({ id, canEdit, onClose, onChanged }: {
  id: string | null; canEdit: boolean; onClose: () => void; onChanged: () => void;
}) {
  const q = useQuery({ queryKey: ["ds-sample", id], queryFn: () => api<SampleDetail>(`/samples/${id}`), enabled: !!id });
  const [expected, setExpected] = useState("");
  const [mode, setMode] = useState<ValueMode>("text");
  const [meta, setMeta] = useState<KV[]>([]);
  const [split, setSplit] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const s = q.data;

  useEffect(() => {
    if (!s) return;
    setExpected(valueText(s.expected_output));
    setMode(modeFor(s.expected_output));
    setMeta(toKV(s.metadata));
    setSplit(s.split ?? "");
    setConfirmDelete(false);
  }, [s]);

  useEffect(() => {
    if (!id) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [id, onClose]);

  const parsedExpected = parseValue(expected, mode);
  const parsedMeta = fromKV(meta, s?.metadata);
  const editable = canEdit && !!s?.version.editable;
  const dirty = !!s && (
    JSON.stringify(parsedExpected.value ?? null) !== JSON.stringify(s.expected_output ?? null) ||
    JSON.stringify(parsedMeta.value) !== JSON.stringify(s.metadata ?? {}) ||
    (split || null) !== (s.split ?? null)
  );

  const save = useMutation({
    mutationFn: () => patch(`/samples/${id}`, { expected_output: parsedExpected.value, metadata: parsedMeta.value, split: split || null }),
    onSuccess: () => { toast.success("Sample saved"); q.refetch(); onChanged(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => del(`/samples/${id}`),
    onSuccess: () => { toast.success("Sample deleted"); onChanged(); onClose(); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!id) return null;
  const fileUrl = `/api/samples/${id}/file`;
  const isImage = !!s?.file?.mime_type.startsWith("image/");

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <div className="flex h-full w-full max-w-2xl flex-col border-l bg-panel shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b px-5 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="mono truncate text-sm">{s?.external_id ?? id}</span>
            {s && <StatusBadge status={s.version.status} />}
            {s?.split && <Badge tone="info">{s.split}</Badge>}
          </div>
          <button onClick={onClose} className="rounded p-1 hover:bg-panel-2" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {q.isLoading ? <Spinner /> : q.error ? <div className="p-5"><ErrorBox error={q.error} /></div> : s && (
            <div className="space-y-5 p-5 text-sm">
              {!s.version.editable && (
                <div className="flex items-start gap-2 rounded-lg border bg-info-soft px-3 py-2 text-xs text-info">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  This sample belongs to frozen version v{s.version.version}. Frozen versions are immutable; create a new version to edit it.
                </div>
              )}
              {s.version.editable && !canEdit && (
                <p className="rounded-lg bg-panel-2 px-3 py-2 text-xs text-muted">You need the engineer role or higher to edit samples.</p>
              )}

              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                <Info k="Input type" v={s.input.type ? String(s.input.type) : "text"} />
                <Info k="Processed as" v={s.preview.modality} />
                <Info k="Added" v={ago(s.created_at)} />
                {Object.entries(s.preview.meta).map(([k, v]) => <Info key={k} k={k} v={Array.isArray(v) ? v.join(" × ") : String(v)} />)}
                {s.content_hash && <Info k="Content hash" v={s.content_hash.slice(0, 16)} mono />}
              </div>

              {s.file && (
                <Section title="File">
                  <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
                    <FileText className="h-5 w-5 text-muted" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{s.file.filename}</div>
                      <div className="text-xs text-muted">{s.file.mime_type} · {bytes(s.file.size)} · sha256 {s.file.sha256.slice(0, 12)}…</div>
                    </div>
                    {s.preview.inline_url && !isImage && (
                      <a href={fileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                        <ExternalLink className="h-3.5 w-3.5" /> Open
                      </a>
                    )}
                    <a href={`${fileUrl}?download=true`} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                      <Download className="h-3.5 w-3.5" /> Download
                    </a>
                  </div>
                  {isImage && s.preview.inline_url && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={fileUrl} alt={s.file.filename} className="mt-2 max-h-80 rounded-lg border object-contain" />
                  )}
                </Section>
              )}

              <Section title={s.file ? "Extracted text" : "Input"}>
                {s.preview.error ? <ErrorBox error={new Error(s.preview.error)} /> :
                  s.preview.text ? (
                    <>
                      <Code className="max-h-96 overflow-y-auto">{s.preview.text}</Code>
                      {s.preview.truncated && (
                        <p className="mt-1 text-xs text-muted">Showing the first {s.preview.text.length.toLocaleString()} of {s.preview.length.toLocaleString()} characters.</p>
                      )}
                    </>
                  ) : <p className="text-xs text-muted">{isImage ? "Image input: no text to extract." : "No text content."}</p>}
              </Section>

              <Section title="Expected output">
                {editable ? (
                  <ValueEditor text={expected} mode={mode} onText={setExpected} onMode={setMode} error={parsedExpected.error}
                    placeholder="Leave empty for unlabelled samples" />
                ) : <Code>{s.expected_output === null || s.expected_output === undefined ? "— (unlabelled)" : valueText(s.expected_output)}</Code>}
              </Section>

              <Section title="Metadata">
                {s.metadata_invalid && (
                  <p className="mb-2 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">
                    The stored metadata for this sample is not a set of field/value pairs, so it is shown as empty.
                    {editable ? " Saving replaces it with the fields below." : ""}
                  </p>
                )}
                <KeyValueEditor rows={meta} onChange={setMeta} disabled={!editable} />
                {parsedMeta.error && <p className="mt-1 text-xs text-bad">{parsedMeta.error}</p>}
                {editable && <p className="mt-1 text-xs text-muted">Numbers, true/false and JSON objects are stored typed; everything else as text.</p>}
              </Section>

              <Section title="Split">
                <Select disabled={!editable} value={split} onChange={setSplit} options={SPLIT_OPTIONS} placeholder="Unassigned" className="max-w-48" />
              </Section>
            </div>
          )}
        </div>

        {s && editable && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3">
            {confirmDelete ? (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-bad">Delete this sample from the draft?</span>
                <Button size="sm" variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </div>
            ) : (
              <Button size="sm" variant="ghost" className="text-bad" onClick={() => setConfirmDelete(true)}>
                <Trash2 className="h-3.5 w-3.5" /> Delete sample
              </Button>
            )}
            <Button disabled={!dirty || !!parsedExpected.error || !!parsedMeta.error} loading={save.isPending} onClick={() => save.mutate()}>
              Save changes
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function Info({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return <div><div className="text-muted">{k}</div><div className={mono ? "mono break-all" : "break-words"}>{v}</div></div>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{title}</div>{children}</div>;
}
