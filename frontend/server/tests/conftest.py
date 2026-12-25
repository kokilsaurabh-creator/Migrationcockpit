import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # the frontend/ app folder
sys.path.insert(0, str(ROOT))


def run_node(script: str, payload) -> object:
    """Runs a TypeScript oracle from server/tests/node with tsx."""
    tsx = ROOT / "node_modules" / ".bin" / "tsx"
    out = subprocess.run([str(tsx), "--tsconfig", str(ROOT / "tsconfig.app.json"),
                          str(ROOT / "server" / "tests" / "node" / script)],
                         input=json.dumps(payload), capture_output=True, text=True, cwd=ROOT, check=True)
    return json.loads(out.stdout)


# Optional: real (private) rows exported from Supabase for a one-off parity run.
# Never commit these; point the variable at a file outside the repository.
REAL_ROWS = os.environ.get("MDH_REAL_MAPPINGS")
