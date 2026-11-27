"""Validation, permission and audit rules of app/api/build.py, exercised through the real app.

Each test module run registers a throwaway user (which creates its own workspace), works only inside that
workspace, and deletes it afterwards. No model is ever called: the one provider test patches call_model.
"""

from __future__ import annotations

import io
import json
import shutil
import uuid
import zipfile

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

import app.api.build as build
from app.config import get_settings
from app.db import SessionLocal
from app.main import app
from app.models import AuditLog, Experiment, ExperimentVariant, Membership, User, Workspace
from app.services.providers.llm import LLMResult


def _db_available() -> bool:
    try:
        with SessionLocal() as db:
            db.execute(select(1))
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_available(), reason="Postgres is not reachable")


@pytest.fixture(scope="module")
def env():
    client = TestClient(app)  # no context manager: startup hooks (schedulers) are not started
    email = f"build-router-test-{uuid.uuid4().hex[:10]}@example.com"
    r = client.post("/api/auth/register", json={"email": email, "name": "Build router test",
                                                "password": uuid.uuid4().hex, "workspace_name": "build-router-test"})
    assert r.status_code == 200, r.text
    reg = r.json()
    client.headers["Authorization"] = f"Bearer {reg['token']}"
    ws_id, user_id = reg["workspace"]["id"], reg["user"]["id"]
    try:
        project = client.post("/api/projects", json={"name": "build router test"}).json()
        p1 = client.post("/api/providers", json={"name": "P1", "kind": "openai"}).json()
        p2 = client.post("/api/providers", json={"name": "P2", "kind": "openai"}).json()
        disabled = client.post("/api/models", json={"provider_id": p1["id"], "model_id": "m-disabled", "enabled": False}).json()
        enabled = client.post("/api/models", json={"provider_id": p1["id"], "model_id": "m-enabled",
                                                   "input_cost_per_mtok": 1, "output_cost_per_mtok": 2}).json()
        other = client.post("/api/models", json={"provider_id": p2["id"], "model_id": "m-other"}).json()
        prompt = client.post(f"/api/projects/{project['id']}/prompts", json={"name": "T"}).json()
        yield {"c": client, "ws": ws_id, "user": user_id, "pid": project["id"], "p1": p1, "p2": p2,
               "m_disabled": disabled, "m_enabled": enabled, "m_other": other, "prompt": prompt}
    finally:
        with SessionLocal() as db:
            db.execute(delete(Workspace).where(Workspace.id == ws_id))  # cascades to projects, providers, models, ...
            db.execute(delete(AuditLog).where(AuditLog.workspace_id == ws_id))
            db.execute(delete(User).where(User.id == user_id))
            db.commit()
        shutil.rmtree(get_settings().storage_path / ws_id, ignore_errors=True)


def audits(env, action: str) -> list[AuditLog]:
    with SessionLocal() as db:
        return list(db.scalars(select(AuditLog).where(AuditLog.workspace_id == env["ws"], AuditLog.action == action)))


def detail(r) -> str:
    return json.dumps(r.json().get("detail"))


# ---------------------------------------------------------------- providers and models

def test_provider_test_checks_model_and_defaults_to_first_enabled(env, monkeypatch):
    c, p1 = env["c"], env["p1"]
    assert c.post(f"/api/providers/{p1['id']}/test", params={"model_id": env["m_other"]["id"]}).status_code == 404
    assert c.post(f"/api/providers/{p1['id']}/test", params={"model_id": "mdl_missing"}).status_code == 404
    called = []
    monkeypatch.setattr(build, "call_model", lambda p, m, *a, **k: called.append(m.id) or LLMResult(ok=True, latency_ms=7))
    r = c.post(f"/api/providers/{p1['id']}/test")
    assert r.status_code == 200 and r.json()["status"] == "ok"
    assert called == [env["m_enabled"]["id"]]  # the disabled model was registered first but is skipped
    a = audits(env, "provider.test")
    assert a and a[-1].details["status"] == "ok" and a[-1].details["model_id"] == env["m_enabled"]["id"]


