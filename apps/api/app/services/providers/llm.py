"""Single entry point for model calls, via LiteLLM. Records latency, tokens, cost and retries honestly."""

from __future__ import annotations

import os
import time
from dataclasses import dataclass, field
from typing import Any

os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")  # use the bundled price map; no network fetch at import

import litellm  # noqa: E402

from app.models import AIModel, Provider
from app.security import decrypt_secret

litellm.drop_params = True
litellm.suppress_debug_info = True

TRANSIENT_ERRORS = (
    litellm.exceptions.RateLimitError,
    litellm.exceptions.APIConnectionError,
    litellm.exceptions.Timeout,
    litellm.exceptions.ServiceUnavailableError,
    litellm.exceptions.InternalServerError,
)

LOCAL_PROVIDERS = {"ollama", "ollama_chat"}
# Provider kinds that may legitimately have no API key; LiteLLM still needs a non-empty one for them.
KEYLESS_PROVIDERS = {"openai_compatible", "ollama", "ollama_chat"}
PLACEHOLDER_API_KEY = "modelxpert-no-key"


def _scrub(text: str, key: str | None) -> str:
    """Never echo a provider key back in an error message (errors are stored on traces and shown in the UI)."""
    if key and len(key) >= 4:
        text = text.replace(key, "[redacted]")
    return text


PROVIDER_CATALOG: list[dict[str, Any]] = [
    {"kind": "openai", "label": "OpenAI", "needs_key": True},
    {"kind": "gemini", "label": "Google AI (Gemini)", "needs_key": True},
    {"kind": "anthropic", "label": "Anthropic", "needs_key": True},
    {"kind": "xai", "label": "xAI (Grok)", "needs_key": True},
    {"kind": "deepseek", "label": "DeepSeek", "needs_key": True},
    {"kind": "groq", "label": "Groq", "needs_key": True},
    {"kind": "mistral", "label": "Mistral AI", "needs_key": True},
    {"kind": "openrouter", "label": "OpenRouter", "needs_key": True},
    {"kind": "ollama", "label": "Ollama (local)", "needs_key": False, "default_base_url": "http://localhost:11434"},
    {"kind": "bedrock", "label": "AWS Bedrock", "needs_key": True},
    {"kind": "azure", "label": "Azure OpenAI", "needs_key": True},
    {"kind": "openai_compatible", "label": "Custom (OpenAI-compatible)", "needs_key": False},
]


@dataclass
class LLMResult:
    ok: bool
    text: str | None = None
    latency_ms: int = 0
    input_tokens: int | None = None
    output_tokens: int | None = None
    cost_usd: float | None = None  # None = unknown
    retries: int = 0
    wall_ms: int = 0  # total time including retry back-off (latency_ms is the final attempt only)
    error: str | None = None
    error_type: str | None = None
    raw: dict[str, Any] = field(default_factory=dict)


def litellm_model_name(provider: Provider, model: AIModel) -> str:
    kind = provider.kind
    if kind == "openai_compatible":
        return f"openai/{model.model_id}"
    if kind == "ollama":
        return f"ollama_chat/{model.model_id}"
    return f"{kind}/{model.model_id}"


def _cost(response: Any, provider: Provider, model: AIModel, in_tok: int | None, out_tok: int | None) -> float | None:
    if provider.kind in LOCAL_PROVIDERS:
        return 0.0  # runs on local hardware: no per-token billing
    if model.input_cost_per_mtok is not None and model.output_cost_per_mtok is not None and in_tok is not None and out_tok is not None:
        return (in_tok * model.input_cost_per_mtok + out_tok * model.output_cost_per_mtok) / 1_000_000
    try:
        c = litellm.completion_cost(completion_response=response)
        return float(c) if c else None  # LiteLLM returns 0 when it has no price: treat as unknown
    except Exception:
        return None


