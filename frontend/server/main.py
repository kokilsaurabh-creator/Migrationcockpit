"""Migration Cockpit API (FastAPI). Served on Vercel by api/index.py, docs at /api/docs.

Every request that reads or changes data needs a signed session token. Access to a
project/master and the admin lock are checked here, so they can't be bypassed from
the browser. The XML engine itself still runs in the browser, unchanged.
"""
from __future__ import annotations

import base64
import gzip
import logging
from datetime import datetime, timezone
import re
from functools import lru_cache
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, model_validator

from server import sap
from server.config import settings
from server.mappings import plan_mapping_save
from server.repository import LOCK_MASTER, MemoryRepository, SupabaseRepository
from server.schema import MASTERS, is_field_in_master_schema
from server.security import (create_token, decode_token, hash_password, is_legacy_hash, password_version,
                             validate_new_password, verify_password)

log = logging.getLogger("server")

Master = Literal["Material Master", "Vendor Master", "Customer Master", "BOM Master", "Routing Master", "Production Version"]


# ---------------------------------------------------------------------------
# dependencies
# ---------------------------------------------------------------------------
@lru_cache(maxsize=1)
def _default_repo():
    import os
    if os.environ.get("MDH_DEMO") == "1":
        from server.demo import demo_repository
        return demo_repository()
    if not settings.supabase_url or not settings.supabase_key:
        raise RuntimeError("SUPABASE_URL and SUPABASE_SERVICE_KEY must be set on the server.")
    return SupabaseRepository(settings.supabase_url, settings.supabase_key)


def get_repo():
    return _default_repo()


def get_secret() -> str:
    import os
    if settings.jwt_secret:
        return settings.jwt_secret
    if os.environ.get("MDH_DEMO") == "1":
        return "demo-only-secret-not-for-production-use-0123456789"
    raise RuntimeError("JWT_SECRET must be set on the server.")


def get_sap_secret() -> str:
    import os
    if settings.sap_secret:
        return settings.sap_secret
    return "demo-sap-secret" if os.environ.get("MDH_DEMO") == "1" else ""


Repo = Annotated[Any, Depends(get_repo)]
bearer = HTTPBearer(auto_error=False)


def current_user(repo: Repo, secret: Annotated[str, Depends(get_secret)],
                 cred: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]) -> dict:
    if cred is None:
        raise HTTPException(401, "Please sign in.")
    try:
        claims = decode_token(cred.credentials, secret)
    except Exception:
        raise HTTPException(401, "Your session has expired. Please sign in again.")
    user = repo.get_user(claims["sub"])
    if not user:
        raise HTTPException(401, "This account no longer exists.")
    if user.get("is_locked"):
        raise HTTPException(403, "Access Denied: Your account has been locked. Contact an Administrator.")
    if claims.get("pwv") != password_version(user.get("password_hash", "")):
        raise HTTPException(401, "Your password was changed. Please sign in again.")
    return user


User = Annotated[dict, Depends(current_user)]


def require_admin(user: User) -> dict:
    if user.get("role") != "Admin":
        raise HTTPException(403, "Only administrators can do this.")
    return user


Admin = Annotated[dict, Depends(require_admin)]


def can_access(repo, user: dict, project: str, master: str) -> bool:
    if user.get("role") == "Admin":
        return True
    return any(p["project_name"] == project and p["master_type"] == master
               for p in repo.list_permissions(user["id"]))


def workspace_access(project: str, master: Master, user: User, repo: Repo) -> dict:
    if not can_access(repo, user, project, master):
        raise HTTPException(403, f"You don't have access to {project} / {master}.")
    return user


Access = Annotated[dict, Depends(workspace_access)]


def is_locked(repo, project: str, master: str) -> bool:
    return bool(repo.list_locks().get(project.strip(), {}).get(master))


def ensure_unlocked(repo, project: str, master: str):
    if is_locked(repo, project, master):
        raise HTTPException(423, f"Project '{project}' is locked by Admin for '{master}'. Changes cannot be saved.")


def audit(repo, user: dict | None, action: str, project: str | None = None, master: str | None = None, **details):
    try:
        repo.add_audit({"username": user["username"] if user else None, "action": action,
                        "project_name": project, "master_type": master, "details": details})
    except Exception:  # never fail a request because the log write failed
        log.exception("audit write failed")


