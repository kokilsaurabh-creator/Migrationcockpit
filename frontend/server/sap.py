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
    }


# ---------------------------------------------------------------------------
# OData
# ---------------------------------------------------------------------------
def odata_quote(value: str) -> str:
    """OData string literal escaping: a single quote is written twice."""
    return str(value).replace("'", "''")


def query_odata(url: str, user: str, password: str, params: dict | None = None, timeout: float = 12.0,
                client: httpx.Client | None = None) -> dict:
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
    res = query_odata(url, user, password, params={"$top": "1", "$format": "json"}, timeout=8.0, client=client)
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
        res = query_odata(url, user, password, client=client,
                          params={"$filter": f"Product eq '{odata_quote(code)}'", "$top": "5", "$format": "json"})
        for item in res["data"] if res["success"] else []:
            sid = item.get("Product", code)
            matches.append(_match(sid, item.get("ProductDescription", desc) or f"Product {sid}", "HARD",
                                  f"Tier 1 Hard Match: Exact Product Number Found in SAP ({sid})", 1.0, item))
        if matches:
            return matches
    if desc:
        first_word = desc.split()[0]
        res = query_odata(url, user, password, client=client,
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
        res = query_odata(f"{base}{BP_ODATA_PATH}/A_BusinessPartnerTaxNumber", user, password, client=client,
                          params={"$filter": f"BPTaxType eq 'IN3' and BPTaxNumber eq '{odata_quote(gstin)}'", "$top": "5", "$format": "json"})
        for rec in res["data"] if res["success"] else []:
            bp = rec.get("BusinessPartner", "UNKNOWN_BP")
            matches.append(_match(bp, f"BP {bp} (Matched GSTIN)", "HARD", f"Tier 1 Hard Match: Exact GSTIN Found ({gstin})", 1.0, rec))
    if bank and not matches:
        res = query_odata(f"{base}{BP_ODATA_PATH}/A_BPFinancialIdentification", user, password, client=client,
                          params={"$filter": f"BankAccount eq '{odata_quote(bank)}'", "$top": "5", "$format": "json"})
        for rec in res["data"] if res["success"] else []:
            bp = rec.get("BusinessPartner", "UNKNOWN_BP")
            matches.append(_match(bp, f"BP {bp} (Matched Bank Account)", "HARD", f"Tier 1 Hard Match: Exact Bank Account Found ({bank})", 1.0, rec))
    if pan and cfg.get("custom_pan_endpoint") and not matches:
        pan_user = cfg.get("pan_comm_user") or user
        pan_pass = decrypt(cfg.get("pan_password_enc") or "", secret) if cfg.get("pan_password_enc") else password
        res = query_odata(cfg["custom_pan_endpoint"], pan_user, pan_pass, client=client, params={"pan": pan, "$format": "json"})
        for rec in res["data"] if res["success"] else []:
            bp = rec.get("BusinessPartner") or rec.get("PAN") or "PAN_MATCH"
            matches.append(_match(bp, f"PAN Record ({pan})", "HARD", f"Tier 1 Hard Match: Verified PAN in Custom SAP API ({pan})", 1.0, rec))
    if name and not matches:
        res = query_odata(f"{base}{BP_ODATA_PATH}/A_BusinessPartner", user, password, client=client,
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


def check_duplicates(cfg: dict | None, secret: str, master: str, records: list[dict],
                     client: httpx.Client | None = None) -> dict:
    """Checks a batch of source records. Raises SapNotConfigured when there's nothing to query."""
    if not cfg:
        raise SapNotConfigured("No SAP tenant is configured for this project. An admin can add one under Admin > SAP Tenant.")
    own = client is None
    client = client or httpx.Client(timeout=12.0)
    try:
        results = []
        for rec in records:
            m = material_matches(cfg, secret, rec, client) if master == "Material Master" else bp_matches(cfg, secret, rec, client)
            results.append(m)
    finally:
        if own:
            client.close()
    return {"results": results}
