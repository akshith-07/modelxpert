"""Seed a local ModelXpert workspace with providers, models and the example projects.

Idempotent: re-running reuses existing rows. Provider keys are read from .env (XAI_API_KEY, GEMINI_API_KEY,
OPENAI_API_KEY) and stored encrypted. Run from apps/api:

    uv run python ../../scripts/seed.py
"""

from __future__ import annotations

import json
import secrets
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api"))

from sqlalchemy import select  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.db import Base, SessionLocal, engine, utcnow  # noqa: E402
from app.models import (AIConfiguration, AIModel, Dataset, DatasetVersion, EvaluationSuite, FileObject, Membership,  # noqa: E402
                        Project, PromptTemplate, PromptVersion, Provider, Sample, User, Workspace)
from app.security import encrypt_secret, hash_password  # noqa: E402
from app.services.providers.llm import discover_models  # noqa: E402

ENV = ROOT / ".env"

# Preferred models per provider, in order. Only models the provider actually lists are created.
# (model id, capabilities, list price USD per 1M input tokens, per 1M output tokens or None when unknown)
PREFERRED = {
    "groq": [("openai/gpt-oss-20b", ["text", "json_mode"], 0.075, 0.30),
             ("openai/gpt-oss-120b", ["text", "json_mode"], 0.15, 0.60),
             ("qwen/qwen3.8-27b", ["text", "json_mode"], None, None)],
    "xai": [("grok-3-mini", ["text", "json_mode"], None, None), ("grok-4-fast-non-reasoning", ["text", "json_mode", "vision"], None, None),
            ("grok-4-1-fast-non-reasoning", ["text", "json_mode", "vision"], None, None), ("grok-3", ["text", "json_mode"], None, None),
            ("grok-4-fast-reasoning", ["text", "json_mode", "vision"], None, None), ("grok-code-fast-1", ["text", "json_mode"], None, None)],
    "gemini": [("gemini-2.5-flash-lite", ["text", "json_mode", "vision", "pdf"], None, None), ("gemini-2.5-flash", ["text", "json_mode", "vision", "pdf"], None, None)],
    "openai": [("gpt-4.1-mini", ["text", "json_mode", "vision"], None, None), ("gpt-4o-mini", ["text", "json_mode", "vision"], None, None)],
}

TICKET_LABELS = ["billing", "technical_issue", "account_access", "shipping", "refund_request", "feature_request",
                 "cancellation", "general_inquiry"]

ROUTER_V1_SYSTEM = (
    "You route customer support tickets. Reply with exactly one label from this list and nothing else:\n"
    + ", ".join(TICKET_LABELS)
)
ROUTER_V2_SYSTEM = """You are a support-ticket router. Decide which team must act on the customer's main request.

Labels (reply with exactly one, lowercase, nothing else):
- billing: questions or disputes about charges, invoices, prices or fees (not asking for money back)
- technical_issue: the product or service is not working correctly (errors, crashes, slowness, bugs)
- account_access: the customer cannot sign in or recover/manage access to an account
- shipping: delivery status, delays, wrong address, missing items in a delivered order
- refund_request: the customer explicitly wants money back
- feature_request: a suggestion or request for new or changed functionality
- cancellation: the customer wants to stop a subscription, contract or account
- general_inquiry: questions before purchase, policies, hours, availability

Rules: focus on what the customer wants done, not on topics mentioned in passing. Sarcasm and
complaints still need the team that can resolve the actual request."""


def env_get(key: str) -> str:
    for line in ENV.read_text().splitlines():
        if line.startswith(key + "="):
            return line.split("=", 1)[1].strip()
    return ""


def env_set(key: str, value: str) -> None:
    lines = ENV.read_text().splitlines()
    if any(line.startswith(key + "=") for line in lines):
        lines = [f"{key}={value}" if line.startswith(key + "=") else line for line in lines]
    else:
        lines.append(f"{key}={value}")
    ENV.write_text("\n".join(lines) + "\n")


def get_or_create(db, model, defaults: dict | None = None, **filters):
    obj = db.scalar(select(model).filter_by(**filters))
    if obj:
        return obj, False
    obj = model(**filters, **(defaults or {}))
    db.add(obj)
    db.flush()
    return obj, True


