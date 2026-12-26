"""SAP S/4HANA connection test and duplicate check.

Ported from backend/sap_odata.py, backend/duplicate_checker.py and backend/crypto.py.
Changes from the original:
- No mock/demo results. The original fell back to invented SAP records when SAP
  returned nothing, so users could see duplicates that don't exist. Now a check
  either queries SAP or says SAP isn't configured.
- Values put into OData $filter strings are escaped (a quote in a name broke the query).
- TLS certificates are verified (the original used verify=False).
- Passwords are encrypted with a key from the SAP_SECRET_KEY environment variable,
  instead of a key written in the source code.
"""
from __future__ import annotations

import base64
import time
from concurrent.futures import ThreadPoolExecutor
import hashlib
import logging
from difflib import SequenceMatcher
from typing import Any

import httpx
from cryptography.fernet import Fernet, InvalidToken

log = logging.getLogger("server.sap")

BP_ODATA_PATH = "/sap/opu/odata/sap/API_BUSINESS_PARTNER"
MATERIAL_ODATA_PATH = "/sap/opu/odata/sap/API_PRODUCT_SRV"
MASK = "••••••••"


class SapNotConfigured(Exception):
    pass


# ---------------------------------------------------------------------------
# credentials
# ---------------------------------------------------------------------------
def _cipher(secret: str) -> Fernet:
    if not secret:
        raise SapNotConfigured("SAP_SECRET_KEY is not set on the server, so SAP passwords can't be stored.")
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(secret.encode("utf-8")).digest()))


def encrypt(plain: str, secret: str) -> str:
    return "" if not plain else "enc:" + _cipher(secret).encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt(stored: str, secret: str) -> str:
    if not stored:
        return ""
    if not stored.startswith("enc:"):
        return stored
    try:
        return _cipher(secret).decrypt(stored[4:].encode("ascii")).decode("utf-8")
    except InvalidToken:
        log.error("SAP password could not be decrypted (SAP_SECRET_KEY changed?)")
        return ""


def public_config(cfg: dict) -> dict:
    """Config as the browser sees it: passwords masked, never returned."""
    return {
        "project_id": cfg.get("project_id") or cfg["project_name"],
        "project_name": cfg["project_name"],
        "base_url": cfg.get("base_url") or "",
        "bp_comm_user": cfg.get("bp_comm_user") or "",
        "bp_password_masked": MASK if cfg.get("bp_password_enc") else "",
        "material_comm_user": cfg.get("material_comm_user") or "",
        "material_password_masked": MASK if cfg.get("material_password_enc") else "",
        "custom_pan_endpoint": cfg.get("custom_pan_endpoint") or None,
        "pan_comm_user": cfg.get("pan_comm_user") or None,
        "pan_password_masked": MASK if cfg.get("pan_password_enc") else None,
        "updated_at": cfg.get("updated_at"),
        "updated_by": cfg.get("updated_by"),
        "last_tests": cfg.get("last_tests") or {},
    }


# ---------------------------------------------------------------------------
# OData
# ---------------------------------------------------------------------------
def odata_quote(value: str) -> str:
    """OData string literal escaping: a single quote is written twice."""
    return str(value).replace("'", "''")


_CACHE: dict[tuple, tuple[float, dict]] = {}
_CACHE_TTL = 600.0  # seconds; a re-run within 10 minutes does not ask SAP again
_RETRY_STATUS = {429, 502, 503, 504}


def query_odata(url: str, user: str, password: str, params: dict | None = None, timeout: float = 12.0,
                client: httpx.Client | None = None, cache: bool = False, retries: int = 2) -> dict:
    """GET an OData collection. Retries brief failures (timeouts, 429/502/503/504) with a short backoff.
    With cache=True, successful answers are kept for 10 minutes (per URL, query and user)."""
    key = (url, tuple(sorted((params or {}).items())), user)
    if cache:
        hit = _CACHE.get(key)
        if hit and time.monotonic() - hit[0] < _CACHE_TTL:
            return hit[1]
    res = _query_once(url, user, password, params, timeout, client)
    for attempt in range(retries):
        if res["success"] or res["status_code"] not in _RETRY_STATUS:
            break
        time.sleep(0.5 * (3 ** attempt))
        res = _query_once(url, user, password, params, timeout, client)
    if cache and res["success"]:
        if len(_CACHE) > 5000:
            _CACHE.clear()
        _CACHE[key] = (time.monotonic(), res)
    return res


