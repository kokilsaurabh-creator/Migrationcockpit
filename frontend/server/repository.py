"""All database access goes through this module.

SupabaseRepository talks to the real database with the service key (server only).
MemoryRepository has the same methods and is used by the tests and demo mode.

Reads that decide XML output (mappings, rules, storage locations) use the same
queries the old browser code used, so rows come back in the same order and the
generated XML stays identical. The old 10,000/20,000/1,000-row caps are gone.
"""
from __future__ import annotations

import itertools
import uuid
from datetime import datetime, timezone
from typing import Any

PAGE = 1000
LOCK_MASTER = "__LOCK__"  # lock flags live in project_fixed_rules rows with this master_type (old app's format)
SNAPSHOTS_KEPT = 10
RUNS_KEPT = 20


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class SupabaseRepository:
    def __init__(self, url: str, key: str):
        from supabase import create_client  # lazy: tests don't need the package
        self.db = create_client(url, key)

    def _t(self, name: str):
        return self.db.table(name)

    def _all(self, build) -> list[dict]:
        """Pages through a query. `build` returns a fresh query each time (same as the old .range loop)."""
        rows, start = [], 0
        while True:
            data = build().range(start, start + PAGE - 1).execute().data or []
            rows.extend(data)
            if len(data) < PAGE:
                return rows
            start += PAGE

    def _rpc(self, fn: str, params: dict):
        return self.db.rpc(fn, params).execute().data

    # users ------------------------------------------------------------------
    def get_user_by_username(self, username):
        res = self._t("app_users").select("*").eq("username", username).limit(1).execute()
        return res.data[0] if res.data else None

    def get_user(self, user_id):
        res = self._t("app_users").select("*").eq("id", user_id).limit(1).execute()
        return res.data[0] if res.data else None

    def list_users(self):
        return self._t("app_users").select("id, username, role, is_locked, failed_attempts, created_at") \
            .order("created_at", desc=True).execute().data or []

    def create_user(self, row):
        return self._t("app_users").insert(row).execute().data[0]

    def update_user(self, user_id, fields):
        self._t("app_users").update(fields).eq("id", user_id).execute()

    # projects, permissions, locks ----------------------------------------
    def list_projects(self):
        return self._all(lambda: self._t("migration_projects").select("project_name, master_type, created_at"))

    def create_project(self, project, master):
        self._t("migration_projects").insert({"project_name": project, "master_type": master}).execute()

    def delete_project(self, project):
        return self._rpc("delete_project_cascade", {"p_project": project})

    def project_counts(self, project):
        def count(table, **eq):
            q = self._t(table).select("*", count="exact", head=True).eq("project_name", project)
            for k, v in eq.items():
                q = q.neq(k, v)
            return q.execute().count or 0
        return {"migration_projects": count("migration_projects"), "user_permissions": count("user_permissions"),
                "field_mappings": count("field_mappings"),
                "project_fixed_rules": count("project_fixed_rules", master_type=LOCK_MASTER),
                "PlantStorageLocationMapping": count("PlantStorageLocationMapping")}

    def list_permissions(self, user_id=None):
        def build():
            q = self._t("user_permissions").select("id, user_id, project_name, master_type")
            return q.eq("user_id", user_id) if user_id is not None else q
        return self._all(build)

    def add_permission(self, user_id, project, master):
        self._t("user_permissions").upsert({"user_id": user_id, "project_name": project, "master_type": master},
                                           on_conflict="user_id,project_name,master_type").execute()

    def delete_permission(self, permission_id):
        self._t("user_permissions").delete().eq("id", permission_id).execute()

    def get_permission(self, permission_id):
        res = self._t("user_permissions").select("*").eq("id", permission_id).limit(1).execute()
        return res.data[0] if res.data else None

    def list_locks(self):
        rows = self._t("project_fixed_rules").select("project_name, rule_data").eq("master_type", LOCK_MASTER).execute().data or []
        out: dict[str, dict[str, bool]] = {}
        for r in rows:
            for m, v in (r.get("rule_data") or {}).items():
                out.setdefault((r["project_name"] or "").strip(), {})[m] = bool(v)
        return out

    def set_lock(self, project, master, locked):
        self._rpc("set_project_lock", {"p_project": project, "p_master": master, "p_locked": locked})

    # mappings -------------------------------------------------------------
    def list_mapping_rows(self, project):
        # Same query as the old fetchMappingsForProject: no ORDER BY, so the order matches.
        return self._all(lambda: self._t("field_mappings").select("*").eq("project_name", project))

    def apply_mapping_ops(self, project, ops):
        return self._rpc("apply_mapping_changes", {"p_project": project, "p_ops": ops})

    # rules ------------------------------------------------------------------
    def list_rules(self, project, master):
        # seq preserves the order the old app read rules in (see db/migrations/001_api.sql)
        return self._all(lambda: self._t("project_fixed_rules").select("id, rule_data")
                         .eq("project_name", project).eq("master_type", master).order("seq"))

    def replace_rules(self, project, master, rules, username):
        return self._rpc("replace_project_rules", {"p_project": project, "p_master": master,
                                                   "p_rules": rules, "p_username": username})

    def list_rule_snapshots(self, project, master):
        return self._t("rule_snapshots").select("id, at, username, row_count").eq("project_name", project) \
            .eq("master_type", master).order("id", desc=True).execute().data or []

    def get_rule_snapshot(self, snapshot_id):
        res = self._t("rule_snapshots").select("*").eq("id", snapshot_id).limit(1).execute()
        return res.data[0] if res.data else None

    # storage locations ------------------------------------------------------
    def list_storage(self, project):
        return self._all(lambda: self._t("PlantStorageLocationMapping").select("*").eq("project_name", project)
                         .order("plant_code").order("storage_location_code"))

    def add_storage(self, rows):
        for i in range(0, len(rows), 500):
            self._t("PlantStorageLocationMapping").insert(rows[i:i + 500]).execute()

    def get_storage(self, item_id):
        res = self._t("PlantStorageLocationMapping").select("*").eq("id", item_id).limit(1).execute()
        return res.data[0] if res.data else None

    def delete_storage(self, item_id):
        self._t("PlantStorageLocationMapping").delete().eq("id", item_id).execute()

    def clear_storage(self, project):
        self._t("PlantStorageLocationMapping").delete().eq("project_name", project).execute()

    # SAP tenant configs -----------------------------------------------------
    def list_sap_configs(self):
        return self._t("sap_tenant_configs").select("*").order("project_name").execute().data or []

    def get_sap_config(self, project):
        res = self._t("sap_tenant_configs").select("*").eq("project_name", project).limit(1).execute()
        return res.data[0] if res.data else None

    def save_sap_config(self, row):
        self._t("sap_tenant_configs").upsert(row, on_conflict="project_name").execute()

    def delete_sap_config(self, project):
        self._t("sap_tenant_configs").delete().eq("project_name", project).execute()

    # generation runs --------------------------------------------------------
    def add_run(self, run):
        return self._rpc("add_generation_run", {"p_run": run})

    def list_runs(self, project, master):
        return self._t("generation_runs").select("id, at, username, filename, source_records, expanded_records, size_bytes") \
            .eq("project_name", project).eq("master_type", master).order("id", desc=True).execute().data or []

    def get_run(self, run_id):
        res = self._t("generation_runs").select("*").eq("id", run_id).limit(1).execute()
        return res.data[0] if res.data else None

    # audit ------------------------------------------------------------------
    def add_audit(self, entry):
        self._t("audit_log").insert(entry).execute()

    def list_audit(self, limit=300):
        return self._t("audit_log").select("*").order("at", desc=True).limit(limit).execute().data or []


