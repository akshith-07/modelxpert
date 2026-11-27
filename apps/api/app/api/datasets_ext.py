"""Dataset Studio: dataset detail, file inspection before import, sample browsing and detail,
document download, and train/dev/test split assignment.

Complements the dataset endpoints in app/api/build.py (create, import, samples CRUD, freeze,
new version, export); nothing here duplicates those routes.
"""

from __future__ import annotations

import io
import json
import math
import mimetypes
import random
import zipfile
from collections import Counter
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import String, Text, cast, func, or_, select

from app.api.build import _hash_input, _version
from app.api.deps import Ctx, current_ctx, role
from app.api.serialize import row
from app.config import get_settings
from app.models import Dataset, DatasetVersion, Experiment, FileObject, Sample
from app.services.processors import process_input

router = APIRouter(tags=["dataset-studio"])

MAX_INSPECT_BYTES = 50 * 1024 * 1024
PREVIEW_ROWS = 10
TEXT_PREVIEW_CHARS = 20_000
ROW_PREVIEW_CHARS = 160
SPLITS = ("train", "dev", "test")

# Types the browser may render inline. Everything else (HTML, SVG, scripts, ...) is always served
# as an attachment so user-uploaded content can never execute on the application origin.
INLINE_SAFE_MIME = {"image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain"}

ID_HINTS = ("id", "sample_id", "external_id", "uid", "key", "ticket_id")
INPUT_HINTS = ("input", "text", "prompt", "question", "body", "message", "content", "query", "ticket", "description")
EXPECTED_HINTS = ("expected_output", "expected", "label", "answer", "target", "output", "category", "gold", "ground_truth")


# ---------------------------------------------------------------- helpers

def _dataset(ctx: Ctx, dataset_id: str) -> Dataset:
    d = ctx.db.get(Dataset, dataset_id)
    if not d:
        raise HTTPException(404, "Dataset not found")
    ctx.project(d.project_id)  # 404 when the dataset belongs to another workspace
    return d


def _sample(ctx: Ctx, sample_id: str) -> tuple[Sample, DatasetVersion]:
    s = ctx.db.get(Sample, sample_id)
    if not s:
        raise HTTPException(404, "Sample not found")
    return s, _version(ctx, s.dataset_version_id)


def _file_for(ctx: Ctx, file_id: str | None) -> FileObject | None:
    if not file_id:
        return None
    f = ctx.db.get(FileObject, file_id)
    if not f or f.workspace_id != ctx.workspace_id:
        return None
    return f


def _file_out(f: FileObject) -> dict:
    """Public file metadata. Never exposes the storage path."""
    return {"id": f.id, "filename": f.filename, "mime_type": f.mime_type, "size": f.size, "sha256": f.sha256,
            "created_at": f.created_at.isoformat() if f.created_at else None}


def _meta_key(value: Any) -> str | None:
    """String form of a metadata value, matching Postgres' ->> rendering (true/false, 5, text)."""
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return json.dumps(value)
    return None  # lists / objects / null are not summarised


def _meta_dict(meta: Any) -> dict:
    """Sample metadata as a dict. Older imports may have stored a non-object value; treat it as empty."""
    return meta if isinstance(meta, dict) else {}


def _norm_input(inp: Any) -> dict | None:
    """Same normalisation the importer applies before hashing (strings become text inputs)."""
    if isinstance(inp, str):
        return {"type": "text", "text": inp}
    return inp if isinstance(inp, dict) else None


def _short(value: Any, limit: int = ROW_PREVIEW_CHARS) -> str:
    if value is None:
        return ""
    s = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    s = " ".join(s.split())
    return s if len(s) <= limit else s[: limit - 1] + "…"


def _jsonable(v: Any) -> Any:
    """Make pandas / numpy cell values JSON-safe."""
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    if hasattr(v, "item"):
        try:
            return v.item()
        except Exception:
            pass
    if hasattr(v, "isoformat"):
        return v.isoformat()
    if isinstance(v, (str, int, float, bool)):
        return v
    return str(v)


def _detect_format(filename: str) -> str:
    n = filename.lower()
    for ext, fmt in ((".jsonl", "jsonl"), (".json", "json"), (".csv", "csv"), (".xlsx", "xlsx"), (".xls", "xlsx"),
                     (".zip", "zip")):
        if n.endswith(ext):
            return fmt
    return "document"