def test_provider_patch_is_partial_and_range_checked(env):
    c, pid = env["c"], env["p1"]["id"]
    r = c.patch(f"/api/providers/{pid}", json={"timeout_s": 30})
    assert r.status_code == 200 and r.json()["timeout_s"] == 30 and r.json()["name"] == "P1" and r.json()["kind"] == "openai"
    for bad in ({"timeout_s": 0}, {"timeout_s": 601}, {"max_retries": -1}, {"max_retries": 11},
                {"spend_limit_usd": -1}, {"name": "  "}):
        assert c.patch(f"/api/providers/{pid}", json=bad).status_code == 422, bad
    assert c.patch(f"/api/providers/{pid}", json={"kind": "nope"}).status_code == 400
    assert c.patch(f"/api/providers/{pid}", json={"name": None}).status_code == 400
    r = c.patch(f"/api/providers/{pid}", json={"spend_limit_usd": 5})
    assert r.status_code == 200 and r.json()["spend_limit_usd"] == 5
    r = c.patch(f"/api/providers/{pid}", json={"spend_limit_usd": None})
    assert r.status_code == 200 and r.json()["spend_limit_usd"] is None
    assert audits(env, "provider.update")


def test_model_patch_is_typed(env):
    c, mid = env["c"], env["m_other"]["id"]
    for bad in ({"display_name": "  "}, {"capabilities": ["text", "telepathy"]}, {"capabilities": []},
                {"context_window": 0}, {"input_cost_per_mtok": -1}, {"enabled": "yes"}):
        assert c.patch(f"/api/models/{mid}", json=bad).status_code == 422, bad
    assert c.patch(f"/api/models/{mid}", json={"enabled": None}).status_code == 400
    r = c.patch(f"/api/models/{mid}", json={"display_name": " Other ", "capabilities": ["vision", "text"],
                                            "input_cost_per_mtok": None, "context_window": 8000})
    assert r.status_code == 200
    m = r.json()
    assert m["display_name"] == "Other" and m["capabilities"] == ["text", "vision"] and m["input_cost_per_mtok"] is None
    assert m["model_id"] == "m-other" and m["enabled"] is True
    assert c.patch("/api/models/mdl_missing", json={}).status_code == 404


# ---------------------------------------------------------------- configurations and prompts

def _config_body(env, **over):
    return {"name": "cfg", "model_id": env["m_enabled"]["id"], "prompt_version_id": env["prompt"]["versions"][0]["id"],
            "params": {"temperature": 0, "max_tokens": 100}, **over}


def test_create_config_validates(env):
    c, pid = env["c"], env["pid"]
    url = f"/api/projects/{pid}/configs"
    cases = [
        ({"model_id": env["m_disabled"]["id"]}, "disabled"),
        ({"model_id": "mdl_missing"}, "not found"),
        ({"params": {"temperature": 3}}, "temperature"),
        ({"params": {"max_tokens": 0}}, "max_tokens"),
        ({"params": {"max_tokens": 300_000}}, "max_tokens"),
        ({"params": {"top_p": 2}}, "top_p"),
        ({"response_format": "xml"}, "response_format"),
        ({"output_schema": {"type": 5}}, "output_schema"),
    ]
    for over, word in cases:
        r = c.post(url, json=_config_body(env, **over))
        assert r.status_code == 400, (over, r.text)
        assert word in detail(r), (over, r.text)
    r = c.post(url, json=_config_body(env, name="draft ok"))
    assert r.status_code == 200, r.text
    assert any("draft" in w for w in r.json()["warnings"])  # a draft prompt warns but does not block
    cfg_id = r.json()["id"]
    assert c.post(f"/api/configs/{cfg_id}/archive").status_code == 200
    assert any(a.entity_id == cfg_id for a in audits(env, "config.archive"))


