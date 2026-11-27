"""Providers, models, prompts, AI configurations, datasets, files, evaluation suites, playground."""

from __future__ import annotations

import hashlib
import io
import json
import math
import mimetypes
import zipfile
from datetime import date, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field, StrictBool, field_validator
from sqlalchemy import func, select

from app.api.comparisons import SuiteBody, validate_suite
from app.api.deps import Ctx, current_ctx, role
from app.api.prompts_ext import ConfigCheckIn, validate_config
from app.api.providers_ext import CAPABILITIES, HubModelIn
from app.api.serialize import row, rows
from app.config import get_settings
from app.db import utcnow
from app.models import (AIConfiguration, AIModel, Dataset, DatasetVersion, EvaluationSuite, Experiment, ExperimentVariant,
                        FileObject, PromptTemplate, PromptVersion, Provider, Sample, Trace)
from app.security import encrypt_secret
from app.services.evaluators import REGISTRY
from app.services.execution import execute
from app.services.prompts import template_variables
from app.services.providers.llm import PROVIDER_CATALOG, call_model, discover_models

router = APIRouter()

PROVIDER_KINDS = {c["kind"] for c in PROVIDER_CATALOG}
SPLITS = ("train", "dev", "test")
# Experiments in these states are still producing or analysing results with their configurations.
ACTIVE_EXPERIMENT_STATUSES = ("running", "processing", "analysing", "paused")
MAX_TOKENS_LIMIT = 200_000


def _json_safe(value: Any, what: str) -> None:
    """Python's JSON parser accepts NaN and Infinity, but the database's JSON columns reject them (a 500).
    Refuse them up front with a 400 that names where they are."""
    try:
        json.dumps(value, allow_nan=False)
    except ValueError:
        raise HTTPException(400, f"{what} contains NaN or Infinity, which JSON does not allow.") from None
    except TypeError as e:
        raise HTTPException(400, f"{what} is not valid JSON data ({e}).") from None


# ---------------------------------------------------------------- providers and models

class ProviderIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    kind: str
    api_key: str | None = None
    base_url: str | None = None
    timeout_s: int = Field(60, ge=1, le=600)
    max_retries: int = Field(2, ge=0, le=10)
    spend_limit_usd: float | None = Field(None, ge=0, allow_inf_nan=False)
    enabled: bool = True

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("name must not be blank")
        return v


class ProviderPatch(BaseModel):
    """Partial update: only the fields that are sent are changed."""

    name: str | None = Field(None, min_length=1, max_length=200)
    kind: str | None = None
    api_key: str | None = None
    base_url: str | None = None
    timeout_s: int | None = Field(None, ge=1, le=600)
    max_retries: int | None = Field(None, ge=0, le=10)
    spend_limit_usd: float | None = Field(None, ge=0, allow_inf_nan=False)
    enabled: StrictBool | None = None

    @field_validator("name")
    @classmethod
    def _name(cls, v: str | None) -> str | None:
        if v is None:
            return v
        v = v.strip()
        if not v:
            raise ValueError("name must not be blank")
        return v


# Fields that may be cleared with an explicit null; every other field needs a value when it is sent.
_PROVIDER_NULLABLE = {"api_key", "base_url", "spend_limit_usd"}


def provider_out(p: Provider, db) -> dict:
    d = row(p, {"api_key_enc"})
    d["has_key"] = bool(p.api_key_enc)
    d["models"] = rows(db.scalars(select(AIModel).where(AIModel.provider_id == p.id).order_by(AIModel.created_at)))
    d["usage"] = {"requests": 0, "cost_usd": None}
    stats = db.execute(select(func.count(Trace.id), func.sum(Trace.cost_usd)).join(AIConfiguration, AIConfiguration.id == Trace.config_id)
                       .join(AIModel, AIModel.id == AIConfiguration.model_id).where(AIModel.provider_id == p.id)).one()
    d["usage"] = {"requests": stats[0] or 0, "cost_usd": float(stats[1]) if stats[1] is not None else None}
    return d


@router.get("/provider-catalog")
def provider_catalog():
    return PROVIDER_CATALOG


@router.get("/providers")
def list_providers(ctx: Ctx = Depends(current_ctx)):
    return [provider_out(p, ctx.db) for p in ctx.db.scalars(select(Provider).where(Provider.workspace_id == ctx.workspace_id)
                                                             .order_by(Provider.created_at))]


@router.post("/providers")
def create_provider(body: ProviderIn, ctx: Ctx = Depends(role("admin"))):
    if body.kind not in PROVIDER_KINDS:
        raise HTTPException(400, f"Unknown provider kind {body.kind!r}")
    data = body.model_dump(exclude={"api_key"})
    p = Provider(workspace_id=ctx.workspace_id, api_key_enc=encrypt_secret(body.api_key), **data)
    ctx.db.add(p)
    ctx.db.flush()
    ctx.audit("provider.create", "provider", p.id, kind=p.kind)
    ctx.db.commit()
    return provider_out(p, ctx.db)


def _provider(ctx: Ctx, provider_id: str) -> Provider:
    p = ctx.db.get(Provider, provider_id)
    if not p or p.workspace_id != ctx.workspace_id:
        raise HTTPException(404, "Provider not found")
    return p


