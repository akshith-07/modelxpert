"""Phase 0 spike: prove Flagsmith Experimentation works end to end on the local instance.

1. Create a multivariate flag with keyed variants (via the Management API).
2. Create an occurrence metric and an experiment, then start it.
3. Use the Python SDK with events enabled: get_experiment_flag for N identities,
   track a success event for some of them.
4. Refresh and print exposures and results.

Run from apps/api:  uv run python ../../scripts/phase0_spike.py [--identities 300]
"""

from __future__ import annotations

import argparse
import json
import random
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]


def env() -> dict[str, str]:
    out = {}
    for line in (ROOT / ".env").read_text().splitlines():
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            out[k] = v
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--identities", type=int, default=300)
    ap.add_argument("--name", default=f"mx_spike_{int(time.time())}")
    args = ap.parse_args()

    e = env()
    base = e["FLAGSMITH_API_URL"].rstrip("/")
    env_key = e["FLAGSMITH_ENVIRONMENT_API_KEY"]
    project = e["FLAGSMITH_PROJECT_ID"]
    http = httpx.Client(base_url=base, headers={"Authorization": f"Api-Key {e['FLAGSMITH_MANAGEMENT_API_KEY']}"}, timeout=30)

    def call(method, path, **kw):
        r = http.request(method, path, **kw)
        if r.status_code >= 400:
            print(f"!! {method} {path} -> {r.status_code}: {r.text[:800]}")
            r.raise_for_status()
        return r.json() if r.content else None

    flag = args.name
    feature = call("POST", f"/projects/{project}/features/", json={
        "name": flag, "type": "MULTIVARIATE", "initial_value": "cfg_control", "default_enabled": True,
        "description": "Phase 0 spike",
    })
    fid = feature["id"]
    print("feature", fid, feature.get("type"))
    opts = []
    for key, val in [("variant_b", "cfg_b"), ("variant_c", "cfg_c")]:
        o = call("POST", f"/projects/{project}/features/{fid}/mv-options/", json={
            "type": "unicode", "string_value": val, "key": key, "default_percentage_allocation": 0, "feature": fid,
        })
        print("mv option", o["id"], o.get("key"), o.get("string_value"))
        opts.append(o)

    metric = call("POST", f"/environments/{env_key}/experiment-metrics/", json={
        "name": f"{flag}_success", "aggregation": "occurrence", "direction": "up",
        "definition": {"version": 1, "event": f"{flag}_success"},
    })
    print("metric", json.dumps(metric)[:300])

    exp = call("POST", f"/environments/{env_key}/experiments/", json={
        "feature": fid, "name": f"{flag} experiment", "hypothesis": "Spike: variant c converts more.",
        "metrics": [{"metric": str(metric["id"]), "expected_direction": "increase"}],
        "experiment_rollout": {
            "enabled": True, "rollout_percentage": 100,
            "feature_state_value": {"type": "string", "value": "cfg_control"},
            "multivariate_feature_state_values": [
                {"multivariate_feature_option": opts[0]["id"], "percentage_allocation": 33.33},
                {"multivariate_feature_option": opts[1]["id"], "percentage_allocation": 33.33},
            ],
        },
    })
    eid = exp["id"]
    print("experiment", eid, exp.get("status"))
    started = call("POST", f"/environments/{env_key}/experiments/{eid}/start/")
    print("started", started.get("status"))

    # SDK side
    from flagsmith import Flagsmith
    from flagsmith.analytics import EventProcessorConfig
    fs = Flagsmith(environment_key=e["FLAGSMITH_SERVER_KEY"], api_url=e["FLAGSMITH_API_URL"], enable_events=True,
                   event_processor_config=EventProcessorConfig(events_api_url=e["FLAGSMITH_EVENTS_API_URL"], flush_interval_seconds=2))
    rates = {"cfg_control": 0.30, "cfg_b": 0.35, "cfg_c": 0.45}
    counts: dict[str, int] = {}
    conv: dict[str, int] = {}
    for i in range(args.identities):
        ident = f"spike-{flag}-{i}"
        f = fs.get_experiment_flag(flag, identifier=ident)
        val = getattr(f, "value", None)
        counts[val] = counts.get(val, 0) + 1
        if random.random() < rates.get(val, 0.3):
            fs.track_event(f"{flag}_success", identifier=ident)
            conv[val] = conv.get(val, 0) + 1
        if i == 0:
            print("flag object attrs:", {k: getattr(f, k) for k in dir(f) if not k.startswith("_") and not callable(getattr(f, k))})
    fs.flush_events()
    print("assigned", counts, "conversions", conv)

    time.sleep(5)
    for path in (f"/environments/{env_key}/experiments/{eid}/exposures/refresh/", f"/environments/{env_key}/experiments/{eid}/results/refresh/"):
        try:
            print("refresh", path.rsplit("/", 3)[-3], call("POST", path))
        except Exception as ex:
            print("refresh failed", ex)
    time.sleep(3)
    print("EXPOSURES", json.dumps(call("GET", f"/environments/{env_key}/experiments/{eid}/exposures/"))[:1500])
    print("RESULTS", json.dumps(call("GET", f"/environments/{env_key}/experiments/{eid}/results/"))[:3000])
    print(f"experiment_id={eid} feature_id={fid}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