def _suggest(columns: list[str], hints: tuple[str, ...], exclude: set[str]) -> str | None:
    lower = {c.lower(): c for c in columns if c not in exclude}
    for h in hints:
        if h in lower:
            return lower[h]
    for h in hints:
        for lc, c in lower.items():
            if h in lc:
                return c
    return None


# ---------------------------------------------------------------- dataset detail

def _version_out(ctx: Ctx, v: DatasetVersion) -> dict:
    exps = ctx.db.execute(select(Experiment.id, Experiment.name, Experiment.status)
                          .where(Experiment.dataset_version_id == v.id).order_by(Experiment.created_at)).all()
    return {**row(v), "experiments": [{"id": e.id, "name": e.name, "status": e.status} for e in exps]}


@router.get("/datasets/{dataset_id}")
def get_dataset(dataset_id: str, ctx: Ctx = Depends(current_ctx)):
    d = _dataset(ctx, dataset_id)
    return {**row(d), "versions": [_version_out(ctx, v) for v in d.versions]}


class DatasetPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=5000)


@router.patch("/datasets/{dataset_id}")
def update_dataset(dataset_id: str, body: DatasetPatch, ctx: Ctx = Depends(role("engineer"))):
    d = _dataset(ctx, dataset_id)
    changes = body.model_dump(exclude_none=True)
    if "name" in changes:
        changes["name"] = changes["name"].strip()
        if not changes["name"]:
            raise HTTPException(400, "Dataset name cannot be empty")
    if not changes:
        raise HTTPException(400, "Nothing to update: send a name or description")
    for k, val in changes.items():
        setattr(d, k, val)
    ctx.audit("dataset.update", "dataset", d.id, **changes)
    ctx.db.commit()
    return {**row(d), "versions": [_version_out(ctx, v) for v in d.versions]}


# ---------------------------------------------------------------- version summary

@router.get("/dataset-versions/{version_id}/summary")
def version_summary(version_id: str, ctx: Ctx = Depends(current_ctx)):
    """Counts for the version header: splits, input types, labelled samples and metadata values."""
    v = _version(ctx, version_id)
    splits: Counter[str] = Counter()
    input_types: Counter[str] = Counter()
    labelled = 0
    meta: dict[str, Counter[str]] = {}
    for inp, expected, m, split in ctx.db.execute(
            select(Sample.input, Sample.expected_output, Sample.meta, Sample.split).where(Sample.dataset_version_id == v.id)):
        splits[split or "unassigned"] += 1
        input_types[(inp.get("type") if isinstance(inp, dict) else None) or "text"] += 1
        if expected is not None:
            labelled += 1
        for k, val in _meta_dict(m).items():
            key = _meta_key(val)
            if key is not None:
                meta.setdefault(k, Counter())[key] += 1
    total = sum(splits.values())
    return {
        "version": row(v), "dataset": {"id": v.dataset.id, "name": v.dataset.name},
        "total": total, "labelled": labelled, "unlabelled": total - labelled,
        "splits": dict(splits), "input_types": dict(input_types),
        "metadata_summary": {k: dict(c.most_common()) for k, c in sorted(meta.items())},
    }


# ---------------------------------------------------------------- browse samples