def public_user(u: dict) -> dict:
    return {"id": str(u["id"]), "username": u["username"], "role": u.get("role", "User"),
            "is_locked": bool(u.get("is_locked")), "created_at": u.get("created_at")}


# ---------------------------------------------------------------------------
# auth
# ---------------------------------------------------------------------------
auth = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=200)


@auth.post("/login")
def login(body: LoginIn, repo: Repo, secret: Annotated[str, Depends(get_secret)]):
    user = repo.get_user_by_username(body.username.strip())
    if not user:
        raise HTTPException(401, "Invalid username or password.")
    if user.get("is_locked"):
        raise HTTPException(403, "Access Denied: Your account has been locked. Contact an Administrator.")
    if not verify_password(body.password, user.get("password_hash", "")):
        failed = int(user.get("failed_attempts") or 0) + 1
        fields: dict[str, Any] = {"failed_attempts": failed}
        if failed >= settings.max_failed_logins:
            fields["is_locked"] = True
            audit(repo, user, "account_locked_after_failed_logins", attempts=failed)
        repo.update_user(user["id"], fields)
        if fields.get("is_locked"):
            raise HTTPException(403, f"Too many wrong passwords. The account is now locked; an administrator can unlock it.")
        left = settings.max_failed_logins - failed
        raise HTTPException(401, "Invalid username or password." + (f" {left} attempt(s) left before the account locks." if left <= 2 else ""))
    fields = {"failed_attempts": 0}
    if is_legacy_hash(user["password_hash"]) and not settings.legacy_compat:
        fields["password_hash"] = hash_password(body.password)  # silent upgrade to bcrypt
    repo.update_user(user["id"], fields)
    user = {**user, **fields}
    audit(repo, user, "login")
    return {"token": create_token(user, secret, settings.session_minutes), "user": public_user(user)}


@auth.get("/me")
def me(user: User):
    return public_user(user)


class ChangePasswordIn(BaseModel):
    current_password: str
    new_password: str = Field(max_length=200)


@auth.post("/change-password")
def change_password(body: ChangePasswordIn, user: User, repo: Repo, secret: Annotated[str, Depends(get_secret)]):
    if not verify_password(body.current_password, user.get("password_hash", "")):
        raise HTTPException(400, "Current password is incorrect.")
    if err := validate_new_password(body.new_password):
        raise HTTPException(400, err)
    if body.new_password == body.current_password:
        raise HTTPException(400, "The new password must be different from the current one.")
    new_hash = hash_password(body.new_password, legacy=settings.legacy_compat)
    repo.update_user(user["id"], {"password_hash": new_hash})
    audit(repo, user, "password_changed")
    return {"token": create_token({**user, "password_hash": new_hash}, secret, settings.session_minutes)}


# ---------------------------------------------------------------------------
# projects
# ---------------------------------------------------------------------------
projects = APIRouter(prefix="/api/projects", tags=["projects"])

# Letters, numbers, spaces and . _ - ( ) &; no slashes or control characters.
PROJECT_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._\-()&]{0,118}[A-Za-z0-9._)\-]$|^[A-Za-z0-9]$")


def _project_map(repo, user: dict) -> dict[str, list[str]]:
    # Admins open every master of every project (the original app always showed all three);
    # users see the masters an admin granted them.
    if user.get("role") == "Admin":
        out: dict[str, list[str]] = {}
        for r in repo.list_projects():
            out.setdefault(r["project_name"], list(MASTERS))
        return out
    rows = repo.list_permissions(user["id"])
    out = {}
    for r in rows:
        out.setdefault(r["project_name"], [])
        if r["master_type"] not in out[r["project_name"]]:
            out[r["project_name"]].append(r["master_type"])
    return out


@projects.get("")
def list_projects(user: User, repo: Repo):
    locks = repo.list_locks()
    return [{"project_name": p, "masters": ms, "locks": {m: bool(locks.get(p.strip(), {}).get(m)) for m in ms}}
            for p, ms in _project_map(repo, user).items()]


class ProjectIn(BaseModel):
    project_name: str
    master_type: Master


