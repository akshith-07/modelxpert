export const pct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || Number.isNaN(v) ? "—" : `${(v * 100).toFixed(digits)}%`;

export const signedPct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined ? "—" : `${v >= 0 ? "+" : ""}${(v * 100).toFixed(digits)}%`;

export const ms = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`;

export const usd = (v: number | null | undefined, digits = 4) =>
  v === null || v === undefined ? "unknown" : `$${v < 0.01 && v > 0 ? v.toFixed(Math.max(digits, 5)) : v.toFixed(digits)}`;

export const num = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString());

export const ago = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return `${Math.max(1, Math.round(s))}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
};

export const typeLabel: Record<string, string> = {
  prompt_vs_prompt: "Prompt vs Prompt",
  model_vs_model: "Model vs Model",
  combination: "Model + Prompt",
};