def _query_once(url: str, user: str, password: str, params: dict | None, timeout: float,
                client: httpx.Client | None) -> dict:
    if not url:
        return {"success": False, "error": "Empty URL provided", "status_code": 400, "data": []}
    try:
        own = client is None
        client = client or httpx.Client(timeout=timeout)
        try:
            r = client.get(url, auth=(user, password), params=params,
                           headers={"Accept": "application/json"})
        finally:
            if own:
                client.close()
        if r.status_code in (200, 201):
            body = r.json()
            results = body.get("d", {}).get("results", []) if isinstance(body, dict) else []
            return {"success": True, "status_code": r.status_code, "data": results}
        return {"success": False, "status_code": r.status_code, "error": f"HTTP {r.status_code}: {r.text[:200]}", "data": []}
    except httpx.ConnectError:
        return {"success": False, "status_code": 503, "error": f"Could not connect to host at {url}", "data": []}
    except httpx.TimeoutException:
        return {"success": False, "status_code": 504, "error": "Connection timed out connecting to SAP OData service", "data": []}
    except Exception as e:  # malformed URL, bad JSON, TLS errors
        log.warning("SAP OData error at %s: %s", url, e)
        return {"success": False, "status_code": 500, "error": str(e), "data": []}


def test_connection(base_url: str, user: str, password: str, service_type: str,
                    custom_pan_endpoint: str | None = None, client: httpx.Client | None = None) -> dict:
    clean = (base_url or "").rstrip("/")
    if service_type == "BP":
        url, name = f"{clean}{BP_ODATA_PATH}/A_BusinessPartner", "Business Partner (SAP_COM_0008)"
    elif service_type == "MATERIAL":
        url, name = f"{clean}{MATERIAL_ODATA_PATH}/A_ProductDescription", "Material Master (SAP_COM_0009)"
    elif service_type == "PAN":
        url, name = custom_pan_endpoint or f"{clean}/sap/opu/odata/sap/CUSTOM_PAN_SRV/ValidatePAN", "Custom PAN API"
    else:
        return {"success": False, "service_type": service_type, "message": f"Unknown service type '{service_type}'", "status_code": 400}
    if not clean and service_type != "PAN":
        return {"success": False, "service_type": service_type, "message": "Base URL is required to test SAP connection", "status_code": 400}
    if not user:
        return {"success": False, "service_type": service_type, "message": f"Communication User is required for {name}", "status_code": 400}
    res = query_odata(url, user, password, params={"$top": "1", "$format": "json"}, timeout=8.0, client=client, retries=0)
    status = res["status_code"]
    if res["success"]:
        msg = f"Successfully connected to SAP {name}! (HTTP {status})"
    elif status in (401, 403):
        msg = f"Authentication failed (HTTP {status}) for user '{user}'. Check Communication User & Password."
    elif status == 404:
        msg = f"OData endpoint not found at {url} (HTTP 404). Check Communication Scenario configuration."
    else:
        msg = f"Connection test failed for {name}: {res.get('error', 'Connection failed')}"
    return {"success": res["success"], "service_type": service_type, "message": msg, "status_code": status}


