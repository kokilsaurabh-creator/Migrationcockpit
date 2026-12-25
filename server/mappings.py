"""Server-side port of saveMappingsBatch (frontend/src/services/mappingService.ts).

The browser used to run this loop itself, one request per field. Here the same
decisions are made in Python and returned as an ordered list of operations,
which the database applies in a single transaction (apply_mapping_changes).
tests/test_mapping_parity.py runs the original TypeScript against a fake
database and checks that both produce the same operations.
"""
from __future__ import annotations

from server.schema import get_legacy_view_info, get_technical_field_name, is_field_in_master_schema


def plan_mapping_save(project: str, view_name: str, items: list[dict], master: str,
                      existing_rows: list[dict]) -> tuple[list[dict], list[str]]:
    """Returns (operations, skipped_fields).

    items: [{fieldName, fieldDescription, mappingType, sourceField, fixedValue, isMandatory}]
    existing_rows: the project's field_mappings rows (id, sap_structure, view_name, field_name),
    read once before the loop, as the original did.
    """
    ops: list[dict] = []
    skipped: list[str] = []
    if not project or not view_name or not items:
        return ops, skipped
    clean_view = get_legacy_view_info(view_name)[0]

    for item in items:
        field = item.get("fieldName") or ""
        if not is_field_in_master_schema(view_name, field, master):
            skipped.append(field)
            continue
        tech_key = (get_technical_field_name(field, master) or field).strip()
        desc = (item.get("fieldDescription") or "").strip()

        matches = [m for m in existing_rows
                   if m["field_name"].strip().lower() == tech_key.lower()
                   or (desc and m["field_name"].strip().lower() == desc.lower())]

        main = next((m for m in matches
                     if (m["view_name"] == view_name or get_legacy_view_info(m["view_name"])[0] == clean_view)
                     and m["field_name"].strip().lower() == tech_key.lower()), None) or (matches[0] if matches else None)

        if len(matches) > 1:
            extra = [r["id"] for r in matches if r["id"] != (main or {}).get("id")]
            if extra:
                ops.append({"op": "delete", "ids": extra})

        mapping_type = item.get("mappingType")
        if mapping_type == "Fixed Values":
            fixed = item.get("fixedValue") or ""
        elif mapping_type == "Based on User Input":
            fixed = item.get("sourceField") or item.get("fixedValue") or ""
        else:
            fixed = ""
        row = {
            "project_name": project,
            "sap_structure": (main or {}).get("sap_structure") or clean_view or view_name,
            "view_name": (main or {}).get("view_name") or view_name,
            "field_name": tech_key,
            "mapping_type": mapping_type,
            "fixed_value": fixed,
            "is_mandatory": bool(item.get("isMandatory")),
        }
        if main and main.get("id"):
            ops.append({"op": "update", "id": main["id"], "row": row})
        else:
            ops.append({"op": "upsert", "row": row})
    return ops, skipped
