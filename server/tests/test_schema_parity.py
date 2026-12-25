"""server/schema.py must give exactly the same answers as frontend/src/utils/schemaLoader.ts."""
import json
import random

from conftest import REAL_ROWS, run_node
from server import schema as S


def _cases():
    rnd = random.Random(7)
    strings = {"", " ", "Plant", "WERKS", "Indicator: Batch Management Req.", "bp_type", "BP Type", "AKONT",
               "Valuation Area", "Contact Internat. Addr. Vers.", "1. General Data", "1.1 Additional Addresses",
               "UNKNOWN", "E_MAIL_ADDRESS", "Customer_Master_Bank_Data", "  name 1  ", "Name1"}
    views = set()
    for m in S.MASTERS:
        for view, fields in S.load_schema(m).items():
            views |= {view, view.upper(), f"9. {view}", S.get_legacy_view_info(view)[0]}
            for f in fields:
                strings |= {f.get("field_name", ""), f.get("description", "")}
    strings, views = sorted(strings), sorted(views) + ["", "Old View"]
    pairs = [(rnd.choice(views), rnd.choice(strings)) for _ in range(3000)]
    if REAL_ROWS:
        pairs += [(r["view_name"], r["field_name"]) for r in json.load(open(REAL_ROWS))]
    cases = []
    for m in S.MASTERS:
        for s in rnd.sample(strings, min(800, len(strings))):
            cases += [("getTechnicalFieldName", [s, m]), ("getFieldDescription", [s, m]), ("isKeyInMaster", [s, m])]
        for v, f in pairs:
            cases.append(("isFieldInMasterSchema", [v, f, m]))
    for v in views:
        cases.append(("getLegacyViewInfo", [v]))
    return cases


PY = {"getLegacyViewInfo": lambda v: list(S.get_legacy_view_info(v)),
      "getTechnicalFieldName": S.get_technical_field_name, "getFieldDescription": S.get_field_description,
      "isKeyInMaster": S.is_key_in_master, "isFieldInMasterSchema": S.is_field_in_master_schema}


def test_schema_functions_match_typescript():
    cases = _cases()
    expected = run_node("schema_oracle.ts", [{"fn": fn, "args": args} for fn, args in cases])
    mismatches = [(fn, args, exp, PY[fn](*args)) for (fn, args), exp in zip(cases, expected) if PY[fn](*args) != exp]
    assert not mismatches, mismatches[:10]
    assert len(cases) > 10000
