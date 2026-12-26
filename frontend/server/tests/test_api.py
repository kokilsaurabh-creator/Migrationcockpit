import base64
import gzip
import hashlib
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from server import main, sap
from server.repository import MemoryRepository

SECRET = "test-secret-that-is-long-enough-for-hs256-0123456789"


def sha(p):
    return hashlib.sha256(p.encode()).hexdigest()


@pytest.fixture()
def repo():
    r = MemoryRepository()
    r.create_user({"username": "admin", "password_hash": sha("Adm1n-Test-Only"), "role": "Admin"})
    r.create_user({"username": "tester", "password_hash": sha("User1234"), "role": "User"})
    r.create_project("PROJ_A", "Material Master")
    r.create_project("PROJ_B", "Material Master")
    return r


@pytest.fixture()
def client(repo):
    main.app.dependency_overrides[main.get_repo] = lambda: repo
    main.app.dependency_overrides[main.get_secret] = lambda: SECRET
    main.app.dependency_overrides[main.get_sap_secret] = lambda: "sap-secret"
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def login(client, u, p):
    r = client.post("/api/auth/login", json={"username": u, "password": p})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def grant(client, admin, repo, user="tester", projects=("PROJ_A",), masters=("Customer Master",)):
    uid = repo.get_user_by_username(user)["id"]
    r = client.post("/api/admin/permissions", headers=admin, json={"user_id": uid, "projects": list(projects), "masters": list(masters)})
    assert r.status_code == 200, r.text


# --- auth ---------------------------------------------------------------------------
def test_existing_passwords_work_and_stay_compatible_during_preview(client, repo):
    login(client, "admin", "Adm1n-Test-Only")
    assert repo.get_user_by_username("admin")["password_hash"] == sha("Adm1n-Test-Only")  # LEGACY_COMPAT on: not upgraded


def test_password_upgraded_after_cutover(client, repo, monkeypatch):
    monkeypatch.setattr(main, "settings", main.settings.__class__(legacy_compat=False))
    h = login(client, "admin", "Adm1n-Test-Only")
    assert repo.get_user_by_username("admin")["password_hash"].startswith("$2")
    assert client.get("/api/auth/me", headers=h).status_code == 200  # token issued with the new hash
    login(client, "admin", "Adm1n-Test-Only")


def test_wrong_password_locks_after_five(client, repo):
    for i in range(4):
        assert client.post("/api/auth/login", json={"username": "tester", "password": "x"}).status_code == 401
    r = client.post("/api/auth/login", json={"username": "tester", "password": "x"})
    assert r.status_code == 403 and repo.get_user_by_username("tester")["is_locked"]
    assert client.post("/api/auth/login", json={"username": "tester", "password": "User1234"}).status_code == 403


def test_locked_account_session_is_refused(client, repo):
    h = login(client, "tester", "User1234")
    repo.update_user(repo.get_user_by_username("tester")["id"], {"is_locked": True})
    assert client.get("/api/auth/me", headers=h).status_code == 403


def test_everything_needs_a_token(client):
    for path in ["/api/projects", "/api/ws/PROJ_A/Material Master/mappings", "/api/admin/users"]:
        assert client.get(path).status_code == 401


def test_password_change_signs_out_other_sessions(client):
    a = login(client, "tester", "User1234")
    b = login(client, "tester", "User1234")
    r = client.post("/api/auth/change-password", headers=b, json={"current_password": "User1234", "new_password": "Changed99"})
    assert r.status_code == 200
    assert client.get("/api/auth/me", headers=a).status_code == 401
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {r.json()['token']}"}).status_code == 200