# ---------------------------------------------------------------------------
# duplicate check (logic of backend/duplicate_checker.py, live SAP path only)
# ---------------------------------------------------------------------------
def similarity(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    a, b = a.strip().lower(), b.strip().lower()
    return 1.0 if a == b else round(SequenceMatcher(None, a, b).ratio(), 3)


def _first(payload: dict, *keys: str) -> str:
    for k in keys:
        v = payload.get(k)
        if v not in (None, ""):
            return str(v).strip()
    return ""


def _match(sap_id, name, tier, reason, score, details) -> dict:
    return {"sap_id": str(sap_id), "record_name": name, "match_tier": tier, "match_reason": reason,
            "similarity_score": score, "details": details}


def material_matches(cfg: dict, secret: str, payload: dict, client: httpx.Client) -> list[dict]:
    code = _first(payload, "Product", "MATNR", "Product Number", "Product_Number", "Material_Code", "Material Code", "Material")
    desc = _first(payload, "ProductDescription", "Product Description", "MAKTX", "Material_Description",
                  "Material Description", "Description")
    if not code and not desc:
        return []
    user, base = cfg.get("material_comm_user") or "", (cfg.get("base_url") or "").rstrip("/")
    if not (base and user):
        raise SapNotConfigured("The Material communication user or SAP URL is not set for this project.")
    password = decrypt(cfg.get("material_password_enc") or "", secret)
    url = f"{base}{MATERIAL_ODATA_PATH}/A_ProductDescription"
    matches: list[dict] = []
    if code:
        res = query_odata(url, user, password, client=client, cache=True,
                          params={"$filter": f"Product eq '{odata_quote(code)}'", "$top": "5", "$format": "json"})
        for item in res["data"] if res["success"] else []:
            sid = item.get("Product", code)
            matches.append(_match(sid, item.get("ProductDescription", desc) or f"Product {sid}", "HARD",
                                  f"Tier 1 Hard Match: Exact Product Number Found in SAP ({sid})", 1.0, item))
        if matches:
            return matches
    if desc:
        first_word = desc.split()[0]
        res = query_odata(url, user, password, client=client, cache=True,
                          params={"$filter": f"substringof('{odata_quote(first_word)}', ProductDescription)",
                                  "$top": "20", "$format": "json"})
        for item in res["data"] if res["success"] else []:
            sid, sdesc = item.get("Product", ""), item.get("ProductDescription", "")
            score = similarity(desc, sdesc)
            if code and sid.upper() == code.upper():
                matches.append(_match(sid, sdesc, "HARD", f"Tier 1 Hard Match: Exact Material Code Match ({sid})", 1.0, item))
            elif score >= 0.80:
                matches.append(_match(sid, sdesc, "HARD" if score >= 0.95 else "SOFT",
                                      f"Material Description Similarity ({int(score * 100)}%)", score, item))
    return matches


def bp_matches(cfg: dict, secret: str, payload: dict, client: httpx.Client) -> list[dict]:
    name = _first(payload, "Name1", "NAME", "OrganizationBPName1", "Full_Name", "Supplier_Name")
    gstin = _first(payload, "GSTIN", "STCD3", "TaxNumber3").upper()
    bank = _first(payload, "BankAccountNumber", "BANKN", "Bank_Account")
    pan = _first(payload, "PAN", "STCD1", "TaxNumber1").upper()
    postal = _first(payload, "PostalCode", "PSTLZ", "POST_CODE1")
    user, base = cfg.get("bp_comm_user") or "", (cfg.get("base_url") or "").rstrip("/")
    if not (base and user):
        raise SapNotConfigured("The Business Partner communication user or SAP URL is not set for this project.")
    password = decrypt(cfg.get("bp_password_enc") or "", secret)
    matches: list[dict] = []
    if gstin:
        res = query_odata(f"{base}{BP_ODATA_PATH}/A_BusinessPartnerTaxNumber", user, password, client=client, cache=True,
                          params={"$filter": f"BPTaxType eq 'IN3' and BPTaxNumber eq '{odata_quote(gstin)}'", "$top": "5", "$format": "json"})
        for rec in res["data"] if res["success"] else []:
            bp = rec.get("BusinessPartner", "UNKNOWN_BP")
            matches.append(_match(bp, f"BP {bp} (Matched GSTIN)", "HARD", f"Tier 1 Hard Match: Exact GSTIN Found ({gstin})", 1.0, rec))
    if bank and not matches:
        res = query_odata(f"{base}{BP_ODATA_PATH}/A_BPFinancialIdentification", user, password, client=client, cache=True,
                          params={"$filter": f"BankAccount eq '{odata_quote(bank)}'", "$top": "5", "$format": "json"})
        for rec in res["data"] if res["success"] else []:
            bp = rec.get("BusinessPartner", "UNKNOWN_BP")
            matches.append(_match(bp, f"BP {bp} (Matched Bank Account)", "HARD", f"Tier 1 Hard Match: Exact Bank Account Found ({bank})", 1.0, rec))
    if pan and cfg.get("custom_pan_endpoint") and not matches:
        pan_user = cfg.get("pan_comm_user") or user
        pan_pass = decrypt(cfg.get("pan_password_enc") or "", secret) if cfg.get("pan_password_enc") else password
        res = query_odata(cfg["custom_pan_endpoint"], pan_user, pan_pass, client=client, cache=True, params={"pan": pan, "$format": "json"})
        for rec in res["data"] if res["success"] else []:
            bp = rec.get("BusinessPartner") or rec.get("PAN") or "PAN_MATCH"
            matches.append(_match(bp, f"PAN Record ({pan})", "HARD", f"Tier 1 Hard Match: Verified PAN in Custom SAP API ({pan})", 1.0, rec))
    if name and not matches:
        res = query_odata(f"{base}{BP_ODATA_PATH}/A_BusinessPartner", user, password, client=client, cache=True,
                          params={"$filter": f"substringof('{odata_quote(name.split()[0])}', OrganizationBPName1)", "$top": "10", "$format": "json"})
        for rec in res["data"] if res["success"] else []:
            sap_name = rec.get("OrganizationBPName1") or rec.get("SearchTerm1") or ""
            score = similarity(name, sap_name)
            if score >= 0.75:
                reason = f"Tier 2 Soft Match: Name Similarity ({int(score * 100)}%)"
                if postal and rec.get("PostalCode") == postal:
                    reason += " + Same Postal Code"
                matches.append(_match(rec.get("BusinessPartner", ""), sap_name, "HARD" if score >= 0.98 else "SOFT", reason, score, rec))
    return matches


BOM_ODATA_PATH = "/sap/opu/odata/sap/API_BILL_OF_MATERIAL_SRV;v=0002"


def bom_matches(cfg: dict, secret: str, payload: dict, client: httpx.Client) -> list[dict]:
    """A BOM already exists in SAP for the same material, plant, usage and alternative."""
    user, base = cfg.get("material_comm_user") or "", (cfg.get("base_url") or "").rstrip("/")
    if not user or not base:
        raise SapNotConfigured("The Material communication user or SAP URL is not set for this project.")
    password = decrypt(cfg.get("material_password_enc") or "", secret)
    mat = _first(payload, "Material Number", "MATNR", "Material")
    if not mat:
        return []
    conds = [f"Material eq '{odata_quote(mat)}'"]
    parts = [mat]
    for label, prop in (("Plant", "Plant"), ("BOM Usage", "BillOfMaterialVariantUsage"), ("Alternative BOM", "BillOfMaterialVariant")):
        v = _first(payload, label, {"Plant": "WERKS", "BOM Usage": "STLAN", "Alternative BOM": "STLAL"}[label])
        parts.append(v)
        if v:
            conds.append(f"{prop} eq '{odata_quote(v)}'")
    # Same format as the browser builds for a source row, so "leave out" drops every item of that BOM.
    sap_id = " / ".join(parts)
    res = query_odata(f"{base}{BOM_ODATA_PATH}/MaterialBOM", user, password, client=client, cache=True,
                      params={"$filter": " and ".join(conds), "$top": "5", "$format": "json"})
    out = []
    for rec in (res["data"] if res["success"] else [])[:1]:
        out.append(_match(sap_id, rec.get("BillOfMaterialHeaderText") or mat, "HARD",
                          "BOM already exists in SAP for this material, plant, usage and alternative", 1.0, rec))
    return out


def check_duplicates(cfg: dict | None, secret: str, master: str, records: list[dict],
                     client: httpx.Client | None = None) -> dict:
    """Checks a batch of source records. Raises SapNotConfigured when there's nothing to query."""
    if not cfg:
        raise SapNotConfigured("No SAP tenant is configured for this project. An admin can add one under Admin > SAP Tenant.")
    if master in ("Routing Master", "Production Version"):
        raise SapNotConfigured("The SAP duplicate check is not available for routings and production versions yet. Use 'Check codes in SAP' for the plants.")
    own = client is None
    client = client or httpx.Client(timeout=12.0)
    try:
        match = {"Material Master": material_matches, "BOM Master": bom_matches}.get(master, bp_matches)
        # Several records at a time; SAP still sees at most 5 requests from us at once.
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(lambda rec: match(cfg, secret, rec, client), records))
    finally:
        if own:
            client.close()
    return {"results": results}