@projects.post("", status_code=201)
def create_project(body: ProjectIn, a: Admin, repo: Repo):
    name = body.project_name.strip()
    if not PROJECT_NAME.match(name):
        raise HTTPException(400, "Use letters, numbers, spaces and . _ - ( ) & (up to 120 characters).")
    if any(p["project_name"] == name and p["master_type"] == body.master_type for p in repo.list_projects()):
        raise HTTPException(409, f"'{name}' already has {body.master_type}.")
    repo.create_project(name, body.master_type)
    audit(repo, a, "project_created", name, body.master_type)
    return {"project_name": name, "master_type": body.master_type}


# ---------------------------------------------------------------------------
# workspace: /api/ws/{project}/{master}/...
# ---------------------------------------------------------------------------
ws = APIRouter(prefix="/api/ws/{project}/{master}", tags=["workspace"])


@ws.get("/state")
def ws_state(project: str, master: Master, user: Access, repo: Repo):
    return {"locked": is_locked(repo, project, master)}


@ws.get("/mappings")
def get_mappings(project: str, master: Master, user: Access, repo: Repo):
    """Raw rows of this project that belong to this master (same filter as the browser applies)."""
    return [r for r in repo.list_mapping_rows(project) if is_field_in_master_schema(r.get("view_name") or "", r.get("field_name") or "", master)]


class MappingItem(BaseModel):
    fieldName: str
    fieldDescription: str | None = None
    mappingType: Literal["Blank (Default)", "Keep Blank", "Fixed Values", "Based on Fixed Rules", "Based on User Input"]
    sourceField: str | None = None
    fixedValue: str | None = Field(None, max_length=255)
    isMandatory: bool = False

    @model_validator(mode="after")
    def _fixed_value_required(self):
        if self.mappingType == "Fixed Values" and not (self.fixedValue or "").strip():
            raise ValueError(f"Enter a fixed value for {self.fieldName}.")
        return self


class MappingSaveIn(BaseModel):
    view: str
    items: list[MappingItem] = Field(max_length=2000)


@ws.put("/mappings")
def save_mappings(project: str, master: Master, body: MappingSaveIn, user: Access, repo: Repo):
    ensure_unlocked(repo, project, master)
    existing = [{k: r.get(k) for k in ("id", "sap_structure", "view_name", "field_name")} for r in repo.list_mapping_rows(project)]
    ops, skipped = plan_mapping_save(project, body.view, [i.model_dump() for i in body.items], master, existing)
    if ops:
        repo.apply_mapping_ops(project, ops)
    count = sum(op["op"] != "delete" for op in ops)
    audit(repo, user, "mappings_saved", project, master, view=body.view, fields=count)
    return {"count": count, "skipped": skipped}


@ws.get("/rules")
def get_rules(project: str, master: Master, user: Access, repo: Repo):
    return repo.list_rules(project, master)


class RulesIn(BaseModel):
    rules: list[dict[str, Any]] = Field(max_length=200_000)


def _clean_rule(r: dict) -> dict:
    out = {}
    for k, v in r.items():
        if k in ("id", "project_name", "master_type") or not isinstance(k, str) or len(k) > 200:
            continue
        out[k] = "" if v is None else (v if isinstance(v, (str, int, float, bool)) else str(v))
    return out


@ws.put("/rules")
def save_rules(project: str, master: Master, body: RulesIn, user: Access, repo: Repo):
    ensure_unlocked(repo, project, master)
    rules = [_clean_rule(r) for r in body.rules]
    repo.replace_rules(project, master, rules, user["username"])
    audit(repo, user, "rules_saved" if rules else "rules_cleared", project, master, rows=len(rules))
    return {"saved": len(rules)}


@ws.get("/rules/history")
def rules_history(project: str, master: Master, user: Access, repo: Repo):
    return repo.list_rule_snapshots(project, master)


@ws.post("/rules/history/{snapshot_id}/restore")
def restore_rules(project: str, master: Master, snapshot_id: str, user: Access, repo: Repo):
    ensure_unlocked(repo, project, master)
    snap = repo.get_rule_snapshot(snapshot_id)
    if not snap or snap["project_name"] != project or snap["master_type"] != master:
        raise HTTPException(404, "That rules version no longer exists.")
    repo.replace_rules(project, master, snap["rules"], user["username"])
    audit(repo, user, "rules_restored", project, master, snapshot=snapshot_id, rows=len(snap["rules"]))
    return {"restored": len(snap["rules"])}


