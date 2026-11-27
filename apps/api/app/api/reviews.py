"""Human review queue (blind by default) and trace facets for the request-traces explorer.

Reviews never modify the trace they are about: a reviewer's correction is stored on the review item,
and every decision is appended to the item's history.
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.api.deps import Ctx, current_ctx, role
from app.api.serialize import row
from app.db import utcnow
from app.models import (ROLES, AIConfiguration, Dataset, DatasetVersion, Experiment, ReviewItem, Sample, Trace,
                        User)

router = APIRouter()

FAILURE_REASONS: list[dict[str, str]] = [
    {"key": "wrong_label", "label": "Wrong label / class", "description": "Picked the wrong category or decision."},
    {"key": "incorrect_fact", "label": "Incorrect fact", "description": "States something that is not true for this input."},
    {"key": "hallucination", "label": "Hallucination", "description": "Invents content that is not grounded in the input."},
    {"key": "incomplete", "label": "Incomplete", "description": "Misses required fields or parts of the answer."},
    {"key": "format_error", "label": "Format error", "description": "Output cannot be parsed or has the wrong shape."},
    {"key": "schema_violation", "label": "Schema violation", "description": "Parsed output breaks the output schema."},
    {"key": "instruction_violation", "label": "Ignored instructions", "description": "Did not follow the prompt's rules."},
    {"key": "off_topic", "label": "Off topic", "description": "Answers a different question than the one asked."},
    {"key": "unsafe", "label": "Unsafe or policy issue", "description": "Harmful, biased or policy-violating content."},
    {"key": "tone", "label": "Tone / style", "description": "Correct content but unacceptable tone or style."},
    {"key": "expected_wrong", "label": "Expected output is wrong", "description": "The model is right; the reference label is not."},
    {"key": "other", "label": "Other", "description": "Explain in the note."},
]
FAILURE_KEYS = {f["key"] for f in FAILURE_REASONS}
REVIEW_STATUSES = ("pending", "approved", "rejected")

# Fields that could reveal which model/configuration produced the output. Hidden in blind mode.
_TRACE_BASE = ("id", "experiment_id", "source", "status", "sample_id", "input_payload", "raw_output", "parsed_output",
               "expected_output", "eval_results", "success", "quality_score", "error", "sample_meta", "created_at")
_TRACE_REVEALED = ("variant_key", "config_id", "latency_ms", "input_tokens", "output_tokens", "cost_usd", "identity",
                   "routing")


def _can_reveal(ctx: Ctx) -> bool:
    return ROLES.index(ctx.membership.role) >= ROLES.index("admin")


def _iso(v):
    return v.isoformat() if hasattr(v, "isoformat") else v


def _config_view(c: AIConfiguration | None) -> dict | None:
    if not c:
        return None
    return {"id": c.id, "name": c.name, "model": c.model.display_name, "model_id": c.model.model_id,
            "provider": c.model.provider.name, "prompt_name": c.prompt_version.template.name,
            "prompt_version": c.prompt_version.version}


def _trace_view(ctx: Ctx, t: Trace | None, reveal: bool, cache: dict[str, Any]) -> dict | None:
    if t is None:
        return None
    d = {k: _iso(getattr(t, k)) for k in _TRACE_BASE}
    if reveal:
        d.update({k: getattr(t, k) for k in _TRACE_REVEALED})
        if t.config_id:
            if t.config_id not in cache:
                cache[t.config_id] = _config_view(ctx.db.get(AIConfiguration, t.config_id))
            d["config"] = cache[t.config_id]
        else:
            d["config"] = None
        if t.experiment_id:
            key = f"exp:{t.experiment_id}"
            if key not in cache:
                e = ctx.db.get(Experiment, t.experiment_id)
                cache[key] = e.name if e else None
            d["experiment_name"] = cache[key]
    return d


def _names(ctx: Ctx, ids: set[str]) -> dict[str, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {u.id: u.name for u in ctx.db.scalars(select(User).where(User.id.in_(ids)))}


def review_out(ctx: Ctx, r: ReviewItem, reveal: bool, cache: dict[str, Any] | None = None,
               names: dict[str, str] | None = None) -> dict:
    cache = {} if cache is None else cache
    names = names if names is not None else _names(ctx, {r.reviewer_id} | {h.get("by") for h in (r.history or [])})
    d = row(r)
    d["reviewer_name"] = names.get(r.reviewer_id) if r.reviewer_id else None
    d["history"] = [{**h, "by_name": names.get(h.get("by"))} for h in (r.history or [])]
    d["trace"] = _trace_view(ctx, ctx.db.get(Trace, r.trace_id), reveal, cache)
    d["blind"] = not reveal
    return d


def _review(ctx: Ctx, review_id: str) -> ReviewItem:
    r = ctx.db.get(ReviewItem, review_id)
    if not r:
        raise HTTPException(404, "Review item not found")
    ctx.project(r.project_id)
    return r


def _reveal_flag(ctx: Ctx, reveal: bool) -> bool:
    if reveal and not _can_reveal(ctx):
        raise HTTPException(403, "Only admins can reveal model and configuration names in the review queue "
                                 "(blind review reduces reviewer bias).")
    return reveal


# ---------------------------------------------------------------- queue

@router.get("/review-taxonomy")
def taxonomy(ctx: Ctx = Depends(current_ctx)):
    return {"failure_reasons": FAILURE_REASONS, "statuses": list(REVIEW_STATUSES), "can_reveal": _can_reveal(ctx)}


@router.get("/projects/{project_id}/reviews")
def list_reviews(project_id: str, status: str | None = "pending", experiment_id: str | None = None,
                 reveal: bool = False, offset: int = 0, limit: int = 25, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    reveal = _reveal_flag(ctx, reveal)
    if status in ("", "all"):
        status = None
    if status and status not in REVIEW_STATUSES:
        raise HTTPException(400, "status must be pending, approved, rejected or all")
    if offset < 0 or limit < 1:
        raise HTTPException(400, "offset must be >= 0 and limit >= 1")
    q = select(ReviewItem).where(ReviewItem.project_id == project_id)
    base_counts = select(ReviewItem.status, func.count()).where(ReviewItem.project_id == project_id)
    if experiment_id:
        q = q.join(Trace, Trace.id == ReviewItem.trace_id).where(Trace.experiment_id == experiment_id)
        base_counts = base_counts.join(Trace, Trace.id == ReviewItem.trace_id).where(Trace.experiment_id == experiment_id)
    if status:
        q = q.where(ReviewItem.status == status)
    total = ctx.db.scalar(select(func.count()).select_from(q.subquery()))
    order = (ReviewItem.created_at.asc(),) if status == "pending" else (ReviewItem.reviewed_at.desc().nulls_first(),
                                                                       ReviewItem.created_at.desc())
    items = list(ctx.db.scalars(q.order_by(*order).offset(offset).limit(min(limit, 100))))
    counts = {s: 0 for s in REVIEW_STATUSES}
    counts.update(dict(ctx.db.execute(base_counts.group_by(ReviewItem.status)).all()))
    ids: set[str] = set()
    for r in items:
        ids.add(r.reviewer_id)
        ids.update(h.get("by") for h in (r.history or []))
    names = _names(ctx, ids)
    cache: dict[str, Any] = {}
    return {"total": total, "counts": counts, "blind": not reveal, "can_reveal": _can_reveal(ctx),
            "items": [review_out(ctx, r, reveal, cache, names) for r in items]}


@router.get("/reviews/{review_id}")
def get_review(review_id: str, reveal: bool = False, ctx: Ctx = Depends(current_ctx)):
    r = _review(ctx, review_id)
    return review_out(ctx, r, _reveal_flag(ctx, reveal))


class DecideIn(BaseModel):
    decision: Literal["approve", "reject"]
    corrected_output: Any | None = None
    score: float | None = Field(default=None, ge=0, le=1)
    failure_reason: str | None = None
    note: str = Field(default="", max_length=2000)


@router.post("/reviews/{review_id}/decide")
def decide(review_id: str, body: DecideIn, ctx: Ctx = Depends(role("reviewer"))):
    r = _review(ctx, review_id)
    if body.failure_reason is not None and body.failure_reason not in FAILURE_KEYS:
        raise HTTPException(400, f"failure_reason must be one of: {', '.join(sorted(FAILURE_KEYS))}")
    if body.decision == "reject" and not body.failure_reason:
        raise HTTPException(400, "Rejecting an output needs a failure_reason so failures can be analysed.")
    if body.decision == "approve" and body.failure_reason and body.failure_reason != "expected_wrong":
        raise HTTPException(400, "An approved output cannot carry a failure reason (other than 'expected_wrong').")
    if body.failure_reason == "other" and not body.note.strip():
        raise HTTPException(400, "Explain the failure in the note when the reason is 'other'.")
    if isinstance(body.corrected_output, str) and not body.corrected_output.strip():
        raise HTTPException(400, "corrected_output is empty; omit it to keep the model output as-is.")
    provided = "corrected_output" in body.model_fields_set and body.corrected_output is not None
    new_status = "approved" if body.decision == "approve" else "rejected"
    previous = r.status
    now = utcnow()
    r.status = new_status
    r.corrected_output = body.corrected_output if provided else None
    r.score = body.score
    r.failure_reason = body.failure_reason
    r.reviewer_id = ctx.user.id
    r.reviewed_at = now
    r.history = [*(r.history or []), {
        "action": "decide", "decision": new_status, "previous_status": previous, "score": body.score,
        "failure_reason": body.failure_reason, "corrected": provided, "note": body.note.strip(),
        "by": ctx.user.id, "at": now.isoformat()}]
    ctx.audit("review.decide", "review_item", r.id, decision=new_status, previous_status=previous,
              trace_id=r.trace_id, score=body.score, failure_reason=body.failure_reason, corrected=provided)
    ctx.db.commit()
    return review_out(ctx, r, False)


class ToDatasetIn(BaseModel):
    dataset_version_id: str = Field(min_length=1)


@router.post("/reviews/{review_id}/to-dataset")
def to_dataset(review_id: str, body: ToDatasetIn, ctx: Ctx = Depends(role("reviewer"))):
    from app.api.build import _add_samples  # reuse the dataset module's validation and de-duplication

    r = _review(ctx, review_id)
    if r.status == "pending":
        raise HTTPException(409, "Decide on this review (approve or reject) before adding it to a dataset.")
    v = ctx.db.get(DatasetVersion, body.dataset_version_id)
    if not v:
        raise HTTPException(404, "Dataset version not found")
    ds = ctx.db.get(Dataset, v.dataset_id)
    if not ds or ds.project_id != r.project_id:
        # 404 rather than 400 so ids from other projects or workspaces are indistinguishable from missing ones
        raise HTTPException(404, "Dataset version not found in this review's project.")
    if v.status != "draft":
        raise HTTPException(409, f"{ds.name} v{v.version} is frozen. Create a new draft version to add samples.")
    t = ctx.db.get(Trace, r.trace_id)
    if not t or not t.input_payload:
        raise HTTPException(409, "This trace has no stored input (payload storage may be disabled for the project).")
    if not isinstance(t.input_payload, (dict, str)):
        raise HTTPException(409, "This trace's stored input is not in the universal sample format, so it cannot be "
                                 "added to a dataset.")
    if r.corrected_output is not None:
        expected, origin = r.corrected_output, "corrected"
    elif r.status == "approved":
        expected = t.parsed_output if t.parsed_output is not None else t.raw_output
        origin = "approved_model_output"
        if expected is None:
            raise HTTPException(409, "The model produced no output to keep. Add a corrected output first.")
    else:
        raise HTTPException(409, "A rejected output needs a corrected output before it can become a dataset sample.")
    external_id = f"review_{r.id}"
    meta = {**(t.sample_meta or {}), "source": "human_review", "review_id": r.id, "trace_id": t.id,
            "expected_origin": origin}
    if r.failure_reason:
        meta["failure_reason"] = r.failure_reason
    res = _add_samples(ctx, v, [{"id": external_id, "input": t.input_payload, "expected_output": expected,
                                 "metadata": meta}])
    if not res["added"]:
        raise HTTPException(409, f"This input is already in {ds.name} v{v.version}.")
    sample = ctx.db.scalar(select(Sample).where(Sample.dataset_version_id == v.id, Sample.external_id == external_id))
    now = utcnow()
    r.history = [*(r.history or []), {"action": "added_to_dataset", "dataset_version_id": v.id,
                                      "dataset": f"{ds.name} v{v.version}", "sample_id": sample.id if sample else None,
                                      "expected_origin": origin, "by": ctx.user.id, "at": now.isoformat()}]
    ctx.audit("review.to_dataset", "review_item", r.id, dataset_version_id=v.id, sample_id=sample.id if sample else None,
              expected_origin=origin)
    ctx.db.commit()
    return {"ok": True, "sample_id": sample.id if sample else None, "dataset_version_id": v.id,
            "dataset": ds.name, "version": v.version, "sample_count": v.sample_count, "expected_origin": origin}


class QueueIn(BaseModel):
    reason: str = Field(default="manually queued", min_length=1, max_length=200)


@router.post("/traces/{trace_id}/review")
def queue_trace(trace_id: str, body: QueueIn | None = None, ctx: Ctx = Depends(role("reviewer"))):
    t = ctx.db.get(Trace, trace_id)
    if not t:
        raise HTTPException(404, "Trace not found")
    ctx.project(t.project_id)
    existing = ctx.db.scalar(select(ReviewItem).where(ReviewItem.trace_id == t.id, ReviewItem.status == "pending"))
    if existing:
        raise HTTPException(409, {"message": "This trace is already waiting in the review queue.",
                                  "review_id": existing.id})
    reason = (body.reason if body else "manually queued").strip() or "manually queued"
    now = utcnow()
    r = ReviewItem(project_id=t.project_id, trace_id=t.id, reason=reason, status="pending", created_at=now,
                   history=[{"action": "queued", "reason": reason, "by": ctx.user.id, "at": now.isoformat()}])
    ctx.db.add(r)
    ctx.db.flush()
    ctx.audit("review.queue", "review_item", r.id, trace_id=t.id, reason=reason)
    ctx.db.commit()
    return review_out(ctx, r, False)


# ---------------------------------------------------------------- trace facets (filters for the traces explorer)

@router.get("/projects/{project_id}/traces/facets")
def trace_facets(project_id: str, ctx: Ctx = Depends(current_ctx)):
    ctx.project(project_id)
    base = Trace.project_id == project_id

    def grouped(col):
        return [{"value": v, "count": n} for v, n in ctx.db.execute(
            select(col, func.count()).where(base, col.isnot(None)).group_by(col).order_by(func.count().desc())).all()]

    exp_counts = dict(ctx.db.execute(select(Trace.experiment_id, func.count()).where(base, Trace.experiment_id.isnot(None))
                                     .group_by(Trace.experiment_id)).all())
    exps = {e.id: e for e in ctx.db.scalars(select(Experiment).where(Experiment.id.in_(list(exp_counts))))} if exp_counts else {}
    cfg_counts = dict(ctx.db.execute(select(Trace.config_id, func.count()).where(base, Trace.config_id.isnot(None))
                                     .group_by(Trace.config_id)).all())
    cfgs = {c.id: c for c in ctx.db.scalars(select(AIConfiguration).where(AIConfiguration.id.in_(list(cfg_counts))))} \
        if cfg_counts else {}
    models: dict[str, dict] = {}
    configs = []
    for cid, n in sorted(cfg_counts.items(), key=lambda kv: -kv[1]):
        c = cfgs.get(cid)
        cv = _config_view(c)
        configs.append({"value": cid, "count": n, "name": cv["name"] if cv else cid, "model": cv["model"] if cv else None})
        if c:
            m = models.setdefault(c.model_id, {"value": c.model_id, "name": c.model.display_name,
                                               "provider": c.model.provider.name, "count": 0, "config_ids": []})
            m["count"] += n
            m["config_ids"].append(cid)
    total = ctx.db.scalar(select(func.count()).select_from(Trace).where(base))
    return {
        "total": total,
        "statuses": grouped(Trace.status),
        "sources": grouped(Trace.source),
        "variants": grouped(Trace.variant_key),
        "experiments": [{"value": eid, "count": n, "name": exps[eid].name if eid in exps else eid,
                         "status": exps[eid].status if eid in exps else None}
                        for eid, n in sorted(exp_counts.items(), key=lambda kv: -kv[1])],
        "configs": configs,
        "models": sorted(models.values(), key=lambda m: -m["count"]),
    }
