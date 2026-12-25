# Migration Cockpit

Web app for preparing SAP S/4HANA master data (Material, Vendor, Customer) for the SAP Migration Cockpit:
field mapping per SAP view, fixed rules, validation and data sanity checks, SAP duplicate checks, and XML file generation.

## Structure

| Path | What it is |
|---|---|
| `frontend/` | The Vercel project folder (the project's Root Directory). |
| `frontend/src/` | React 19 + Vite + Tailwind 4 app. The XML engine (`services/xmlGeneratorService.ts`, `dataSanityService.ts`, `utils/`, `data/`, `public/templates`) runs in the browser. |
| `frontend/server/` | FastAPI API. Every database read and write goes through it; it checks the session, project access and admin locks. |
| `frontend/api/index.py` | Vercel entry point for the API (`/api/*`). |
| `db/migrations/` | SQL to run in Supabase, with rollback scripts. |
| `docs/DECISIONS.md` | What changed in the 2026 revamp and why. |

## Configuration (Vercel project settings → Environment Variables)

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_SERVICE_KEY` | Supabase service role key (server only, never in the frontend) |
| `JWT_SECRET` | Long random string used to sign sessions |
| `SAP_SECRET_KEY` | Long random string used to encrypt stored SAP passwords. Changing it makes stored SAP passwords unreadable. |
| `LEGACY_COMPAT` | `1` while the old app shares the database (keeps SHA-256 password hashes). Set to `0` after cutover so passwords are upgraded to bcrypt at next sign-in. |
| `SESSION_MINUTES` | Session length, default 480 |
| `MAX_FAILED_LOGINS` | Wrong passwords before an account locks, default 5 |

## Local development

```bash
cd frontend
python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt uvicorn pytest
MDH_DEMO=1 uvicorn server.main:app --port 8000      # in-memory demo data, no database needed
npm ci && npm run dev                                # http://localhost:5173 (proxies /api to :8000)
```

Demo sign-in: `admin` / `Admin1234` or `analyst` / `Analyst123` (demo mode only).

## Tests

```bash
cd frontend
python -m pytest server/tests          # API tests + parity tests against the original TypeScript
npm run build                          # type check and production build
```

The parity tests run the original TypeScript (`schemaLoader.ts`, `mappingService.ts`) under Node and check that the
server's Python ports give identical results.
