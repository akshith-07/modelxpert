"""Experiment-type rules. Each variant = exactly one model + one prompt (an immutable AI configuration)."""

from __future__ import annotations

import re

from app.models import AIConfiguration

KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,40}$")


def validate_variants(exp_type: str, variants: list[dict], configs: dict[str, AIConfiguration]) -> tuple[list[str], list[str]]:
    """variants: [{key, config_id, allocation, is_control}]. Returns (errors, warnings)."""
    errors: list[str] = []
    warnings: list[str] = []
    if len(variants) < 2:
        errors.append("An experiment needs at least two variants (a control and a challenger).")
    controls = [v for v in variants if v.get("is_control")]
    if len(controls) != 1:
        errors.append("Exactly one variant must be the control.")
    keys = [v.get("key", "") for v in variants]
    if len(set(keys)) != len(keys):
        errors.append("Variant keys must be unique.")
    for k in keys:
        if k == "control" and not any(v["key"] == k and v.get("is_control") for v in variants):
            errors.append('"control" is reserved for the control variant.')
        if not KEY_RE.match(k or ""):
            errors.append(f'Variant key "{k}" must be lowercase letters, digits or underscores, starting with a letter.')
    total = sum(float(v.get("allocation", 0)) for v in variants)
    if abs(total - 100.0) > 0.01:
        errors.append(f"Traffic allocations must total 100% (currently {total:g}%).")
    if any(float(v.get("allocation", 0)) <= 0 for v in variants):
        errors.append("Every variant needs a traffic allocation above 0%.")
    cfg_ids = [v.get("config_id") for v in variants]
    if len(set(cfg_ids)) != len(cfg_ids):
        errors.append("Each variant must use a different AI configuration.")
    missing = [c for c in cfg_ids if c not in configs]
    if missing:
        errors.append(f"Unknown or archived configurations: {', '.join(map(str, missing))}.")
        return errors, warnings
    cfgs = [configs[c] for c in cfg_ids]
    models = {c.model_id for c in cfgs}
    prompts = {c.prompt_version_id for c in cfgs}
    params = {repr(sorted((c.params or {}).items())) for c in cfgs}
    processors = {repr(sorted((c.processor or {}).items())) for c in cfgs}
    if exp_type == "prompt_vs_prompt":
        if len(models) != 1:
            errors.append("Prompt vs Prompt: every variant must use the same model.")
        if len(prompts) != len(cfgs):
            errors.append("Prompt vs Prompt: every variant must use a different prompt version.")
        if len(params) > 1:
            warnings.append("Model parameters differ between variants, so the comparison is not prompt-only.")
    elif exp_type == "model_vs_model":
        if len(prompts) != 1:
            errors.append("Model vs Model: every variant must use the same prompt version.")
        if len(models) != len(cfgs):
            errors.append("Model vs Model: every variant must use a different model.")
        if len(params) > 1:
            warnings.append("Model parameters differ between variants, so the comparison is not model-only.")
    elif exp_type == "combination":
        warnings.append("Model + Prompt combinations measure each complete configuration. They cannot tell you "
                        "whether the model or the prompt caused a difference.")
    else:
        errors.append(f"Unknown experiment type {exp_type}.")
    if len(processors) > 1:
        warnings.append("Input processing differs between variants: preprocessing becomes part of what is being tested.")
    return errors, warnings
