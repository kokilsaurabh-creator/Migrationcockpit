"""plan_mapping_save must perform the same operations as the original saveMappingsBatch."""
import json
import random

from conftest import REAL_ROWS, run_node
from server import schema as S
from server.mappings import plan_mapping_save

TYPES = ["Blank (Default)", "Keep Blank", "Fixed Values", "Based on Fixed Rules", "Based on User Input"]


def _cases():
    rnd = random.Random(11)
    real = json.load(open(REAL_ROWS)) if REAL_ROWS else []
    cases = []
    for n in range(250):
        master = rnd.choice(S.MASTERS)
        schema = S.load_schema(master)
        view = rnd.choice(list(schema))
        fields = schema[view]
        existing = []
        # existing rows: a mix of technical-key rows, description rows, numbered views, other views
        for i, f in enumerate(rnd.sample(fields, min(len(fields), rnd.randint(0, 12)))):
            for _ in range(rnd.choice([1, 1, 2])):
                existing.append({"id": f"r{n}-{i}-{len(existing)}",
                                 "sap_structure": rnd.choice(["UNKNOWN", view, "S_X", S.get_legacy_view_info(view)[0]]),
                                 "view_name": rnd.choice([view, f"3. {view}", "Other View", S.get_legacy_view_info(view)[0]]),
                                 "field_name": rnd.choice([f.get("field_name") or "", f.get("description") or "",
                                                           (f.get("description") or "").upper() + " "])})
        if real and rnd.random() < 0.3:
            existing += [{"id": f"real{j}", **{k: r[k] for k in ("view_name", "field_name")}, "sap_structure": "UNKNOWN"}
                         for j, r in enumerate(rnd.sample(real, 40))]
        items = []
        for f in rnd.sample(fields, min(len(fields), rnd.randint(1, 8))):
            items.append({"fieldName": rnd.choice([f.get("field_name"), f.get("field_name"), "NOT_A_FIELD"]),
                          "fieldDescription": f.get("description"), "mappingType": rnd.choice(TYPES),
                          "sourceField": rnd.choice(["", "Src Col"]), "fixedValue": rnd.choice(["", "FX1", "0010"]),
                          "isMandatory": bool(f.get("is_mandatory"))})
        cases.append({"project": "P1", "view": view, "items": items, "master": master, "existing": existing})
    return cases


def test_mapping_save_matches_typescript():
    cases = _cases()
    expected = run_node("mapping_oracle.ts", cases)
    for c, exp in zip(cases, expected):
        ops, _ = plan_mapping_save(c["project"], c["view"], c["items"], c["master"], c["existing"])
        assert ops == exp, (c, ops, exp)
    assert sum(len(e) for e in expected) > 500
