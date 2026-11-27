import importlib
import logging
import math
import pkgutil
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

import app.api as api_pkg
from app.config import get_settings
from app.db import Base, engine

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("modelxpert")

app = FastAPI(title="ModelXpert API", version="0.1.0",
              description="Experiment with any AI model, measure the lift, ship the winner. Powered by Flagsmith.")
app.add_middleware(CORSMiddleware, allow_origins=[get_settings().web_origin], allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"])


def _json_safe(v: Any) -> Any:
    """Make validation error details strictly JSON-serialisable. The default handler echoes the raw input,
    and NaN/Infinity (or bytes, exceptions, ...) in it made the error response itself fail with a 500."""
    if v is None or isinstance(v, (bool, int, str)):
        return v
    if isinstance(v, float):
        return v if math.isfinite(v) else str(v)
    if isinstance(v, bytes):
        return v.decode("utf-8", "replace")
    if isinstance(v, dict):
        return {str(k): _json_safe(x) for k, x in v.items()}
    if isinstance(v, (list, tuple, set)):
        return [_json_safe(x) for x in v]
    return str(v)


async def validation_exception_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    return JSONResponse(status_code=422, content={"detail": _json_safe(exc.errors())})


app.add_exception_handler(RequestValidationError, validation_exception_handler)

# Every module in app/api that defines `router` is mounted under /api automatically.
# A module may also define `public_router` (mounted at the root, e.g. the gateway's /api/v1/*)
# and `startup()` (called once when the API starts, e.g. background schedulers).
_startups = []
for mod in sorted(pkgutil.iter_modules(api_pkg.__path__), key=lambda m: m.name):
    if mod.name.startswith("_") or mod.name in ("deps", "serialize"):
        continue
    m = importlib.import_module(f"app.api.{mod.name}")
    if hasattr(m, "router"):
        app.include_router(m.router, prefix="/api")
    if hasattr(m, "public_router"):
        app.include_router(m.public_router)
    if hasattr(m, "startup"):
        _startups.append(m.startup)


@app.on_event("startup")
def startup() -> None:
    import app.models  # noqa: F401

    Base.metadata.create_all(engine)
    from sqlalchemy import text

    try:
        with engine.begin() as conn:  # one trace per identity per experiment (duplicates are kept only as "excluded")
            conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ux_traces_experiment_identity ON traces (experiment_id, identity) "
                              "WHERE experiment_id IS NOT NULL AND status <> 'excluded'"))
    except Exception:
        log.exception("could not create the one-trace-per-identity index (existing duplicates?)")
    for fn in _startups:
        try:
            fn()
        except Exception:
            log.exception("startup hook failed: %s", fn)


@app.get("/api/health")
def health():
    return {"ok": True}