@router.patch("/providers/{provider_id}")
def update_provider(provider_id: str, body: ProviderPatch, ctx: Ctx = Depends(role("admin"))):
    p = _provider(ctx, provider_id)
    data = body.model_dump(exclude_unset=True)
    cleared = sorted(k for k, v in data.items() if v is None and k not in _PROVIDER_NULLABLE)
    if cleared:
        raise HTTPException(400, f"{', '.join(cleared)} cannot be empty. Leave a field out to keep its current value.")
    if "kind" in data and data["kind"] not in PROVIDER_KINDS:
        raise HTTPException(400, f"Unknown provider kind {data['kind']!r}")
    key_changed = False
    if "api_key" in data:
        key = data.pop("api_key")
        if key:  # an empty or null key keeps the stored one (keys are never returned, so the form sends none)
            p.api_key_enc = encrypt_secret(key)
            key_changed = True
    if "base_url" in data and isinstance(data["base_url"], str):
        data["base_url"] = data["base_url"].strip() or None
    for k, v in data.items():
        setattr(p, k, v)
    ctx.audit("provider.update", "provider", p.id, fields=sorted(data), api_key_changed=key_changed)
    ctx.db.commit()
    return provider_out(p, ctx.db)


@router.post("/providers/{provider_id}/test")
def test_provider(provider_id: str, model_id: str | None = None, ctx: Ctx = Depends(role("engineer"))):
    p = _provider(ctx, provider_id)
    if model_id:
        m = ctx.db.get(AIModel, model_id)
        if not m or m.workspace_id != ctx.workspace_id or m.provider_id != p.id:
            raise HTTPException(404, "Model not found on this provider")
    else:
        m = ctx.db.scalars(select(AIModel).where(AIModel.provider_id == p.id, AIModel.enabled.is_(True))
                           .order_by(AIModel.created_at)).first()
    if not m:
        models = discover_models(p)
        p.last_test_status = "ok" if models else "unknown"
        p.last_test_message = (f"{len(models)} models discovered" if models
                               else "Add or enable a model to run a real test request.")
    else:
        r = call_model(p, m, [{"role": "user", "content": "Reply with the single word OK."}], {"temperature": 0, "max_tokens": 5})
        p.last_test_status = "ok" if r.ok else "error"
        p.last_test_message = f"{m.model_id} answered in {r.latency_ms} ms" if r.ok else (r.error or "")[:500]
    p.last_test_at = utcnow()
    ctx.audit("provider.test", "provider", p.id, status=p.last_test_status, model_id=m.id if m else None)
    ctx.db.commit()
    return {"status": p.last_test_status, "message": p.last_test_message, "model_id": m.id if m else None}


@router.get("/providers/{provider_id}/discover")
def discover(provider_id: str, ctx: Ctx = Depends(role("engineer"))):
    return {"models": discover_models(_provider(ctx, provider_id))}


@router.delete("/providers/{provider_id}")
def delete_provider(provider_id: str, ctx: Ctx = Depends(role("admin"))):
    p = _provider(ctx, provider_id)
    used = ctx.db.scalar(select(func.count()).select_from(AIConfiguration).join(AIModel).where(AIModel.provider_id == p.id))
    if used:
        p.enabled = False  # keep history: configurations reference its models
        ctx.audit("provider.disable", "provider", p.id)
    else:
        ctx.db.delete(p)
        ctx.audit("provider.delete", "provider", p.id)
    ctx.db.commit()
    return {"ok": True, "disabled_instead_of_deleted": bool(used)}


class ModelIn(HubModelIn):
    """Same rules as bulk registration (model id, capabilities, context window, prices >= 0 or null = unknown)."""

    provider_id: str


def _check_capabilities(v: list[str]) -> list[str]:
    unknown = sorted(set(v) - set(CAPABILITIES))
    if unknown:
        raise ValueError(f"unknown capabilities {unknown}; allowed: {CAPABILITIES}")
    caps = [c for c in CAPABILITIES if c in v]
    if not caps:
        raise ValueError("select at least one capability")
    return caps


class ModelPatch(BaseModel):
    """Partial update of a model's metadata. The provider's model id is fixed: configurations refer to it.
    A null price means unknown (never $0)."""

    display_name: str | None = Field(None, max_length=200)
    capabilities: list[str] | None = None
    context_window: int | None = Field(None, gt=0, le=100_000_000)
    input_cost_per_mtok: float | None = Field(None, ge=0, le=100_000, allow_inf_nan=False)
    output_cost_per_mtok: float | None = Field(None, ge=0, le=100_000, allow_inf_nan=False)
    enabled: StrictBool | None = None

    @field_validator("display_name")
    @classmethod
    def _name(cls, v: str | None) -> str | None:
        if v is None:
            return v
        v = v.strip()
        if not v:
            raise ValueError("display_name must not be blank")
        return v

    @field_validator("capabilities")
    @classmethod
    def _caps(cls, v: list[str] | None) -> list[str] | None:
        return None if v is None else _check_capabilities(v)


_MODEL_NULLABLE = {"context_window", "input_cost_per_mtok", "output_cost_per_mtok"}


@router.get("/models")
def list_models(ctx: Ctx = Depends(current_ctx)):
    ms = ctx.db.scalars(select(AIModel).where(AIModel.workspace_id == ctx.workspace_id).order_by(AIModel.created_at))
    return [{**row(m), "provider_name": m.provider.name, "provider_kind": m.provider.kind} for m in ms]


@router.post("/models")
def create_model(body: ModelIn, ctx: Ctx = Depends(role("admin"))):
    p = _provider(ctx, body.provider_id)
    m = AIModel(workspace_id=ctx.workspace_id, **{**body.model_dump(), "display_name": body.display_name or body.model_id})
    m.provider_id = p.id
    ctx.db.add(m)
    ctx.db.flush()
    ctx.audit("model.create", "model", m.id, model_id=m.model_id)
    ctx.db.commit()
    return row(m)


