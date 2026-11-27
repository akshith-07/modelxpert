"""All ORM models. Every row is scoped to a workspace directly or through its project."""

from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base, new_id, utcnow

Json = dict[str, Any]


def pk(prefix: str):
    return mapped_column(String(40), primary_key=True, default=lambda: new_id(prefix))


def created():
    return mapped_column(DateTime(timezone=True), default=utcnow)


# ---------------------------------------------------------------- accounts

ROLES = ["viewer", "reviewer", "engineer", "admin", "owner"]


class Workspace(Base):
    __tablename__ = "workspaces"
    id: Mapped[str] = pk("ws")
    name: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = created()


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = pk("usr")
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(200))
    password_hash: Mapped[str] = mapped_column(String(300))
    created_at: Mapped[datetime] = created()


class Membership(Base):
    __tablename__ = "memberships"
    __table_args__ = (UniqueConstraint("workspace_id", "user_id"),)
    id: Mapped[str] = pk("mem")
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(20), default="engineer")
    created_at: Mapped[datetime] = created()
    user: Mapped[User] = relationship()


class Project(Base):
    __tablename__ = "projects"
    id: Mapped[str] = pk("prj")
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    slug: Mapped[str] = mapped_column(String(80))
    description: Mapped[str] = mapped_column(Text, default="")
    task_type: Mapped[str] = mapped_column(String(40), default="generation")  # extraction|classification|generation|summarization|qa|other
    input_schema: Mapped[Json | None] = mapped_column(JSON, nullable=True)
    output_schema: Mapped[Json | None] = mapped_column(JSON, nullable=True)
    default_suite_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    budget_usd: Mapped[float | None] = mapped_column(Float, nullable=True)
    data_retention_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    store_payloads: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = created()


# ---------------------------------------------------------------- providers, models, prompts, configurations

