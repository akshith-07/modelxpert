"""Prompt Studio and AI configuration extensions.

Adds what the Prompt Studio and configuration pages need on top of app/api/build.py:
render previews (no model call), template cloning, branching a new version from any version,
side-by-side line diffs, per-version / per-configuration usage, and configuration validation.
Nothing here calls a model or talks to Flagsmith.
"""

from __future__ import annotations

import difflib
import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select

from app.api.deps import Ctx, current_ctx, role
from app.api.serialize import row
from app.models import (AIConfiguration, AIModel, Dataset, DatasetVersion, Deployment, Experiment, ExperimentVariant,
                        FileObject, PromptTemplate, PromptVersion, ReleaseRequest, Sample, Trace)
from app.services.processors import process_input
from app.services.prompts import _lookup, build_context, build_messages, redact_images, template_variables

router = APIRouter()

PREVIEW_MAX_CHARS = 20_000
PROCESSOR_STRATEGIES = ("auto", "text", "vision")
REASONING_EFFORTS = ("minimal", "low", "medium", "high")
KNOWN_PARAMS = {"temperature", "max_tokens", "top_p", "seed", "reasoning_effort", "stop"}
ACTIVE_EXPERIMENT_STATUSES = {"validating", "ready", "running", "processing", "analysing"}


# ---------------------------------------------------------------- helpers

def _version(ctx: Ctx, version_id: str) -> PromptVersion:
    v = ctx.db.get(PromptVersion, version_id)
    if not v:
        raise HTTPException(404, "Prompt version not found")
    ctx.project(v.template.project_id)
    return v


def _template(ctx: Ctx, template_id: str) -> PromptTemplate:
    t = ctx.db.get(PromptTemplate, template_id)
    if not t:
        raise HTTPException(404, "Prompt template not found")
    ctx.project(t.project_id)
    return t


def _config(ctx: Ctx, config_id: str) -> AIConfiguration:
    c = ctx.db.get(AIConfiguration, config_id)
    if not c:
        raise HTTPException(404, "Configuration not found")
    ctx.project(c.project_id)
    return c


def _version_out(v: PromptVersion) -> dict:
    return {**row(v), "variables": template_variables(v.system_prompt, v.user_template)}


def _next_version_number(ctx: Ctx, template_id: str) -> int:
    return (ctx.db.scalar(select(func.max(PromptVersion.version)).where(PromptVersion.template_id == template_id)) or 0) + 1


def _few_shot_issues(few_shot: list[dict] | None) -> list[str]:
    out: list[str] = []
    for i, ex in enumerate(few_shot or []):
        if not isinstance(ex, dict):
            out.append(f"Few-shot example {i + 1} is not an object with input and output.")
            continue
        if ex.get("input") in (None, ""):
            out.append(f"Few-shot example {i + 1} has no input.")
        if ex.get("output") in (None, ""):
            out.append(f"Few-shot example {i + 1} has no output.")
    return out


def _clip(text: str) -> tuple[str, bool]:
    if len(text) <= PREVIEW_MAX_CHARS:
        return text, False
    return text[:PREVIEW_MAX_CHARS], True


# ---------------------------------------------------------------- templates: rename, clone

class TemplatePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=5000)


@router.patch("/prompts/{template_id}")
def update_template(template_id: str, body: TemplatePatch, ctx: Ctx = Depends(role("engineer"))):
    t = _template(ctx, template_id)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if not changes:
        raise HTTPException(400, "Nothing to update: send name and/or description.")
    if "name" in changes:
        changes["name"] = changes["name"].strip()
        if not changes["name"]:
            raise HTTPException(400, "Name cannot be empty.")
        clash = ctx.db.scalar(select(PromptTemplate.id).where(PromptTemplate.project_id == t.project_id,
                                                              func.lower(PromptTemplate.name) == changes["name"].lower(),
                                                              PromptTemplate.id != t.id))
        if clash:
            raise HTTPException(409, f"A prompt named “{changes['name']}” already exists in this project.")
    for k, val in changes.items():
        setattr(t, k, val)
    ctx.audit("prompt.update", "prompt", t.id, **changes)
    ctx.db.commit()
    return {**row(t), "versions": [_version_out(v) for v in t.versions]}


class CloneIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=5000)
    source_version_id: str | None = None  # default: latest published, else latest version
    project_id: str | None = None  # default: the source template's project (must be in the same workspace)


@router.post("/prompts/{template_id}/clone")
def clone_template(template_id: str, body: CloneIn, ctx: Ctx = Depends(role("engineer"))):
    """Copy one version of a template into a brand-new template (version 1, draft)."""
    t = _template(ctx, template_id)
    target_project = ctx.project(body.project_id) if body.project_id else ctx.project(t.project_id)
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "Name cannot be empty.")
    if ctx.db.scalar(select(PromptTemplate.id).where(PromptTemplate.project_id == target_project.id,
                                                     func.lower(PromptTemplate.name) == name.lower())):
        raise HTTPException(409, f"A prompt named “{name}” already exists in {target_project.name}. Choose another name.")
    if body.source_version_id:
        src = ctx.db.get(PromptVersion, body.source_version_id)
        if not src or src.template_id != t.id:
            raise HTTPException(400, "source_version_id must be a version of this template.")
    else:
        published = [v for v in t.versions if v.status == "published"]
        src = (published or t.versions or [None])[-1]
        if src is None:
            raise HTTPException(400, "This template has no versions to clone.")
    nt = PromptTemplate(project_id=target_project.id, name=name,
                        description=body.description if body.description is not None else t.description)
    ctx.db.add(nt)
    ctx.db.flush()
    nv = PromptVersion(template_id=nt.id, version=1, system_prompt=src.system_prompt, user_template=src.user_template,
                       few_shot=json.loads(json.dumps(src.few_shot or [])), tags=list(src.tags or []),
                       notes=f"Cloned from {t.name} v{src.version}")
    ctx.db.add(nv)
    ctx.db.flush()
    ctx.audit("prompt.clone", "prompt", nt.id, source_template=t.id, source_version=src.id, name=name,
              project_id=target_project.id)
    ctx.db.commit()
    ctx.db.refresh(nt)
    return {**row(nt), "versions": [_version_out(v) for v in nt.versions]}


# ---------------------------------------------------------------- versions: branch

class BranchIn(BaseModel):
    notes: str | None = Field(default=None, max_length=5000)


@router.post("/prompt-versions/{version_id}/new-version")
def branch_version(version_id: str, body: BranchIn | None = None, ctx: Ctx = Depends(role("engineer"))):
    """Create the next draft version of a template, starting from the content of any existing version."""
    src = _version(ctx, version_id)
    n = _next_version_number(ctx, src.template_id)
    nv = PromptVersion(template_id=src.template_id, version=n, system_prompt=src.system_prompt,
                       user_template=src.user_template, few_shot=json.loads(json.dumps(src.few_shot or [])),
                       tags=list(src.tags or []),
                       notes=(body.notes if body and body.notes is not None else f"Based on v{src.version}"))
    ctx.db.add(nv)
    ctx.db.flush()
    ctx.audit("prompt.version", "prompt", src.template_id, version=n, based_on=src.id)
    ctx.db.commit()
    return _version_out(nv)


# ---------------------------------------------------------------- render preview (no model call)

class RenderIn(BaseModel):
    sample_id: str | None = None
    input: str | dict | None = None
    metadata: dict = Field(default_factory=dict)
    variables: dict[str, Any] = Field(default_factory=dict)
    config_id: str | None = None  # use its output schema and processor strategy
    output_schema: dict | None = None
    strategy: str | None = None
    # Unsaved editor content (drafts only).
    system_prompt: str | None = None
    user_template: str | None = None
    few_shot: list[dict] | None = None


