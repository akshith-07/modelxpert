"""Tests for project validation, team role guards and the JSON-safe validation error handler (no network, no database)."""

from __future__ import annotations

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field

from app.api.core import ProjectPatch, check_role_change, validate_project_fields
from app.main import _json_safe, validation_exception_handler


# ---------------------------------------------------------------- project validation

def _bad(data: dict) -> str:
    with pytest.raises(HTTPException) as e:
        validate_project_fields(data)
    assert e.value.status_code == 400
    return str(e.value.detail)


def test_project_name_trimmed_and_non_blank():
    assert validate_project_fields({"name": "  Invoices  "})["name"] == "Invoices"
    assert "blank" in _bad({"name": "   "})
    assert "blank" in _bad({"name": None})


def test_project_task_type_budget_retention():
    assert "task_type" in _bad({"task_type": "chat"})
    for t in ("extraction", "classification", "generation", "summarization", "qa", "other"):
        assert validate_project_fields({"task_type": t})["task_type"] == t
    assert "budget_usd" in _bad({"budget_usd": -1})
    assert "budget_usd" in _bad({"budget_usd": float("nan")})
    assert "budget_usd" in _bad({"budget_usd": float("inf")})
    assert validate_project_fields({"budget_usd": 0})["budget_usd"] == 0
    assert validate_project_fields({"budget_usd": None})["budget_usd"] is None
    assert "data_retention_days" in _bad({"data_retention_days": 0})
    assert validate_project_fields({"data_retention_days": 1})["data_retention_days"] == 1


def test_project_schemas_must_be_valid_json_schema():
    ok = {"type": "object", "properties": {"a": {"type": "string"}}, "required": ["a"]}
    assert validate_project_fields({"output_schema": ok})["output_schema"] == ok
    msg = _bad({"output_schema": {"type": "banana"}})
    assert "output_schema" in msg and "JSON Schema" in msg
    assert "input_schema" in _bad({"input_schema": {"required": "a"}})


def test_project_patch_is_partial():
    body = ProjectPatch.model_validate({"budget_usd": 5})
    assert body.model_dump(exclude_unset=True) == {"budget_usd": 5}
    assert validate_project_fields(body.model_dump(exclude_unset=True)) == {"budget_usd": 5}
    assert "store_payloads" in _bad({"store_payloads": None})


# ---------------------------------------------------------------- team role guards

def test_last_owner_cannot_be_demoted_or_removed():
    assert "last owner" in check_role_change("owner", "admin", other_owners=0, other_admins_or_owners=3)
    assert "last owner" in check_role_change("owner", None, other_owners=0, other_admins_or_owners=3)
    assert check_role_change("owner", "admin", other_owners=1, other_admins_or_owners=1) is None


def test_workspace_keeps_an_admin_or_owner():
    assert "admin or owner" in check_role_change("admin", "viewer", other_owners=0, other_admins_or_owners=0)
    assert "admin or owner" in check_role_change("admin", None, other_owners=0, other_admins_or_owners=0)
    assert check_role_change("admin", "viewer", other_owners=1, other_admins_or_owners=1) is None
    assert check_role_change("engineer", None, other_owners=0, other_admins_or_owners=0) is None


# ---------------------------------------------------------------- validation errors are JSON-safe

def test_json_safe_replaces_non_finite_and_objects():
    out = _json_safe({"a": float("nan"), "b": [float("inf"), 1.5, b"x"], "c": ValueError("boom")})
    assert out == {"a": "nan", "b": ["inf", 1.5, "x"], "c": "boom"}


def test_nan_input_returns_422_not_500():
    mini = FastAPI()
    mini.add_exception_handler(RequestValidationError, validation_exception_handler)

    class Body(BaseModel):
        name: str
        budget: float = Field(ge=0)

    @mini.post("/x")
    def x(body: Body):
        return body

    client = TestClient(mini, raise_server_exceptions=False)
    r = client.post("/x", content=b'{"budget": NaN, "other": Infinity}', headers={"content-type": "application/json"})
    assert r.status_code == 422
    assert isinstance(r.json()["detail"], list)


def test_project_retention_upper_bound_and_non_finite_schema():
    assert validate_project_fields({"data_retention_days": 3650})["data_retention_days"] == 3650
    assert "data_retention_days" in _bad({"data_retention_days": 2**31})
    assert "NaN or Infinity" in _bad({"output_schema": {"type": "number", "maximum": float("nan")}})
    assert "NaN or Infinity" in _bad({"input_schema": {"properties": {"a": {"enum": [1, float("-inf")]}}}})