def main() -> None:
    Base.metadata.create_all(engine)
    s = get_settings()
    db = SessionLocal()

    email = env_get("MODELXPERT_DEMO_EMAIL") or "owner@modelxpert.test"
    password = env_get("MODELXPERT_DEMO_PASSWORD") or ("Mx-" + secrets.token_urlsafe(12))
    env_set("MODELXPERT_DEMO_EMAIL", email)
    env_set("MODELXPERT_DEMO_PASSWORD", password)
    user, created = get_or_create(db, User, {"name": "Akshith", "password_hash": hash_password(password)}, email=email)
    ws = db.scalar(select(Workspace).join(Membership, Membership.workspace_id == Workspace.id).where(Membership.user_id == user.id))
    if not ws:
        ws = Workspace(name="AI Engineering")
        db.add(ws)
        db.flush()
        db.add(Membership(workspace_id=ws.id, user_id=user.id, role="owner"))

    # providers + models
    models: dict[str, AIModel] = {}
    for kind, name, key, base in [("groq", "Groq", s.groq_api_key, None), ("xai", "xAI (Grok)", s.xai_api_key, None), ("gemini", "Google AI", s.gemini_api_key, None),
                                  ("openai", "OpenAI", s.openai_api_key, None),
                                  ("ollama", "Ollama (local)", None, s.ollama_base_url)]:
        if kind != "ollama" and not key:
            continue
        p, _ = get_or_create(db, Provider, {"name": name, "base_url": base}, workspace_id=ws.id, kind=kind)
        if key:
            p.api_key_enc = encrypt_secret(key)
        available = set(discover_models(p))
        if kind == "ollama":
            prefs = [(m, ["text"], None, None) for m in sorted(available)][:3]
        else:
            prefs = [x for x in PREFERRED.get(kind, []) if not available or x[0] in available]
        for mid, caps, pin, pout in prefs:
            m, _ = get_or_create(db, AIModel, {"display_name": mid.split("/")[-1], "capabilities": caps,
                                               "input_cost_per_mtok": pin, "output_cost_per_mtok": pout},
                                 workspace_id=ws.id, provider_id=p.id, model_id=mid)
            models[mid] = m
        print(f"provider {kind}: {len(available)} models listed, using {[x[0] for x in prefs]}")

    # project: support ticket routing (headline)
    proj, _ = get_or_create(db, Project, {"slug": "support_ticket_routing", "task_type": "classification",
                                          "description": "Route incoming support tickets to the right team."},
                            workspace_id=ws.id, name="Support Ticket Routing")
    tmpl, made = get_or_create(db, PromptTemplate, {"description": "Classify a ticket into one routing label"},
                               project_id=proj.id, name="Ticket router")
    if made:
        db.add(PromptVersion(template_id=tmpl.id, version=1, system_prompt=ROUTER_V1_SYSTEM, user_template="{{input}}",
                             status="published", published_at=utcnow(), notes="Baseline: label list only"))
        db.add(PromptVersion(template_id=tmpl.id, version=2, system_prompt=ROUTER_V2_SYSTEM,
                             user_template="Ticket:\n{{input}}\n\nLabel:", status="published", published_at=utcnow(),
                             notes="Label definitions + focus-on-main-request rule"))
        db.flush()
    suite, _ = get_or_create(db, EvaluationSuite, {
        "description": "Predicted label must equal the verified routing label",
        "evaluators": [{"id": "routing_label", "type": "classification", "required": True,
                        "config": {"labels": TICKET_LABELS}}],
        "policy": {"min_score": 0.0}}, project_id=proj.id, name="Routing accuracy")
    proj.default_suite_id = suite.id
    ds, made = get_or_create(db, Dataset, {"description": "400 synthetic support tickets with verified labels",
                                           "input_type": "text"}, project_id=proj.id, name="Support tickets")
    dv = db.scalar(select(DatasetVersion).where(DatasetVersion.dataset_id == ds.id, DatasetVersion.version == 1))
    if not dv:
        dv = DatasetVersion(dataset_id=ds.id, version=1)
        db.add(dv)
        db.flush()
    if dv.sample_count == 0:
        path = ROOT / "seed" / "support_tickets" / "tickets.jsonl"
        for line in path.read_text().splitlines():
            r = json.loads(line)
            db.add(Sample(dataset_version_id=dv.id, external_id=r["id"], input=r["input"],
                          expected_output=r["expected_output"], meta=r["metadata"]))
        db.flush()
        dv.sample_count = db.scalar(select(__import__("sqlalchemy").func.count()).select_from(Sample)
                                    .where(Sample.dataset_version_id == dv.id))
        dv.status, dv.frozen_at = "frozen", utcnow()
    # configurations: every model x both prompt versions (immutable)
    versions = {v.version: v for v in tmpl.versions}
    for mid, m in models.items():
        for vnum, pv in versions.items():
            get_or_create(db, AIConfiguration, {
                "name": f"{m.display_name} · router v{vnum}",
                "params": {"temperature": 0.0, "max_tokens": 1024, "reasoning_effort": "low"},
                "response_format": "text"}, project_id=proj.id, model_id=m.id, prompt_version_id=pv.id)
    db.commit()
    seed_invoices(db, ws, models)
    seed_meetings(db, ws, models)
    db.commit()
    print(f"seeded workspace {ws.id}; login {email} (password stored in .env as MODELXPERT_DEMO_PASSWORD)")


