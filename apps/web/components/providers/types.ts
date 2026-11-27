export type CatalogEntry = { kind: string; label: string; needs_key: boolean; default_base_url?: string };

export type ModelRow = {
  id: string; workspace_id: string; provider_id: string; model_id: string; display_name: string;
  capabilities: string[]; context_window: number | null; input_cost_per_mtok: number | null;
  output_cost_per_mtok: number | null; enabled: boolean; created_at: string;
};

export type ProviderRow = {
  id: string; name: string; kind: string; base_url: string | null; timeout_s: number; max_retries: number;
  spend_limit_usd: number | null; enabled: boolean; last_test_status: string | null; last_test_message: string | null;
  last_test_at: string | null; created_at: string; has_key: boolean; models: ModelRow[];
  usage: { requests: number; cost_usd: number | null };
};

export type UsageStats = {
  requests: number; errors: number; error_rate: number | null; rate_limited: number; known_cost_usd: number | null;
  cost_known_requests: number; cost_unknown_requests: number; avg_latency_ms: number | null; p95_latency_ms: number | null;
  input_tokens: number | null; output_tokens: number | null; retries: number; last_request_at: string | null;
  last_error_at: string | null; sources: Record<string, number>;
};

export type Health = { status: "healthy" | "degraded" | "failing" | "idle" | "untested" | "disabled"; reason: string };

export type ProviderUsage = UsageStats & {
  provider_id: string; name: string; kind: string; enabled: boolean; spend_limit_usd: number | null;
  last_test_status: string | null; last_test_at: string | null; health: Health;
};

export type ModelUsage = UsageStats & {
  model_id: string; provider_id: string; provider_model_id: string; display_name: string; enabled: boolean;
  configurations: { active: number; archived: number };
};

export type UsageResponse = {
  window_hours: number | null; generated_at: string; providers: ProviderUsage[]; models: ModelUsage[]; notes: string[];
};

export type ProviderHealthResponse = {
  provider_id: string; window_hours: number | null; health: Health; stats: UsageStats; has_key: boolean;
  recent_errors: { trace_id: string; project_id: string; source: string; model_id: string; model: string; error: string; created_at: string }[];
  last_test: { status: string | null; message: string | null; at: string | null };
};

export const CAPABILITIES: { value: string; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "vision", label: "Vision" },
  { value: "pdf", label: "PDF" },
  { value: "audio", label: "Audio" },
  { value: "json_mode", label: "JSON mode" },
  { value: "tools", label: "Tools" },
  { value: "embeddings", label: "Embeddings" },
];

/** Per-kind connection guidance. Only describes what the connection form needs; no performance claims. */
export const KIND_HINTS: Record<string, { keyLabel?: string; baseUrl?: "required" | "optional"; baseUrlPlaceholder?: string; note?: string }> = {
  openai: { keyLabel: "OpenAI API key", baseUrl: "optional", baseUrlPlaceholder: "https://api.openai.com/v1" },
  gemini: { keyLabel: "Google AI Studio API key" },
  anthropic: { keyLabel: "Anthropic API key" },
  xai: { keyLabel: "xAI API key" },
  deepseek: { keyLabel: "DeepSeek API key" },
  groq: { keyLabel: "Groq API key" },
  mistral: { keyLabel: "Mistral API key" },
  openrouter: { keyLabel: "OpenRouter API key" },
  ollama: { baseUrl: "optional", baseUrlPlaceholder: "http://localhost:11434", note: "Runs on your own hardware, so per-token cost is recorded as $0." },
  bedrock: { keyLabel: "Bedrock API key", note: "Model ids use the Bedrock identifier, e.g. the full model or inference-profile id." },
  azure: { keyLabel: "Azure OpenAI key", baseUrl: "required", baseUrlPlaceholder: "https://<resource>.openai.azure.com", note: "Model ids are your Azure deployment names." },
  openai_compatible: {
    keyLabel: "API key", baseUrl: "required", baseUrlPlaceholder: "https://my-server.example.com/v1",
    note: "Requests are sent with an API key. If your server does not check keys, enter any placeholder value.",
  },
};

export const WINDOWS = [
  { value: "24", label: "Last 24 hours" },
  { value: "168", label: "Last 7 days" },
  { value: "720", label: "Last 30 days" },
  { value: "", label: "All time" },
];

/** Parses an optional non-negative number field. Blank means unknown (null). */
export function parseOptionalNumber(raw: string, opts: { integer?: boolean; min?: number; label: string }): { value: number | null; error?: string } {
  const t = raw.trim();
  if (!t) return { value: null };
  const n = Number(t);
  if (!Number.isFinite(n)) return { value: null, error: `${opts.label} must be a number.` };
  if (opts.integer && !Number.isInteger(n)) return { value: null, error: `${opts.label} must be a whole number.` };
  if (n < (opts.min ?? 0)) return { value: null, error: `${opts.label} must be at least ${opts.min ?? 0}.` };
  return { value: n };
}

export const pricePerM = (v: number | null | undefined) => (v === null || v === undefined ? "unknown" : `$${v.toLocaleString(undefined, { maximumFractionDigits: 4 })}`);

export const tokens = (v: number | null | undefined) => {
  if (v === null || v === undefined) return "—";
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v % 1_000_000 === 0 ? 0 : 1)}M`;
  if (v >= 1000) return `${Math.round(v / 1000)}k`;
  return String(v);
};
