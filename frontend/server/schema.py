"""Python port of frontend/src/utils/schemaLoader.ts.

The server uses these to decide which saved rows belong to a master, exactly as
the browser does. tests/test_schema_parity.py runs the TypeScript originals
under Node and compares results, so the two can't drift apart.
"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent / "src" / "data"

MASTERS = ("Material Master", "Vendor Master", "Customer Master", "BOM Master", "Routing Master", "Production Version")
_FILES = {"Material Master": "material_fields.json", "Vendor Master": "vendor_fields.json",
          "Customer Master": "customer_fields.json", "BOM Master": "bom_fields.json", "Routing Master": "routing_fields.json",
          "Production Version": "production_version_fields.json"}

# MASTER_CONFIGS in frontend/src/utils/constants.ts (only what the server needs)
RULE_KEYS = {
    "BOM Master": ["Plant", "BOM Usage"],
    "Routing Master": ["Routing Plant", "Usage"],
    "Production Version": ["Plant"],
    "Material Master": ["Product Type", "Product Group", "Plant", "Sales Organization", "Distribution Channel"],
    "Vendor Master": ["BP Grouping", "Account Group", "BP Type", "Purchasing Organization", "Company Code"],
    "Customer Master": ["BP Grouping", "Customer Account Group", "BP Type", "Company Code", "Sales Organization",
                        "Distribution Channel", "Division"],
}

_CUSTOM_KEYS = {
    "BOM Master": ['plant', 'werks', 'bomusage', 'stlan'],
    "Routing Master": ['routingplant', 'werks', 'usage', 'verwe'],
    "Production Version": ['plant', 'werks'],
    "Material Master": ['producttype', 'productgroup', 'plant', 'salesorganization', 'distributionchannel',
                        'valuationclass', 'valuationcategory', 'division', 'accountassignmentgroup', 'profitcenter',
                        'indicatorbatchmanagementreq', 'indicatorbatchmanagementrequired', 'bklas', 'bwtty', 'spart',
                        'ktgrm', 'prctr', 'xchpf'],
    "Customer Master": ['bpgrouping', 'customeraccountgroup', 'bptype', 'bp_type', 'bp type', 'companycode',
                        'salesorganization', 'distributionchannel', 'division', 'reconciliationaccount', 'akont',
                        'spart'],
    "Vendor Master": ['bpgrouping', 'vendoraccountgroup', 'companycode', 'purchasingorganization',
                      'reconciliationaccount', 'akont'],
}


@lru_cache(maxsize=None)
def load_schema(master: str) -> dict[str, list[dict]]:
    if master not in _FILES:
        return {}
    return json.loads((DATA_DIR / _FILES[master]).read_text(encoding="utf-8"))


def _norm(s: str) -> str:
    """NORMALIZE_STR: lower case, drop 'indicator:' and every non-alphanumeric character."""
    s = re.sub(r"indicator:\s*", "", s.lower())
    return re.sub(r"[^a-z0-9]", "", s)


def get_legacy_view_info(raw_view: str) -> tuple[str, str]:
    if ". " in raw_view:
        return raw_view.split(". ")[1], raw_view
    return raw_view, raw_view


def get_technical_field_name(desc_or_key: str, master: str) -> str:
    if not desc_or_key:
        return ""
    schema = load_schema(master)
    clean = desc_or_key.strip().lower()
    for fields in schema.values():
        for f in fields or []:
            if f.get("description") and f["description"].strip().lower() == clean:
                return f.get("field_name") or f["description"]
            if f.get("field_name") and f["field_name"].strip().lower() == clean:
                return f["field_name"]
    normalized = _norm(desc_or_key)
    if normalized:
        for fields in schema.values():
            for f in fields or []:
                if f.get("description") and _norm(f["description"]) == normalized:
                    return f.get("field_name") or f["description"]
                if f.get("field_name") and _norm(f["field_name"]) == normalized:
                    return f["field_name"]
    return desc_or_key


def get_field_description(key_or_desc: str, master: str) -> str:
    if not key_or_desc:
        return ""
    clean = key_or_desc.strip().lower()
    for fields in load_schema(master).values():
        for f in fields or []:
            if f.get("field_name") and f["field_name"].strip().lower() == clean:
                return f.get("description") or f["field_name"]
            if f.get("description") and f["description"].strip().lower() == clean:
                return f["description"]
    return key_or_desc


def is_key_in_master(key: str, master: str) -> bool:
    if not key:
        return False
    clean = _norm(key)
    if clean in _CUSTOM_KEYS.get(master, []):
        return True
    for fields in load_schema(master).values():
        for f in fields or []:
            if f.get("field_name") and _norm(f["field_name"]) == clean:
                return True
            if f.get("description") and _norm(f["description"]) == clean:
                return True
    return False


_VIEW_PREFIX = re.compile(r"^[0-9]+\.\s*")


def is_field_in_master_schema(view_name: str, field_name: str, master: str) -> bool:
    if not field_name:
        return False
    schema = load_schema(master)
    clean_view = _VIEW_PREFIX.sub("", (view_name or "").strip().lower(), count=1)
    clean_field = _norm(field_name)
    if clean_view:
        key = next((v for v in schema if _VIEW_PREFIX.sub("", v.strip().lower(), count=1) == clean_view), None)
        if key is not None:
            return any((f.get("field_name") and _norm(f["field_name"]) == clean_field) or
                       (f.get("description") and _norm(f["description"]) == clean_field)
                       for f in schema[key] or [])
        return False
    return is_key_in_master(field_name, master)