def _templates(db, proj, name: str, description: str, versions: list[dict]) -> PromptTemplate:
    tmpl, made = get_or_create(db, PromptTemplate, {"description": description}, project_id=proj.id, name=name)
    if made:
        for i, v in enumerate(versions, start=1):
            db.add(PromptVersion(template_id=tmpl.id, version=i, status="published", published_at=utcnow(), **v))
        db.flush()
        db.refresh(tmpl)
    return tmpl


def _frozen_version(db, ds: Dataset) -> DatasetVersion:
    dv = db.scalar(select(DatasetVersion).where(DatasetVersion.dataset_id == ds.id, DatasetVersion.version == 1))
    if not dv:
        dv = DatasetVersion(dataset_id=ds.id, version=1)
        db.add(dv)
        db.flush()
    return dv


def _finish_version(db, dv: DatasetVersion) -> None:
    from sqlalchemy import func

    db.flush()
    dv.sample_count = db.scalar(select(func.count()).select_from(Sample).where(Sample.dataset_version_id == dv.id))
    dv.status, dv.frozen_at = "frozen", utcnow()


INVOICE_SCHEMA = {
    "type": "object",
    "required": ["vendor_name", "invoice_number", "invoice_date", "gstin", "subtotal", "gst_rate", "gst_amount", "freight", "total", "currency"],
    "properties": {
        "vendor_name": {"type": "string"}, "invoice_number": {"type": "string"},
        "invoice_date": {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"},
        "gstin": {"type": "string", "pattern": r"^[0-9]{2}[A-Z0-9]{13}$"},
        "subtotal": {"type": "number"}, "gst_rate": {"type": "number"}, "gst_amount": {"type": "number"},
        "freight": {"type": "number"}, "total": {"type": "number"}, "currency": {"type": "string"},
    },
}

INVOICE_V1 = {"system_prompt": "Extract the invoice details from the document and return them as JSON.",
              "user_template": "{{input}}\n\nReturn JSON with keys: vendor_name, invoice_number, invoice_date, gstin, subtotal, "
                               "gst_rate, gst_amount, freight, total, currency.", "notes": "Baseline: key list only"}
INVOICE_V2 = {"system_prompt": """You extract structured data from Indian GST invoices. Return ONLY a JSON object matching this schema:
{{output_schema}}
Rules:
- invoice_date in ISO format YYYY-MM-DD.
- Amounts are plain numbers without commas or currency symbols.
- gst_amount is the total tax: add CGST and SGST together when the tax is split; use IGST otherwise.
- gst_rate is the overall percentage (CGST% + SGST%, or IGST%).
- freight is 0 when there is no freight or delivery charge.
- total is the grand total / net payable of THIS invoice. Ignore previous balances, bank details and PO references.
- Never invent values: copy the vendor name, invoice number and GSTIN exactly as printed.""",
              "user_template": "Invoice text:\n{{input}}", "notes": "Schema + explicit tax, freight and total rules"}


def seed_invoices(db, ws: Workspace, models: dict[str, AIModel]) -> None:
    import hashlib
    import shutil

    labels_path = ROOT / "seed" / "invoices" / "labels.jsonl"
    if not labels_path.exists():
        print("skip invoices: run scripts/gen_invoices.py first")
        return
    proj, _ = get_or_create(db, Project, {"slug": "invoice_extraction", "task_type": "extraction", "output_schema": INVOICE_SCHEMA,
                                          "description": "Extract structured GST invoice fields from PDF documents."},
                            workspace_id=ws.id, name="Invoice Extraction")
    tmpl = _templates(db, proj, "Invoice extractor", "PDF invoice -> JSON fields", [INVOICE_V1, INVOICE_V2])
    suite, _ = get_or_create(db, EvaluationSuite, {
        "description": "Valid JSON schema and every field correct (amounts within 0.01); GSTIN, invoice number and total are critical",
        "evaluators": [
            {"id": "schema", "type": "json_schema", "required": True, "config": {}},
            {"id": "fields", "type": "field_accuracy", "required": True,
             "config": {"threshold": 0.9, "abs_tol": 0.01, "critical_fields": ["gstin", "invoice_number", "total"]}},
        ], "policy": {"min_score": 0.0}}, project_id=proj.id, name="Invoice field accuracy")
    proj.default_suite_id = suite.id
    ds, _ = get_or_create(db, Dataset, {"description": "120 synthetic GST invoices (3 layouts) with verified fields",
                                        "input_type": "document"}, project_id=proj.id, name="GST invoices")
    dv = _frozen_version(db, ds)
    if dv.sample_count == 0:
        store = get_settings().storage_path / ws.id
        store.mkdir(parents=True, exist_ok=True)
        for line in labels_path.read_text().splitlines():
            r = json.loads(line)
            src = ROOT / "seed" / "invoices" / "files" / r["file"]
            data = src.read_bytes()
            sha = hashlib.sha256(data).hexdigest()
            f = db.scalar(select(FileObject).where(FileObject.workspace_id == ws.id, FileObject.sha256 == sha))
            if not f:
                dest = store / f"{sha[:16]}_{r['file']}"
                shutil.copyfile(src, dest)
                f = FileObject(workspace_id=ws.id, filename=r["file"], mime_type="application/pdf", size=len(data), sha256=sha, path=str(dest))
                db.add(f)
                db.flush()
            db.add(Sample(dataset_version_id=dv.id, external_id=r["id"], expected_output=r["expected_output"], meta=r["metadata"],
                          input={"type": "document", "mime_type": "application/pdf", "file_id": f.id}))
        _finish_version(db, dv)
    versions = {v.version: v for v in tmpl.versions}
    for mid in ("openai/gpt-oss-20b", "openai/gpt-oss-120b"):
        if mid not in models:
            continue
        for vnum, pv in versions.items():
            get_or_create(db, AIConfiguration, {
                "name": f"{models[mid].display_name} · extractor v{vnum}", "response_format": "json", "output_schema": INVOICE_SCHEMA,
                "params": {"temperature": 0.0, "max_tokens": 2048, "reasoning_effort": "low"},
                "processor": {"strategy": "text", "version": 1}}, project_id=proj.id, model_id=models[mid].id, prompt_version_id=pv.id)
    print("seeded project Invoice Extraction")


MEETING_V1 = {"system_prompt": "Summarize the meeting transcript.", "user_template": "{{input}}", "notes": "Baseline: one instruction"}
MEETING_V2 = {"system_prompt": """You write meeting notes for people who missed the meeting. Use this format:
Decisions:
- each final decision, quoting what was decided
Action items:
- owner: task, deadline
Only include final decisions (ignore options that were discussed and rejected) and skip small talk.""",
              "user_template": "Transcript:\n{{input}}", "notes": "Structured decisions + action items with owners and deadlines"}


def seed_meetings(db, ws: Workspace, models: dict[str, AIModel]) -> None:
    path = ROOT / "seed" / "meetings" / "meetings.jsonl"
    if not path.exists():
        print("skip meetings: run scripts/gen_meetings.py first")
        return
    proj, _ = get_or_create(db, Project, {"slug": "meeting_summaries", "task_type": "summarization",
                                          "description": "Summarize meeting transcripts into decisions and action items."},
                            workspace_id=ws.id, name="Meeting Summaries")
    tmpl = _templates(db, proj, "Meeting summarizer", "Transcript -> notes", [MEETING_V1, MEETING_V2])
    judge = models.get("qwen/qwen3.8-27b")
    suite, _ = get_or_create(db, EvaluationSuite, {
        "description": "Mentions the decisions, owners and deadlines (required); an independent judge model rates faithfulness (optional)",
        "evaluators": [
            {"id": "coverage", "type": "keyword_coverage", "required": True, "config": {"threshold": 0.8}},
            {"id": "judge", "type": "llm_judge", "required": False, "weight": 1,
             "config": {"threshold": 0.7, "rubric": "Does the summary state every final decision and every action item with its "
                                                     "owner and deadline, without inventing anything that is not in the transcript?"}},
        ], "policy": {"min_score": 0.0}, "judge_model_id": judge.id if judge else None}, project_id=proj.id, name="Meeting notes quality")
    proj.default_suite_id = suite.id
    ds, _ = get_or_create(db, Dataset, {"description": "120 synthetic meeting transcripts with known decisions and action items",
                                        "input_type": "text"}, project_id=proj.id, name="Meeting transcripts")
    dv = _frozen_version(db, ds)
    if dv.sample_count == 0:
        for line in path.read_text().splitlines():
            r = json.loads(line)
            db.add(Sample(dataset_version_id=dv.id, external_id=r["id"], input=r["input"], expected_output=r["expected_output"],
                          meta=r["metadata"]))
        _finish_version(db, dv)
    versions = {v.version: v for v in tmpl.versions}
    for mid in ("openai/gpt-oss-20b", "openai/gpt-oss-120b"):
        if mid not in models:
            continue
        for vnum, pv in versions.items():
            get_or_create(db, AIConfiguration, {
                "name": f"{models[mid].display_name} · summarizer v{vnum}", "response_format": "text",
                "params": {"temperature": 0.2, "max_tokens": 1500, "reasoning_effort": "low"}},
                project_id=proj.id, model_id=models[mid].id, prompt_version_id=pv.id)
    print("seeded project Meeting Summaries")


if __name__ == "__main__":
    main()
