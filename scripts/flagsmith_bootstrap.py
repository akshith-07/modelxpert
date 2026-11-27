"""Bootstrap a local self-hosted Flagsmith for ModelXpert development.

Creates (idempotently) an admin user, organisation, project, environment,
the Flagsmith-database experimentation warehouse, and an organisation
(master) API key. Writes the resulting connection settings into the
repository's .env file (which is gitignored).

Usage:  python3 scripts/flagsmith_bootstrap.py [--url http://localhost:8810]
Only intended for a local development instance.
"""

from __future__ import annotations

import argparse
import json
import secrets
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENV_PATH = ROOT / ".env"

ORG_NAME = "ModelXpert"
PROJECT_NAME = "ModelXpert"
ENV_NAME = "Development"


def read_env() -> dict[str, str]:
    values: dict[str, str] = {}
    if ENV_PATH.exists():
        for line in ENV_PATH.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                values[k.strip()] = v.strip()
    return values


def write_env(updates: dict[str, str]) -> None:
    lines = ENV_PATH.read_text().splitlines() if ENV_PATH.exists() else []
    seen = set()
    out = []
    for line in lines:
        key = line.split("=", 1)[0].strip() if "=" in line else None
        if key in updates:
            out.append(f"{key}={updates[key]}")
            seen.add(key)
        else:
            out.append(line)
    for k, v in updates.items():
        if k not in seen:
            out.append(f"{k}={v}")
    ENV_PATH.write_text("\n".join(out) + "\n")


class Client:
    def __init__(self, base: str):
        self.base = base.rstrip("/")
        self.auth: str | None = None

    def call(self, method: str, path: str, body: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        if self.auth:
            req.add_header("Authorization", self.auth)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read()
                return resp.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                return e.code, json.loads(raw)
            except Exception:
                return e.code, raw.decode(errors="replace")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://localhost:8810")
    args = ap.parse_args()

    env = read_env()
    email = env.get("FLAGSMITH_ADMIN_EMAIL") or "admin@modelxpert.test"
    password = env.get("FLAGSMITH_ADMIN_PASSWORD") or ("Mx-" + secrets.token_urlsafe(18))
    write_env({"FLAGSMITH_ADMIN_EMAIL": email, "FLAGSMITH_ADMIN_PASSWORD": password})

    c = Client(args.url)

    # 1. Sign up (first user becomes admin on a fresh instance) or log in.
    status, body = c.call("POST", "/api/v1/auth/users/", {
        "email": email, "password": password, "re_password": password,
        "first_name": "ModelXpert", "last_name": "Admin",
    })
    if status not in (200, 201):
        status, body = c.call("POST", "/api/v1/auth/login/", {"email": email, "password": password})
        if status != 200:
            print("Login failed:", status, body)
            return 1
    token = body.get("key") if isinstance(body, dict) else None
    if not token:
        status, body = c.call("POST", "/api/v1/auth/login/", {"email": email, "password": password})
        token = body.get("key")
    c.auth = f"Token {token}"

    # 2. Organisation
    _, orgs = c.call("GET", "/api/v1/organisations/")
    org = next((o for o in orgs.get("results", orgs) if o["name"] == ORG_NAME), None)
    if not org:
        _, org = c.call("POST", "/api/v1/organisations/", {"name": ORG_NAME})
    org_id = org["id"]

    # 3. Project
    _, projects = c.call("GET", f"/api/v1/projects/?organisation={org_id}")
    projects = projects.get("results", projects) if isinstance(projects, dict) else projects
    project = next((p for p in projects if p["name"] == PROJECT_NAME), None)
    if not project:
        _, project = c.call("POST", "/api/v1/projects/", {"name": PROJECT_NAME, "organisation": org_id})
    project_id = project["id"]

    # 4. Environment
    _, envs = c.call("GET", f"/api/v1/environments/?project={project_id}")
    envs = envs.get("results", envs) if isinstance(envs, dict) else envs
    environment = next((e for e in envs if e["name"] == ENV_NAME), None)
    if not environment:
        _, environment = c.call("POST", "/api/v1/environments/", {"name": ENV_NAME, "project": project_id})
    env_key = environment["api_key"]

    # 5. Server-side environment key (SDK)
    _, server_keys = c.call("GET", f"/api/v1/environments/{env_key}/api-keys/")
    server_keys = server_keys.get("results", server_keys) if isinstance(server_keys, dict) else server_keys
    server_key = next((k["key"] for k in server_keys if k.get("active", True)), None) if server_keys else None
    if not server_key:
        _, created = c.call("POST", f"/api/v1/environments/{env_key}/api-keys/", {"name": "modelxpert-server"})
        server_key = created["key"]

    # 6. Experimentation warehouse (Flagsmith database)
    _, conns = c.call("GET", f"/api/v1/environments/{env_key}/warehouse-connections/")
    conns = conns.get("results", conns) if isinstance(conns, dict) else conns
    # Self-hosted: store events in Flagsmith's own Postgres database. The server only accepts
    # SDK events when the connection is type "postgres" with config {"source": "flagsmith_database"}.
    wanted = {"source": "flagsmith_database"}
    for conn in conns or []:
        if conn.get("config") != wanted:
            c.call("DELETE", f"/api/v1/environments/{env_key}/warehouse-connections/{conn['id']}/")
            conns = [x for x in conns if x["id"] != conn["id"]]
    if not conns:
        status, conn = c.call("POST", f"/api/v1/environments/{env_key}/warehouse-connections/",
                              {"warehouse_type": "postgres", "name": "Flagsmith database", "config": wanted})
        print("warehouse create:", status, {k: conn.get(k) for k in ("id", "warehouse_type", "status", "config")} if isinstance(conn, dict) else conn)
    else:
        print("warehouse existing:", [{k: x.get(k) for k in ("id", "status", "config")} for x in conns])

    # 7. Organisation (master) API key for the Management API
    mgmt_key = env.get("FLAGSMITH_MANAGEMENT_API_KEY")
    if not mgmt_key:
        status, created = c.call("POST", f"/api/v1/organisations/{org_id}/master-api-keys/",
                                 {"name": "modelxpert-management", "is_admin": True})
        if status not in (200, 201):
            print("master key create failed:", status, created)
            return 1
        mgmt_key = created["key"]

    write_env({
        "FLAGSMITH_API_URL": f"{args.url}/api/v1/",
        "FLAGSMITH_EVENTS_API_URL": f"{args.url}/api/",
        "FLAGSMITH_DASHBOARD_URL": args.url,
        "FLAGSMITH_ORGANISATION_ID": str(org_id),
        "FLAGSMITH_PROJECT_ID": str(project_id),
        "FLAGSMITH_ENVIRONMENT_API_KEY": env_key,
        "FLAGSMITH_SERVER_KEY": server_key,
        "FLAGSMITH_MANAGEMENT_API_KEY": mgmt_key,
    })
    # Postgres statistics: without them Flagsmith's environment lookup can pick a pathological plan (docs/flagsmith-notes.md)
    import subprocess

    try:
        subprocess.run(["docker", "exec", "mx_flagsmith_postgres", "psql", "-U", "postgres", "-d", "flagsmith", "-c", "ANALYZE;"],
                       check=True, capture_output=True, timeout=120)
        print("analyzed Flagsmith database")
    except Exception as e:  # not fatal (e.g. Flagsmith not running in the bundled container)
        print("could not run ANALYZE on the Flagsmith database:", e)
    print(f"OK org={org_id} project={project_id} environment={env_key} (credentials written to .env)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