class MemoryRepository:
    """In-memory stand-in with the same behaviour, for tests and demo mode."""

    def __init__(self):
        self.users: list[dict] = []
        self.projects: list[dict] = []
        self.permissions: list[dict] = []
        self.mappings: list[dict] = []
        self.rules: list[dict] = []           # includes __LOCK__ rows, like the real table
        self.snapshots: list[dict] = []
        self.storage: list[dict] = []
        self.sap: dict[str, dict] = {}
        self.runs: list[dict] = []
        self.audit: list[dict] = []
        self._seq = itertools.count(1)

    @staticmethod
    def _id() -> str:
        return str(uuid.uuid4())

    # users
    def get_user_by_username(self, username):
        return next((dict(u) for u in self.users if u["username"] == username), None)

    def get_user(self, user_id):
        return next((dict(u) for u in self.users if str(u["id"]) == str(user_id)), None)

    def list_users(self):
        return [{k: u.get(k) for k in ("id", "username", "role", "is_locked", "failed_attempts", "created_at")}
                for u in sorted(self.users, key=lambda u: u.get("created_at", ""), reverse=True)]

    def create_user(self, row):
        if any(u["username"] == row["username"] for u in self.users):
            raise ValueError("duplicate key value violates unique constraint app_users_username_key")
        u = {"id": self._id(), "is_locked": False, "failed_attempts": 0, "created_at": _now(), **row}
        self.users.append(u)
        return dict(u)

    def update_user(self, user_id, fields):
        for u in self.users:
            if str(u["id"]) == str(user_id):
                u.update(fields)

    # projects, permissions, locks
    def list_projects(self):
        return [dict(p) for p in self.projects]

    def create_project(self, project, master):
        if any(p["project_name"] == project and p["master_type"] == master for p in self.projects):
            raise ValueError("duplicate key value violates unique constraint")
        self.projects.append({"project_name": project, "master_type": master, "created_at": _now()})

    def project_counts(self, project):
        return {"migration_projects": sum(p["project_name"] == project for p in self.projects),
                "user_permissions": sum(p["project_name"] == project for p in self.permissions),
                "field_mappings": sum(m["project_name"] == project for m in self.mappings),
                "project_fixed_rules": sum(r["project_name"] == project and r["master_type"] != LOCK_MASTER for r in self.rules),
                "PlantStorageLocationMapping": sum(s["project_name"] == project for s in self.storage)}

    def delete_project(self, project):
        counts = self.project_counts(project)
        for name in ("projects", "permissions", "mappings", "rules", "storage", "snapshots", "runs"):
            setattr(self, name, [r for r in getattr(self, name) if r.get("project_name") != project])
        self.sap.pop(project, None)
        return counts

    def list_permissions(self, user_id=None):
        return [dict(p) for p in self.permissions if user_id is None or str(p["user_id"]) == str(user_id)]

    def add_permission(self, user_id, project, master):
        if not any(str(p["user_id"]) == str(user_id) and p["project_name"] == project and p["master_type"] == master
                   for p in self.permissions):
            self.permissions.append({"id": self._id(), "user_id": user_id, "project_name": project, "master_type": master})

    def delete_permission(self, permission_id):
        self.permissions = [p for p in self.permissions if str(p["id"]) != str(permission_id)]

    def get_permission(self, permission_id):
        return next((dict(p) for p in self.permissions if str(p["id"]) == str(permission_id)), None)

    def list_locks(self):
        out: dict[str, dict[str, bool]] = {}
        for r in self.rules:
            if r["master_type"] == LOCK_MASTER:
                for m, v in r["rule_data"].items():
                    out.setdefault(r["project_name"].strip(), {})[m] = bool(v)
        return out

    def set_lock(self, project, master, locked):
        row = next((r for r in self.rules if r["project_name"] == project and r["master_type"] == LOCK_MASTER), None)
        if row:
            row["rule_data"] = {**row["rule_data"], master: locked}
        else:
            self.rules.append({"id": self._id(), "seq": next(self._seq), "project_name": project,
                               "master_type": LOCK_MASTER, "rule_data": {master: locked}})

    # mappings
    def list_mapping_rows(self, project):
        return [dict(m) for m in self.mappings if m["project_name"] == project]

    def apply_mapping_ops(self, project, ops):
        for op in ops:
            if op["op"] == "delete":
                ids = set(op["ids"])
                self.mappings = [m for m in self.mappings if not (m["project_name"] == project and m["id"] in ids)]
            elif op["op"] == "update":
                for m in self.mappings:
                    if m["id"] == op["id"] and m["project_name"] == project:
                        m.update(op["row"])
            elif op["op"] == "upsert":
                row = op["row"]
                existing = next((m for m in self.mappings if m["project_name"] == project
                                 and m["sap_structure"] == row["sap_structure"] and m["field_name"] == row["field_name"]), None)
                if existing:
                    existing.update(row)
                else:
                    self.mappings.append({"id": self._id(), **row})
        return len(ops)

    # rules
    def list_rules(self, project, master):
        return [{"id": r["id"], "rule_data": r["rule_data"]}
                for r in sorted(self.rules, key=lambda r: r["seq"])
                if r["project_name"] == project and r["master_type"] == master]

    def replace_rules(self, project, master, rules, username):
        current = self.list_rules(project, master)
        if current:
            self.snapshots.append({"id": next(self._seq), "at": _now(), "username": username, "project_name": project,
                                   "master_type": master, "row_count": len(current),
                                   "rules": [r["rule_data"] for r in current]})
            mine = [s for s in self.snapshots if s["project_name"] == project and s["master_type"] == master]
            drop = {s["id"] for s in mine[:-SNAPSHOTS_KEPT]}
            self.snapshots = [s for s in self.snapshots if s["id"] not in drop]
        self.rules = [r for r in self.rules if not (r["project_name"] == project and r["master_type"] == master)]
        for data in rules:
            self.rules.append({"id": self._id(), "seq": next(self._seq), "project_name": project,
                               "master_type": master, "rule_data": data})
        return len(rules)

    def list_rule_snapshots(self, project, master):
        return [{k: s[k] for k in ("id", "at", "username", "row_count")} for s in reversed(self.snapshots)
                if s["project_name"] == project and s["master_type"] == master]

    def get_rule_snapshot(self, snapshot_id):
        return next((dict(s) for s in self.snapshots if str(s["id"]) == str(snapshot_id)), None)

    # storage
    def list_storage(self, project):
        return sorted((dict(s) for s in self.storage if s["project_name"] == project),
                      key=lambda s: (s["plant_code"], s["storage_location_code"]))

    def add_storage(self, rows):
        for r in rows:
            if any(s["project_name"] == r["project_name"] and s["plant_code"] == r["plant_code"]
                   and s["storage_location_code"] == r["storage_location_code"] for s in self.storage):
                raise ValueError("duplicate key value violates unique constraint unique_project_plant_sloc")
            self.storage.append({"id": next(self._seq), "created_at": _now(), **r})

    def get_storage(self, item_id):
        return next((dict(s) for s in self.storage if str(s["id"]) == str(item_id)), None)

    def delete_storage(self, item_id):
        self.storage = [s for s in self.storage if str(s["id"]) != str(item_id)]

    def clear_storage(self, project):
        self.storage = [s for s in self.storage if s["project_name"] != project]

    # SAP
    def list_sap_configs(self):
        return [dict(v) for _, v in sorted(self.sap.items())]

    def get_sap_config(self, project):
        return dict(self.sap[project]) if project in self.sap else None

    def save_sap_config(self, row):
        self.sap[row["project_name"]] = {**self.sap.get(row["project_name"], {}), **row}

    def delete_sap_config(self, project):
        self.sap.pop(project, None)

    # runs
    def add_run(self, run):
        rid = next(self._seq)
        self.runs.append({"id": rid, "at": _now(), **run})
        mine = [r for r in self.runs if r["project_name"] == run["project_name"] and r["master_type"] == run["master_type"]]
        drop = {r["id"] for r in mine[:-RUNS_KEPT]}
        self.runs = [r for r in self.runs if r["id"] not in drop]
        return rid

    def list_runs(self, project, master):
        keys = ("id", "at", "username", "filename", "source_records", "expanded_records", "size_bytes")
        return [{k: r.get(k) for k in keys} for r in reversed(self.runs)
                if r["project_name"] == project and r["master_type"] == master]

    def get_run(self, run_id):
        return next((dict(r) for r in self.runs if str(r["id"]) == str(run_id)), None)

    # audit
    def add_audit(self, entry):
        self.audit.append({"id": next(self._seq), "at": _now(), **entry})

    def list_audit(self, limit=300):
        return list(reversed(self.audit))[:limit]
