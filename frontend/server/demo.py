"""Demo data for MDH_DEMO=1 (local trials and browser tests). Nothing here touches Supabase."""
import hashlib

from server.repository import MemoryRepository


def _sha(p: str) -> str:
    return hashlib.sha256(p.encode()).hexdigest()


def demo_repository() -> MemoryRepository:
    r = MemoryRepository()
    admin = r.create_user({"username": "admin", "password_hash": _sha("Admin1234"), "role": "Admin"})
    analyst = r.create_user({"username": "analyst", "password_hash": _sha("Analyst123"), "role": "User"})
    for p, m in [("DEMO_ROLLOUT", "Material Master"), ("DEMO_ROLLOUT", "Customer Master"),
                 ("DEMO_ROLLOUT", "Vendor Master"), ("EU_PILOT", "Material Master")]:
        r.create_project(p, m)
    r.add_permission(analyst["id"], "DEMO_ROLLOUT", "Customer Master")
    r.add_permission(analyst["id"], "DEMO_ROLLOUT", "Material Master")
    rows = [
        ("General Data", "KUNNR", "Based on User Input", ""), ("General Data", "BU_GROUP", "Based on User Input", ""),
        ("General Data", "KTOKD", "Based on Fixed Rules", ""), ("General Data", "NAME_ORG1", "Based on User Input", ""),
        ("General Data", "COUNTRY", "Fixed Values", "IN"), ("Sales Data", "VKORG", "Based on User Input", ""),
    ]
    for view, field, mtype, val in rows:
        r.mappings.append({"id": r._id(), "project_name": "DEMO_ROLLOUT", "sap_structure": view, "view_name": view,
                           "field_name": field, "mapping_type": mtype, "fixed_value": val, "is_mandatory": False})
    r.replace_rules("DEMO_ROLLOUT", "Customer Master",
                    [{"Company Code": "1000", "Sales Organization": "1000", "KTOKD": "CUST", "Customer Account Group": "CUST"}], "admin")
    r.snapshots.clear()
    for plant, sloc in [("1000", "0001"), ("1000", "0002"), ("2000", "0001")]:
        r.storage.append({"id": next(r._seq), "project_name": "DEMO_ROLLOUT", "plant_code": plant, "storage_location_code": sloc})
    r.set_lock("EU_PILOT", "Material Master", True)
    r.audit.clear()
    return r