class Provider(Base):
    __tablename__ = "providers"
    id: Mapped[str] = pk("prv")
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(40))  # litellm provider prefix: xai, gemini, openai, anthropic, ollama, openai_compatible, ...
    api_key_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    base_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    timeout_s: Mapped[int] = mapped_column(Integer, default=60)
    max_retries: Mapped[int] = mapped_column(Integer, default=2)
    spend_limit_usd: Mapped[float | None] = mapped_column(Float, nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    last_test_status: Mapped[str | None] = mapped_column(String(20), nullable=True)
    last_test_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_test_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = created()


class AIModel(Base):
    __tablename__ = "ai_models"
    id: Mapped[str] = pk("mdl")
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    provider_id: Mapped[str] = mapped_column(ForeignKey("providers.id", ondelete="CASCADE"), index=True)
    model_id: Mapped[str] = mapped_column(String(200))  # provider model identifier, e.g. grok-3-mini
    display_name: Mapped[str] = mapped_column(String(200))
    capabilities: Mapped[list[str]] = mapped_column(JSON, default=lambda: ["text"])  # text, vision, pdf, audio, json_mode, tools
    context_window: Mapped[int | None] = mapped_column(Integer, nullable=True)
    input_cost_per_mtok: Mapped[float | None] = mapped_column(Float, nullable=True)
    output_cost_per_mtok: Mapped[float | None] = mapped_column(Float, nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = created()
    provider: Mapped[Provider] = relationship()


class PromptTemplate(Base):
    __tablename__ = "prompt_templates"
    id: Mapped[str] = pk("ptp")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = created()
    versions: Mapped[list["PromptVersion"]] = relationship(back_populates="template", order_by="PromptVersion.version")


class PromptVersion(Base):
    __tablename__ = "prompt_versions"
    __table_args__ = (UniqueConstraint("template_id", "version"),)
    id: Mapped[str] = pk("pv")
    template_id: Mapped[str] = mapped_column(ForeignKey("prompt_templates.id", ondelete="CASCADE"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    system_prompt: Mapped[str] = mapped_column(Text, default="")
    user_template: Mapped[str] = mapped_column(Text, default="{{input}}")
    few_shot: Mapped[list[Json]] = mapped_column(JSON, default=list)  # [{"input": "...", "output": "..."}]
    status: Mapped[str] = mapped_column(String(20), default="draft")  # draft | published | archived
    notes: Mapped[str] = mapped_column(Text, default="")
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = created()
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    template: Mapped[PromptTemplate] = relationship(back_populates="versions")


class AIConfiguration(Base):
    """Immutable: model + prompt version + parameters. Its id is the value stored in Flagsmith variants."""

    __tablename__ = "ai_configurations"
    id: Mapped[str] = pk("cfg")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    model_id: Mapped[str] = mapped_column(ForeignKey("ai_models.id"), index=True)
    prompt_version_id: Mapped[str] = mapped_column(ForeignKey("prompt_versions.id"), index=True)
    params: Mapped[Json] = mapped_column(JSON, default=lambda: {"temperature": 0.0, "max_tokens": 1024})
    response_format: Mapped[str] = mapped_column(String(20), default="text")  # text | json
    output_schema: Mapped[Json | None] = mapped_column(JSON, nullable=True)
    processor: Mapped[Json] = mapped_column(JSON, default=lambda: {"strategy": "auto", "version": 1})
    archived: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = created()
    model: Mapped[AIModel] = relationship()
    prompt_version: Mapped[PromptVersion] = relationship()


# ---------------------------------------------------------------- data

class FileObject(Base):
    __tablename__ = "files"
    id: Mapped[str] = pk("fil")
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    filename: Mapped[str] = mapped_column(String(400))
    mime_type: Mapped[str] = mapped_column(String(120))
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64), index=True)
    path: Mapped[str] = mapped_column(String(600))
    created_at: Mapped[datetime] = created()


class Dataset(Base):
    __tablename__ = "datasets"
    id: Mapped[str] = pk("dst")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    input_type: Mapped[str] = mapped_column(String(30), default="text")  # text|document|image|structured|audio|mixed
    created_at: Mapped[datetime] = created()
    versions: Mapped[list["DatasetVersion"]] = relationship(back_populates="dataset", order_by="DatasetVersion.version")


class DatasetVersion(Base):
    __tablename__ = "dataset_versions"
    __table_args__ = (UniqueConstraint("dataset_id", "version"),)
    id: Mapped[str] = pk("dsv")
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id", ondelete="CASCADE"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default="draft")  # draft | frozen
    sample_count: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = created()
    frozen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    dataset: Mapped[Dataset] = relationship(back_populates="versions")


class Sample(Base):
    __tablename__ = "samples"
    __table_args__ = (UniqueConstraint("dataset_version_id", "external_id"),)
    id: Mapped[str] = pk("smp")
    dataset_version_id: Mapped[str] = mapped_column(ForeignKey("dataset_versions.id", ondelete="CASCADE"), index=True)
    external_id: Mapped[str] = mapped_column(String(200))
    input: Mapped[Json] = mapped_column(JSON)  # {type, mime_type, file_id, text, structured_data}
    expected_output: Mapped[Any | None] = mapped_column(JSON, nullable=True)
    meta: Mapped[Json] = mapped_column("metadata", JSON, default=dict)  # category, difficulty/complexity, language, tags...
    split: Mapped[str | None] = mapped_column(String(10), nullable=True)
    content_hash: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    created_at: Mapped[datetime] = created()


# ---------------------------------------------------------------- evaluation

class EvaluationSuite(Base):
    __tablename__ = "evaluation_suites"
    id: Mapped[str] = pk("evs")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    # [{"id": "cls", "type": "classification", "config": {...}, "required": true, "weight": 1}]
    evaluators: Mapped[list[Json]] = mapped_column(JSON, default=list)
    # {"min_score": 0.0} — success = all required evaluators passed and weighted score >= min_score
    policy: Mapped[Json] = mapped_column(JSON, default=lambda: {"min_score": 0.0})
    judge_model_id: Mapped[str | None] = mapped_column(ForeignKey("ai_models.id"), nullable=True)
    created_at: Mapped[datetime] = created()


# ---------------------------------------------------------------- experiments

EXPERIMENT_TYPES = ["prompt_vs_prompt", "model_vs_model", "combination"]
EXPERIMENT_STATUSES = ["draft", "validating", "ready", "running", "processing", "analysing", "completed", "cancelled", "failed"]


class Experiment(Base):
    __tablename__ = "experiments"
    id: Mapped[str] = pk("exp")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    slug: Mapped[str] = mapped_column(String(80), unique=True)
    description: Mapped[str] = mapped_column(Text, default="")
    type: Mapped[str] = mapped_column(String(30))
    hypothesis: Mapped[str] = mapped_column(Text)
    mode: Mapped[str] = mapped_column(String(20), default="offline")  # offline | live
    dataset_version_id: Mapped[str | None] = mapped_column(ForeignKey("dataset_versions.id"), nullable=True)
    suite_id: Mapped[str] = mapped_column(ForeignKey("evaluation_suites.id"))
    status: Mapped[str] = mapped_column(String(20), default="draft")
    rollout_pct: Mapped[float] = mapped_column(Float, default=100.0)
    min_effect: Mapped[float | None] = mapped_column(Float, nullable=True)  # minimum meaningful relative lift, e.g. 0.05
    sample_target: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cost_budget_usd: Mapped[float | None] = mapped_column(Float, nullable=True)
    concurrency: Mapped[int] = mapped_column(Integer, default=2)
    guardrails: Mapped[Json] = mapped_column(JSON, default=dict)  # {"latency_ms_max": 5000, "cost_usd_max": 0.01}
    flagsmith: Mapped[Json] = mapped_column(JSON, default=dict)  # feature_id, option ids, metric ids, experiment_id, event names
    preflight: Mapped[Json | None] = mapped_column(JSON, nullable=True)
    progress: Mapped[Json] = mapped_column(JSON, default=dict)
    last_results: Mapped[Json | None] = mapped_column(JSON, nullable=True)
    last_results_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    decision: Mapped[Json | None] = mapped_column(JSON, nullable=True)  # human release decision
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    created_at: Mapped[datetime] = created()
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    variants: Mapped[list["ExperimentVariant"]] = relationship(back_populates="experiment", order_by="ExperimentVariant.position")


class ExperimentVariant(Base):
    __tablename__ = "experiment_variants"
    __table_args__ = (UniqueConstraint("experiment_id", "key"),)
    id: Mapped[str] = pk("var")
    experiment_id: Mapped[str] = mapped_column(ForeignKey("experiments.id", ondelete="CASCADE"), index=True)
    key: Mapped[str] = mapped_column(String(60))
    name: Mapped[str] = mapped_column(String(200))
    config_id: Mapped[str] = mapped_column(ForeignKey("ai_configurations.id"))
    allocation: Mapped[float] = mapped_column(Float)
    is_control: Mapped[bool] = mapped_column(Boolean, default=False)
    position: Mapped[int] = mapped_column(Integer, default=0)
    flagsmith_option_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    experiment: Mapped[Experiment] = relationship(back_populates="variants")
    config: Mapped[AIConfiguration] = relationship()


class Trace(Base):
    __tablename__ = "traces"
    __table_args__ = (UniqueConstraint("project_id", "idempotency_key"),)
    id: Mapped[str] = pk("trc")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    experiment_id: Mapped[str | None] = mapped_column(ForeignKey("experiments.id", ondelete="CASCADE"), nullable=True, index=True)
    deployment_id: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    source: Mapped[str] = mapped_column(String(20))  # experiment | playground | gateway
    routing: Mapped[str | None] = mapped_column(String(30), nullable=True)  # experiment | deployment | kill_switch | override | segment | last_known_good | direct
    variant_key: Mapped[str | None] = mapped_column(String(60), nullable=True, index=True)
    config_id: Mapped[str | None] = mapped_column(ForeignKey("ai_configurations.id"), nullable=True, index=True)
    identity: Mapped[str | None] = mapped_column(String(200), nullable=True, index=True)
    sample_id: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(200), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="pending")  # passed | failed | error | unknown | pending
    input_payload: Mapped[Json | None] = mapped_column(JSON, nullable=True)
    rendered_prompt: Mapped[Json | None] = mapped_column(JSON, nullable=True)
    raw_output: Mapped[str | None] = mapped_column(Text, nullable=True)
    parsed_output: Mapped[Any | None] = mapped_column(JSON, nullable=True)
    expected_output: Mapped[Any | None] = mapped_column(JSON, nullable=True)
    eval_results: Mapped[list[Json]] = mapped_column(JSON, default=list)
    success: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    quality_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    timings: Mapped[Json] = mapped_column(JSON, default=dict)
    input_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    output_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cost_usd: Mapped[float | None] = mapped_column(Float, nullable=True)  # None = unknown, never 0 by default
    retries: Mapped[int] = mapped_column(Integer, default=0)
    judge_calls: Mapped[int] = mapped_column(Integer, default=0)
    judge_cost_usd: Mapped[float | None] = mapped_column(Float, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    sample_meta: Mapped[Json] = mapped_column(JSON, default=dict)
    events_status: Mapped[str] = mapped_column(String(20), default="none")  # none | pending | delivered | failed
    created_at: Mapped[datetime] = created()


class EventOutbox(Base):
    """Every Flagsmith experiment event is written here first, then delivered with retries."""

    __tablename__ = "event_outbox"
    id: Mapped[str] = pk("evt")
    trace_id: Mapped[str | None] = mapped_column(ForeignKey("traces.id", ondelete="CASCADE"), nullable=True, index=True)
    experiment_id: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    identity: Mapped[str] = mapped_column(String(200))
    event: Mapped[str] = mapped_column(String(200))
    value: Mapped[float | None] = mapped_column(Float, nullable=True)
    value_text: Mapped[str | None] = mapped_column(String(200), nullable=True)  # e.g. variant key for exposures
    feature_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    meta: Mapped[Json] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)  # pending | delivered | failed
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = created()
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


# ---------------------------------------------------------------- operate

class Deployment(Base):
    __tablename__ = "deployments"
    id: Mapped[str] = pk("dep")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), unique=True)
    stable_config_id: Mapped[str | None] = mapped_column(ForeignKey("ai_configurations.id"), nullable=True)
    candidate_config_id: Mapped[str | None] = mapped_column(ForeignKey("ai_configurations.id"), nullable=True)
    candidate_pct: Mapped[float] = mapped_column(Float, default=0.0)
    strategy: Mapped[str] = mapped_column(String(20), default="full")  # full | canary | gradual | segment
    kill_switch: Mapped[bool] = mapped_column(Boolean, default=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    live_experiment_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    flagsmith: Mapped[Json] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(20), default="inactive")  # inactive | active | rolling_out | rolled_back
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
    created_at: Mapped[datetime] = created()