@ws.get("/storage-locations")
def ws_storage(project: str, master: Master, user: Access, repo: Repo):
    return repo.list_storage(project)


class DuplicatesIn(BaseModel):
    records: list[dict[str, Any]] = Field(min_length=1, max_length=25)


@ws.post("/duplicates")
def check_duplicates(project: str, master: Master, body: DuplicatesIn, user: Access, repo: Repo,
                     sap_secret: Annotated[str, Depends(get_sap_secret)]):
    try:
        return sap.check_duplicates(repo.get_sap_config(project), sap_secret, master, body.records)
    except sap.SapNotConfigured as e:
        raise HTTPException(409, str(e))


class CodesIn(BaseModel):
    codes: dict[Literal["plant", "company_code", "sales_org", "purchasing_org"], list[str]]


@ws.post("/sap-codes")
def check_sap_codes(project: str, master: Master, body: CodesIn, user: Access, repo: Repo,
                    sap_secret: Annotated[str, Depends(get_sap_secret)]):
    try:
        return sap.check_codes(repo.get_sap_config(project), sap_secret, master, body.codes)
    except sap.SapNotConfigured as e:
        raise HTTPException(409, str(e))


class RunIn(BaseModel):
    filename: str = Field(max_length=300)
    source_records: int
    expanded_records: int
    xml_gz: str  # base64 of the gzip-compressed XML


@ws.post("/runs", status_code=201)
def add_run(project: str, master: Master, body: RunIn, user: Access, repo: Repo):
    try:
        size = len(gzip.decompress(base64.b64decode(body.xml_gz)))
    except Exception:
        raise HTTPException(400, "The XML could not be read.")
    run_id = repo.add_run({"username": user["username"], "project_name": project, "master_type": master,
                           "filename": body.filename, "source_records": body.source_records,
                           "expanded_records": body.expanded_records, "size_bytes": size, "xml_gz": body.xml_gz})
    audit(repo, user, "xml_generated", project, master, source_records=body.source_records,
          expanded_records=body.expanded_records, run_id=run_id)
    return {"id": run_id}


@ws.get("/runs")
def list_runs(project: str, master: Master, user: Access, repo: Repo):
    return repo.list_runs(project, master)


