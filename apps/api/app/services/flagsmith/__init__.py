"""Flagsmith integration: Management API client, SDK flag resolution and event delivery.

Behaviour verified against self-hosted Flagsmith in Phase 0, see docs/flagsmith-notes.md.
All URLs and keys come from settings, so pointing ModelXpert at Flagsmith Cloud is a config change.
"""

from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import httpx

from app.config import get_settings

EXPOSURE_EVENT = "$flag_exposure"


class FlagsmithError(RuntimeError):
    def __init__(self, message: str, status: int | None = None, body: Any = None):
        super().__init__(message)
        self.status = status
        self.body = body


class ManagementClient:
    """Thin wrapper over the Flagsmith Management API (Organisation API key)."""

    def __init__(self):
        s = get_settings()
        self.env_key = s.flagsmith_environment_api_key
        self.project_id = s.flagsmith_project_id
        self.http = httpx.Client(
            base_url=s.flagsmith_api_url.rstrip("/"),
            headers={"Authorization": f"Api-Key {s.flagsmith_management_api_key}"},
            timeout=30,
        )

    def call(self, method: str, path: str, **kw) -> Any:
        r = self.http.request(method, path, **kw)
        if r.status_code >= 400:
            try:
                body = r.json()
            except Exception:
                body = r.text[:1000]
            raise FlagsmithError(f"Flagsmith {method} {path} failed: {r.status_code} {body}", r.status_code, body)
        return r.json() if r.content else None

    # features
    def find_feature(self, name: str) -> dict | None:
        data = self.call("GET", f"/projects/{self.project_id}/features/", params={"search": name, "page_size": 100})
        for f in data.get("results", data) if isinstance(data, dict) else data:
            if f["name"] == name:
                return f
        return None

    def create_feature(self, name: str, *, multivariate: bool, initial_value: str | None, description: str,
                       default_enabled: bool = True) -> dict:
        body: dict[str, Any] = {"name": name, "description": description, "default_enabled": default_enabled,
                                "type": "MULTIVARIATE" if multivariate else "STANDARD"}
        if initial_value is not None:
            body["initial_value"] = initial_value
        return self.call("POST", f"/projects/{self.project_id}/features/", json=body)

    def list_mv_options(self, feature_id: int) -> list[dict]:
        data = self.call("GET", f"/projects/{self.project_id}/features/{feature_id}/mv-options/")
        return data.get("results", data) if isinstance(data, dict) else data

    def create_mv_option(self, feature_id: int, key: str, value: str) -> dict:
        return self.call("POST", f"/projects/{self.project_id}/features/{feature_id}/mv-options/", json={
            "type": "unicode", "string_value": value, "key": key, "default_percentage_allocation": 0, "feature": feature_id,
        })

    # feature states (environment-level value / enabled / mv weights)
    def feature_state(self, feature_id: int) -> dict:
        data = self.call("GET", f"/environments/{self.env_key}/featurestates/", params={"feature": feature_id})
        rows = data.get("results", data) if isinstance(data, dict) else data
        rows = [r for r in rows if r.get("feature") == feature_id and not r.get("feature_segment") and not r.get("identity")]
        if not rows:
            raise FlagsmithError(f"no environment feature state for feature {feature_id}")
        return rows[0]

    def update_feature_state(self, feature_id: int, *, enabled: bool | None = None, value: str | None = None,
                             mv_weights: dict[int, float] | None = None) -> dict:
        """Update the environment feature state.

        enabled / value only: PATCH with just those fields. With mv_weights: PUT the full feature state
        (feature, environment, enabled, feature_state_value and every multivariate value), because a PATCH
        updates the value but silently ignores the weights (verified, see services/deployments). Options not
        named in mv_weights keep their current weight; fields not given keep their current value.
        """
        fs = self.feature_state(feature_id)
        path = f"/environments/{self.env_key}/featurestates/{fs['id']}/"
        if mv_weights is None:
            body: dict[str, Any] = {}
            if enabled is not None:
                body["enabled"] = enabled
            if value is not None:
                body["feature_state_value"] = value
            return self.call("PATCH", path, json=body)
        existing = {v["multivariate_feature_option"]: v for v in fs.get("multivariate_feature_state_values") or []}
        weights = {oid: float(v.get("percentage_allocation") or 0.0) for oid, v in existing.items()}
        weights.update({int(oid): float(pct) for oid, pct in mv_weights.items()})
        if any(p < 0 or p > 100 for p in weights.values()) or sum(weights.values()) > 100.0001:
            raise FlagsmithError(f"invalid multivariate weights for feature {feature_id}: {weights}")
        body = {
            "feature": fs.get("feature", feature_id),
            "environment": fs["environment"],
            "enabled": bool(fs.get("enabled")) if enabled is None else enabled,
            "feature_state_value": fs.get("feature_state_value") if value is None else value,
            "multivariate_feature_state_values": [
                {**({"id": existing[oid]["id"]} if oid in existing else {}), "multivariate_feature_option": oid,
                 "percentage_allocation": pct} for oid, pct in weights.items()
            ],
        }
        return self.call("PUT", path, json=body)

    # experiments
    def create_metric(self, name: str, event: str, aggregation: str, direction: str, description: str = "") -> dict:
        return self.call("POST", f"/environments/{self.env_key}/experiment-metrics/", json={
            "name": name, "description": description, "aggregation": aggregation, "direction": direction,
            "definition": {"version": 1, "event": event},
        })

    def list_metrics(self) -> list[dict]:
        data = self.call("GET", f"/environments/{self.env_key}/experiment-metrics/", params={"page_size": 500})
        return data.get("results", data) if isinstance(data, dict) else data

    def create_experiment(self, body: dict) -> dict:
        return self.call("POST", f"/environments/{self.env_key}/experiments/", json=body)

    def get_experiment(self, exp_id: int) -> dict:
        return self.call("GET", f"/environments/{self.env_key}/experiments/{exp_id}/")

    def list_experiments(self) -> list[dict]:
        data = self.call("GET", f"/environments/{self.env_key}/experiments/", params={"page_size": 500})
        return data.get("results", data) if isinstance(data, dict) else data

    def start_experiment(self, exp_id: int) -> dict:
        return self.call("POST", f"/environments/{self.env_key}/experiments/{exp_id}/start/")

    def pause_experiment(self, exp_id: int) -> dict:
        return self.call("POST", f"/environments/{self.env_key}/experiments/{exp_id}/pause/")

    def complete_experiment(self, exp_id: int) -> dict:
        return self.call("POST", f"/environments/{self.env_key}/experiments/{exp_id}/complete/")

    def refresh_results(self, exp_id: int) -> None:
        for kind in ("exposures", "results"):
            try:
                self.call("POST", f"/environments/{self.env_key}/experiments/{exp_id}/{kind}/refresh/")
            except FlagsmithError as e:
                if e.status != 429:  # refresh is rate limited; the cached result is still valid
                    raise

    def get_results(self, exp_id: int) -> dict:
        return {
            "results": self.call("GET", f"/environments/{self.env_key}/experiments/{exp_id}/results/").get("results"),
            "exposures": self.call("GET", f"/environments/{self.env_key}/experiments/{exp_id}/exposures/").get("exposures"),
        }

    def warehouse_status(self) -> list[dict]:
        data = self.call("GET", f"/environments/{self.env_key}/warehouse-connections/")
        return data.get("results", data) if isinstance(data, dict) else data


