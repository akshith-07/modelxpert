export type FewShot = { input?: unknown; output?: unknown };

export type PromptStatus = "draft" | "published" | "archived";

export type PromptVersion = {
  id: string;
  template_id: string;
  version: number;
  system_prompt: string;
  user_template: string;
  few_shot: FewShot[];
  status: PromptStatus;
  notes: string;
  tags: string[];
  created_at: string;
  published_at: string | null;
  variables: string[];
};

export type PromptTemplate = {
  id: string;
  project_id: string;
  name: string;
  description: string;
  created_at: string;
  versions: PromptVersion[];
};

export type VersionCounts = { configurations: number; experiments: number; active_experiments: number; deployments: number };

export type UsageConfig = {
  id: string; name: string; archived: boolean; model: string; provider: string; created_at: string;
  traces: { total: number; by_source: Record<string, number> };
};
export type UsageExperiment = {
  id: string; name: string; status: string; type: string; variant_key: string; is_control: boolean; allocation: number;
  config_id: string; active: boolean; created_at: string;
};
export type UsageDeployment = {
  id: string; status: string; strategy: string; kill_switch: boolean; candidate_pct: number; roles: string[]; config_ids: string[];
};
export type UsageRelease = {
  id: string; status: string; strategy: string; target_pct: number; config_id: string; experiment_id: string | null; created_at: string;
};
export type VersionUsage = {
  version: { id: string; version: number; status: string; template_id: string; template_name: string };
  configurations: UsageConfig[]; experiments: UsageExperiment[]; deployments: UsageDeployment[]; release_requests: UsageRelease[];
};
export type ConfigUsage = {
  config: { id: string; name: string; archived: boolean; prompt: { id: string; template_id: string; template_name: string; version: number; status: string } };
  traces: { total: number; by_source: Record<string, number> };
  experiments: UsageExperiment[]; deployments: UsageDeployment[]; release_requests: UsageRelease[];
};

export type RenderVariable = { name: string; resolved: boolean; source: string | null; preview: string | null };
export type RenderMessage = { role: string; content: string | { type: string; text?: string; image_url?: { url: string } }[] };
export type RenderResult = {
  version_id: string; version: number; unsaved_changes: boolean; strategy: string; messages: RenderMessage[];
  variables: RenderVariable[]; context_keys: string[]; input_modality: string; image_count: number; character_count: number;
  few_shot_count: number; sample: { id: string; external_id: string; dataset: string; dataset_version: number } | null;
  expected_output: unknown; warnings: string[]; model_called: false; sent_to_flagsmith: false;
};

export type DiffRow = { kind: "same" | "changed" | "added" | "removed"; left: { n: number; text: string } | null; right: { n: number; text: string } | null };
export type DiffField = { rows: DiffRow[]; stats: { added: number; removed: number; changed: number }; identical: boolean };
export type DiffResult = {
  a: { id: string; template_name: string; version: number; status: string; notes: string; tags: string[] };
  b: { id: string; template_name: string; version: number; status: string; notes: string; tags: string[] };
  fields: { system_prompt: DiffField; user_template: DiffField; few_shot: DiffField };
  variables: { added: string[]; removed: string[]; unchanged: string[] };
  tags: { added: string[]; removed: string[] };
  identical: boolean;
};

export type AIModel = {
  id: string; provider_id: string; model_id: string; display_name: string; capabilities: string[]; context_window: number | null;
  input_cost_per_mtok: number | null; output_cost_per_mtok: number | null; enabled: boolean; provider_name: string; provider_kind: string;
};

export type AIConfig = {
  id: string; project_id: string; name: string; model_id: string; prompt_version_id: string;
  params: Record<string, unknown>; response_format: "text" | "json"; output_schema: Record<string, unknown> | null;
  processor: { strategy?: string; version?: number } & Record<string, unknown>; archived: boolean; created_at: string;
  model: { id: string; display_name: string; model_id: string; provider: string; provider_kind: string; capabilities: string[] };
  prompt: { id: string; template_id: string; template_name: string; version: number; status: string };
};

export type ConfigCheck = { ok: boolean; errors: string[]; warnings: string[]; duplicate_of: { id: string; name: string } | null };

const VAR_RE = /{{\s*([a-zA-Z0-9_.]+)\s*}}/g;

/** Same rule as the API: {{name}} or {{dotted.path}}, in order of first appearance. */
export function detectVariables(...templates: string[]): string[] {
  const out: string[] = [];
  for (const t of templates) {
    for (const m of (t ?? "").matchAll(VAR_RE)) if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export const BUILTIN_VARIABLES: { name: string; help: string }[] = [
  { name: "input", help: "The processed sample content (text, extracted document text or structured data as JSON)." },
  { name: "input_data", help: "Alias of input." },
  { name: "metadata.<key>", help: "A field from the sample metadata, e.g. metadata.channel." },
  { name: "output_schema", help: "The configuration's output JSON schema, pretty-printed (empty when none)." },
  { name: "<field>", help: "Top-level keys of structured inputs are available directly." },
];

export const asText = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v, null, 2));

export const versionLabel = (templateName: string, v: { version: number; status: string }) =>
  `${templateName} v${v.version}${v.status !== "published" ? ` (${v.status})` : ""}`;

export const priceLabel = (m: { input_cost_per_mtok: number | null; output_cost_per_mtok: number | null }) =>
  m.input_cost_per_mtok === null || m.output_cost_per_mtok === null || m.input_cost_per_mtok === undefined || m.output_cost_per_mtok === undefined
    ? "price unknown"
    : `$${m.input_cost_per_mtok} in · $${m.output_cost_per_mtok} out per 1M tokens`;