def test_prompt_edit_archive_and_active_experiment_guard(env):
    c, pid = env["c"], env["pid"]
    t = c.post(f"/api/projects/{pid}/prompts", json={"name": "Guarded"}).json()
    v1 = t["versions"][0]["id"]
    r = c.patch(f"/api/prompt-versions/{v1}", json={"system_prompt": "be brief", "user_template": "{{input}}"})
    assert r.status_code == 200
    assert any(a.entity_id == v1 for a in audits(env, "prompt.edit"))

    cfg = c.post(f"/api/projects/{pid}/configs", json=_config_body(env, name="guarded", prompt_version_id=v1)).json()
    suite = c.post(f"/api/projects/{pid}/suites", json={"name": "s-guard"}).json()
    with SessionLocal() as db:  # a running experiment row (never launched: no Flagsmith, no model calls)
        e = Experiment(project_id=pid, name="guard", slug=f"guard_{uuid.uuid4().hex[:12]}", type="combination",
                       hypothesis="h", suite_id=suite["id"], status="running")
        db.add(e)
        db.flush()
        db.add(ExperimentVariant(experiment_id=e.id, key="control", name="control", config_id=cfg["id"], allocation=100,
                                 is_control=True))
        db.commit()
        exp_id = e.id
    try:
        r = c.post(f"/api/prompt-versions/{v1}/archive")
        assert r.status_code == 409 and "active experiment" in detail(r)
        with SessionLocal() as db:  # an engineer may not force it
            m = db.scalar(select(Membership).where(Membership.workspace_id == env["ws"]))
            m.role = "engineer"
            db.commit()
        try:
            assert c.post(f"/api/prompt-versions/{v1}/archive", params={"force": "true"}).status_code == 403
        finally:
            with SessionLocal() as db:
                db.scalar(select(Membership).where(Membership.workspace_id == env["ws"])).role = "owner"
                db.commit()
        r = c.post(f"/api/prompt-versions/{v1}/archive", params={"force": "true"})
        assert r.status_code == 200 and r.json()["status"] == "archived"
        a = [a for a in audits(env, "prompt.archive") if a.entity_id == v1]
        assert a and a[-1].details["forced"] is True and exp_id in a[-1].details["active_experiments"]
        # an archived prompt version cannot be used for a new configuration
        r = c.post(f"/api/projects/{pid}/configs", json=_config_body(env, name="from archived", prompt_version_id=v1))
        assert r.status_code == 400 and "archived" in detail(r)
    finally:
        with SessionLocal() as db:
            db.execute(delete(Experiment).where(Experiment.id == exp_id))
            db.commit()


# ---------------------------------------------------------------- suites and playground

def test_suite_judge_must_be_enabled_and_in_workspace(env):
    c, pid = env["c"], env["pid"]
    judge = [{"type": "llm_judge", "config": {"rubric": "correct?"}}]
    r = c.post(f"/api/projects/{pid}/suites", json={"name": "j1", "evaluators": judge, "judge_model_id": env["m_disabled"]["id"]})
    assert r.status_code == 400 and "disabled" in detail(r)
    r = c.post(f"/api/projects/{pid}/suites", json={"name": "j2", "evaluators": judge, "judge_model_id": "mdl_missing"})
    assert r.status_code == 400 and "not found" in detail(r)
    r = c.post(f"/api/projects/{pid}/suites", json={"name": "j3", "evaluators": [{"type": "nope"}]})
    assert r.status_code == 400
    r = c.post(f"/api/projects/{pid}/suites", json={"name": "j4", "evaluators": judge, "judge_model_id": env["m_enabled"]["id"]})
    assert r.status_code == 200, r.text
    sid = r.json()["id"]
    assert r.json()["evaluators"][0]["id"] == "llm_judge"
    r = c.patch(f"/api/suites/{sid}", json={"name": "j4b", "evaluators": judge, "judge_model_id": env["m_disabled"]["id"]})
    assert r.status_code == 400
    r = c.patch(f"/api/suites/{sid}", json={"name": "j4b", "evaluators": judge, "judge_model_id": env["m_enabled"]["id"]})
    assert r.status_code == 200 and r.json()["name"] == "j4b"
    assert any(a.entity_id == sid for a in audits(env, "suite.update"))


