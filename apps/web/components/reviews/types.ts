export type EvalResult = { evaluator_id: string; type: string; status: string; score: number | null; details: unknown };

export type ReviewTrace = {
  id: string; experiment_id: string | null; source: string; status: string; sample_id: string | null;
  input_payload: Record<string, unknown> | null; raw_output: string | null; parsed_output: unknown; expected_output: unknown;
  eval_results: EvalResult[] | null; success: boolean | null; quality_score: number | null; error: string | null;
  sample_meta: Record<string, unknown> | null; created_at: string;
  // Present only when an admin reveals identities
  variant_key?: string | null; latency_ms?: number | null; cost_usd?: number | null; input_tokens?: number | null;
  output_tokens?: number | null; experiment_name?: string | null;
  config?: { id: string; name: string; model: string; provider: string; prompt_name: string; prompt_version: number } | null;
};

export type HistoryEntry = {
  action: string; at: string; by?: string; by_name?: string | null; decision?: string; previous_status?: string;
  score?: number | null; failure_reason?: string | null; corrected?: boolean; note?: string; reason?: string;
  dataset?: string; sample_id?: string | null; expected_origin?: string;
};

export type Review = {
  id: string; project_id: string; trace_id: string; reason: string; status: "pending" | "approved" | "rejected";
  corrected_output: unknown; score: number | null; failure_reason: string | null; reviewer_id: string | null;
  reviewer_name: string | null; history: HistoryEntry[]; created_at: string; reviewed_at: string | null;
  trace: ReviewTrace | null; blind: boolean;
};

export type ReviewList = { total: number; counts: Record<string, number>; blind: boolean; can_reveal: boolean; items: Review[] };

export type Taxonomy = { failure_reasons: { key: string; label: string; description: string }[]; statuses: string[]; can_reveal: boolean };

export const show = (v: unknown): string =>
  v === null || v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v, null, 2);

/** Structural equality for JSON values (object key order does not matter). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "string" && typeof b === "string") return a.trim().toLowerCase() === b.trim().toLowerCase();
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  const ka = Object.keys(a as object), kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export function inputText(p: Record<string, unknown> | null | undefined): string {
  if (!p) return "Input not stored (payload storage may be disabled for this project).";
  if (typeof p.text === "string" && p.text) return p.text;
  if (p.structured_data !== undefined) return JSON.stringify(p.structured_data, null, 2);
  return JSON.stringify(p, null, 2);
}