@router.post("/prompt-versions/{version_id}/render")
def render_preview(version_id: str, body: RenderIn, ctx: Ctx = Depends(current_ctx)):
    """Render a version into the exact chat messages a model would receive. No model is called and
    nothing is stored or sent to Flagsmith."""
    v = _version(ctx, version_id)
    project_id = v.template.project_id
    overrides = {k: getattr(body, k) for k in ("system_prompt", "user_template", "few_shot") if getattr(body, k) is not None}
    if overrides and v.status != "draft":
        raise HTTPException(409, "Only drafts can be previewed with unsaved changes. Published versions are immutable.")
    if body.sample_id and body.input is not None:
        raise HTTPException(400, "Send either sample_id or input, not both.")

    config = None
    if body.config_id:
        config = _config(ctx, body.config_id)
        if config.project_id != project_id:
            raise HTTPException(400, "The configuration belongs to another project.")
    strategy = body.strategy or ((config.processor or {}).get("strategy") if config else None) or "auto"
    if strategy not in PROCESSOR_STRATEGIES:
        raise HTTPException(400, f"strategy must be one of {', '.join(PROCESSOR_STRATEGIES)}")
    output_schema = body.output_schema if body.output_schema is not None else (config.output_schema if config else None)

    sample_info = None
    expected = None
    metadata = dict(body.metadata or {})
    if body.sample_id:
        s = ctx.db.get(Sample, body.sample_id)
        if not s:
            raise HTTPException(404, "Sample not found")
        dv = ctx.db.get(DatasetVersion, s.dataset_version_id)
        ds = ctx.db.get(Dataset, dv.dataset_id) if dv else None
        if not ds or ds.project_id != project_id:
            raise HTTPException(404, "Sample not found in this project.")
        sample_input = s.input or {}
        metadata = {**(s.meta or {}), **metadata}
        expected = s.expected_output
        sample_info = {"id": s.id, "external_id": s.external_id, "dataset": ds.name, "dataset_version": dv.version}
    elif body.input is not None:
        sample_input = body.input if isinstance(body.input, dict) else {"type": "text", "text": body.input}
    else:
        sample_input = {"type": "text", "text": ""}

    # Free-form inputs may reference an uploaded file; it must belong to this workspace.
    file_id = sample_input.get("file_id")
    if file_id is not None:
        f = ctx.db.get(FileObject, file_id) if isinstance(file_id, str) else None
        if not f or f.workspace_id != ctx.workspace_id:
            raise HTTPException(404, "File not found in this workspace.")

    try:
        processed = process_input(ctx.db, sample_input, strategy)
    except Exception as e:  # unreadable file, unsupported type, ...
        raise HTTPException(422, f"Input processing failed: {e}") from e

    system_prompt = overrides.get("system_prompt", v.system_prompt)
    user_template = overrides.get("user_template", v.user_template)
    few_shot = overrides.get("few_shot", v.few_shot)
    rctx = build_context(processed, sample_input, metadata, output_schema, body.variables or None)
    messages = redact_images(build_messages(system_prompt, user_template, few_shot, rctx, processed.images or None))

    truncated = False
    for m in messages:
        if isinstance(m.get("content"), str):
            m["content"], cut = _clip(m["content"])
            truncated = truncated or cut
        elif isinstance(m.get("content"), list):
            for part in m["content"]:
                if part.get("type") == "text":
                    part["text"], cut = _clip(part["text"])
                    truncated = truncated or cut

    variables = []
    for name in template_variables(system_prompt, user_template):
        val = _lookup(rctx, name)
        source = ("override" if name.split(".")[0] in (body.variables or {}) else
                  "metadata" if name.startswith("metadata") else
                  "input" if name in ("input", "input_data") else
                  "output_schema" if name == "output_schema" else
                  "structured_data" if isinstance(sample_input.get("structured_data"), dict)
                  and name.split(".")[0] in sample_input["structured_data"] else None)
        preview = None
        if val is not None:
            text = val if isinstance(val, str) else json.dumps(val, ensure_ascii=False)
            preview = text[:200]
        variables.append({"name": name, "resolved": val is not None and val != "", "source": source, "preview": preview})

    warnings: list[str] = []
    names = {x["name"] for x in variables}
    structured = sample_input.get("structured_data") if isinstance(sample_input.get("structured_data"), dict) else {}
    if not names & {"input", "input_data"} and not any(n.split(".")[0] in structured for n in names):
        warnings.append("The templates never reference {{input}}, so the sample content is not sent to the model.")
    for x in variables:
        if not x["resolved"]:
            warnings.append(f"{{{{{x['name']}}}}} resolves to an empty value for this input.")
    warnings += _few_shot_issues(few_shot)
    if processed.images:
        warnings.append(f"{len(processed.images)} image(s) would be attached; they are only sent to vision-capable models.")
    if truncated:
        warnings.append(f"Long message content is shortened to {PREVIEW_MAX_CHARS:,} characters in this preview only.")

    chars = sum(len(m["content"]) if isinstance(m["content"], str) else
                sum(len(p.get("text", "")) for p in m["content"] if p.get("type") == "text") for m in messages)
    return {
        "version_id": v.id, "version": v.version, "unsaved_changes": bool(overrides), "strategy": strategy,
        "messages": messages, "variables": variables, "context_keys": sorted(rctx.keys()),
        "input_modality": processed.modality, "image_count": len(processed.images), "character_count": chars,
        "few_shot_count": len(few_shot or []), "sample": sample_info, "expected_output": expected,
        "warnings": warnings, "model_called": False, "sent_to_flagsmith": False,
    }