def test_playground_rejects_foreign_suite_before_any_call(env, monkeypatch):
    c, pid = env["c"], env["pid"]
    cfg = c.post(f"/api/projects/{pid}/configs", json=_config_body(env, name="pg")).json()
    monkeypatch.setattr(build, "execute", lambda *a, **k: pytest.fail("the model must not be called"))
    r = c.post(f"/api/projects/{pid}/playground", json={"config_ids": [cfg["id"]], "input": "hi", "suite_id": "ste_missing"})
    assert r.status_code == 400 and "suite" in detail(r).lower()
    r = c.post(f"/api/projects/{pid}/playground", json={"config_ids": ["cfg_missing"], "input": "hi"})
    assert r.status_code == 400


# ---------------------------------------------------------------- datasets

@pytest.fixture()
def version(env):
    c = env["c"]
    d = c.post(f"/api/projects/{env['pid']}/datasets", json={"name": f"ds-{uuid.uuid4().hex[:6]}"}).json()
    return d["versions"][0]["id"]


def _import(env, vid, name, data: bytes, **form):
    return env["c"].post(f"/api/dataset-versions/{vid}/import", files={"file": (name, data)}, data=form)


def test_jsonl_import_reports_bad_lines_and_accepts_bom(env, version):
    r = _import(env, version, "a.jsonl", b'{"input": "a"}\n{oops}\n')
    assert r.status_code == 400 and "line 2" in detail(r)
    r = _import(env, version, "a.jsonl", b'{"input": "a"}\n\n[1, 2]\n')
    assert r.status_code == 400 and "line 3" in detail(r)
    r = _import(env, version, "a.jsonl", b'{"input": "a", "metadata": [1]}\n')
    assert r.status_code == 400 and "metadata" in detail(r)
    r = _import(env, version, "a.jsonl", b'{"input": "a", "split": "holdout"}\n')
    assert r.status_code == 400 and "split" in detail(r)
    r = _import(env, version, "a.jsonl", '﻿{"input": "a", "split": "dev"}\n{"input": "b"}\n'.encode())
    assert r.status_code == 200 and r.json()["added"] == 2, r.text


def test_json_import_errors(env, version):
    assert _import(env, version, "a.json", b"{not json").status_code == 400
    r = _import(env, version, "a.json", b'[{"input": "a"}, 5]')
    assert r.status_code == 400 and "record 2" in detail(r)
    assert _import(env, version, "a.json", b'{"rows": []}').status_code == 400


def test_csv_import_skips_empty_inputs_and_checks_columns(env, version):
    csv = b"\xef\xbb\xbftext,label,cat\nhello,pos,a\n,neg,b\n   ,neg,c\nbye,,d\n"
    assert _import(env, version, "a.csv", csv, input_column="nope").status_code == 400
    assert _import(env, version, "a.csv", csv, input_column="text", metadata_columns="cat,missing").status_code == 400
    r = _import(env, version, "a.csv", csv, input_column="text", expected_column="label", metadata_columns="cat")
    assert r.status_code == 200, r.text
    assert r.json()["added"] == 2 and r.json()["empty_input_skipped"] == 2


def test_xlsx_numeric_headers_compare_as_strings(env, version):
    import pandas as pd

    buf = io.BytesIO()
    pd.DataFrame({2024: ["q1", "q2"], "n": [1, None]}).to_excel(buf, index=False)
    r = _import(env, version, "a.xlsx", buf.getvalue(), input_column="2024", expected_column="n")
    assert r.status_code == 200 and r.json()["added"] == 2, r.text


def test_zip_labels_bad_line(env, version):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("doc.txt", "hello")
        zf.writestr("labels.jsonl", '{"file": "doc.txt"}\nnot json\n')
    r = _import(env, version, "a.zip", buf.getvalue())
    assert r.status_code == 400 and "labels.jsonl line 2" in detail(r)


