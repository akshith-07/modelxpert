# Flagsmith behaviour, verified on self-hosted Flagsmith (Phase 0, 27 Nov 2026)

These notes come from running `scripts/phase0_spike.py` against the local instance and reading the server's API schema (`/api/v1/swagger.json`).

## Experimentation warehouse (self-hosted)
- To store events in Flagsmith's own Postgres, the environment needs a warehouse connection with
  `{"warehouse_type": "postgres", "config": {"source": "flagsmith_database"}}`.
  Its status is `connected` straight away.
- A connection of type `flagsmith` is the managed ClickHouse used by Flagsmith Cloud. When self-hosted, it makes the events endpoint answer
  `404 This environment does not store events in Flagsmith.`
- `scripts/flagsmith_bootstrap.py` sets this up.

## Events API
- Endpoint: `POST {FLAGSMITH_EVENTS_API_URL}v1/events`, so self-hosted it's `http://localhost:8810/api/v1/events`.
  - Header `X-Environment-Key: <server or client env key>`.
  - Body: `{"events": [{event, feature_name, identifier, value, traits, metadata, timestamp(ms)}]}`.
  - Response: `202 {"accepted": n, "rejected": [...]}`.
- Exposure events are named `$flag_exposure`:
  - `feature_name` = the flag
  - `value` = the variant key
  - `metadata.experiment_id` = the Flagsmith experiment ID
- The Python SDK (6.7.0) defaults `events_api_url` to Flagsmith Cloud. Self-hosted needs
  `EventProcessorConfig(events_api_url=...)`.
- The SDK drops a batch it can't send and doesn't report per-event status. ModelXpert therefore writes every event to its own outbox and posts the same payload itself, with retries and a delivery status for each event.

## Assignment
- `get_identity_flags(identifier).get_flag(name)` returns:
  - `value`: the control value or the variant's value, i.e. the AI setup ID
  - `variant`: `"control"` or the variant key
  - `experiment`: `ExperimentMetadata(id, name, in_experiment)`
- Assignment is fixed by the identity.

## Management API (Organisation API key, `Authorization: Api-Key <key>`)
- Flag: `POST /projects/{id}/features/` with `type: MULTIVARIATE` and `initial_value` = the control value.
- Variant: `POST /projects/{id}/features/{fid}/mv-options/` with `{type: "unicode", string_value, key, default_percentage_allocation: 0}`.
- Metric: `POST /environments/{env}/experiment-metrics/` with `{name, aggregation: occurrence|count|sum|mean, direction: up|down|informational, definition: {version: 1, event}}`.
- Experiment: `POST /environments/{env}/experiments/` with `{feature, name, hypothesis, metrics: [{metric, expected_direction: increase|decrease|not_increase|not_decrease}], experiment_rollout: {enabled, rollout_percentage, feature_state_value, multivariate_feature_state_values: [{multivariate_feature_option, percentage_allocation}]}}`.
- Lifecycle: `start/`, `pause/`, `complete/`, `PATCH rollout/`.
- Results:
  1. `POST results/refresh/` and `exposures/refresh/`, then `GET results/` and `exposures/`.
  2. The payload has, per metric:
     - `variants{n, sum, sum_squares}`
     - `inference{variant: {lift, ci_low, ci_high, chance_to_win}}`
     - `conversions_timeseries`
  3. It also has `srm_p_value` and `exposures_timeseries`.
- Locally, results were ready within a few seconds of the events.

## Performance gotcha: run ANALYZE on Flagsmith's database (found 27 Nov)
- **Symptom:** after a few hundred identities, every SDK identity request timed out after 10 s and Flagsmith's Postgres sat above 1,000% CPU.
- **Cause:** the environment-by-API-key lookup is a UNION with seven LEFT JOINs to integration tables. Postgres had no table statistics for those tables (they're tiny and never auto-analyzed), so it estimated about 2.5 trillion rows and picked a sort-based plan. Timed-out requests kept running on the server and piled up.
- **Fix:** run `docker exec mx_flagsmith_postgres psql -U postgres -d flagsmith -c "ANALYZE;"` and terminate the stuck backends. The query then takes about 66 ms, and identity resolution about 0.1 s. `scripts/flagsmith_bootstrap.py` now runs ANALYZE automatically.
