"""Hardening tests for shared services: prompt rendering, file tenancy, keyless providers, Flagsmith weights,
blind traces. No network and no model calls; the one database test creates and deletes its own rows."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.services import execution as execution_mod
from app.services.prompts import build_messages


# ---------------------------------------------------------------- prompts.build_messages

def test_few_shot_non_strings_are_json_not_repr():
    few = [
        {"input": {"text": "Café invoice", "lines": [1, 2]}, "output": {"total": 12.5, "ok": True, "note": None}},
        {"input": ["a", "ü"], "output": 42},
        {"input": "plain", "output": "plain out"},
    ]
    msgs = build_messages("", "{{input}}", few, {"input": "q"})
    contents = [m["content"] for m in msgs]
    assert contents[0] == '{"text": "Café invoice", "lines": [1, 2]}'  # ensure_ascii=False keeps the accent
    assert contents[1] == '{"total": 12.5, "ok": true, "note": null}'  # JSON literals, not True/None
    assert json.loads(contents[2]) == ["a", "ü"] and "\\u" not in contents[2]
    assert contents[3] == "42"
    assert contents[4:6] == ["plain", "plain out"]
    assert msgs[-1] == {"role": "user", "content": "q"}
    assert [m["role"] for m in msgs] == ["user", "assistant", "user", "assistant", "user", "assistant", "user"]


# ---------------------------------------------------------------- processors: workspace tenancy

def _db_or_skip():
    from sqlalchemy import text

    from app.db import SessionLocal

    db = SessionLocal()
    try:
        db.execute(text("select 1"))
    except Exception:
        db.close()
        pytest.skip("database not reachable")
    return db


def test_process_input_refuses_file_from_other_workspace():
    from app.models import FileObject, Workspace
    from app.services.processors import process_input

    db = _db_or_skip()
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "note.txt"
        p.write_text("hello tenant")
        ws = Workspace(name="tmp-hardening-test")
        db.add(ws)
        db.flush()
        f = FileObject(workspace_id=ws.id, filename="note.txt", mime_type="text/plain", size=12, sha256="0" * 64, path=str(p))
        db.add(f)
        db.commit()
        try:
            sample = {"type": "document", "file_id": f.id}
            with pytest.raises(ValueError, match="not found in this workspace"):
                process_input(db, sample, workspace_id="ws_someone_else")
            assert process_input(db, sample, workspace_id=ws.id).text == "hello tenant"
            assert process_input(db, sample).text == "hello tenant"  # legacy callers without a workspace still work
            with pytest.raises(ValueError):
                process_input(db, {"file_id": "fil_does_not_exist"}, workspace_id=ws.id)
        finally:
            db.delete(f)
            db.delete(ws)
            db.commit()
            db.close()


def test_execute_passes_the_configuration_workspace(monkeypatch):
    seen = {}

    def fake_process_input(db, sample_input, strategy="auto", workspace_id=None):
        seen["workspace_id"] = workspace_id
        raise ValueError("stop here")

    monkeypatch.setattr(execution_mod, "process_input", fake_process_input)
    project = SimpleNamespace(workspace_id="ws_owner")
    db = SimpleNamespace(get=lambda model, pk: project if pk == "prj_1" else None)
    config = SimpleNamespace(id="cfg_1", project_id="prj_1", model=SimpleNamespace(capabilities=["text"]),
                             prompt_version=None, processor={"strategy": "auto"})
    ex = execution_mod.execute(db, config, {"file_id": "fil_x"}, None, None, None)
    assert seen["workspace_id"] == "ws_owner"
    assert not ex.ok and ex.error_type == "InputProcessingError"


# ---------------------------------------------------------------- llm: keyless providers

def _capture_completion(monkeypatch):
    from app.services.providers import llm

    captured = {}

    def fake_completion(**kwargs):
        captured.update(kwargs)
        msg = SimpleNamespace(content="OK")
        return SimpleNamespace(choices=[SimpleNamespace(message=msg)],
                               usage=SimpleNamespace(prompt_tokens=3, completion_tokens=1))

    monkeypatch.setattr(llm.litellm, "completion", fake_completion)
    return llm, captured


def _provider(kind, key_enc=None, base_url="http://localhost:9999/v1"):
    return SimpleNamespace(kind=kind, api_key_enc=key_enc, base_url=base_url, timeout_s=5, max_retries=0)


def _model():
    return SimpleNamespace(model_id="local-model", capabilities=["text"], input_cost_per_mtok=None, output_cost_per_mtok=None)


@pytest.mark.parametrize("kind", ["openai_compatible", "ollama"])
def test_keyless_local_providers_get_placeholder_key(monkeypatch, kind):
    llm, captured = _capture_completion(monkeypatch)
    r = llm.call_model(_provider(kind), _model(), [{"role": "user", "content": "hi"}])
    assert r.ok
    assert captured["api_key"] == llm.PLACEHOLDER_API_KEY
    assert captured["api_base"] == "http://localhost:9999/v1"


def test_real_key_is_used_and_cloud_providers_get_no_placeholder(monkeypatch):
    from app.security import encrypt_secret

    llm, captured = _capture_completion(monkeypatch)
    llm.call_model(_provider("openai_compatible", encrypt_secret("sk-real-123456")), _model(), [{"role": "user", "content": "x"}])
    assert captured["api_key"] == "sk-real-123456"
    captured.clear()
    llm.call_model(_provider("openai", None, None), _model(), [{"role": "user", "content": "x"}])
    assert "api_key" not in captured  # a missing cloud key must fail loudly at the provider, not be papered over


def test_provider_key_is_scrubbed_from_errors(monkeypatch):
    from app.security import encrypt_secret
    from app.services.providers import llm

    def boom(**kwargs):
        raise ValueError(f"auth failed for key {kwargs['api_key']}")

    monkeypatch.setattr(llm.litellm, "completion", boom)
    r = llm.call_model(_provider("openai", encrypt_secret("sk-secret-abcdef")), _model(), [{"role": "user", "content": "x"}])
    assert not r.ok and "sk-secret-abcdef" not in r.error and "[redacted]" in r.error


# ---------------------------------------------------------------- flagsmith: mv weights use PUT

class _FakeMC:
    def __init__(self, state):
        self.state = state
        self.calls = []
        self.env_key = "envkey"

    def feature_state(self, feature_id):
        return self.state

    def call(self, method, path, **kw):
        self.calls.append((method, path, kw.get("json")))
        return {"ok": True}


def _state():
    return {"id": 77, "feature": 5, "environment": 3, "enabled": True, "feature_state_value": "cfg_stable",
            "multivariate_feature_state_values": [{"id": 1, "multivariate_feature_option": 10, "percentage_allocation": 0.0},
                                                  {"id": 2, "multivariate_feature_option": 11, "percentage_allocation": 0.0}]}


def test_update_feature_state_weights_use_put_with_full_body():
    from app.services.flagsmith import ManagementClient

    mc = _FakeMC(_state())
    ManagementClient.update_feature_state(mc, 5, mv_weights={10: 25})
    method, path, body = mc.calls[-1]
    assert method == "PUT" and path == "/environments/envkey/featurestates/77/"
    assert body["feature"] == 5 and body["environment"] == 3 and body["enabled"] is True
    assert body["feature_state_value"] == "cfg_stable"
    assert body["multivariate_feature_state_values"] == [
        {"id": 1, "multivariate_feature_option": 10, "percentage_allocation": 25.0},
        {"id": 2, "multivariate_feature_option": 11, "percentage_allocation": 0.0},  # untouched options are kept
    ]


def test_update_feature_state_without_weights_stays_patch():
    from app.services.flagsmith import ManagementClient

    mc = _FakeMC(_state())
    ManagementClient.update_feature_state(mc, 5, enabled=False)
    assert mc.calls[-1] == ("PATCH", "/environments/envkey/featurestates/77/", {"enabled": False})


def test_update_feature_state_rejects_weights_over_100():
    from app.services.flagsmith import FlagsmithError, ManagementClient

    mc = _FakeMC(_state())
    with pytest.raises(FlagsmithError):
        ManagementClient.update_feature_state(mc, 5, mv_weights={10: 70, 11: 40})
    assert mc.calls == []


# ---------------------------------------------------------------- traces: blind view and date filters

def test_blind_trace_hides_identifying_fields():
    from app.api.experiments import BLIND_TRACE_FIELDS, _blind_trace

    d = {"id": "trc_1", "config_id": "cfg_1", "variant_key": "control", "cost_usd": 0.01, "latency_ms": 900,
         "timings": {"model_ms": 900}, "raw_output": "answer", "routing": "experiment"}
    b = _blind_trace(d)
    assert all(b[k] is None for k in BLIND_TRACE_FIELDS)
    assert b["timings"] == {} and b["config_name"] is None and b["blind"] is True
    assert b["raw_output"] == "answer"


def test_sees_configs_by_role():
    from app.api.experiments import _sees_configs

    def ctx(r):
        return SimpleNamespace(membership=SimpleNamespace(role=r))

    assert not _sees_configs(ctx("reviewer"))  # blind review
    assert _sees_configs(ctx("viewer"))  # read-only analytics need to know which configuration ran
    assert _sees_configs(ctx("engineer")) and _sees_configs(ctx("admin")) and _sees_configs(ctx("owner"))


def test_parse_when_accepts_iso_and_rejects_garbage():
    from app.api.experiments import _parse_when

    assert _parse_when("since", "2026-11-27T10:00:00Z").utcoffset().total_seconds() == 0
    assert _parse_when("since", "2026-11-27").tzinfo is not None  # naive values are treated as UTC
    assert _parse_when("since", "2026-11-27T10:00:00 05:30").utcoffset().total_seconds() == 5.5 * 3600
    assert _parse_when("since", None) is None and _parse_when("since", "") is None
    with pytest.raises(HTTPException) as e:
        _parse_when("until", "yesterday")
    assert e.value.status_code == 400 and "until" in e.value.detail


def test_blind_trace_hides_provider_error_text():
    from app.api.experiments import BLIND_ERROR, _blind_trace

    d = {"id": "trc_1", "error": "litellm.RateLimitError: GroqException - rate limit for model `qwen/x`"}
    assert _blind_trace(d)["error"] == BLIND_ERROR
    assert _blind_trace({"id": "trc_2", "error": None})["error"] is None


def test_blind_events_drop_metric_values():
    from app.api.experiments import BLIND_EVENT_FIELDS

    # latency_ms / cost_usd events carry the very numbers hidden on the blind trace
    assert {"value", "value_text", "meta", "feature_name", "identity"} <= set(BLIND_EVENT_FIELDS)


def test_until_bare_date_detection():
    from app.api.experiments import _is_bare_date

    assert _is_bare_date("2026-11-27") and _is_bare_date(" 2026-11-27 ")
    assert not _is_bare_date("2026-11-27T10:00:00Z")
    assert not _is_bare_date("2026-11-27 10:00:00")  # space-separated datetime is not a whole day
    assert not _is_bare_date(None)
