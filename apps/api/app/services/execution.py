"""Execute one immutable AI configuration on one input and evaluate it. Shared by experiments,
the playground and the gateway. Exactly one primary model call per execution; never switches models."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

from app.models import AIConfiguration, AIModel, EvaluationSuite, Project
from app.services.evaluators import EvalContext, SuiteOutcome, run_suite
from app.services.processors import process_input
from app.services.prompts import build_context, build_messages, parse_output, redact_images
from app.services.providers.llm import call_model


@dataclass
class Execution:
    config_id: str
    ok: bool
    rendered_prompt: list[dict[str, Any]] = field(default_factory=list)
    raw_output: str | None = None
    parsed_output: Any = None
    parse_error: str | None = None
    latency_ms: int | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    cost_usd: float | None = None
    retries: int = 0
    error: str | None = None
    error_type: str | None = None
    timings: dict[str, int] = field(default_factory=dict)
    outcome: SuiteOutcome | None = None
    judge_calls: int = 0
    judge_cost_usd: float | None = None
    input_text: str = ""


def make_judge(db: Session, suite: EvaluationSuite | None):
    if not suite or not suite.judge_model_id:
        return None
    judge_model = db.get(AIModel, suite.judge_model_id)
    if not judge_model:
        return None

    def judge(prompt: str) -> dict[str, Any]:
        r = call_model(judge_model.provider, judge_model, [{"role": "user", "content": prompt}],
                       {"temperature": 0.0, "max_tokens": 300}, json_mode=True)
        return {"ok": r.ok, "text": r.text, "cost_usd": r.cost_usd, "error": r.error}

    return judge


def execute(db: Session, config: AIConfiguration, sample_input: dict[str, Any], metadata: dict[str, Any] | None,
            expected: Any, suite: EvaluationSuite | None, extra_vars: dict[str, Any] | None = None) -> Execution:
    t0 = time.perf_counter()
    ex = Execution(config_id=config.id, ok=False)
    model = config.model
    pv = config.prompt_version
    strategy = (config.processor or {}).get("strategy", "auto")
    project = db.get(Project, config.project_id)
    if project is None:
        ex.error, ex.error_type = "configuration has no project", "InputProcessingError"
        return ex
    try:
        # files are only read from the configuration's own workspace
        processed = process_input(db, sample_input, strategy, workspace_id=project.workspace_id)
    except Exception as e:
        ex.error, ex.error_type = f"input processing failed: {e}", "InputProcessingError"
        return ex
    ex.input_text = processed.text
    images = processed.images if "vision" in (model.capabilities or []) else []
    if processed.modality == "image" and not images:
        ex.error, ex.error_type = "model does not support image input", "CapabilityError"
        return ex
    ctx = build_context(processed, sample_input, metadata, config.output_schema, extra_vars)
    messages = build_messages(pv.system_prompt, pv.user_template, pv.few_shot, ctx, images)
    ex.rendered_prompt = redact_images(messages)
    ex.timings["input_preparation_ms"] = int((time.perf_counter() - t0) * 1000)

    res = call_model(model.provider, model, messages, config.params, json_mode=config.response_format == "json")
    ex.timings["model_ms"] = res.latency_ms
    if res.retries:
        ex.timings["retry_wait_ms"] = max(0, res.wall_ms - res.latency_ms)
    ex.latency_ms, ex.retries = res.latency_ms, res.retries
    ex.input_tokens, ex.output_tokens, ex.cost_usd = res.input_tokens, res.output_tokens, res.cost_usd
    if not res.ok:
        ex.error, ex.error_type = res.error, res.error_type
        return ex
    ex.ok = True
    ex.raw_output = res.text
    ex.parsed_output, ex.parse_error = parse_output(res.text, config.response_format)

    t1 = time.perf_counter()
    if suite is not None:
        ectx = EvalContext(latency_ms=ex.latency_ms, cost_usd=ex.cost_usd, input_text=processed.text,
                           output_schema=config.output_schema, judge=make_judge(db, suite))
        ex.outcome = run_suite(suite.evaluators or [], suite.policy, ex.parsed_output, expected, ectx,
                               output_error=ex.parse_error)
        ex.judge_calls = ectx.judge_calls
        ex.judge_cost_usd = None if ectx.judge_cost_unknown else (ectx.judge_cost_usd if ectx.judge_calls else None)
    ex.timings["evaluation_ms"] = int((time.perf_counter() - t1) * 1000)
    return ex