@router.get("/dataset-versions/{version_id}/browse")
def browse_samples(
    version_id: str,
    q: str | None = Query(None, max_length=200, description="Matches sample id, input text and expected output"),
    split: str | None = Query(None, description="train | dev | test | unassigned"),
    meta_key: str | None = Query(None, max_length=100),
    meta_value: str | None = Query(None, max_length=200),
    labelled: bool | None = None,
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    ctx: Ctx = Depends(current_ctx),
):
    """Lightweight, filterable sample rows for the samples table (inputs are truncated previews and
    documents show their file name; open GET /samples/{id} for the full sample)."""
    v = _version(ctx, version_id)
    query = select(Sample).where(Sample.dataset_version_id == v.id)
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.where(or_(Sample.external_id.ilike(like), cast(Sample.input, Text).ilike(like),
                                cast(Sample.expected_output, Text).ilike(like)))
    if split:
        if split == "unassigned":
            query = query.where(Sample.split.is_(None))
        elif split in SPLITS:
            query = query.where(Sample.split == split)
        else:
            raise HTTPException(400, "split must be one of train, dev, test or unassigned")
    if meta_key:
        if meta_value is None:
            raise HTTPException(400, "meta_value is required when filtering by meta_key")
        query = query.where(Sample.meta[meta_key].as_string() == meta_value)
    if labelled is True:
        query = query.where(Sample.expected_output.is_not(None), cast(Sample.expected_output, String) != "null")
    elif labelled is False:
        query = query.where(or_(Sample.expected_output.is_(None), cast(Sample.expected_output, String) == "null"))
    total = ctx.db.scalar(select(func.count()).select_from(query.subquery())) or 0
    items = list(ctx.db.scalars(query.order_by(Sample.external_id).offset(offset).limit(limit)))
    file_ids = {s.input.get("file_id") for s in items if isinstance(s.input, dict) and s.input.get("file_id")}
    files = {f.id: f for f in ctx.db.scalars(select(FileObject).where(FileObject.id.in_(file_ids),
                                                                     FileObject.workspace_id == ctx.workspace_id))} if file_ids else {}
    out = []
    for s in items:
        inp = s.input if isinstance(s.input, dict) else {}
        f = files.get(inp.get("file_id")) if inp.get("file_id") else None
        if inp.get("file_id"):
            preview = f.filename if f else "(file unavailable)"
        elif inp.get("text") is not None:
            preview = _short(inp.get("text"))
        else:
            preview = _short(inp.get("structured_data"))
        out.append({
            "id": s.id, "external_id": s.external_id, "input_type": inp.get("type") or "text",
            "mime_type": inp.get("mime_type") or (f.mime_type if f else None), "input_preview": preview,
            "file": _file_out(f) if f else None, "expected_output": s.expected_output,
            "expected_preview": _short(s.expected_output, 80) if s.expected_output is not None else None,
            "metadata": _meta_dict(s.meta), "split": s.split, "created_at": s.created_at.isoformat() if s.created_at else None,
        })
    return {"version": row(v), "total": total, "offset": offset, "limit": limit, "items": out}


# ---------------------------------------------------------------- sample detail + file download

@router.get("/samples/{sample_id}")
def sample_detail(sample_id: str, ctx: Ctx = Depends(current_ctx)):
    """Full sample with file metadata and a text preview produced by the same input processor
    experiments use (default 'auto' strategy). Raw storage paths are never returned."""
    s, v = _sample(ctx, sample_id)
    inp = s.input if isinstance(s.input, dict) else {}
    f = _file_for(ctx, inp.get("file_id"))
    preview: dict[str, Any] = {"text": None, "truncated": False, "length": 0, "modality": inp.get("type") or "text",
                               "meta": {}, "error": None, "inline_url": None}
    if inp.get("file_id") and not f:
        preview["error"] = "The file for this sample is no longer available."
    else:
        try:
            p = process_input(ctx.db, inp)
            text = p.text or ""
            preview.update(text=text[:TEXT_PREVIEW_CHARS], truncated=len(text) > TEXT_PREVIEW_CHARS, length=len(text),
                           modality=p.modality, meta={k: (list(val) if isinstance(val, tuple) else val)
                                                      for k, val in (p.meta or {}).items()})
        except FileNotFoundError:
            preview["error"] = "The stored file is missing from storage."
        except Exception as e:  # unsupported type, corrupt file, ...
            preview["error"] = f"Could not build a preview: {e}"
    if f and f.mime_type in INLINE_SAFE_MIME:
        preview["inline_url"] = f"/samples/{s.id}/file"
    return {
        **row(s, {"meta", "content_hash"}), "metadata": _meta_dict(s.meta), "content_hash": s.content_hash,
        "metadata_invalid": s.meta is not None and not isinstance(s.meta, dict),
        "version": {"id": v.id, "version": v.version, "status": v.status, "editable": v.status != "frozen"},
        "dataset": {"id": v.dataset.id, "name": v.dataset.name},
        "file": _file_out(f) if f else None, "preview": preview,
    }


