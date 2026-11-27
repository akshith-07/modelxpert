export type FlagsmithStatus = {
  api_url: string; events_api_url: string; dashboard_url: string; project_id: number | null;
  environment_key?: string; self_hosted: boolean; management_key_configured: boolean; server_key_configured: boolean;
  connected: boolean; error?: string; experiments?: number;
  warehouse?: {
    id: number; name: string; warehouse_type: string; status: string; config: Record<string, unknown> | null;
    total_events_received: number | null; last_event_received_at: string | null;
  }[];
};

export type IntegrationSummary = {
  outbox: {
    pending: number; delivered: number; failed: number; total: number; last_delivered_at: string | null;
    oldest_pending_at: string | null; last_error: string | null; last_error_at: string | null;
  };
  flags: {
    kind: "experiment" | "deployment"; id: string; name: string; status: string; project_id: string; project_name: string | null;
    feature_name: string; flagsmith_experiment_id: number | null; metrics: number;
  }[];
  providers: {
    total: number; enabled: number; with_key: number; models: number; models_enabled: number;
    last_test: Record<string, number>; kinds: string[];
  };
  flagsmith: {
    version: string | null; experimentation_enabled: boolean | null; project_name: string | null;
    environment_name: string | null; feature_count: number | null; errors: string[];
  };
};