@ws.get("/runs/{run_id}/xml")
def download_run(project: str, master: Master, run_id: str, user: Access, repo: Repo):
    run = repo.get_run(run_id)
    if not run or run["project_name"] != project or run["master_type"] != master:
        raise HTTPException(404, "That file is no longer kept.")
    xml = gzip.decompress(base64.b64decode(run["xml_gz"]))
    return Response(xml, media_type="application/vnd.ms-excel; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{run["filename"]}"'})


# ---------------------------------------------------------------------------
# admin
# ---------------------------------------------------------------------------
admin = APIRouter(prefix="/api/admin", tags=["admin"])


@admin.get("/users")
def admin_users(a: Admin, repo: Repo):
    return [{**public_user(u), "failed_attempts": u.get("failed_attempts") or 0} for u in repo.list_users()]


class UserIn(BaseModel):
    username: str = Field(min_length=2, max_length=60, pattern=r"^[A-Za-z0-9._@\-]+$")
    password: str = Field(max_length=200)
    role: Literal["Admin", "User"] = "User"


@admin.post("/users", status_code=201)
def admin_create_user(body: UserIn, a: Admin, repo: Repo):
    if repo.get_user_by_username(body.username):
        raise HTTPException(409, f"Username '{body.username}' is already taken.")
    if err := validate_new_password(body.password):
        raise HTTPException(400, err)
    u = repo.create_user({"username": body.username, "password_hash": hash_password(body.password, legacy=settings.legacy_compat),
                          "role": body.role, "is_locked": False})
    audit(repo, a, "user_created", target=body.username, role=body.role)
    return public_user(u)


class UserPatchIn(BaseModel):
    is_locked: bool | None = None
    role: Literal["Admin", "User"] | None = None


@admin.patch("/users/{user_id}")
def admin_update_user(user_id: str, body: UserPatchIn, a: Admin, repo: Repo):
    target = repo.get_user(user_id)
    if not target:
        raise HTTPException(404, "User not found.")
    if str(target["id"]) == str(a["id"]) and (body.is_locked or body.role == "User"):
        raise HTTPException(400, "You can't lock yourself or remove your own admin role.")
    fields: dict[str, Any] = {}
    if body.is_locked is not None:
        fields["is_locked"] = body.is_locked
        if not body.is_locked:
            fields["failed_attempts"] = 0
    if body.role is not None:
        fields["role"] = body.role
    if fields:
        repo.update_user(target["id"], fields)
        audit(repo, a, "user_updated", target=target["username"], **fields)
    return public_user({**target, **fields})


class ResetIn(BaseModel):
    new_password: str = Field(max_length=200)


@admin.post("/users/{user_id}/reset-password")
def admin_reset_password(user_id: str, body: ResetIn, a: Admin, repo: Repo):
    target = repo.get_user(user_id)
    if not target:
        raise HTTPException(404, "User not found.")
    if err := validate_new_password(body.new_password):
        raise HTTPException(400, err)
    repo.update_user(target["id"], {"password_hash": hash_password(body.new_password, legacy=settings.legacy_compat),
                                    "failed_attempts": 0})
    audit(repo, a, "password_reset", target=target["username"])
    return {"ok": True}


@admin.get("/permissions")
def admin_permissions(a: Admin, repo: Repo):
    names = {str(u["id"]): u["username"] for u in repo.list_users()}
    return [{**p, "user_id": str(p["user_id"]), "username": names.get(str(p["user_id"]), "?")} for p in repo.list_permissions()]


class GrantIn(BaseModel):
    user_id: str
    projects: list[str] = Field(min_length=1)
    masters: list[Master] = Field(min_length=1)


@admin.post("/permissions")
def admin_grant(body: GrantIn, a: Admin, repo: Repo):
    target = repo.get_user(body.user_id)
    if not target:
        raise HTTPException(404, "User not found.")
    known = {p["project_name"] for p in repo.list_projects()}
    unknown = [p for p in body.projects if p not in known]
    if unknown:
        raise HTTPException(400, f"Unknown project(s): {', '.join(unknown)}")
    for p in body.projects:
        for m in body.masters:
            repo.add_permission(target["id"], p, m)
    audit(repo, a, "access_granted", target=target["username"], projects=body.projects, masters=body.masters)
    return {"granted": len(body.projects) * len(body.masters)}


@admin.delete("/permissions/{permission_id}")
def admin_revoke(permission_id: str, a: Admin, repo: Repo):
    perm = repo.get_permission(permission_id)
    if not perm:
        raise HTTPException(404, "Permission not found.")
    repo.delete_permission(permission_id)
    audit(repo, a, "access_revoked", perm["project_name"], perm["master_type"], user_id=str(perm["user_id"]))
    return {"ok": True}


@admin.get("/projects")
def admin_projects(a: Admin, repo: Repo):
    locks = repo.list_locks()
    return [{"project_name": p, "masters": ms, "locks": {m: bool(locks.get(p.strip(), {}).get(m)) for m in MASTERS}}
            for p, ms in _project_map(repo, a).items()]


class LockIn(BaseModel):
    project_name: str
    master_type: Master | None = None  # None = all three masters
    locked: bool


@admin.post("/locks")
def admin_lock(body: LockIn, a: Admin, repo: Repo):
    for m in ([body.master_type] if body.master_type else list(MASTERS)):
        repo.set_lock(body.project_name.strip(), m, body.locked)
    audit(repo, a, "project_locked" if body.locked else "project_unlocked", body.project_name, body.master_type or "All")
    return {"ok": True}


@admin.get("/projects/{project}/counts")
def admin_project_counts(project: str, a: Admin, repo: Repo):
    return repo.project_counts(project)


class DeleteProjectIn(BaseModel):
    confirm: str


@admin.delete("/projects/{project}")
def admin_delete_project(project: str, body: DeleteProjectIn, a: Admin, repo: Repo):
    if body.confirm.strip() != project:
        raise HTTPException(400, "Type the project name exactly to confirm.")
    counts = repo.delete_project(project)
    audit(repo, a, "project_deleted", project, None, counts=counts)
    return {"deleted": counts}


@admin.get("/storage-locations")
def admin_storage(project: str, a: Admin, repo: Repo):
    return repo.list_storage(project)


class StorageRow(BaseModel):
    plant_code: str = Field(max_length=40)
    storage_location_code: str = Field(max_length=40)


class StorageUploadIn(BaseModel):
    project_name: str
    rows: list[StorageRow] = Field(max_length=50_000)


@admin.post("/storage-locations")
def admin_storage_upload(body: StorageUploadIn, a: Admin, repo: Repo):
    """Adds new Plant/Storage Location pairs, skipping ones that already exist (same as before)."""
    seen = {(r["plant_code"].strip().upper(), r["storage_location_code"].strip().upper()) for r in repo.list_storage(body.project_name)}
    new = []
    for r in body.rows:
        p, s = r.plant_code.strip().upper(), r.storage_location_code.strip().upper()
        if not p or p in ("NAN", "NULL") or (p, s) in seen:
            continue
        seen.add((p, s))
        new.append({"project_name": body.project_name, "plant_code": p, "storage_location_code": s})
    if new:
        repo.add_storage(new)
    audit(repo, a, "storage_locations_uploaded", body.project_name, "Material Master", rows=len(body.rows), added=len(new))
    return {"processed": len(body.rows), "added": len(new)}


@admin.delete("/storage-locations/{item_id}")
def admin_storage_delete(item_id: str, a: Admin, repo: Repo):
    item = repo.get_storage(item_id)
    if not item:
        raise HTTPException(404, "Record not found.")
    repo.delete_storage(item_id)
    audit(repo, a, "storage_location_deleted", item["project_name"], "Material Master",
          plant=item["plant_code"], sloc=item["storage_location_code"])
    return {"ok": True}


@admin.delete("/storage-locations")
def admin_storage_clear(project: str, a: Admin, repo: Repo):
    repo.clear_storage(project)
    audit(repo, a, "storage_locations_cleared", project, "Material Master")
    return {"ok": True}


@admin.get("/sap-tenants")
def admin_sap_list(a: Admin, repo: Repo):
    return [sap.public_config(c) for c in repo.list_sap_configs()]


class SapConfigIn(BaseModel):
    project_name: str
    project_id: str | None = None
    base_url: str = Field(max_length=300)
    bp_comm_user: str = ""
    bp_password: str | None = None        # empty/None keeps the stored password
    material_comm_user: str = ""
    material_password: str | None = None
    custom_pan_endpoint: str | None = None
    pan_comm_user: str | None = None
    pan_password: str | None = None


def _check_url(url: str | None, label: str):
    if url and not re.match(r"^https://[A-Za-z0-9.\-]+(:\d+)?(/.*)?$", url.strip()):
        raise HTTPException(400, f"{label} must be an https:// address.")


@admin.put("/sap-tenants")
def admin_sap_save(body: SapConfigIn, a: Admin, repo: Repo, sap_secret: Annotated[str, Depends(get_sap_secret)]):
    _check_url(body.base_url, "Tenant Base URL")
    _check_url(body.custom_pan_endpoint, "PAN endpoint")
    current = repo.get_sap_config(body.project_name) or {}
    try:
        def enc(new, key):
            return sap.encrypt(new, sap_secret) if new else current.get(key, "")
        row = {"project_name": body.project_name, "project_id": body.project_id or body.project_name,
               "base_url": body.base_url.strip().rstrip("/"),
               "bp_comm_user": body.bp_comm_user.strip(), "bp_password_enc": enc(body.bp_password, "bp_password_enc"),
               "material_comm_user": body.material_comm_user.strip(),
               "material_password_enc": enc(body.material_password, "material_password_enc"),
               "custom_pan_endpoint": (body.custom_pan_endpoint or "").strip() or None,
               "pan_comm_user": (body.pan_comm_user or "").strip() or None,
               "pan_password_enc": enc(body.pan_password, "pan_password_enc") or None,
               "updated_by": a["username"]}
    except sap.SapNotConfigured as e:
        raise HTTPException(500, str(e))
    repo.save_sap_config(row)
    audit(repo, a, "sap_tenant_saved", body.project_name)
    return sap.public_config(repo.get_sap_config(body.project_name))


@admin.delete("/sap-tenants/{project}")
def admin_sap_delete(project: str, a: Admin, repo: Repo):
    repo.delete_sap_config(project)
    audit(repo, a, "sap_tenant_deleted", project)
    return {"ok": True}


class TestConnIn(BaseModel):
    project_name: str | None = None
    project_id: str | None = None
    service_type: Literal["BP", "MATERIAL", "PAN"]
    base_url: str | None = None
    comm_user: str | None = None
    password: str | None = None  # empty = use the stored password
    custom_pan_endpoint: str | None = None


@admin.post("/sap-tenants/test")
def admin_sap_test(body: TestConnIn, a: Admin, repo: Repo, sap_secret: Annotated[str, Depends(get_sap_secret)]):
    _check_url(body.base_url, "Tenant Base URL")
    _check_url(body.custom_pan_endpoint, "PAN endpoint")
    stored = repo.get_sap_config(body.project_name) if body.project_name else None
    if stored is None and body.project_id:
        stored = next((c for c in repo.list_sap_configs()
                       if (c.get("project_id") or "").lower() == body.project_id.lower()), None)
    key = {"BP": "bp", "MATERIAL": "material", "PAN": "pan"}[body.service_type]
    password = body.password or (sap.decrypt(stored.get(f"{key}_password_enc") or "", sap_secret) if stored else "")
    base = body.base_url or (stored or {}).get("base_url") or ""
    user = body.comm_user or (stored or {}).get(f"{key}_comm_user") or ""
    pan = body.custom_pan_endpoint or (stored or {}).get("custom_pan_endpoint")
    result = sap.test_connection(base, user, password, body.service_type, pan)
    # Remember the last result per service, but only when the test used the saved settings.
    same_as_saved = stored and not body.password and base.rstrip("/") == (stored.get("base_url") or "").rstrip("/") \
        and user == (stored.get(f"{key}_comm_user") or "") and (body.service_type != "PAN" or pan == stored.get("custom_pan_endpoint"))
    if same_as_saved:
        tests = dict(stored.get("last_tests") or {})
        tests[body.service_type] = {"success": result["success"], "message": result["message"],
                                    "at": datetime.now(timezone.utc).isoformat(), "by": a["username"]}
        try:
            repo.save_sap_config({"project_name": stored["project_name"], "last_tests": tests})
        except Exception as e:  # column missing before migration 003: the test result still returns
            log.warning("Could not store SAP test result: %s", e)
    return result


@admin.get("/audit")
def admin_audit(a: Admin, repo: Repo):
    return repo.list_audit(300)


# ---------------------------------------------------------------------------
# app
# ---------------------------------------------------------------------------
app = FastAPI(title="Migration Cockpit API", version="3.0", docs_url="/api/docs",
              openapi_url="/api/openapi.json", redoc_url=None)


@app.middleware("http")
async def body_limits_and_gzip(request: Request, call_next):
    """Rejects oversized bodies and accepts gzip-compressed request bodies (large rule sets)."""
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        body = await request.body()
        if len(body) > settings.max_body_mb * 1024 * 1024:
            return JSONResponse({"detail": "The request is too large. Split the data into smaller files."}, status_code=413)
        if request.headers.get("content-encoding", "").lower() == "gzip":
            try:
                body = gzip.decompress(body)
            except OSError:
                return JSONResponse({"detail": "Compressed request could not be read."}, status_code=400)
            if len(body) > 60 * 1024 * 1024:
                return JSONResponse({"detail": "The request is too large."}, status_code=413)
            request._body = body
            request.scope["headers"] = [(k, v) for k, v in request.scope["headers"]
                                        if k not in (b"content-encoding", b"content-length")]
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("Cache-Control", "no-store")
    return response


app.add_middleware(GZipMiddleware, minimum_size=1024)
if settings.cors_origins:
    app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_methods=["*"],
                       allow_headers=["*"])

for r in (auth, projects, ws, admin):
    app.include_router(r)


@app.get("/api/health")
def health():
    return {"ok": True}


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    log.exception("unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse({"detail": "Something went wrong on the server. Please try again."}, status_code=500)