def call_model(
    provider: Provider,
    model: AIModel,
    messages: list[dict[str, Any]],
    params: dict[str, Any] | None = None,
    json_mode: bool = False,
) -> LLMResult:
    params = dict(params or {})
    kwargs: dict[str, Any] = {
        "model": litellm_model_name(provider, model),
        "messages": messages,
        "timeout": provider.timeout_s,
        "num_retries": 0,
    }
    for k in ("temperature", "max_tokens", "top_p", "seed", "stop"):
        if params.get(k) is not None:
            kwargs[k] = params[k]
    if params.get("reasoning_effort"):
        kwargs["reasoning_effort"] = params["reasoning_effort"]
    if json_mode and "json_mode" in (model.capabilities or []):
        kwargs["response_format"] = {"type": "json_object"}
    key = decrypt_secret(provider.api_key_enc)
    if key:
        kwargs["api_key"] = key
    elif provider.kind in KEYLESS_PROVIDERS:
        # local / self-hosted OpenAI-compatible servers need no key, but LiteLLM's OpenAI client refuses to
        # start without one ("Missing credentials"), so send an inert placeholder.
        kwargs["api_key"] = PLACEHOLDER_API_KEY
    if provider.base_url:
        kwargs["api_base"] = provider.base_url

    def fail(e: Exception, attempt_start: float, start: float) -> LLMResult:
        return LLMResult(ok=False, latency_ms=int((time.perf_counter() - attempt_start) * 1000), retries=retries,
                         wall_ms=int((time.perf_counter() - start) * 1000),
                         error=_scrub(str(e), key)[:2000], error_type=type(e).__name__)

    retries = 0
    max_retries = max(0, provider.max_retries)
    start = time.perf_counter()
    while True:
        attempt_start = time.perf_counter()
        try:
            resp = litellm.completion(**kwargs)
            latency = int((time.perf_counter() - attempt_start) * 1000)
            text = resp.choices[0].message.content or ""
            usage = getattr(resp, "usage", None)
            in_tok = getattr(usage, "prompt_tokens", None) if usage else None
            out_tok = getattr(usage, "completion_tokens", None) if usage else None
            return LLMResult(
                ok=True, text=text, latency_ms=latency, wall_ms=int((time.perf_counter() - start) * 1000),
                input_tokens=in_tok, output_tokens=out_tok,
                cost_usd=_cost(resp, provider, model, in_tok, out_tok), retries=retries,
            )
        except TRANSIENT_ERRORS as e:
            if retries < max_retries:
                retries += 1
                time.sleep(min(2 ** retries, 20))
                continue
            return fail(e, attempt_start, start)
        except Exception as e:  # non-transient: auth, bad request, unsupported input
            return fail(e, attempt_start, start)


def discover_models(provider: Provider) -> list[str]:
    """Best-effort model discovery. Returns [] when the provider does not support listing."""
    import httpx

    key = decrypt_secret(provider.api_key_enc)
    try:
        if provider.kind == "ollama":
            base = (provider.base_url or "http://localhost:11434").rstrip("/")
            r = httpx.get(f"{base}/api/tags", timeout=5)
            return [m["name"] for m in r.json().get("models", [])]
        urls = {
            "openai": "https://api.openai.com/v1/models",
            "xai": "https://api.x.ai/v1/models",
            "groq": "https://api.groq.com/openai/v1/models",
            "mistral": "https://api.mistral.ai/v1/models",
            "deepseek": "https://api.deepseek.com/models",
            "openrouter": "https://openrouter.ai/api/v1/models",
        }
        if provider.kind == "openai_compatible" and provider.base_url:
            url = provider.base_url.rstrip("/") + "/models"
        elif provider.kind == "gemini":
            r = httpx.get("https://generativelanguage.googleapis.com/v1beta/models", params={"key": key}, timeout=10)
            return [m["name"].split("/", 1)[-1] for m in r.json().get("models", [])
                    if "generateContent" in m.get("supportedGenerationMethods", [])]
        else:
            url = urls.get(provider.kind)
        if not url:
            return []
        r = httpx.get(url, headers={"Authorization": f"Bearer {key}"} if key else {}, timeout=10)
        r.raise_for_status()
        return sorted(m["id"] for m in r.json().get("data", []))
    except Exception:
        return []