class DeploymentEvent(Base):
    __tablename__ = "deployment_events"
    id: Mapped[str] = pk("dpe")
    deployment_id: Mapped[str] = mapped_column(ForeignKey("deployments.id", ondelete="CASCADE"), index=True)
    action: Mapped[str] = mapped_column(String(40))  # request | approve | reject | rollout | rollback | kill_switch_on | kill_switch_off
    actor_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    details: Mapped[Json] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = created()


class ReleaseRequest(Base):
    __tablename__ = "release_requests"
    id: Mapped[str] = pk("rel")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    experiment_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    config_id: Mapped[str] = mapped_column(ForeignKey("ai_configurations.id"))
    strategy: Mapped[str] = mapped_column(String(20), default="canary")
    target_pct: Mapped[float] = mapped_column(Float, default=100.0)
    evidence: Mapped[Json] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending | approved | rejected
    requested_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    decided_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    decision_note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = created()
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ReviewItem(Base):
    __tablename__ = "review_items"
    id: Mapped[str] = pk("rev")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    trace_id: Mapped[str] = mapped_column(ForeignKey("traces.id", ondelete="CASCADE"), index=True)
    reason: Mapped[str] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending | approved | rejected
    corrected_output: Mapped[Any | None] = mapped_column(JSON, nullable=True)
    score: Mapped[float | None] = mapped_column(Float, nullable=True)
    failure_reason: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reviewer_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    history: Mapped[list[Json]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = created()
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AlertRule(Base):
    __tablename__ = "alert_rules"
    id: Mapped[str] = pk("alr")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    metric: Mapped[str] = mapped_column(String(40))  # success_rate | error_rate | p95_latency_ms | avg_cost_usd | event_delivery_failures
    comparator: Mapped[str] = mapped_column(String(4))  # lt | gt
    threshold: Mapped[float] = mapped_column(Float)
    window_minutes: Mapped[int] = mapped_column(Integer, default=60)
    min_requests: Mapped[int] = mapped_column(Integer, default=20)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    webhook_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = created()


class AlertEvent(Base):
    __tablename__ = "alert_events"
    id: Mapped[str] = pk("ale")
    rule_id: Mapped[str] = mapped_column(ForeignKey("alert_rules.id", ondelete="CASCADE"), index=True)
    project_id: Mapped[str] = mapped_column(String(40), index=True)
    value: Mapped[float] = mapped_column(Float)
    message: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default="open")  # open | acknowledged | resolved
    created_at: Mapped[datetime] = created()
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ApiKey(Base):
    __tablename__ = "api_keys"
    id: Mapped[str] = pk("key")
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    prefix: Mapped[str] = mapped_column(String(20), index=True)
    key_hash: Mapped[str] = mapped_column(String(128))
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = created()
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id: Mapped[str] = pk("aud")
    workspace_id: Mapped[str] = mapped_column(String(40), index=True)
    actor_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    action: Mapped[str] = mapped_column(String(80))
    entity_type: Mapped[str] = mapped_column(String(40))
    entity_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    details: Mapped[Json] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = created()
