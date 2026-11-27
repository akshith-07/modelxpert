export type ConfigSummary = {
  id: string; name: string; archived?: boolean;
  model?: { id: string; display_name: string; model_id: string; provider: string };
  prompt?: { template_name: string; version: number; status: string };
};

export type Effective = {
  mode: "not_deployed" | "disabled" | "kill_switch" | "rollout" | "segment" | "stable";
  stable_pct: number | null; candidate_pct: number | null; summary: string;
  segment?: SegmentRule; live_experiment_id?: string; identity_overrides?: number;
};

export type SegmentCondition = { property: string; operator: string; value: string | null };
export type SegmentRule = { conditions: SegmentCondition[] };

export type Override = {
  identity: string; config_id: string; config_name: string | null; by: string; by_name: string | null; at: string; note: string;
};

export type DeploymentView = {
  exists: boolean;
  project: { id: string; name: string; slug: string };
  flag_names: { route: string; force_stable: string; enabled: string };
  flagsmith_dashboard_url: string;
  effective: Effective;
  pending_releases: number;
  deployment: null | {
    id: string; stable_config_id: string | null; candidate_config_id: string | null; candidate_pct: number;
    strategy: string; kill_switch: boolean; enabled: boolean; live_experiment_id: string | null; status: string;
    updated_at: string; created_at: string;
  };
  stable: ConfigSummary | null;
  candidate: ConfigSummary | null;
  rollout: { strategy?: string; stages?: number[]; stage_index?: number; next_stage?: number | null; segment?: SegmentRule };
  overrides: Override[];
  live_experiment: null | { id: string; name: string; status: string; mode: string; flag_name: string };
  provisioned: boolean;
  last_sync: null | { at: string; ok: boolean; error: string | null };
  stable_history: { config_id: string; name: string | null }[];
};

export type Verify = {
  provisioned: boolean; in_sync: boolean; differences: string[]; checked_at?: string;
  flagsmith?: { route_enabled: boolean; stable_value: string; candidate_value: string; candidate_pct: number; kill_switch: boolean; enabled: boolean };
};

export type Inference = { lift?: number; ci_low?: number; ci_high?: number; chance_to_win?: number } | null;

export type VariantMetrics = {
  n?: number; passed?: number; failed?: number; errors?: number; unknown?: number; success_rate?: number | null;
  error_rate?: number | null; quality_mean?: number | null; latency_mean_ms?: number | null; latency_p95_ms?: number | null;
  cost_mean_usd?: number | null; cost_unknown_count?: number;
} | null;

export type Evidence = {
  captured_at: string;
  experiment: null | { id: string; name: string; slug: string; status: string; type: string; mode: string; hypothesis: string; min_effect: number | null };
  variant?: { key: string; name: string; is_control: boolean };
  control?: { key: string; config_id: string } | null;
  decision: null | { recommendation: string; label: string; reasons: string[]; integrity_issues: string[]; best_variant: string | null; best_chance_to_win?: number | null };
  integrity_issues: string[];
  guardrails?: Record<string, number>;
  guardrail_violations?: string[];
  sample_size?: { traces: number; assigned: number; per_variant: Record<string, number | null>; exposed_identities: Record<string, number> };
  metrics?: { candidate: VariantMetrics; control: VariantMetrics };
  flagsmith?: { as_of: string | null; srm_p_value: number | null; primary_inference: Inference };
  results_at?: string | null;
  warnings: string[];
  plan?: Plan;
  request_note?: string;
  approval?: { by: string; at: string; integrity_issues_at_approval: string[]; override: boolean; override_note: string | null; self_approved: boolean };
};

export type Plan = { strategy: string; target_pct?: number | null; stages?: number[]; segment?: SegmentRule };

export type Release = {
  id: string; project_id: string; experiment_id: string | null; config_id: string; strategy: string; target_pct: number;
  evidence: Evidence; status: "pending" | "approved" | "rejected"; requested_by: string | null; requested_by_name: string | null;
  decided_by: string | null; decided_by_name: string | null; decision_note: string; created_at: string; decided_at: string | null;
  config: ConfigSummary | null; plan: Plan;
};

export type DeploymentEvent = {
  id: string; deployment_id: string; action: string; actor_id: string | null; actor_name: string | null;
  details: Record<string, any>; created_at: string;
};

export type ApiKeyRow = {
  id: string; project_id: string; name: string; prefix: string; revoked: boolean; created_at: string | null;
  last_used_at: string | null; requests: number; created_by: string | null; revoked_by: string | null; revoked_at: string | null;
  key?: string; warning?: string;
};

export type GatewayCallRow = {
  request_id: string; created_at: string | null; status: string; identity: string | null; routing: string | null;
  variant: string | null; experiment_id: string | null; configuration_id: string | null; configuration_name: string | null;
  model: string | null; latency_ms: number | null; cost_usd: number | null; input_tokens: number | null;
  output_tokens: number | null; error: string | null; events_status: string; idempotency_key: string | null;
  api_key: { id: string; name: string; prefix: string } | null; routing_details: Record<string, any> | null;
};

export type GatewayEventRow = {
  id: string; trace_id: string; identity: string; event: string; flagsmith_event: string; value: number | null;
  experiment_id: string | null; forwarded: boolean; note: string | null; created_at: string;
};

export const STRATEGY_LABEL: Record<string, string> = {
  full: "Full release", canary: "Canary", gradual: "Gradual", segment: "Segment",
};

export const ROUTING_TONE: Record<string, "good" | "warn" | "bad" | "info" | "accent" | "neutral"> = {
  deployment: "good", experiment: "accent", override: "info", segment: "info", kill_switch: "bad", last_known_good: "warn",
};

export const GATEWAY_KEY_STORAGE = (projectId: string) => `mx.gateway.key.${projectId}`;

export function readSession(key: string): string {
  try { return sessionStorage.getItem(key) ?? ""; } catch { return ""; }
}

export function writeSession(key: string, value: string) {
  try {
    if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key);
  } catch { /* storage unavailable */ }
}
