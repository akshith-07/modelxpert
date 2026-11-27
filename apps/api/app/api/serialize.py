"""Small helpers to turn ORM rows into JSON-safe dicts."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import inspect


def row(obj: Any, exclude: set[str] | None = None) -> dict[str, Any]:
    if obj is None:
        return None  # type: ignore[return-value]
    out: dict[str, Any] = {}
    for attr in inspect(obj).mapper.column_attrs:
        k = attr.key
        if exclude and k in exclude:
            continue
        v = getattr(obj, k)
        out[k] = v.isoformat() if isinstance(v, datetime) else v
    return out


def rows(objs, exclude: set[str] | None = None) -> list[dict[str, Any]]:
    return [row(o, exclude) for o in objs]