# --- projects & access -----------------------------------------------------------------
def test_admin_sees_migration_projects_user_sees_permissions(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    listed = client.get("/api/projects", headers=admin).json()
    assert {p["project_name"] for p in listed} == {"PROJ_A", "PROJ_B"}
    # Admins open all three masters of every project, as in the original app.
    assert all(p["masters"] == ["Material Master", "Vendor Master", "Customer Master", "BOM Master", "Routing Master", "Production Version"] for p in listed)
    grant(client, admin, repo)
    user = login(client, "tester", "User1234")
    assert client.get("/api/projects", headers=user).json() == [
        {"project_name": "PROJ_A", "masters": ["Customer Master"], "locks": {"Customer Master": False}}]


def test_user_cannot_open_other_masters_or_admin(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    grant(client, admin, repo)
    user = login(client, "tester", "User1234")
    assert client.get("/api/ws/PROJ_A/Customer Master/mappings", headers=user).status_code == 200
    assert client.get("/api/ws/PROJ_A/Material Master/mappings", headers=user).status_code == 403
    assert client.get("/api/ws/PROJ_B/Customer Master/rules", headers=user).status_code == 403
    assert client.get("/api/admin/users", headers=user).status_code == 403
    assert client.post("/api/projects", headers=user, json={"project_name": "X", "master_type": "Material Master"}).status_code == 403


def test_create_project_names(client):
    admin = login(client, "admin", "Adm1n-Test-Only")
    for ok in ["Client Master Data", "WAVE DEV", "A", "EU_2026 (Wave-1)"]:
        assert client.post("/api/projects", headers=admin, json={"project_name": ok, "master_type": "Vendor Master"}).status_code == 201, ok
    for bad in ["../x", "a/b", "", " ", "-x", "x" * 121]:
        assert client.post("/api/projects", headers=admin, json={"project_name": bad, "master_type": "Vendor Master"}).status_code == 400, bad
    assert client.post("/api/projects", headers=admin, json={"project_name": "PROJ_A", "master_type": "Material Master"}).status_code == 409


# --- mappings ---------------------------------------------------------------------------
def test_mapping_save_and_read_back(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    base = "/api/ws/PROJ_A/Customer Master"
    repo.mappings.append({"id": "legacy1", "project_name": "PROJ_A", "sap_structure": "UNKNOWN", "view_name": "1. General Data",
                          "field_name": "Customer Number", "mapping_type": "Keep Blank", "fixed_value": "", "is_mandatory": True})
    repo.mappings.append({"id": "other", "project_name": "PROJ_A", "sap_structure": "Basic Data", "view_name": "Basic Data",
                          "field_name": "MATNR", "mapping_type": "Keep Blank", "fixed_value": "", "is_mandatory": False})
    rows = client.get(f"{base}/mappings", headers=admin).json()
    assert [r["id"] for r in rows] == ["legacy1"]  # Material row filtered out
    r = client.put(f"{base}/mappings", headers=admin, json={"view": "General Data", "items": [
        {"fieldName": "KUNNR", "fieldDescription": "Customer Number", "mappingType": "Based on User Input", "isMandatory": True},
        {"fieldName": "NOPE", "mappingType": "Keep Blank"}]})
    assert r.json() == {"count": 1, "skipped": ["NOPE"]}
    rows = client.get(f"{base}/mappings", headers=admin).json()
    assert len(rows) == 1 and rows[0]["id"] == "legacy1" and rows[0]["field_name"] == "KUNNR"
    assert rows[0]["mapping_type"] == "Based on User Input"


def test_fixed_value_cannot_be_blank(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    base = "/api/ws/PROJ_A/Customer Master"
    r = client.put(f"{base}/mappings", headers=admin, json={"view": "General Data", "items": [
        {"fieldName": "KTOKD", "mappingType": "Fixed Values", "fixedValue": "   "}]})
    assert r.status_code == 422 and "Enter a fixed value for KTOKD" in r.text
    r = client.put(f"{base}/mappings", headers=admin, json={"view": "General Data", "items": [
        {"fieldName": "KTOKD", "mappingType": "Fixed Values", "fixedValue": "CUST"}]})
    assert r.status_code == 200 and r.json()["count"] == 1


def test_lock_blocks_every_change_server_side(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    grant(client, admin, repo)
    assert client.post("/api/admin/locks", headers=admin, json={"project_name": "PROJ_A", "master_type": "Customer Master", "locked": True}).status_code == 200
    user = login(client, "tester", "User1234")
    base = "/api/ws/PROJ_A/Customer Master"
    assert client.get(f"{base}/state", headers=user).json() == {"locked": True}
    assert client.put(f"{base}/mappings", headers=user, json={"view": "General Data", "items": [
        {"fieldName": "KUNNR", "mappingType": "Keep Blank"}]}).status_code == 423
    assert client.put(f"{base}/rules", headers=user, json={"rules": []}).status_code == 423
    # stored in the old app's format, so the old app sees the same lock
    lock = next(r for r in repo.rules if r["master_type"] == "__LOCK__")
    assert lock["rule_data"] == {"Customer Master": True}
    client.post("/api/admin/locks", headers=admin, json={"project_name": "PROJ_A", "locked": False})
    assert client.put(f"{base}/rules", headers=user, json={"rules": []}).status_code == 200
    assert lock["rule_data"] == {"Customer Master": False, "Material Master": False, "Vendor Master": False, "BOM Master": False, "Routing Master": False, "Production Version": False}


# --- rules ------------------------------------------------------------------------------
def test_rules_replace_keep_order_history_and_lock_row(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    client.post("/api/admin/locks", headers=admin, json={"project_name": "PROJ_A", "master_type": "Vendor Master", "locked": False})
    base = "/api/ws/PROJ_A/Material Master"
    v1 = [{"Plant": str(i), "id": "x", "project_name": "evil"} for i in range(5)]
    assert client.put(f"{base}/rules", headers=admin, json={"rules": v1}).json() == {"saved": 5}
    got = client.get(f"{base}/rules", headers=admin).json()
    assert [r["rule_data"] for r in got] == [{"Plant": str(i)} for i in range(5)]
    body = gzip.compress(json.dumps({"rules": [{"Plant": "Z"}]}).encode())
    r = client.put(f"{base}/rules", headers={**admin, "Content-Encoding": "gzip", "Content-Type": "application/json"}, content=body)
    assert r.json() == {"saved": 1}
    hist = client.get(f"{base}/rules/history", headers=admin).json()
    assert hist[0]["row_count"] == 5 and hist[0]["username"] == "admin"
    client.post(f"{base}/rules/history/{hist[0]['id']}/restore", headers=admin)
    assert len(client.get(f"{base}/rules", headers=admin).json()) == 5
    assert any(r["master_type"] == "__LOCK__" for r in repo.rules)  # lock row untouched


# --- admin ------------------------------------------------------------------------------
def test_user_admin(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    assert client.post("/api/admin/users", headers=admin, json={"username": "newuser", "password": "short", "role": "User"}).status_code == 400
    r = client.post("/api/admin/users", headers=admin, json={"username": "newuser", "password": "Welcome123", "role": "User"})
    assert r.status_code == 201
    uid = r.json()["id"]
    assert repo.get_user(uid)["password_hash"] == sha("Welcome123")  # old app can still log this user in
    assert client.post("/api/admin/users", headers=admin, json={"username": "newuser", "password": "Welcome123"}).status_code == 409
    client.patch(f"/api/admin/users/{uid}", headers=admin, json={"is_locked": True})
    assert client.post("/api/auth/login", json={"username": "newuser", "password": "Welcome123"}).status_code == 403
    client.patch(f"/api/admin/users/{uid}", headers=admin, json={"is_locked": False})
    client.post(f"/api/admin/users/{uid}/reset-password", headers=admin, json={"new_password": "Reset12345"})
    login(client, "newuser", "Reset12345")
    me = repo.get_user_by_username("admin")["id"]
    assert client.patch(f"/api/admin/users/{me}", headers=admin, json={"is_locked": True}).status_code == 400


def test_delete_project_needs_confirmation_and_purges(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    grant(client, admin, repo, projects=("PROJ_A",))
    client.put("/api/ws/PROJ_A/Material Master/rules", headers=admin, json={"rules": [{"Plant": "1"}]})
    counts = client.get("/api/admin/projects/PROJ_A/counts", headers=admin).json()
    assert counts["project_fixed_rules"] == 1 and counts["user_permissions"] == 1
    assert client.request("DELETE", "/api/admin/projects/PROJ_A", headers=admin, json={"confirm": "wrong-name"}).status_code == 400
    assert client.request("DELETE", "/api/admin/projects/PROJ_A", headers=admin, json={"confirm": "PROJ_A"}).status_code == 200
    assert not repo.list_rules("PROJ_A", "Material Master") and not repo.list_permissions()


def test_storage_locations_upload_dedupes(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    rows = [{"plant_code": "1000", "storage_location_code": "0001"}, {"plant_code": " 1000", "storage_location_code": "0001 "},
            {"plant_code": "nan", "storage_location_code": "x"}, {"plant_code": "2000", "storage_location_code": "0002"}]
    assert client.post("/api/admin/storage-locations", headers=admin, json={"project_name": "PROJ_A", "rows": rows}).json() == {"processed": 4, "added": 2}
    assert client.post("/api/admin/storage-locations", headers=admin, json={"project_name": "PROJ_A", "rows": rows}).json()["added"] == 0
    got = client.get("/api/ws/PROJ_A/Material Master/storage-locations", headers=admin).json()
    assert [(g["plant_code"], g["storage_location_code"]) for g in got] == [("1000", "0001"), ("2000", "0002")]


def test_generation_runs(client):
    admin = login(client, "admin", "Adm1n-Test-Only")
    base = "/api/ws/PROJ_A/Material Master"
    xml = "<?xml version='1.0'?><Workbook>é</Workbook>"
    r = client.post(f"{base}/runs", headers=admin, json={"filename": "PROJ_A_Material_Master_Payload.xml", "source_records": 2,
                                                       "expanded_records": 4, "xml_gz": base64.b64encode(gzip.compress(xml.encode())).decode()})
    rid = r.json()["id"]
    assert client.get(f"{base}/runs", headers=admin).json()[0]["size_bytes"] == len(xml.encode())
    assert client.get(f"{base}/runs/{rid}/xml", headers=admin).content.decode() == xml
    assert client.get(f"/api/ws/PROJ_A/Vendor Master/runs/{rid}/xml", headers=admin).status_code == 404


# --- SAP --------------------------------------------------------------------------------
def test_sap_config_passwords_encrypted_and_masked(client, repo):
    admin = login(client, "admin", "Adm1n-Test-Only")
    body = {"project_name": "PROJ_A", "base_url": "https://my300000.s4hana.ondemand.com/", "bp_comm_user": "BPU",
            "bp_password": "Secret!1", "material_comm_user": "MAT", "material_password": "Mat!2"}
    out = client.put("/api/admin/sap-tenants", headers=admin, json=body).json()
    assert out["bp_password_masked"] == sap.MASK and "Secret" not in json.dumps(out)
    stored = repo.get_sap_config("PROJ_A")
    assert stored["bp_password_enc"].startswith("enc:") and sap.decrypt(stored["bp_password_enc"], "sap-secret") == "Secret!1"
    client.put("/api/admin/sap-tenants", headers=admin, json={**body, "bp_password": "", "bp_comm_user": "BPU2"})
    assert sap.decrypt(repo.get_sap_config("PROJ_A")["bp_password_enc"], "sap-secret") == "Secret!1"  # kept
    assert client.put("/api/admin/sap-tenants", headers=admin, json={**body, "base_url": "http://plain"}).status_code == 400


def test_duplicate_check_without_sap_config_says_so(client):
    admin = login(client, "admin", "Adm1n-Test-Only")
    r = client.post("/api/ws/PROJ_A/Material Master/duplicates", headers=admin, json={"records": [{"Product Number": "M1"}]})
    assert r.status_code == 409 and "No SAP tenant" in r.json()["detail"]


def test_duplicate_check_queries_sap_with_escaped_filters():
    seen = []

    def handler(request: httpx.Request):
        seen.append(request)
        if "A_ProductDescription" in request.url.path and "M''1" in request.url.params.get("$filter", ""):
            return httpx.Response(200, json={"d": {"results": [{"Product": "M'1", "ProductDescription": "Bolt"}]}})
        return httpx.Response(200, json={"d": {"results": []}})

    cfg = {"project_name": "P", "base_url": "https://sap.example.com", "material_comm_user": "MAT",
           "material_password_enc": sap.encrypt("pw", "k")}
    with httpx.Client(transport=httpx.MockTransport(handler)) as c:
        out = sap.check_duplicates(cfg, "k", "Material Master", [{"Product Number": "M'1"}, {"Product Number": "M2"}], client=c)
    assert out["results"][0][0]["match_tier"] == "HARD" and out["results"][1] == []
    assert seen[0].url.params["$filter"] == "Product eq 'M''1'"
    assert seen[0].headers["authorization"].startswith("Basic ")


def test_sap_test_connection_uses_stored_password(client, repo, monkeypatch):
    admin = login(client, "admin", "Adm1n-Test-Only")
    client.put("/api/admin/sap-tenants", headers=admin, json={"project_name": "PROJ_A", "base_url": "https://sap.example.com",
                                                             "bp_comm_user": "BPU", "bp_password": "pw1"})
    calls = []
    monkeypatch.setattr(sap, "test_connection", lambda base, user, pw, st, pan=None: calls.append((base, user, pw, st)) or
                        {"success": True, "service_type": st, "message": "ok", "status_code": 200})
    r = client.post("/api/admin/sap-tenants/test", headers=admin, json={"project_name": "PROJ_A", "service_type": "BP"})
    assert r.json()["success"] and calls == [("https://sap.example.com", "BPU", "pw1", "BP")]


def test_audit_and_headers(client):
    admin = login(client, "admin", "Adm1n-Test-Only")
    r = client.get("/api/admin/audit", headers=admin)
    assert r.json()[0]["action"] == "login" and r.headers["x-content-type-options"] == "nosniff"


def test_body_limit(client, monkeypatch):
    admin = login(client, "admin", "Adm1n-Test-Only")
    monkeypatch.setattr(main, "settings", main.settings.__class__(max_body_mb=0.001))
    r = client.put("/api/ws/PROJ_A/Material Master/rules", headers=admin, json={"rules": [{"Plant": "x" * 5000}]})
    assert r.status_code == 413


def test_sap_code_check_and_last_test(client, repo, monkeypatch):
    admin = login(client, "admin", "Adm1n-Test-Only")
    client.put("/api/admin/sap-tenants", headers=admin, json={"project_name": "PROJ_A", "base_url": "https://sap.example.com",
               "bp_comm_user": "U", "bp_password": "P", "material_comm_user": "M", "material_password": "Q"})
    calls = []

    def fake(url, user, password, params=None, **kw):
        calls.append(url)
        if "A_Plant" in url:
            return {"success": True, "status_code": 200, "data": [{"Plant": "1000"}]}
        return {"success": False, "status_code": 404, "error": "nf", "data": []}
    monkeypatch.setattr(sap, "query_odata", fake)
    out = client.post("/api/ws/PROJ_A/Material%20Master/sap-codes", headers=admin,
                      json={"codes": {"plant": ["1000", "2000", " "], "sales_org": ["S1"]}}).json()
    assert out["plant"] == {"checked": True, "missing": ["2000"], "count": 2}
    assert out["sales_org"]["checked"] is False
    client.post("/api/admin/sap-tenants/test", headers=admin, json={"project_name": "PROJ_A", "service_type": "BP"})
    cfg = client.get("/api/admin/sap-tenants", headers=admin).json()[0]
    assert cfg["last_tests"]["BP"]["success"] is False and cfg["last_tests"]["BP"]["by"] == "admin"


def test_query_odata_retries_then_caches(monkeypatch):
    seq = iter([503, 200, 200])

    class C:
        n = 0
        def get(self, *a, **k):
            C.n += 1
            code = next(seq)
            return httpx.Response(code, json={"d": {"results": [{"x": 1}]}}, request=httpx.Request("GET", "https://x"))
    monkeypatch.setattr(sap.time, "sleep", lambda s: None)
    sap._CACHE.clear()
    r1 = sap.query_odata("https://x/A", "u", "p", client=C(), cache=True)
    r2 = sap.query_odata("https://x/A", "u", "p", client=C(), cache=True)
    assert r1["success"] and r2 == r1 and C.n == 2


def test_bom_master_schema_and_sap_lookup(client, repo, monkeypatch):
    from server import schema
    assert "BOM Item" in schema.load_schema("BOM Master")
    admin = login(client, "admin", "Adm1n-Test-Only")
    client.put("/api/admin/sap-tenants", headers=admin, json={"project_name": "PROJ_A", "base_url": "https://sap.example.com",
               "bp_comm_user": "U", "bp_password": "P", "material_comm_user": "M", "material_password": "Q"})
    seen = []

    def fake(url, user, password, params=None, **kw):
        seen.append((url, user, params["$filter"]))
        return {"success": True, "status_code": 200, "data": [{"Material": "FG1"}]}
    monkeypatch.setattr(sap, "query_odata", fake)
    rec = {"Material Number": "FG1", "Plant": "1000", "BOM Usage": "1", "Alternative BOM": "01"}
    out = client.post("/api/ws/PROJ_A/BOM%20Master/duplicates", headers=admin, json={"records": [rec]}).json()
    assert out["results"][0][0]["sap_id"] == "FG1 / 1000 / 1 / 01"
    assert "MaterialBOM" in seen[0][0] and seen[0][1] == "M" and "Plant eq '1000'" in seen[0][2]