@router.get("/samples/{sample_id}/file")
def sample_file(sample_id: str, download: bool = False, ctx: Ctx = Depends(current_ctx)):
    """Stream a sample's document. Scoped to the caller's workspace; unsafe types are always attachments."""
    s, _v = _sample(ctx, sample_id)
    inp = s.input if isinstance(s.input, dict) else {}
    if not inp.get("file_id"):
        raise HTTPException(404, "This sample has no file (its input is inline text or structured data)")
    f = _file_for(ctx, inp.get("file_id"))
    if not f:
        raise HTTPException(404, "File not found")
    storage = get_settings().storage_path.resolve()
    path = Path(f.path).resolve()
    if not path.is_relative_to(storage) or not path.is_file():
        raise HTTPException(404, "The stored file is missing from storage")
    inline = not download and f.mime_type in INLINE_SAFE_MIME
    headers = {"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300"}
    if f.mime_type != "application/pdf":  # a sandbox CSP would stop the browser's PDF viewer
        headers["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
    return FileResponse(path, media_type=f.mime_type or "application/octet-stream", filename=f.filename,
                        content_disposition_type="inline" if inline else "attachment", headers=headers)


# ---------------------------------------------------------------- inspect a file before import

def _existing_keys(ctx: Ctx, v: DatasetVersion) -> tuple[set[str], set[str]]:
    ids = set(ctx.db.scalars(select(Sample.external_id).where(Sample.dataset_version_id == v.id)))
    hashes = set(h for h in ctx.db.scalars(select(Sample.content_hash).where(Sample.dataset_version_id == v.id)) if h)
    return ids, hashes


def _estimate_duplicates(ctx: Ctx, v: DatasetVersion, items: list[tuple[str | None, dict | None]]) -> dict:
    """Mirror the importer's duplicate rule: same external id or same input content (in the version or the file)."""
    ids, hashes = _existing_keys(ctx, v)
    new = dupes = invalid = 0
    for i, (ext, inp) in enumerate(items):
        if inp is None:
            invalid += 1
            continue
        ext = ext or f"s{len(ids) + i + 1:05d}"
        h = _hash_input(inp)
        if ext in ids or h in hashes:
            dupes += 1
            continue
        ids.add(ext)
        hashes.add(h)
        new += 1
    return {"new": new, "duplicates": dupes, "invalid": invalid}


def _inspect_table(ctx: Ctx, v: DatasetVersion, data: bytes, fmt: str, input_column: str | None,
                   id_column: str | None, expected_column: str | None = None,
                   metadata_columns: list[str] | None = None) -> dict:
    import pandas as pd

    try:
        df = pd.read_csv(io.BytesIO(data)) if fmt == "csv" else pd.read_excel(io.BytesIO(data))
    except Exception as e:
        raise HTTPException(400, f"Could not read the {fmt.upper()} file: {e}") from e
    df = df.where(df.notna(), None)
    columns = [str(c) for c in df.columns]
    df.columns = columns
    stats = []
    for c in columns:
        col = df[c]
        non_null = col.dropna()
        stats.append({"name": c, "non_empty": int(non_null.shape[0]), "distinct": int(non_null.astype(str).nunique()),
                      "examples": [_jsonable(x) for x in non_null.astype(str).unique()[:3].tolist()]})
    id_s = _suggest(columns, ID_HINTS, set())
    in_s = _suggest(columns, INPUT_HINTS, {id_s} if id_s else set())
    ex_s = _suggest(columns, EXPECTED_HINTS, {x for x in (id_s, in_s) if x})
    meta_s = [st["name"] for st in stats if st["name"] not in (id_s, in_s, ex_s)
              and 0 < st["distinct"] <= max(20, int(len(df) * 0.05))]
    out: dict[str, Any] = {
        "columns": columns, "column_stats": stats, "row_count": int(len(df)),
        "rows": [{k: _jsonable(val) for k, val in r.items()} for r in df.head(PREVIEW_ROWS).to_dict(orient="records")],
        "suggested_mapping": {"input_column": in_s, "expected_column": ex_s, "id_column": id_s, "metadata_columns": meta_s},
        "duplicates_estimate": None, "mapping_errors": [], "blockers": [],
    }
    if not columns or len(df) == 0:
        out["blockers"].append("The sheet has no data rows.")
    for label, col in (("input_column", input_column), ("id_column", id_column)):
        if col and col not in columns:
            out["mapping_errors"].append(f"{label} '{col}' is not a column. Columns: {', '.join(columns)}")
    for label, col in (("expected_column", expected_column),
                       *(("metadata_columns", m) for m in (metadata_columns or []))):
        if col and col not in columns:
            out["mapping_errors"].append(f"{label} '{col}' is not a column. Columns: {', '.join(columns)}")
    out["blockers"].extend(out["mapping_errors"])
    out["warnings"] = []
    records = df.to_dict(orient="records")

    def empty_cells(col: str) -> int:
        return sum(1 for r in records if _is_blank(r.get(col)))

    # The importer turns an empty input cell into the literal text "nan" and cannot store empty
    # cells in the expected output or metadata columns, so these are reported before importing.
    if input_column and input_column in columns and (n := empty_cells(input_column)):
        out["blockers"].append(f"{n} row(s) have an empty '{input_column}' (input) cell. Fill or remove those rows.")
    for col in [c for c in (expected_column, *(metadata_columns or [])) if c and c in columns]:
        if n := empty_cells(col):
            out["blockers"].append(f"{n} row(s) have an empty '{col}' cell. Empty cells in the expected output and "
                                   "metadata columns cannot be imported yet: fill them or leave the column unmapped.")
    if id_column and id_column in columns and (n := empty_cells(id_column)):
        out["warnings"].append(f"{n} row(s) have an empty '{id_column}' (id) cell; they share the id 'nan' and "
                               "only the first is imported.")
    if input_column and input_column in columns:
        use_id = bool(id_column and id_column in columns)
        items: list[tuple[str | None, dict | None]] = []
        for r in records:
            ext = r.get(id_column) if use_id else None
            items.append((str(ext) if ext else None, {"type": "text", "text": str(r[input_column])}))
        out["duplicates_estimate"] = _estimate_duplicates(ctx, v, items)
    return out


def _is_blank(value: Any) -> bool:
    """None, NaN, NaT or pd.NA (pandas keeps NaN in some columns even after df.where(..., None))."""
    if value is None:
        return True
    import pandas as pd

    try:
        return bool(pd.isna(value))
    except (TypeError, ValueError):  # list-like cell values
        return False


def _inspect_records(ctx: Ctx, v: DatasetVersion, data: bytes, fmt: str) -> dict:
    errors: list[str] = []
    records: list[Any] = []
    try:
        if fmt == "jsonl":
            for n, line in enumerate(data.decode("utf-8-sig").splitlines(), 1):
                if not line.strip():
                    continue
                try:
                    records.append(json.loads(line))
                except json.JSONDecodeError as e:
                    errors.append(f"Line {n}: invalid JSON ({e.msg})")
        else:
            loaded = json.loads(data.decode("utf-8-sig"))
            if isinstance(loaded, list):
                records = loaded
            elif isinstance(loaded, dict) and isinstance(loaded.get("samples"), list):
                records = loaded["samples"]
            else:
                errors.append('Expected a JSON array of samples or an object with a "samples" array')
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise HTTPException(400, f"Could not parse the {fmt.upper()} file: {e}") from e
    keys: Counter[str] = Counter()
    meta_keys: Counter[str] = Counter()
    items: list[tuple[str | None, dict | None]] = []
    labelled = 0
    non_objects = bad_meta = 0
    for n, r in enumerate(records, 1):
        if not isinstance(r, dict):
            items.append((None, None))
            non_objects += 1
            if len(errors) < 20:
                errors.append(f"Record {n}: not an object")
            continue
        keys.update(r.keys())
        meta = r.get("metadata")
        if meta is not None and not isinstance(meta, dict):
            bad_meta += 1
            if len(errors) < 20:
                errors.append(f"Record {n}: \"metadata\" must be an object of field/value pairs")
        meta_keys.update(meta.keys() if isinstance(meta, dict) else [])
        inp = _norm_input(r.get("input"))
        if inp is None and len(errors) < 20:
            errors.append(f"Record {n}: missing \"input\" (a string or an object with type/text/file_id)")
        if r.get("expected_output") is not None:
            labelled += 1
        ext = r.get("id") or r.get("external_id")
        items.append((str(ext) if ext else None, inp))
    blockers: list[str] = []
    if fmt == "jsonl" and data.startswith(b"\xef\xbb\xbf"):
        blockers.append("This JSONL file starts with a byte-order mark. Save it as UTF-8 without a BOM before importing.")
    if fmt == "jsonl" and any(e.startswith("Line ") for e in errors):
        blockers.append("Fix the invalid JSON lines first: the importer rejects a JSONL file with unparseable lines.")
    if non_objects:
        blockers.append(f"{non_objects} record(s) are not JSON objects. Every sample must be an object such as "
                        '{"input": "...", "expected_output": "..."}.')
    if bad_meta:
        blockers.append(f"{bad_meta} record(s) have a \"metadata\" value that is not an object.")
    if not records:
        blockers.append("No samples found in this file.")
    if len(errors) > 20:
        errors = errors[:20] + ["…more errors not shown"]
    return {"blockers": blockers,
        "row_count": len(records), "keys": dict(keys.most_common()), "metadata_keys": dict(meta_keys.most_common()),
        "labelled": labelled, "rows": [r for r in records[:PREVIEW_ROWS]], "errors": errors,
        "duplicates_estimate": _estimate_duplicates(ctx, v, items),
    }


def _inspect_zip(data: bytes) -> dict:
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise HTTPException(400, "This is not a valid ZIP archive") from e
    members, skipped = [], 0
    kinds: Counter[str] = Counter()
    for info in zf.infolist():
        m = info.filename
        if m.endswith("/") or m == "labels.jsonl":
            continue
        if m.startswith("__MACOSX") or ".." in m:  # the importer ignores these too
            skipped += 1
            continue
        mime = mimetypes.guess_type(m)[0] or "application/octet-stream"
        kinds[mime] += 1
        if len(members) < 50:
            members.append({"name": m, "size": info.file_size, "mime_type": mime})
    labels = {"present": "labels.jsonl" in zf.namelist(), "count": 0, "errors": []}
    if labels["present"]:
        for n, line in enumerate(zf.read("labels.jsonl").decode("utf-8", errors="replace").splitlines(), 1):
            if not line.strip():
                continue
            try:
                rec = json.loads(line)
                if not isinstance(rec, dict) or "file" not in rec:
                    labels["errors"].append(f"labels.jsonl line {n}: needs a \"file\" field")
                else:
                    labels["count"] += 1
            except json.JSONDecodeError:
                labels["errors"].append(f"labels.jsonl line {n}: invalid JSON")
        labels["errors"] = labels["errors"][:20]
    blockers = []
    if labels["errors"]:
        blockers.append("Fix labels.jsonl first: every line must be valid JSON with a \"file\" field.")
    if not kinds:
        blockers.append("The archive contains no documents.")
    return {"blockers": blockers, "row_count": sum(kinds.values()), "documents": members, "mime_types": dict(kinds), "labels": labels,
            "skipped": skipped}


@router.post("/dataset-versions/{version_id}/inspect")
async def inspect_file(
    version_id: str,
    file: UploadFile = File(...),
    input_column: str | None = Form(None),
    id_column: str | None = Form(None),
    expected_column: str | None = Form(None),
    metadata_columns: str | None = Form(None, description="Comma-separated, as for /import"),
    ctx: Ctx = Depends(role("engineer")),
):
    """Preview a file before importing it: detected format, columns and first rows (CSV/XLSX), record
    validation (JSON/JSONL), archive contents (ZIP) and an estimate of duplicates against this version.
    For CSV/XLSX, pass the same column mapping you will send to /import to validate it. Nothing is stored."""
    v = _version(ctx, version_id)
    data = await file.read()
    if not data:
        raise HTTPException(400, "The file is empty")
    if len(data) > MAX_INSPECT_BYTES:
        raise HTTPException(413, "File too large (50 MB max)")
    filename = file.filename or "upload"
    fmt = _detect_format(filename)
    base = {"filename": filename, "size": len(data), "format": fmt, "version_status": v.status,
            "importable": v.status != "frozen"}
    if fmt in ("csv", "xlsx"):
        meta_cols = [c.strip() for c in (metadata_columns or "").split(",") if c.strip()]
        out = {**base, **_inspect_table(ctx, v, data, fmt, input_column or None, id_column or None,
                                        expected_column or None, meta_cols)}
    elif fmt in ("json", "jsonl"):
        out = {**base, **_inspect_records(ctx, v, data, fmt)}
    elif fmt == "zip":
        out = {**base, **_inspect_zip(data)}
    else:
        out = _inspect_document(base, file, filename, data)
    if v.status == "frozen":
        out["blockers"] = ["This version is frozen. Create a new version to import more samples.", *out["blockers"]]
    out["importable"] = not out["blockers"]
    return out


def _inspect_document(base: dict, file: UploadFile, filename: str, data: bytes) -> dict:
    mime = file.content_type if file.content_type and file.content_type != "application/octet-stream" else None
    mime = mime or mimetypes.guess_type(filename)[0] or "application/octet-stream"
    return {**base, "row_count": 1, "mime_type": mime, "blockers": [],
            "documents": [{"name": filename, "size": len(data), "mime_type": mime}]}


# ---------------------------------------------------------------- split assignment

class SplitIn(BaseModel):
    train: float = Field(0.8, ge=0, le=1)
    dev: float = Field(0.1, ge=0, le=1)
    test: float = Field(0.1, ge=0, le=1)
    seed: int | None = Field(None, ge=0, le=2**31 - 1, description="Same seed + same samples = same split")
    stratify_by: str | None = Field(None, max_length=100, description="Metadata field to keep proportions within")
    only_unassigned: bool = False

    @model_validator(mode="after")
    def _check(self):
        total = self.train + self.dev + self.test
        if total <= 0:
            raise ValueError("At least one of train, dev or test must be greater than 0")
        if abs(total - 1) > 1e-6:
            raise ValueError(f"train + dev + test must add up to 1 (got {round(total, 6)})")
        return self


def _allocate(n: int, ratios: list[float]) -> list[int]:
    """Largest-remainder allocation so counts sum exactly to n."""
    raw = [n * r for r in ratios]
    counts = [int(x) for x in raw]
    order = sorted(range(len(ratios)), key=lambda i: raw[i] - counts[i], reverse=True)
    for i in order[: n - sum(counts)]:
        counts[i] += 1
    return counts


def _require_draft(v: DatasetVersion) -> None:
    if v.status == "frozen":
        raise HTTPException(409, "This version is frozen. Splits can only be assigned on draft versions; "
                                 "create a new version to change them.")


@router.post("/dataset-versions/{version_id}/split")
def assign_split(version_id: str, body: SplitIn, ctx: Ctx = Depends(role("engineer"))):
    v = _version(ctx, version_id)
    _require_draft(v)
    query = select(Sample).where(Sample.dataset_version_id == v.id)
    if body.only_unassigned:
        query = query.where(Sample.split.is_(None))
    samples = list(ctx.db.scalars(query.order_by(Sample.external_id)))
    if not samples:
        raise HTTPException(400, "No unassigned samples to split" if body.only_unassigned else "Add samples before assigning splits")
    seed = body.seed if body.seed is not None else random.SystemRandom().randrange(2**31)
    rng = random.Random(seed)
    groups: dict[str, list[Sample]] = {}
    for s in samples:
        key = "all"
        if body.stratify_by:
            key = _meta_key(_meta_dict(s.meta).get(body.stratify_by)) or "(missing)"
        groups.setdefault(key, []).append(s)
    if body.stratify_by and set(groups) == {"(missing)"}:
        raise HTTPException(400, f"No sample has a metadata field named '{body.stratify_by}'")
    ratios = [body.train, body.dev, body.test]
    counts: Counter[str] = Counter()
    for key in sorted(groups):
        members = groups[key]
        rng.shuffle(members)
        sizes = _allocate(len(members), ratios)
        start = 0
        for name, size in zip(SPLITS, sizes):
            for s in members[start:start + size]:
                s.split = name
            counts[name] += size
            start += size
    result = {"assigned": len(samples), "counts": {k: counts.get(k, 0) for k in SPLITS}, "seed": seed,
              "stratify_by": body.stratify_by, "only_unassigned": body.only_unassigned,
              "ratios": {"train": body.train, "dev": body.dev, "test": body.test}}
    ctx.audit("dataset.split", "dataset_version", v.id, **result)
    ctx.db.commit()
    return result


@router.delete("/dataset-versions/{version_id}/split")
def clear_split(version_id: str, ctx: Ctx = Depends(role("engineer"))):
    v = _version(ctx, version_id)
    _require_draft(v)
    cleared = 0
    for s in ctx.db.scalars(select(Sample).where(Sample.dataset_version_id == v.id, Sample.split.is_not(None))):
        s.split = None
        cleared += 1
    ctx.audit("dataset.split_clear", "dataset_version", v.id, cleared=cleared)
    ctx.db.commit()
    return {"cleared": cleared}