@router.patch("/models/{model_id}")
def update_model(model_id: str, body: ModelPatch, ctx: Ctx = Depends(role("admin"))):
    m = ctx.db.get(AIModel, model_id)
    if not m or m.workspace_id != ctx.workspace_id:
        raise HTTPException(404, "Model not found")
    data = body.model_dump(exclude_unset=True)
    cleared = sorted(k for k, v in data.items() if v is None and k not in _MODEL_NULLABLE)
    if cleared:
        raise HTTPException(400, f"{', '.join(cleared)} cannot be empty. Leave a field out to keep its current value.")
    for k, v in data.items():
        setattr(m, k, v)
    ctx.audit("model.update", "model", m.id, **data)
    ctx.db.commit()
    return row(m)


# ---------------------------------------------------------------- prompts

class TemplateIn(BaseModel):
    name: str
    description: str = ""
    system_prompt: str = ""
    user_template: str = "{{input}}"
    few_shot: list[dict] = []


class VersionIn(BaseModel):
    system_prompt: str
    user_template: str
    few_shot: list[dict] = []
    notes: str = ""
    tags: list[str] = []


def version_out(v: PromptVersion) -> dict:
    return {**row(v), "variables": template_variables(v.system_prompt, v.user_template)}


@router.get("/projects/{project_id}/prompts")
def list_prompts(project_id: str, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    ts = ctx.db.scalars(select(PromptTemplate).where(PromptTemplate.project_id == project_id).order_by(PromptTemplate.created_at))
    return [{**row(t), "versions": [version_out(v) for v in t.versions]} for t in ts]


@router.post("/projects/{project_id}/prompts")
def create_prompt(project_id: str, body: TemplateIn, ctx: Ctx = Depends(role("engineer"))):
    ctx.project(project_id)
    _json_safe(body.few_shot, "few_shot")
    t = PromptTemplate(project_id=project_id, name=body.name, description=body.description)
    ctx.db.add(t)
    ctx.db.flush()
    v = PromptVersion(template_id=t.id, version=1, system_prompt=body.system_prompt, user_template=body.user_template,
                      few_shot=body.few_shot)
    ctx.db.add(v)
    ctx.audit("prompt.create", "prompt", t.id, name=t.name)
    ctx.db.commit()
    return {**row(t), "versions": [version_out(v)]}


def _template(ctx: Ctx, template_id: str) -> PromptTemplate:
    t = ctx.db.get(PromptTemplate, template_id)
    if not t:
        raise HTTPException(404, "Prompt not found")
    ctx.project(t.project_id)
    return t


@router.post("/prompts/{template_id}/versions")
def new_version(template_id: str, body: VersionIn, ctx: Ctx = Depends(role("engineer"))):
    t = _template(ctx, template_id)
    _json_safe(body.model_dump(), "The prompt version")
    n = (ctx.db.scalar(select(func.max(PromptVersion.version)).where(PromptVersion.template_id == t.id)) or 0) + 1
    v = PromptVersion(template_id=t.id, version=n, **body.model_dump())
    ctx.db.add(v)
    ctx.audit("prompt.version", "prompt", t.id, version=n)
    ctx.db.commit()
    return version_out(v)


@router.patch("/prompt-versions/{version_id}")
def edit_draft(version_id: str, body: VersionIn, ctx: Ctx = Depends(role("engineer"))):
    v = ctx.db.get(PromptVersion, version_id)
    if not v:
        raise HTTPException(404, "Not found")
    _template(ctx, v.template_id)
    if v.status != "draft":
        raise HTTPException(409, "Published versions are immutable. Create a new version instead.")
    _json_safe(body.model_dump(), "The prompt version")
    changed = sorted(k for k, val in body.model_dump().items() if getattr(v, k) != val)
    for k, val in body.model_dump().items():
        setattr(v, k, val)
    ctx.audit("prompt.edit", "prompt_version", v.id, version=v.version, fields=changed)
    ctx.db.commit()
    return version_out(v)


@router.post("/prompt-versions/{version_id}/publish")
def publish_version(version_id: str, ctx: Ctx = Depends(role("engineer"))):
    v = ctx.db.get(PromptVersion, version_id)
    if not v:
        raise HTTPException(404, "Not found")
    _template(ctx, v.template_id)
    if v.status == "draft":
        v.status, v.published_at = "published", utcnow()
        ctx.audit("prompt.publish", "prompt_version", v.id, version=v.version)
        ctx.db.commit()
    return version_out(v)


@router.post("/prompt-versions/{version_id}/archive")
def archive_version(version_id: str, force: bool = False, ctx: Ctx = Depends(role("engineer"))):
    v = ctx.db.get(PromptVersion, version_id)
    if not v:
        raise HTTPException(404, "Not found")
    _template(ctx, v.template_id)
    if v.status == "archived":
        return version_out(v)
    active = list(ctx.db.execute(
        select(Experiment.id, Experiment.name, Experiment.status)
        .join(ExperimentVariant, ExperimentVariant.experiment_id == Experiment.id)
        .join(AIConfiguration, AIConfiguration.id == ExperimentVariant.config_id)
        .where(AIConfiguration.prompt_version_id == v.id, Experiment.status.in_(ACTIVE_EXPERIMENT_STATUSES))
        .distinct()))
    if active and not force:
        names = ", ".join(f"{name} ({status})" for _, name, status in active[:5])
        raise HTTPException(409, f"v{v.version} is used by {len(active)} active experiment(s): {names}. Finish or cancel "
                                 "them first, or an admin can archive with force=true.")
    if active:
        ctx.require("admin")
    previous = v.status
    v.status = "archived"
    ctx.audit("prompt.archive", "prompt_version", v.id, version=v.version, previous_status=previous,
              forced=bool(active), active_experiments=[eid for eid, _, _ in active])
    ctx.db.commit()
    return version_out(v)


# ---------------------------------------------------------------- AI configurations

class ConfigIn(BaseModel):
    name: str
    model_id: str
    prompt_version_id: str
    params: dict = {"temperature": 0.0, "max_tokens": 1024}
    response_format: str = "text"
    output_schema: dict | None = None
    processor: dict = {"strategy": "auto", "version": 1}


def config_out(c: AIConfiguration) -> dict:
    pv = c.prompt_version
    return {**row(c), "model": {"id": c.model.id, "display_name": c.model.display_name, "model_id": c.model.model_id,
                                "provider": c.model.provider.name, "provider_kind": c.model.provider.kind,
                                "capabilities": c.model.capabilities},
            "prompt": {"id": pv.id, "template_id": pv.template_id, "template_name": pv.template.name, "version": pv.version,
                       "status": pv.status}}


@router.get("/projects/{project_id}/configs")
def list_configs(project_id: str, include_archived: bool = False, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    q = select(AIConfiguration).where(AIConfiguration.project_id == project_id)
    if not include_archived:
        q = q.where(AIConfiguration.archived.is_(False))
    return [config_out(c) for c in ctx.db.scalars(q.order_by(AIConfiguration.created_at))]


@router.post("/projects/{project_id}/configs")
def create_config(project_id: str, body: ConfigIn, ctx: Ctx = Depends(role("engineer"))):
    """Configurations are immutable, so they are validated with the same rules as /configs/validate.
    Errors block creation (400); warnings (for example a draft prompt version) are returned with the result."""
    ctx.project(project_id)
    check = validate_config(ctx, project_id, ConfigCheckIn(**body.model_dump()))
    errors = list(check["errors"])
    mt = (body.params or {}).get("max_tokens")
    if isinstance(mt, int) and not isinstance(mt, bool) and mt > MAX_TOKENS_LIMIT and not any("max_tokens" in e for e in errors):
        errors.append(f"max_tokens must be between 1 and {MAX_TOKENS_LIMIT:,}.")
    try:
        json.dumps(body.model_dump(), allow_nan=False)
    except ValueError:
        errors.append("params, output_schema and processor must not contain NaN or Infinity.")
    if errors:
        raise HTTPException(400, {"errors": errors, "warnings": check["warnings"]})
    m = ctx.db.get(AIModel, body.model_id)
    pv = ctx.db.get(PromptVersion, body.prompt_version_id)
    c = AIConfiguration(project_id=project_id, **{**body.model_dump(), "name": body.name.strip()})
    ctx.db.add(c)
    ctx.db.flush()
    ctx.audit("config.create", "config", c.id, model=m.model_id, prompt_version=pv.version)
    ctx.db.commit()
    return {**config_out(c), "warnings": check["warnings"]}


@router.post("/configs/{config_id}/archive")
def archive_config(config_id: str, ctx: Ctx = Depends(role("engineer"))):
    c = ctx.db.get(AIConfiguration, config_id)
    if not c:
        raise HTTPException(404, "Not found")
    ctx.project(c.project_id)
    if not c.archived:
        c.archived = True
        ctx.audit("config.archive", "config", c.id, name=c.name)
        ctx.db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- files

def store_file(ctx: Ctx, filename: str, data: bytes, mime: str | None = None) -> FileObject:
    sha = hashlib.sha256(data).hexdigest()
    existing = ctx.db.scalar(select(FileObject).where(FileObject.workspace_id == ctx.workspace_id, FileObject.sha256 == sha))
    if existing:
        return existing
    mime = mime or mimetypes.guess_type(filename)[0] or "application/octet-stream"
    folder = get_settings().storage_path / ctx.workspace_id
    folder.mkdir(parents=True, exist_ok=True)
    safe = Path(filename).name.replace("/", "_")[:120]
    path = folder / f"{sha[:16]}_{safe}"
    path.write_bytes(data)
    f = FileObject(workspace_id=ctx.workspace_id, filename=safe, mime_type=mime, size=len(data), sha256=sha, path=str(path))
    ctx.db.add(f)
    ctx.db.flush()
    return f


@router.post("/files")
async def upload_file(file: UploadFile = File(...), ctx: Ctx = Depends(role("engineer"))):
    data = await file.read()
    if len(data) > 50 * 1024 * 1024:
        raise HTTPException(413, "File too large (50 MB max)")
    f = store_file(ctx, file.filename or "upload", data, file.content_type)
    ctx.db.commit()
    return row(f, {"path"})


# ---------------------------------------------------------------- datasets

class DatasetIn(BaseModel):
    name: str
    description: str = ""
    input_type: str = "text"


def dataset_out(d: Dataset, db) -> dict:
    return {**row(d), "versions": rows(d.versions)}


@router.get("/projects/{project_id}/datasets")
def list_datasets(project_id: str, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    return [dataset_out(d, ctx.db) for d in ctx.db.scalars(select(Dataset).where(Dataset.project_id == project_id)
                                                            .order_by(Dataset.created_at))]


@router.post("/projects/{project_id}/datasets")
def create_dataset(project_id: str, body: DatasetIn, ctx: Ctx = Depends(role("engineer"))):
    ctx.project(project_id)
    d = Dataset(project_id=project_id, **body.model_dump())
    ctx.db.add(d)
    ctx.db.flush()
    ctx.db.add(DatasetVersion(dataset_id=d.id, version=1))
    ctx.audit("dataset.create", "dataset", d.id, name=d.name)
    ctx.db.commit()
    return dataset_out(d, ctx.db)


def _version(ctx: Ctx, version_id: str) -> DatasetVersion:
    v = ctx.db.get(DatasetVersion, version_id)
    if not v:
        raise HTTPException(404, "Dataset version not found")
    ctx.project(v.dataset.project_id)
    return v


def _hash_input(inp: dict) -> str:
    return hashlib.sha256(json.dumps(inp, sort_keys=True).encode()).hexdigest()


def _check_split(split: Any, where: str = "") -> None:
    if split is not None and split not in SPLITS:
        raise HTTPException(400, f"{where}split must be one of train, dev, test or null (got {split!r}).")


def _add_samples(ctx: Ctx, v: DatasetVersion, items: list[Any], where: list[str] | None = None) -> dict:
    """Validates every item before anything is added, so a bad record never leaves a half-imported version.
    `where` names each item's location (for example "line 3") for error messages."""
    if v.status == "frozen":
        raise HTTPException(409, "This version is frozen. Create a new version to change samples.")
    prepared: list[tuple[dict, dict]] = []
    for i, it in enumerate(items):
        loc = f"{where[i] if where else f'sample {i + 1}'}: "
        if not isinstance(it, dict):
            raise HTTPException(400, f"{loc}each sample must be a JSON object (got {type(it).__name__}).")
        inp = it.get("input")
        if isinstance(inp, str):
            inp = {"type": "text", "text": inp}
        if not isinstance(inp, dict) or not inp:
            raise HTTPException(400, f"{loc}input must be a text string or an object in the universal sample format.")
        meta = it.get("metadata")
        if meta is not None and not isinstance(meta, dict):
            raise HTTPException(400, f"{loc}metadata must be an object.")
        _check_split(it.get("split"), loc)
        _json_safe({"input": inp, "expected_output": it.get("expected_output"), "metadata": meta}, loc.rstrip(": "))
        prepared.append((it, inp))
    existing_ids = set(ctx.db.scalars(select(Sample.external_id).where(Sample.dataset_version_id == v.id)))
    existing_hashes = set(ctx.db.scalars(select(Sample.content_hash).where(Sample.dataset_version_id == v.id)))
    added = dupes = 0
    for i, (it, inp) in enumerate(prepared):
        raw_id = it.get("id") if it.get("id") not in (None, "") else it.get("external_id")
        ext = str(raw_id) if raw_id not in (None, "") else f"s{len(existing_ids) + i + 1:05d}"
        h = _hash_input(inp)
        if ext in existing_ids or h in existing_hashes:
            dupes += 1
            continue
        ctx.db.add(Sample(dataset_version_id=v.id, external_id=ext[:200], input=inp, expected_output=it.get("expected_output"),
                          meta=it.get("metadata") or {}, split=it.get("split"), content_hash=h))
        existing_ids.add(ext)
        existing_hashes.add(h)
        added += 1
    ctx.db.flush()
    v.sample_count = ctx.db.scalar(select(func.count()).select_from(Sample).where(Sample.dataset_version_id == v.id))
    return {"added": added, "duplicates_skipped": dupes, "sample_count": v.sample_count}


def _parse_structured(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except Exception:
        return value


def _cell(value: Any) -> Any:
    """A spreadsheet cell as a JSON-safe value (pandas can produce timestamps, numpy scalars and NaN)."""
    if value is None:
        return None
    if hasattr(value, "item") and not isinstance(value, (str, bytes)):
        try:
            value = value.item()
        except Exception:
            pass
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (str, int, float, bool)):
        return value
    return str(value)


def _cell_id(value: Any) -> str | None:
    value = _cell(value)
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)  # an id column with blanks is read as floats: 7.0 -> "7"
    return str(value).strip()


def _decode(data: bytes, what: str) -> str:
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError as e:
        raise HTTPException(400, f"{what} is not valid UTF-8 text (byte {e.start}).") from None


def _jsonl(text: str, what: str = "") -> tuple[list[dict], list[str]]:
    """Parses JSON Lines; `what` prefixes locations (for example "labels.jsonl line 4")."""
    items: list[dict] = []
    where: list[str] = []
    prefix = f"{what} " if what else ""
    for n, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        loc = f"{prefix}line {n}"
        try:
            rec = json.loads(line)
        except json.JSONDecodeError as e:
            raise HTTPException(400, f"{loc}: invalid JSON ({e.msg}).") from None
        if not isinstance(rec, dict):
            raise HTTPException(400, f"{loc}: each line must be a JSON object.")
        items.append(rec)
        where.append(loc)
    return items, where


@router.post("/dataset-versions/{version_id}/import")
async def import_samples(
    version_id: str,
    file: UploadFile = File(...),
    input_column: str | None = Form(None),
    expected_column: str | None = Form(None),
    id_column: str | None = Form(None),
    metadata_columns: str | None = Form(None),
    ctx: Ctx = Depends(role("engineer")),
):
    """Import JSON / JSONL (universal sample format), CSV / XLSX (column mapping), a ZIP of documents
    (optionally with labels.jsonl mapping file names to expected output), or a single document."""
    v = _version(ctx, version_id)
    if v.status == "frozen":
        raise HTTPException(409, "This version is frozen. Create a new version to change samples.")
    data = await file.read()
    name = (file.filename or "").lower()
    items: list[Any] = []
    where: list[str] = []
    extra: dict[str, Any] = {}
    if name.endswith(".jsonl"):
        items, where = _jsonl(_decode(data, "The file"))
    elif name.endswith(".json"):
        try:
            loaded = json.loads(_decode(data, "The file"))
        except json.JSONDecodeError as e:
            raise HTTPException(400, f"Invalid JSON at line {e.lineno}, column {e.colno}: {e.msg}.") from None
        if isinstance(loaded, dict):
            if "samples" not in loaded:
                raise HTTPException(400, "A JSON file must be a list of samples or an object with a \"samples\" list.")
            loaded = loaded["samples"]
        if not isinstance(loaded, list):
            raise HTTPException(400, "\"samples\" must be a list of sample objects.")
        items, where = loaded, [f"record {i + 1}" for i in range(len(loaded))]
    elif name.endswith((".csv", ".xlsx", ".xls")):
        import pandas as pd

        try:
            if name.endswith(".csv"):
                df = pd.read_csv(io.StringIO(_decode(data, "The CSV file")))
            else:
                df = pd.read_excel(io.BytesIO(data))
        except HTTPException:
            raise
        except ImportError as e:
            raise HTTPException(400, f"This spreadsheet format is not supported here ({e}). Save it as .xlsx or .csv.") from None
        except Exception as e:
            raise HTTPException(400, f"Could not read the spreadsheet: {e}") from None
        df = df.astype(object).where(df.notna(), None)
        df.columns = [str(c) for c in df.columns]
        columns = list(df.columns)
        if not input_column or input_column not in columns:
            raise HTTPException(400, f"Choose the input column. Columns: {columns}")
        for label, col in (("expected", expected_column), ("id", id_column)):
            if col and col not in columns:
                raise HTTPException(400, f"The {label} column {col!r} is not in the file. Columns: {columns}")
        meta_cols = [c.strip() for c in (metadata_columns or "").split(",") if c.strip()]
        missing = [c for c in meta_cols if c not in columns]
        if missing:
            raise HTTPException(400, f"Metadata columns not in the file: {missing}. Columns: {columns}")
        empty = 0
        for n, rec in enumerate(df.to_dict(orient="records"), start=2):  # row 1 is the header
            text = _cell(rec[input_column])
            if text is None or not str(text).strip():
                empty += 1
                continue
            expected = _cell(rec.get(expected_column)) if expected_column else None
            items.append({
                "id": _cell_id(rec.get(id_column)) if id_column else None,
                "input": {"type": "text", "text": str(text)},
                "expected_output": _parse_structured(expected) if expected is not None else None,
                "metadata": {c: _cell(rec[c]) for c in meta_cols if _cell(rec.get(c)) is not None},
            })
            where.append(f"row {n}")
        extra["empty_input_skipped"] = empty
    elif name.endswith(".zip"):
        try:
            zf = zipfile.ZipFile(io.BytesIO(data))
        except zipfile.BadZipFile:
            raise HTTPException(400, "The ZIP file is damaged or not a ZIP archive.") from None
        labels: dict[str, dict] = {}
        if "labels.jsonl" in zf.namelist():
            recs, locs = _jsonl(_decode(zf.read("labels.jsonl"), "labels.jsonl"), "labels.jsonl")
            for rec, loc in zip(recs, locs):
                if not isinstance(rec.get("file"), str) or not rec["file"].strip():
                    raise HTTPException(400, f"{loc}: each label needs a \"file\" name.")
                if rec.get("metadata") is not None and not isinstance(rec["metadata"], dict):
                    raise HTTPException(400, f"{loc}: metadata must be an object.")
                _check_split(rec.get("split"), f"{loc}: ")
                labels[rec["file"]] = rec
        for member in zf.namelist():
            if member.endswith("/") or member == "labels.jsonl" or member.startswith("__MACOSX") or ".." in member:
                continue
            fdata = zf.read(member)
            f = store_file(ctx, Path(member).name, fdata)
            lab = labels.get(member) or labels.get(Path(member).name) or {}
            items.append({"id": lab.get("id") or Path(member).stem,
                          "input": {"type": "document" if not f.mime_type.startswith("image/") else "image",
                                    "mime_type": f.mime_type, "file_id": f.id},
                          "expected_output": lab.get("expected_output"), "metadata": lab.get("metadata") or {},
                          "split": lab.get("split")})
            where.append(member)
    else:
        f = store_file(ctx, file.filename or "document", data, file.content_type)
        items = [{"id": Path(f.filename).stem, "input": {"type": "document", "mime_type": f.mime_type, "file_id": f.id}}]
        where = [f.filename]
    result = {**_add_samples(ctx, v, items, where), **extra}
    ctx.audit("dataset.import", "dataset_version", v.id, filename=file.filename, **result)
    ctx.db.commit()
    return result


class SamplesIn(BaseModel):
    samples: list[Any]


@router.post("/dataset-versions/{version_id}/samples")
def add_samples(version_id: str, body: SamplesIn, ctx: Ctx = Depends(role("engineer"))):
    v = _version(ctx, version_id)
    result = _add_samples(ctx, v, body.samples)
    ctx.audit("dataset.samples_add", "dataset_version", v.id, **result)
    ctx.db.commit()
    return result


@router.get("/dataset-versions/{version_id}/samples")
def list_samples(version_id: str, offset: int = 0, limit: int = 50, q: str | None = None, ctx: Ctx = Depends(current_ctx)):
    v = _version(ctx, version_id)
    query = select(Sample).where(Sample.dataset_version_id == v.id)
    if q:
        query = query.where(Sample.external_id.ilike(f"%{q}%"))
    total = ctx.db.scalar(select(func.count()).select_from(query.subquery()))
    items = ctx.db.scalars(query.order_by(Sample.external_id).offset(offset).limit(min(limit, 500)))
    meta_summary: dict[str, dict[str, int]] = {}
    for m in ctx.db.scalars(select(Sample.meta).where(Sample.dataset_version_id == v.id)):
        for k, val in (m or {}).items():
            if isinstance(val, (str, int, bool)):
                meta_summary.setdefault(k, {})
                meta_summary[k][str(val)] = meta_summary[k].get(str(val), 0) + 1
    return {"version": row(v), "total": total, "items": rows(items), "metadata_summary": meta_summary}


@router.patch("/samples/{sample_id}")
def edit_sample(sample_id: str, body: dict[str, Any], ctx: Ctx = Depends(role("engineer"))):
    s = ctx.db.get(Sample, sample_id)
    if not s:
        raise HTTPException(404, "Not found")
    v = _version(ctx, s.dataset_version_id)
    if v.status == "frozen":
        raise HTTPException(409, "Frozen versions cannot be edited")
    if "split" in body:
        _check_split(body["split"])
    if "metadata" in body and body["metadata"] is not None and not isinstance(body["metadata"], dict):
        raise HTTPException(400, "metadata must be an object.")
    _json_safe({k: body.get(k) for k in ("expected_output", "metadata")}, "The sample")
    changed = []
    for k in ("expected_output", "split"):
        if k in body:
            setattr(s, k, body[k])
            changed.append(k)
    if "metadata" in body:
        s.meta = body["metadata"] or {}
        changed.append("metadata")
    ctx.audit("dataset.sample_edit", "sample", s.id, dataset_version_id=v.id, fields=changed)
    ctx.db.commit()
    return row(s)


@router.delete("/samples/{sample_id}")
def delete_sample(sample_id: str, ctx: Ctx = Depends(role("engineer"))):
    s = ctx.db.get(Sample, sample_id)
    if not s:
        raise HTTPException(404, "Not found")
    v = _version(ctx, s.dataset_version_id)
    if v.status == "frozen":
        raise HTTPException(409, "Frozen versions cannot be edited")
    ext = s.external_id
    ctx.db.delete(s)
    ctx.db.flush()
    v.sample_count = ctx.db.scalar(select(func.count()).select_from(Sample).where(Sample.dataset_version_id == v.id))
    ctx.audit("dataset.sample_delete", "sample", sample_id, dataset_version_id=v.id, external_id=ext)
    ctx.db.commit()
    return {"ok": True}


@router.post("/dataset-versions/{version_id}/freeze")
def freeze_version(version_id: str, ctx: Ctx = Depends(role("engineer"))):
    v = _version(ctx, version_id)
    if v.status == "frozen":
        raise HTTPException(409, f"v{v.version} is already frozen.")
    if v.sample_count == 0:
        raise HTTPException(400, "Add samples before freezing")
    v.status, v.frozen_at = "frozen", utcnow()
    ctx.audit("dataset.freeze", "dataset_version", v.id, samples=v.sample_count)
    ctx.db.commit()
    return row(v)


@router.post("/dataset-versions/{version_id}/new-version")
def branch_version(version_id: str, ctx: Ctx = Depends(role("engineer"))):
    v = _version(ctx, version_id)
    n = (ctx.db.scalar(select(func.max(DatasetVersion.version)).where(DatasetVersion.dataset_id == v.dataset_id)) or 0) + 1
    nv = DatasetVersion(dataset_id=v.dataset_id, version=n, notes=f"Copied from v{v.version}")
    ctx.db.add(nv)
    ctx.db.flush()
    for s in ctx.db.scalars(select(Sample).where(Sample.dataset_version_id == v.id)):
        ctx.db.add(Sample(dataset_version_id=nv.id, external_id=s.external_id, input=s.input, expected_output=s.expected_output,
                          meta=s.meta, split=s.split, content_hash=s.content_hash))
    nv.sample_count = v.sample_count
    ctx.db.commit()
    return row(nv)


@router.get("/dataset-versions/{version_id}/export")
def export_version(version_id: str, ctx: Ctx = Depends(current_ctx)):
    v = _version(ctx, version_id)
    from fastapi.responses import PlainTextResponse

    lines = [json.dumps({"id": s.external_id, "input": s.input, "expected_output": s.expected_output, "metadata": s.meta})
             for s in ctx.db.scalars(select(Sample).where(Sample.dataset_version_id == v.id).order_by(Sample.external_id))]
    return PlainTextResponse("\n".join(lines), media_type="application/x-ndjson",
                             headers={"Content-Disposition": f'attachment; filename="{v.dataset.name}-v{v.version}.jsonl"'})


# ---------------------------------------------------------------- evaluation suites

class SuiteIn(BaseModel):
    name: str
    description: str = ""
    evaluators: list[dict] = Field(default_factory=list)
    policy: dict = {"min_score": 0.0}
    judge_model_id: str | None = None


@router.get("/evaluator-types")
def evaluator_types():
    return [{"type": k, "label": v["label"], "needs_reference": v["needs_reference"]} for k, v in REGISTRY.items()]


@router.get("/projects/{project_id}/suites")
def list_suites(project_id: str, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    return rows(ctx.db.scalars(select(EvaluationSuite).where(EvaluationSuite.project_id == project_id)
                               .order_by(EvaluationSuite.created_at)))


def _validate_suite(ctx: Ctx, project_id: str, body: SuiteIn) -> list[dict]:
    """Same rules as /suites/validate (evaluator configs, judge model in this workspace and enabled).
    Errors block the save with a 400; warnings are returned to the caller."""
    body.judge_model_id = body.judge_model_id or None
    body.name = body.name.strip()
    try:
        json.dumps(body.model_dump(), allow_nan=False)
    except ValueError:
        raise HTTPException(400, {"errors": ["Evaluator configs and the policy must not contain NaN or Infinity."],
                                  "warnings": []}) from None
    check = validate_suite(ctx, project_id, SuiteBody(**body.model_dump()))
    if check["errors"]:
        msgs = [f"{e['evaluator_id']}: {e['message']}" if e.get("evaluator_id") else e["message"] for e in check["errors"]]
        raise HTTPException(400, {"errors": msgs, "warnings": [w["message"] for w in check["warnings"]]})
    for e in body.evaluators:
        if e.get("id") in (None, ""):
            e["id"] = e["type"]
    return check["warnings"]


@router.post("/projects/{project_id}/suites")
def create_suite(project_id: str, body: SuiteIn, ctx: Ctx = Depends(role("engineer"))):
    ctx.project(project_id)
    warnings = _validate_suite(ctx, project_id, body)
    s = EvaluationSuite(project_id=project_id, **body.model_dump())
    ctx.db.add(s)
    ctx.db.flush()
    ctx.audit("suite.create", "suite", s.id, name=s.name)
    ctx.db.commit()
    return {**row(s), "warnings": warnings}


@router.patch("/suites/{suite_id}")
def update_suite(suite_id: str, body: SuiteIn, ctx: Ctx = Depends(role("engineer"))):
    s = ctx.db.get(EvaluationSuite, suite_id)
    if not s:
        raise HTTPException(404, "Not found")
    ctx.project(s.project_id)
    if ctx.db.scalar(select(func.count()).select_from(Experiment).where(Experiment.suite_id == s.id, Experiment.status != "draft")):
        raise HTTPException(409, "This suite is used by a launched experiment. Create a new suite so results stay reproducible.")
    warnings = _validate_suite(ctx, s.project_id, body)
    data = body.model_dump()
    changed = sorted(k for k, v in data.items() if getattr(s, k) != v)
    for k, v in data.items():
        setattr(s, k, v)
    ctx.audit("suite.update", "suite", s.id, name=s.name, fields=changed)
    ctx.db.commit()
    return {**row(s), "warnings": warnings}


# ---------------------------------------------------------------- playground (paired comparison, not an experiment)

class PlaygroundIn(BaseModel):
    config_ids: list[str] = Field(min_length=1, max_length=6)
    input: dict | str
    expected_output: Any = None
    metadata: dict = {}
    suite_id: str | None = None
    save_as_sample_to: str | None = None  # dataset version id


@router.post("/projects/{project_id}/playground")
def playground(project_id: str, body: PlaygroundIn, ctx: Ctx = Depends(role("engineer"))):
    """Runs the same input on every selected configuration. This is a paired comparison for exploration:
    nothing is sent to Flagsmith and it is never counted as experiment evidence."""
    ctx.project(project_id)
    inp = body.input if isinstance(body.input, dict) else {"type": "text", "text": body.input}
    if not inp:
        raise HTTPException(400, "input must be a text string or an object in the universal sample format.")
    _json_safe({"input": inp, "expected_output": body.expected_output, "metadata": body.metadata}, "The playground input")
    from concurrent.futures import ThreadPoolExecutor

    configs = []
    for cid in body.config_ids:
        c = ctx.db.get(AIConfiguration, cid)
        if not c or c.project_id != project_id:
            raise HTTPException(400, f"Configuration {cid} not found")
        configs.append(c)
    if len({c.id for c in configs}) != len(configs):
        raise HTTPException(400, "Each configuration can be selected only once.")
    if body.suite_id:
        suite = ctx.db.get(EvaluationSuite, body.suite_id)
        if not suite or suite.project_id != project_id:
            raise HTTPException(400, f"Evaluation suite {body.suite_id} not found in this project")
    save_to = None
    if body.save_as_sample_to:  # check before spending on model calls
        save_to = _version(ctx, body.save_as_sample_to)
        if save_to.dataset.project_id != project_id:
            raise HTTPException(400, "The dataset version to save to is not in this project")
        if save_to.status == "frozen":
            raise HTTPException(409, "That dataset version is frozen. Create a new version to add samples.")

    def run(cid: str):
        from app.db import SessionLocal

        with SessionLocal() as db:
            c = db.get(AIConfiguration, cid)
            ex = execute(db, c, inp, body.metadata, body.expected_output, db.get(EvaluationSuite, body.suite_id) if body.suite_id else None)
            from app.services.experiments.runner import trace_from_execution

            t = trace_from_execution(ex, project_id=project_id, source="playground", routing="direct",
                                     input_payload=inp, expected_output=body.expected_output, sample_meta=body.metadata)
            db.add(t)
            db.commit()
            return {"config_id": cid, "trace_id": t.id, "status": t.status, "output": ex.parsed_output, "raw_output": ex.raw_output,
                    "latency_ms": ex.latency_ms, "input_tokens": ex.input_tokens, "output_tokens": ex.output_tokens,
                    "cost_usd": ex.cost_usd, "error": ex.error, "eval_results": t.eval_results, "quality_score": t.quality_score}

    with ThreadPoolExecutor(max_workers=len(configs)) as pool:
        results = list(pool.map(run, [c.id for c in configs]))
    saved = None
    if save_to is not None:
        saved = _add_samples(ctx, save_to, [{"input": inp, "expected_output": body.expected_output, "metadata": body.metadata}])
    ctx.audit("playground.run", "project", project_id, config_ids=[c.id for c in configs], suite_id=body.suite_id,
              trace_ids=[r["trace_id"] for r in results], statuses=[r["status"] for r in results],
              saved_to=save_to.id if save_to is not None else None)
    ctx.db.commit()
    return {"paired_comparison": True, "sent_to_flagsmith": False, "results": results, "saved": saved}
