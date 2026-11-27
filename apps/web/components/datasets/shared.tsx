"use client";

import { Plus, Trash2 } from "lucide-react";
import { Button, cn, Input, Textarea } from "@/components/ui";

// ---------------------------------------------------------------- types

export type DatasetVersion = {
  id: string; dataset_id: string; version: number; status: "draft" | "frozen"; sample_count: number; notes: string;
  created_at: string; frozen_at: string | null;
  experiments?: { id: string; name: string; status: string }[];
};

export type Dataset = {
  id: string; project_id: string; name: string; description: string; input_type: string; created_at: string;
  versions: DatasetVersion[];
};

export type FileMeta = { id: string; filename: string; mime_type: string; size: number; sha256: string; created_at: string | null };

export type SampleRow = {
  id: string; external_id: string; input_type: string; mime_type: string | null; input_preview: string;
  file: FileMeta | null; expected_output: unknown; expected_preview: string | null;
  metadata: Record<string, unknown>; split: string | null; created_at: string | null;
};

export type BrowseResult = { total: number; offset: number; limit: number; items: SampleRow[] };

export type VersionSummary = {
  version: DatasetVersion; dataset: { id: string; name: string };
  total: number; labelled: number; unlabelled: number;
  splits: Record<string, number>; input_types: Record<string, number>;
  metadata_summary: Record<string, Record<string, number>>;
};

export type SampleDetail = {
  id: string; dataset_version_id: string; external_id: string; input: Record<string, unknown>;
  expected_output: unknown; metadata: Record<string, unknown>; metadata_invalid?: boolean; split: string | null; content_hash: string | null;
  created_at: string;
  version: { id: string; version: number; status: string; editable: boolean };
  dataset: { id: string; name: string };
  file: FileMeta | null;
  preview: {
    text: string | null; truncated: boolean; length: number; modality: string;
    meta: Record<string, unknown>; error: string | null; inline_url: string | null;
  };
};

export type ImportResult = { added: number; duplicates_skipped: number; sample_count: number };

export const INPUT_TYPES = [
  { value: "text", label: "Text" },
  { value: "document", label: "Documents (PDF, DOCX, TXT…)" },
  { value: "image", label: "Images" },
  { value: "structured", label: "Structured (JSON / tables)" },
  { value: "audio", label: "Audio" },
  { value: "mixed", label: "Mixed" },
];

export const SPLIT_OPTIONS = [
  { value: "train", label: "train" },
  { value: "dev", label: "dev" },
  { value: "test", label: "test" },
];

// ---------------------------------------------------------------- formatting

export const bytes = (n: number | null | undefined) => {
  if (n === null || n === undefined) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
};

/** Human text for any JSON value (strings shown as-is). */
export const valueText = (v: unknown): string =>
  v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v, null, 2);

/** Short one-line text for chips and table cells. */
export const shortValue = (v: unknown, max = 40): string => {
  const s = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

// ---------------------------------------------------------------- value editing

export type ValueMode = "text" | "json";

export const modeFor = (v: unknown): ValueMode => (v === null || v === undefined || typeof v === "string" ? "text" : "json");

/** Parse an editor value. Empty -> null. Returns an error message instead of throwing. */
export function parseValue(text: string, mode: ValueMode): { value: unknown; error: string | null } {
  if (!text.trim()) return { value: null, error: null };
  if (mode === "text") return { value: text, error: null };
  try {
    return { value: JSON.parse(text), error: null };
  } catch (e) {
    return { value: null, error: `Not valid JSON: ${(e as Error).message}` };
  }
}

/** Metadata values: numbers, true/false and JSON objects/arrays are stored typed; anything else is text. */
export function parseMetaValue(raw: string): unknown {
  const t = raw.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t !== "" && /^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
    try { return JSON.parse(t); } catch { /* keep as text */ }
  }
  return raw;
}

export const metaText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

export type KV = { key: string; value: string };

export const toKV = (m: Record<string, unknown> | null | undefined): KV[] =>
  Object.entries(m ?? {}).map(([key, value]) => ({ key, value: metaText(value) }));

/**
 * Build metadata from editor rows. Values the user did not change keep their original type, so a text
 * value such as "00123" is never silently turned into the number 123 when another field is edited.
 */
export function fromKV(rows: KV[], original?: Record<string, unknown> | null): { value: Record<string, unknown>; error: string | null } {
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    const k = r.key.trim();
    if (!k && !r.value.trim()) continue;
    if (!k) return { value: out, error: "Every metadata value needs a field name." };
    if (k in out) return { value: out, error: `Metadata field "${k}" appears twice.` };
    const unchanged = !!original && Object.prototype.hasOwnProperty.call(original, k) && metaText(original[k]) === r.value;
    out[k] = unchanged ? original![k] : parseMetaValue(r.value);
  }
  return { value: out, error: null };
}

export function KeyValueEditor({ rows, onChange, disabled }: { rows: KV[]; onChange: (r: KV[]) => void; disabled?: boolean }) {
  const set = (i: number, patch: Partial<KV>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {rows.length === 0 && <p className="text-xs text-muted">No metadata fields.</p>}
      {rows.map((r, i) => (
        <div key={i} className="flex gap-2">
          <Input disabled={disabled} value={r.key} placeholder="field (e.g. category)" className="w-2/5"
            onChange={(e) => set(i, { key: e.target.value })} />
          <Input disabled={disabled} value={r.value} placeholder="value" className="flex-1"
            onChange={(e) => set(i, { value: e.target.value })} />
          {!disabled && (
            <Button variant="ghost" size="sm" className="h-9" title="Remove field" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      ))}
      {!disabled && (
        <Button variant="secondary" size="sm" onClick={() => onChange([...rows, { key: "", value: "" }])}>
          <Plus className="h-3.5 w-3.5" /> Add field
        </Button>
      )}
    </div>
  );
}

export function ValueEditor({ text, mode, onText, onMode, disabled, placeholder, error }: {
  text: string; mode: ValueMode; onText: (t: string) => void; onMode: (m: ValueMode) => void;
  disabled?: boolean; placeholder?: string; error?: string | null;
}) {
  return (
    <div>
      <div className="mb-1 flex gap-1">
        {(["text", "json"] as const).map((m) => (
          <button key={m} type="button" disabled={disabled} onClick={() => onMode(m)}
            className={cn("rounded-md px-2 py-0.5 text-xs", mode === m ? "bg-accent-soft text-accent" : "text-muted hover:bg-panel-2")}>
            {m === "text" ? "Text" : "JSON"}
          </button>
        ))}
      </div>
      <Textarea disabled={disabled} value={text} placeholder={placeholder} onChange={(e) => onText(e.target.value)}
        className={cn("min-h-20", error && "border-bad")} />
      {error && <p className="mt-1 text-xs text-bad">{error}</p>}
    </div>
  );
}