# ---------------------------------------------------------------- SDK (flag resolution)

_sdk_lock = threading.Lock()
_sdk = None


def sdk():
    """Server-side Flagsmith SDK client (remote evaluation). Events are delivered by our outbox, not the SDK."""
    global _sdk
    with _sdk_lock:
        if _sdk is None:
            from flagsmith import Flagsmith

            s = get_settings()
            _sdk = Flagsmith(environment_key=s.flagsmith_server_key, api_url=s.flagsmith_api_url, request_timeout_seconds=10)
        return _sdk


@dataclass
class Assignment:
    value: str | None  # the AI configuration id
    variant: str | None  # "control" or the variant key
    enabled: bool
    in_experiment: bool
    flagsmith_experiment_id: int | None
    reason: str | None


def resolve_flag(feature_name: str, identifier: str, traits: dict | None = None) -> Assignment:
    """Ask Flagsmith which variant this identity gets. Raises if Flagsmith is unreachable: never fabricated."""
    flags = sdk().get_identity_flags(identifier, traits=traits or {})
    flag = flags.get_flag(feature_name)
    exp = getattr(flag, "experiment", None)
    return Assignment(
        value=None if flag.value is None else str(flag.value),
        variant=getattr(flag, "variant", None),
        enabled=bool(flag.enabled),
        in_experiment=bool(exp and exp.in_experiment),
        flagsmith_experiment_id=getattr(exp, "id", None) if exp else None,
        reason=getattr(flag, "reason", None),
    )


def flag_enabled(feature_name: str, identifier: str | None = None) -> bool | None:
    try:
        if identifier:
            return bool(sdk().get_identity_flags(identifier).is_feature_enabled(feature_name))
        return bool(sdk().get_environment_flags().is_feature_enabled(feature_name))
    except Exception:
        return None


# ---------------------------------------------------------------- events API

def event_payload(event: str, identifier: str, value: Any = None, feature_name: str | None = None,
                  metadata: dict | None = None, timestamp: datetime | None = None) -> dict[str, Any]:
    ts = int((timestamp.timestamp() if timestamp else time.time()) * 1000)
    return {
        "event": event, "feature_name": feature_name, "identifier": identifier,
        "value": None if value is None else str(value), "traits": None,
        "metadata": {**(metadata or {}), "source": "modelxpert"}, "timestamp": ts,
    }


def post_events(events: list[dict[str, Any]]) -> tuple[int, dict | str]:
    """POST a batch to the Flagsmith events API. Returns (status, body)."""
    s = get_settings()
    url = s.flagsmith_events_api_url.rstrip("/") + "/v1/events"
    r = httpx.post(url, content=json.dumps({"events": events}), timeout=15, headers={
        "Content-Type": "application/json; charset=utf-8", "X-Environment-Key": s.flagsmith_server_key,
    })
    try:
        body = r.json()
    except Exception:
        body = r.text[:500]
    return r.status_code, body