# ---------------------------------------------------------------------------
# organisational codes: do the plants, company codes ... in the file exist in SAP?
# ---------------------------------------------------------------------------
# kind -> (service path, entity set, key property). Each service must be in a communication arrangement for the user.
CODE_SERVICES = {
    "plant": ("/sap/opu/odata/sap/API_PLANT_SRV", "A_Plant", "Plant"),
    "company_code": ("/sap/opu/odata/sap/API_COMPANYCODE_SRV", "A_CompanyCode", "CompanyCode"),
    "sales_org": ("/sap/opu/odata/sap/API_SALESORGANIZATION_SRV", "A_SalesOrganization", "SalesOrganization"),
    "purchasing_org": ("/sap/opu/odata/sap/API_PURCHASINGORGANIZATION_SRV", "A_PurchasingOrganization", "PurchasingOrganization"),
}


def check_codes(cfg: dict | None, secret: str, master: str, codes: dict[str, list[str]],
                client: httpx.Client | None = None) -> dict:
    """For each kind, which codes SAP does not know. A kind SAP can't answer for is reported as not checked."""
    if not cfg:
        raise SapNotConfigured("No SAP tenant is configured for this project. An admin can add one under Admin > SAP Tenant.")
    prefix = "material" if master in ("Material Master", "BOM Master", "Routing Master", "Production Version") else "bp"
    user, base = cfg.get(f"{prefix}_comm_user") or "", (cfg.get("base_url") or "").rstrip("/")
    if not user or not base:
        raise SapNotConfigured("The communication user or SAP URL is not set for this project.")
    password = decrypt(cfg.get(f"{prefix}_password_enc") or "", secret)
    own = client is None
    client = client or httpx.Client(timeout=12.0)
    out: dict[str, dict] = {}
    try:
        for kind, values in codes.items():
            if kind not in CODE_SERVICES:
                continue
            path, entity, prop = CODE_SERVICES[kind]
            wanted = sorted({str(v).strip() for v in values if str(v).strip()})[:200]
            found: set[str] = set()
            error = None
            for i in range(0, len(wanted), 20):
                chunk = wanted[i:i + 20]
                flt = " or ".join(f"{prop} eq '{odata_quote(v)}'" for v in chunk)
                res = query_odata(f"{base}{path}/{entity}", user, password, client=client, cache=True,
                                  params={"$filter": flt, "$select": prop, "$top": str(len(chunk)), "$format": "json"})
                if not res["success"]:
                    sc = res["status_code"]
                    error = ("This SAP service is not available for the communication user (HTTP %s)." % sc
                             if sc in (401, 403, 404) else res.get("error") or "SAP did not answer")
                    break
                found |= {str(r.get(prop, "")).strip() for r in res["data"]}
            out[kind] = ({"checked": False, "error": error, "missing": []} if error else
                         {"checked": True, "missing": [v for v in wanted if v not in found], "count": len(wanted)})
    finally:
        if own:
            client.close()
    return out