# ---------------------------------------------------------------- diff

def _lines(text: str | None) -> list[str]:
    return (text or "").splitlines()


def _few_shot_lines(few_shot: list[dict] | None) -> list[str]:
    out: list[str] = []
    for i, ex in enumerate(few_shot or []):
        out.append(f"# Example {i + 1}")
        if isinstance(ex, dict):
            for key in ("input", "output"):
                val = ex.get(key)
                text = val if isinstance(val, str) else json.dumps(val, ensure_ascii=False, indent=2)
                out.append(f"{key}:")
                out += [f"  {line}" for line in (text or "").splitlines()] or ["  "]
        else:
            out.append(json.dumps(ex, ensure_ascii=False))
    return out


def side_by_side(a: list[str], b: list[str]) -> dict:
    rows_: list[dict] = []
    added = removed = changed = 0
    sm = difflib.SequenceMatcher(a=a, b=b, autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                rows_.append({"kind": "same", "left": {"n": i1 + k + 1, "text": a[i1 + k]},
                              "right": {"n": j1 + k + 1, "text": b[j1 + k]}})
        elif tag == "replace":
            n = max(i2 - i1, j2 - j1)
            for k in range(n):
                left = {"n": i1 + k + 1, "text": a[i1 + k]} if i1 + k < i2 else None
                right = {"n": j1 + k + 1, "text": b[j1 + k]} if j1 + k < j2 else None
                kind = "changed" if left and right else ("removed" if left else "added")
                changed += kind == "changed"
                removed += kind == "removed"
                added += kind == "added"
                rows_.append({"kind": kind, "left": left, "right": right})
        elif tag == "delete":
            for k in range(i1, i2):
                removed += 1
                rows_.append({"kind": "removed", "left": {"n": k + 1, "text": a[k]}, "right": None})
        elif tag == "insert":
            for k in range(j1, j2):
                added += 1
                rows_.append({"kind": "added", "left": None, "right": {"n": k + 1, "text": b[k]}})
    return {"rows": rows_, "stats": {"added": added, "removed": removed, "changed": changed},
            "identical": added == removed == changed == 0}


@router.get("/prompt-versions/diff")
def diff_versions(a: str = Query(..., description="Left (older) version id"),
                  b: str = Query(..., description="Right (newer) version id"), ctx: Ctx = Depends(current_ctx)):
    va, vb = _version(ctx, a), _version(ctx, b)
    if va.template.project_id != vb.template.project_id:
        raise HTTPException(400, "Both versions must belong to the same project.")
    fields = {
        "system_prompt": side_by_side(_lines(va.system_prompt), _lines(vb.system_prompt)),
        "user_template": side_by_side(_lines(va.user_template), _lines(vb.user_template)),
        "few_shot": side_by_side(_few_shot_lines(va.few_shot), _few_shot_lines(vb.few_shot)),
    }
    vars_a = template_variables(va.system_prompt, va.user_template)
    vars_b = template_variables(vb.system_prompt, vb.user_template)

    def label(v: PromptVersion) -> dict:
        return {"id": v.id, "template_id": v.template_id, "template_name": v.template.name, "version": v.version,
                "status": v.status, "notes": v.notes, "tags": v.tags or []}

    return {
        "a": label(va), "b": label(vb), "fields": fields,
        "variables": {"added": [x for x in vars_b if x not in vars_a], "removed": [x for x in vars_a if x not in vars_b],
                      "unchanged": [x for x in vars_b if x in vars_a]},
        "tags": {"added": [x for x in (vb.tags or []) if x not in (va.tags or [])],
                 "removed": [x for x in (va.tags or []) if x not in (vb.tags or [])]},
        "identical": all(f["identical"] for f in fields.values()),
    }


# ---------------------------------------------------------------- usage

def _config_usage(ctx: Ctx, configs: list[AIConfiguration]) -> dict:
    ids = [c.id for c in configs]
    if not ids:
        return {"configurations": [], "experiments": [], "deployments": [], "release_requests": []}
    traces: dict[str, dict[str, int]] = {}
    for cid, source, n in ctx.db.execute(select(Trace.config_id, Trace.source, func.count()).where(Trace.config_id.in_(ids))
                                         .group_by(Trace.config_id, Trace.source)):
        traces.setdefault(cid, {})[source] = n
    exps = ctx.db.execute(select(ExperimentVariant, Experiment).join(Experiment, Experiment.id == ExperimentVariant.experiment_id)
                          .where(ExperimentVariant.config_id.in_(ids)).order_by(Experiment.created_at.desc())).all()
    deps = ctx.db.scalars(select(Deployment).where(or_(Deployment.stable_config_id.in_(ids),
                                                       Deployment.candidate_config_id.in_(ids))))
    rels = ctx.db.scalars(select(ReleaseRequest).where(ReleaseRequest.config_id.in_(ids)).order_by(ReleaseRequest.created_at.desc()))
    return {
        "configurations": [{"id": c.id, "name": c.name, "archived": c.archived, "model": c.model.display_name,
                            "provider": c.model.provider.name, "created_at": c.created_at.isoformat(),
                            "traces": {"total": sum(traces.get(c.id, {}).values()), "by_source": traces.get(c.id, {})}}
                           for c in configs],
        "experiments": [{"id": e.id, "name": e.name, "status": e.status, "type": e.type, "variant_key": var.key,
                         "is_control": var.is_control, "allocation": var.allocation, "config_id": var.config_id,
                         "active": e.status in ACTIVE_EXPERIMENT_STATUSES, "created_at": e.created_at.isoformat()}
                        for var, e in exps],
        "deployments": [{"id": d.id, "status": d.status, "strategy": d.strategy, "kill_switch": d.kill_switch,
                         "candidate_pct": d.candidate_pct,
                         "roles": [r for r, cid in (("stable", d.stable_config_id), ("candidate", d.candidate_config_id))
                                   if cid in ids],
                         "config_ids": [cid for cid in (d.stable_config_id, d.candidate_config_id) if cid in ids]}
                        for d in deps],
        "release_requests": [{"id": r.id, "status": r.status, "strategy": r.strategy, "target_pct": r.target_pct,
                              "config_id": r.config_id, "experiment_id": r.experiment_id,
                              "created_at": r.created_at.isoformat()} for r in rels],
    }


@router.get("/prompt-versions/{version_id}/usage")
def version_usage(version_id: str, ctx: Ctx = Depends(current_ctx)):
    """Which configurations, experiments, deployments and release requests reference this prompt version."""
    v = _version(ctx, version_id)
    configs = list(ctx.db.scalars(select(AIConfiguration).where(AIConfiguration.prompt_version_id == v.id)
                                  .order_by(AIConfiguration.created_at)))
    usage = _config_usage(ctx, configs)
    return {"version": {"id": v.id, "version": v.version, "status": v.status, "template_id": v.template_id,
                        "template_name": v.template.name}, **usage}


@router.get("/prompts/{template_id}/usage")
def template_usage(template_id: str, ctx: Ctx = Depends(current_ctx)):
    """Per-version reference counts for a template's version history."""
    t = _template(ctx, template_id)
    out: dict[str, dict] = {v.id: {"configurations": 0, "experiments": 0, "active_experiments": 0, "deployments": 0}
                            for v in t.versions}
    if not out:
        return out
    configs = list(ctx.db.scalars(select(AIConfiguration).where(AIConfiguration.prompt_version_id.in_(list(out)))))
    by_cfg = {c.id: c.prompt_version_id for c in configs}
    for c in configs:
        out[c.prompt_version_id]["configurations"] += 1
    if by_cfg:
        seen: set[tuple[str, str]] = set()
        for cid, eid, status in ctx.db.execute(select(ExperimentVariant.config_id, Experiment.id, Experiment.status)
                                               .join(Experiment, Experiment.id == ExperimentVariant.experiment_id)
                                               .where(ExperimentVariant.config_id.in_(list(by_cfg)))):
            key = (by_cfg[cid], eid)
            if key in seen:
                continue
            seen.add(key)
            out[by_cfg[cid]]["experiments"] += 1
            out[by_cfg[cid]]["active_experiments"] += status in ACTIVE_EXPERIMENT_STATUSES
        for d in ctx.db.scalars(select(Deployment).where(or_(Deployment.stable_config_id.in_(list(by_cfg)),
                                                             Deployment.candidate_config_id.in_(list(by_cfg))))):
            for pv in {by_cfg[c] for c in (d.stable_config_id, d.candidate_config_id) if c in by_cfg}:
                out[pv]["deployments"] += 1
    return out


@router.get("/configs/{config_id}/usage")
def config_usage(config_id: str, ctx: Ctx = Depends(current_ctx)):
    c = _config(ctx, config_id)
    usage = _config_usage(ctx, [c])
    pv = c.prompt_version
    return {"config": {"id": c.id, "name": c.name, "archived": c.archived,
                       "prompt": {"id": pv.id, "template_id": pv.template_id, "template_name": pv.template.name,
                                  "version": pv.version, "status": pv.status}},
            "traces": usage["configurations"][0]["traces"],
            "experiments": usage["experiments"], "deployments": usage["deployments"],
            "release_requests": usage["release_requests"]}


# ---------------------------------------------------------------- configuration validation

class ConfigCheckIn(BaseModel):
    name: str = ""
    model_id: str = ""
    prompt_version_id: str = ""
    params: dict = Field(default_factory=lambda: {"temperature": 0.0, "max_tokens": 1024})
    response_format: str = "text"
    output_schema: dict | None = None
    processor: dict = Field(default_factory=lambda: {"strategy": "auto", "version": 1})


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def validate_config(ctx: Ctx, project_id: str, body: ConfigCheckIn) -> dict:
    """Checks a configuration before it is created. Configurations are immutable, so mistakes are caught here."""
    errors: list[str] = []
    warnings: list[str] = []
    name = (body.name or "").strip()
    if not name:
        errors.append("Give the configuration a name.")
    elif len(name) > 200:
        errors.append("Name must be at most 200 characters.")
    elif ctx.db.scalar(select(AIConfiguration.id).where(AIConfiguration.project_id == project_id,
                                                        AIConfiguration.archived.is_(False),
                                                        func.lower(AIConfiguration.name) == name.lower())):
        warnings.append(f"Another active configuration is already named “{name}”. Distinct names make experiment results easier to read.")

    m = ctx.db.get(AIModel, body.model_id) if body.model_id else None
    if not body.model_id:
        errors.append("Choose a model.")
    elif not m or m.workspace_id != ctx.workspace_id:
        errors.append("The selected model was not found in this workspace.")
    else:
        if not m.enabled:
            errors.append(f"Model {m.display_name} is disabled. Enable it in Model Providers first.")
        if not m.provider.enabled:
            errors.append(f"Provider {m.provider.name} is disabled.")
        if m.input_cost_per_mtok is None or m.output_cost_per_mtok is None:
            warnings.append(f"{m.display_name} has no price set, so request cost will be reported as unknown.")

    pv = ctx.db.get(PromptVersion, body.prompt_version_id) if body.prompt_version_id else None
    if not body.prompt_version_id:
        errors.append("Choose a prompt version.")
    elif not pv or pv.template.project_id != project_id:
        errors.append("The selected prompt version was not found in this project.")
    elif pv.status == "archived":
        errors.append(f"{pv.template.name} v{pv.version} is archived. Choose a published version.")
    elif pv.status == "draft":
        warnings.append(f"{pv.template.name} v{pv.version} is a draft. Drafts can still be edited, so results from this "
                        "configuration may not be reproducible. Publish the version first for experiments and releases.")

    p = body.params or {}
    if not isinstance(p, dict):
        errors.append("params must be an object.")
        p = {}
    t = p.get("temperature")
    if t is not None and (not _num(t) or not 0 <= t <= 2):
        errors.append("temperature must be a number between 0 and 2.")
    mt = p.get("max_tokens")
    if mt is not None:
        if not isinstance(mt, int) or isinstance(mt, bool) or mt < 1:
            errors.append("max_tokens must be a whole number of at least 1.")
        elif m and m.context_window and mt > m.context_window:
            errors.append(f"max_tokens ({mt:,}) exceeds the model's context window ({m.context_window:,}).")
        elif mt > 200_000:
            errors.append("max_tokens must be at most 200,000.")
    tp = p.get("top_p")
    if tp is not None and (not _num(tp) or not 0 < tp <= 1):
        errors.append("top_p must be a number greater than 0 and at most 1.")
    seed = p.get("seed")
    if seed is not None and (not isinstance(seed, int) or isinstance(seed, bool)):
        errors.append("seed must be a whole number.")
    re_ = p.get("reasoning_effort")
    if re_ is not None and re_ not in REASONING_EFFORTS:
        errors.append(f"reasoning_effort must be one of {', '.join(REASONING_EFFORTS)}.")
    stop = p.get("stop")
    if stop is not None and not (isinstance(stop, str) or (isinstance(stop, list) and all(isinstance(s, str) for s in stop))):
        errors.append("stop must be a string or a list of strings.")
    unknown = sorted(set(p) - KNOWN_PARAMS)
    if unknown:
        warnings.append(f"Unrecognised parameters are ignored by the model call: {', '.join(unknown)}.")
    if t is not None and _num(t) and t > 0 and seed is None:
        warnings.append("temperature above 0 without a seed: repeated runs may give different outputs.")

    if body.response_format not in ("text", "json"):
        errors.append("response_format must be text or json.")
    elif body.response_format == "json" and m and "json_mode" not in (m.capabilities or []):
        warnings.append(f"{m.display_name} does not list json_mode. JSON will be parsed from free text, which can fail more often.")

    if body.output_schema is not None:
        if not isinstance(body.output_schema, dict):
            errors.append("output_schema must be a JSON object.")
        else:
            try:
                from jsonschema.exceptions import SchemaError
                from jsonschema.validators import validator_for

                validator_for(body.output_schema).check_schema(body.output_schema)
            except SchemaError as e:
                errors.append(f"output_schema is not a valid JSON Schema: {e.message}")
            except Exception as e:  # e.g. a non-string $schema makes the validator lookup fail
                detail = ("$schema must be a URI string" if not isinstance(body.output_schema.get("$schema", ""), str)
                          else str(e))
                errors.append(f"output_schema is not a valid JSON Schema: {detail}")
            if body.response_format != "json":
                warnings.append("An output schema is set but the response format is text. Schema evaluators expect JSON output.")
    if pv and "output_schema" in template_variables(pv.system_prompt, pv.user_template) and not body.output_schema:
        warnings.append("The prompt uses {{output_schema}} but no output schema is set, so it renders empty.")

    proc = body.processor or {}
    strategy = proc.get("strategy", "auto") if isinstance(proc, dict) else None
    if strategy not in PROCESSOR_STRATEGIES:
        errors.append(f"processor.strategy must be one of {', '.join(PROCESSOR_STRATEGIES)}.")
    elif strategy == "vision" and m and "vision" not in (m.capabilities or []):
        errors.append(f"The vision strategy needs a vision-capable model; {m.display_name} does not list vision.")

    duplicate_of = None
    if m and pv:
        for c in ctx.db.scalars(select(AIConfiguration).where(AIConfiguration.project_id == project_id,
                                                              AIConfiguration.archived.is_(False),
                                                              AIConfiguration.model_id == m.id,
                                                              AIConfiguration.prompt_version_id == pv.id)):
            same_proc = (c.processor or {}).get("strategy", "auto") == strategy
            if c.params == p and c.response_format == body.response_format and c.output_schema == body.output_schema and same_proc:
                duplicate_of = {"id": c.id, "name": c.name}
                warnings.append(f"An identical configuration already exists (“{c.name}”). Reuse it instead of creating a copy.")
                break
    return {"ok": not errors, "errors": errors, "warnings": warnings, "duplicate_of": duplicate_of}


@router.post("/projects/{project_id}/configs/validate")
def validate_config_endpoint(project_id: str, body: ConfigCheckIn, ctx: Ctx = Depends(role("engineer"))):
    ctx.project(project_id)
    return validate_config(ctx, project_id, body)
