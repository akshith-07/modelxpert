"""Input processors: normalise any sample input into model-ready content.

Processing is identical for every variant in an experiment (the processor strategy is part of the
frozen AI configuration), so preprocessing never biases a comparison unless it is the variable under test.
"""

from __future__ import annotations

import base64
import io
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from app.models import FileObject

TEXT_MIME_PREFIXES = ("text/",)


@dataclass
class ProcessedInput:
    text: str  # textual representation, always present
    images: list[str] = field(default_factory=list)  # data URLs for vision-capable models
    modality: str = "text"  # text | document | image | structured | audio
    meta: dict[str, Any] = field(default_factory=dict)


def _file_bytes(db: Session, file_id: str, workspace_id: str | None = None) -> tuple[FileObject, bytes]:
    """Load an uploaded file. With workspace_id, a file owned by another workspace is refused with the same
    message as a missing one, so ids from other tenants cannot be probed."""
    f = db.get(FileObject, file_id)
    if not f or (workspace_id is not None and f.workspace_id != workspace_id):
        raise ValueError(f"file {file_id} not found in this workspace")
    return f, Path(f.path).read_bytes()


def _pdf(data: bytes, strategy: str, max_pages: int = 5) -> ProcessedInput:
    import pymupdf

    doc = pymupdf.open(stream=data, filetype="pdf")
    text = "\n\n".join(page.get_text() for page in doc)
    images: list[str] = []
    if strategy in ("vision", "auto_vision"):
        for i, page in enumerate(doc):
            if i >= max_pages:
                break
            pix = page.get_pixmap(dpi=110)
            images.append("data:image/png;base64," + base64.b64encode(pix.tobytes("png")).decode())
    return ProcessedInput(text=text.strip(), images=images, modality="document", meta={"pages": len(doc)})


def _docx(data: bytes) -> ProcessedInput:
    import docx

    d = docx.Document(io.BytesIO(data))
    parts = [p.text for p in d.paragraphs if p.text.strip()]
    for t in d.tables:
        for row in t.rows:
            parts.append(" | ".join(c.text.strip() for c in row.cells))
    return ProcessedInput(text="\n".join(parts), modality="document")


def _sheet(data: bytes, mime: str) -> ProcessedInput:
    import pandas as pd

    if "csv" in mime:
        df = pd.read_csv(io.BytesIO(data))
    else:
        df = pd.read_excel(io.BytesIO(data))
    return ProcessedInput(text=df.to_csv(index=False), modality="structured", meta={"rows": len(df)})


def _image(data: bytes, mime: str) -> ProcessedInput:
    from PIL import Image

    img = Image.open(io.BytesIO(data))
    img.thumbnail((1600, 1600))
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="PNG")
    return ProcessedInput(text="", images=["data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()],
                          modality="image", meta={"size": img.size})


def process_input(db: Session, sample_input: dict[str, Any], strategy: str = "auto",
                  workspace_id: str | None = None) -> ProcessedInput:
    """workspace_id: when given, files are only read if they belong to that workspace (ValueError otherwise)."""
    kind = sample_input.get("type") or "text"
    if sample_input.get("text") and not sample_input.get("file_id"):
        return ProcessedInput(text=str(sample_input["text"]), modality="text")
    if sample_input.get("structured_data") is not None and not sample_input.get("file_id"):
        return ProcessedInput(text=json.dumps(sample_input["structured_data"], ensure_ascii=False, indent=2),
                              modality="structured")
    file_id = sample_input.get("file_id")
    if not file_id:
        return ProcessedInput(text=str(sample_input.get("text") or ""), modality=kind)
    f, data = _file_bytes(db, file_id, workspace_id)
    mime = sample_input.get("mime_type") or f.mime_type
    if mime == "application/pdf":
        return _pdf(data, strategy)
    if mime.endswith("wordprocessingml.document"):
        return _docx(data)
    if "csv" in mime or "spreadsheet" in mime or "excel" in mime:
        return _sheet(data, mime)
    if mime.startswith("image/"):
        return _image(data, mime)
    if mime in ("application/json",):
        return ProcessedInput(text=json.dumps(json.loads(data), ensure_ascii=False, indent=2), modality="structured")
    if mime.startswith(TEXT_MIME_PREFIXES):
        return ProcessedInput(text=data.decode("utf-8", errors="replace"), modality="text")
    if mime.startswith("audio/"):
        return ProcessedInput(text="", modality="audio", meta={"unsupported": "audio requires a model with audio input"})
    raise ValueError(f"unsupported input type {mime}")


def required_capability(sample_input: dict[str, Any], strategy: str) -> str:
    """The model capability a sample needs under a processing strategy."""
    mime = (sample_input.get("mime_type") or "")
    if mime.startswith("image/"):
        return "vision"
    if mime == "application/pdf" and strategy in ("vision", "auto_vision"):
        return "vision"
    if mime.startswith("audio/"):
        return "audio"
    return "text"