def test_sample_edit_delete_freeze(env, version):
    c = env["c"]
    r = c.post(f"/api/dataset-versions/{version}/samples", json={"samples": [{"input": "x"}, {"input": "y"}]})
    assert r.status_code == 200 and r.json()["added"] == 2
    assert any(a.entity_id == version for a in audits(env, "dataset.samples_add"))
    assert c.post(f"/api/dataset-versions/{version}/samples", json={"samples": ["bare"]}).status_code == 400
    items = c.get(f"/api/dataset-versions/{version}/samples").json()["items"]
    sid = items[0]["id"]
    assert c.patch(f"/api/samples/{sid}", json={"split": "holdout"}).status_code == 400
    assert c.patch(f"/api/samples/{sid}", json={"metadata": [1]}).status_code == 400
    r = c.patch(f"/api/samples/{sid}", json={"split": "test", "metadata": {"k": "v"}})
    assert r.status_code == 200 and r.json()["split"] == "test"
    assert any(a.entity_id == sid for a in audits(env, "dataset.sample_edit"))
    assert c.delete(f"/api/samples/{items[1]['id']}").status_code == 200
    assert any(a.entity_id == items[1]["id"] for a in audits(env, "dataset.sample_delete"))
    assert c.post(f"/api/dataset-versions/{version}/freeze").status_code == 200
    assert c.post(f"/api/dataset-versions/{version}/freeze").status_code == 409


# ---------------------------------------------------------------- NaN / Infinity never reach the JSON columns (was a 500)

def _raw_json(env, method: str, url: str, text: str):
    return env["c"].request(method, url, content=text.encode(), headers={"Content-Type": "application/json"})


def test_nan_and_infinity_are_400_not_500(env, version):
    r = _import(env, version, "a.jsonl", b'{"input": "a"}\n{"input": "b", "expected_output": NaN}\n')
    assert r.status_code == 400 and "line 2" in detail(r) and "NaN" in detail(r)
    r = _import(env, version, "a.csv", b'text,exp\nhello,"{""a"": Infinity}"\n', input_column="text", expected_column="exp")
    assert r.status_code == 400 and "row 2" in detail(r)
    r = _raw_json(env, "POST", f"/api/dataset-versions/{version}/samples", '{"samples": [{"input": "x", "metadata": {"k": NaN}}]}')
    assert r.status_code == 400
    r = _raw_json(env, "POST", f"/api/projects/{env['pid']}/configs",
                  json.dumps(_config_body(env, name="nan"))[:-1] + ', "processor": {"strategy": "auto", "x": NaN}}')
    assert r.status_code == 400 and "NaN" in detail(r)
    r = _raw_json(env, "POST", f"/api/projects/{env['pid']}/suites",
                  '{"name": "nan", "evaluators": [{"type": "exact", "weight": NaN}]}')
    assert r.status_code == 400
    with SessionLocal() as db:  # nothing was half-imported
        from app.models import Sample
        assert not list(db.scalars(select(Sample).where(Sample.dataset_version_id == version)))


def test_create_model_is_validated(env):
    c, p1 = env["c"], env["p1"]
    for bad in ({"model_id": "x", "capabilities": ["telepathy"]}, {"model_id": "x", "input_cost_per_mtok": -1},
                {"model_id": "  "}, {"model_id": "x", "context_window": 0}):
        assert c.post("/api/models", json={"provider_id": p1["id"], **bad}).status_code == 422, bad


def test_playground_rejects_empty_input_before_any_call(env, monkeypatch):
    c, pid = env["c"], env["pid"]
    cfg = c.post(f"/api/projects/{pid}/configs", json=_config_body(env, name="pg-empty")).json()
    monkeypatch.setattr(build, "execute", lambda *a, **k: pytest.fail("the model must not be called"))
    r = c.post(f"/api/projects/{pid}/playground", json={"config_ids": [cfg["id"]], "input": {}})
    assert r.status_code == 400
    r = c.post(f"/api/projects/{pid}/playground", json={"config_ids": [cfg["id"], cfg["id"]], "input": "hi"})
    assert r.status_code == 400
