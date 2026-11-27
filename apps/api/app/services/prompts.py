"""Prompt rendering: {{variable}} templates + few-shot examples -> chat messages."""

from __future__ import annotations

import json
import re
from typing import Any

from app.services.processors import ProcessedInput

VAR_RE = re.compile(r"{{\s*([a-zA-Z0-9_.]+)\s*}}")
THINK_RE = re.compile(r"<think>.*?</think>", re.S | re.I)


def template_variables(*templates: str) -> list[str]:
    seen: list[str] = []
    for t in templates:
        for m in VAR_RE.findall(t or ""):
            if m not in seen:
                seen.append(m)
    return seen


def _lookup(ctx: dict[str, Any], path: str) -> Any:
    cur: Any = ctx
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            return None
    return cur


def render(template: str, ctx: dict[str, Any]) -> str:
    def sub(m: re.Match) -> str:
        v = _lookup(ctx, m.group(1))
        if v is None:
            return ""
        return v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)

    return VAR_RE.sub(sub, template or "")


def build_context(processed: ProcessedInput, sample_input: dict[str, Any], metadata: dict[str, Any] | None,
                  output_schema: dict | None, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    ctx: dict[str, Any] = {
        "input": processed.text,
        "input_data": processed.text,
        "metadata": metadata or {},
        "output_schema": json.dumps(output_schema, indent=2) if output_schema else "",
    }
    structured = sample_input.get("structured_data")
    if isinstance(structured, dict):
        ctx.update({k: v for k, v in structured.items() if k not in ctx})
    if extra:
        ctx.update(extra)
    return ctx


def _as_text(v: Any) -> str:
    """Few-shot values: strings as-is, anything else (dict, list, number, bool) as JSON, never Python repr."""
    return v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)


def build_messages(system_prompt: str, user_template: str, few_shot: list[dict[str, Any]] | None,
                   ctx: dict[str, Any], images: list[str] | None = None) -> list[dict[str, Any]]:
    messages: list[dict[str, Any]] = []
    sys_text = render(system_prompt, ctx).strip()
    if sys_text:
        messages.append({"role": "system", "content": sys_text})
    for ex in few_shot or []:
        if ex.get("input") is not None:
            messages.append({"role": "user", "content": _as_text(ex["input"])})
        if ex.get("output") is not None:
            messages.append({"role": "assistant", "content": _as_text(ex["output"])})
    user_text = render(user_template, ctx)
    if images:
        content: list[dict[str, Any]] = [{"type": "text", "text": user_text}]
        content += [{"type": "image_url", "image_url": {"url": u}} for u in images]
        messages.append({"role": "user", "content": content})
    else:
        messages.append({"role": "user", "content": user_text})
    return messages


def redact_images(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """For trace storage: replace inline images with a placeholder."""
    out = []
    for m in messages:
        if isinstance(m.get("content"), list):
            out.append({**m, "content": [c if c.get("type") == "text" else {"type": "image_url", "image_url": {"url": "[image]"}}
                                         for c in m["content"]]})
        else:
            out.append(m)
    return out


def parse_output(text: str | None, response_format: str) -> tuple[Any, str | None]:
    """Returns (parsed, parse_error). JSON is extracted from fenced blocks if needed."""
    if text is None:
        return None, "no output"
    text = THINK_RE.sub("", text).strip()  # reasoning models may prepend <think>...</think>
    if response_format != "json":
        return text.strip(), None
    s = text.strip()
    fence = re.search(r"```(?:json)?\s*(.*?)```", s, re.S)
    if fence:
        s = fence.group(1).strip()
    try:
        return json.loads(s), None
    except json.JSONDecodeError:
        start, end = s.find("{"), s.rfind("}")
        if start != -1 and end > start:
            try:
                return json.loads(s[start:end + 1]), None
            except json.JSONDecodeError as e:
                return None, f"invalid JSON: {e}"
        return None, "invalid JSON: no object found"
