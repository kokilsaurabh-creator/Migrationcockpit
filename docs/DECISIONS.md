# Revamp decisions (December 2026)

The live app at the time of the revamp is preserved on branch `backup/pre-revamp-2026-12-25`.
The database was copied to schema `backup_pre_revamp` in Supabase before any change.

## 1. What did not change

- **XML output.** The engine files are byte-for-byte the same as before: `xmlGeneratorService.ts`, `dataSanityService.ts`,
  `utils/*`, `types/index.ts`, `data/*.json`, `public/templates/*`. They still run in the browser and are called in the same
  order with the same inputs.
- **Data the engine reads.** Mappings are read with the same query as before (so rows arrive in the same order) and filtered
  and normalized by the same code. Rules keep their stored order (see 3.2). Storage locations use the same sort.
- **Features.** Every screen and action of the old app is still there: sign-in, project launcher, create project, field
  mapping (views, search, mandatory filter, saved-mappings drawer), fixed rules (grid editing, filters, Excel template,
  import and export, save, delete all), XML generation (template, upload, duplicate check, exception and sanity review
  with edit, delete and allow, generate, download), and the admin areas (user accounts, create user, access, projects and
  locks, project delete, storage locations, SAP tenants).
- **Database tables.** No existing table or column was renamed or removed, so the old app keeps working against the same
  data until the switch.

## 2. Security (the main reason for the server)

| Before | After |
|---|---|
| The browser talked to the database directly with a public key that was committed to this public repository. Five of six tables had no access rules, so anyone with the key could read or change everything, including password hashes. | The browser talks only to the new API (`frontend/server/`). The API uses a server-only key. After cutover, `002_lockdown.sql` closes all tables to the public key. |
| Passwords were compared in the browser. | Sign-in runs on the server and returns a signed, expiring session. |
| Role and project choice were read from browser storage, so a user could make themselves admin or open any project. | Role, project access and locks are checked by the server on every request. |
| Unsalted SHA-256 password hashes. | bcrypt after cutover (`LEGACY_COMPAT=0`), upgraded silently at each user's next sign-in. SHA-256 stays during the preview so both apps accept the same passwords. |
| No limit on password guesses. | The account locks after 5 wrong passwords (an admin can unlock it). |
| Changing a password left old sessions working. | Changing or resetting a password signs out other sessions. |
| Admin locks were also cached in browser storage, and saves checked the lock only in the browser. | Locks are enforced by the server (HTTP 423). They are stored in the same `__LOCK__` row format, so the old app sees the same locks. |
| SAP passwords were kept in browser storage (and a dev backend had passwords and an encryption key written in its source). | SAP tenant settings are stored server-side; passwords are encrypted with `SAP_SECRET_KEY` and are never sent back to the browser. |
| SAP calls switched off TLS certificate checks. | Certificates are verified. Only `https://` tenant addresses are accepted. |
| A quote in a name or description broke the SAP OData filter (and could change the query). | Values are escaped. |

## 3. Bugs fixed

1. **Fake duplicate results.** The duplicate check called `localhost:8000`, which doesn't exist in production, so it
   always fell back to invented results: every material was reported as a HARD duplicate of itself, and BP checks showed a
   made-up "Acme" partner. Now the check queries the project's SAP tenant through the server, in batches with a progress
   count, or says plainly that no SAP tenant is configured. No mock results anywhere.
2. **Rule order.** Rules were read without an order, so the order depended on how the database stored them. A `seq` column
   now records the existing order (checked on a full copy: all 14,220 rows kept their position), and new uploads keep the
   order of the file.
3. **Rule saves could lose data.** Saving deleted all rules first, then inserted in batches of 100, and ignored insert
   errors. A failure part-way left rules missing. Saves now run in one transaction, and the previous set is kept in History.
4. **Every rules save error said "project is locked".** It now shows the real reason (too large, network, locked).
5. **Mapping saves were not atomic.** One request per field plus separate deletes, so a failure could leave a half-saved
   view. The server now plans the same changes (a Python port checked against the original TypeScript on 10,000+ cases,
   including all real rows) and applies them in one transaction.
6. **Project delete was not atomic** (five separate deletes). It is now one transaction that also removes the new history,
   SAP settings and runs.
7. **Silent row limits.** Mappings stopped at 10,000 rows, rules at 20,000 and storage locations at 1,000, without warning.
   The limits are gone.
8. **Leading zeros dropped from codes.** Excel number cells shown as `0001` (zero-padded format) were uploaded as `1`. The
   upload now keeps the text Excel shows for those cells only; other cells are read exactly as before. The upload message
   says how many cells were kept.
9. **Sanity "allow" choices could move to the wrong record.** Allowed issues were keyed by row number; deleting a row in the
   review shifted later rows, so an allowance could attach to a different record. Row numbers are now renumbered after
   deletes.
10. **Load errors looked like empty data.** If mappings or rules failed to load, the screens showed nothing (or spun
    forever), which could lead someone to re-enter or overwrite rules. They now show an error.
11. **Uploading the same file twice did nothing** (the file picker kept the old value). Fixed.
12. **Storage location export** didn't escape quotes in CSV. Fixed.
13. **Admins saw only Material Master** for each project, because the project list only has Material rows. Admins now
    see all three master data areas on every project, as in the original app. Users still see only what they are granted.
14. **Field order in downloads was random.** The upload template and the Fixed Rules columns took the order the database
    returned. Both now follow the XML template: by view, then by column.

## 3a. Field selection (after preview feedback)

- **Save before leaving.** With unsaved field changes, switching view, tab, master area or screen opens a dialog: go back
  and save, or discard the changes. Closing the browser tab asks too.
- **Fixed Values need a value.** Saving is refused while a field set to Fixed Values has an empty value (checked in the
  browser and on the server).
- **Mandatory fields left blank are warned about, not blocked** (your choice after the preview). They are marked in
  amber with a note, counted under "Needs attention" and in the view list, and the save message says how many are still
  blank. The record key (Product / Customer / Supplier number), which the XML engine fills on every sheet, is shown as
  "Key · auto" and never warned about.
- **XML order on screen.** Views are listed down the side in XML sheet order, numbered, with progress and a warning count;
  fields show their column position (#) in the XML sheet. The saved-mappings list is in XML order unless sorted by a column.
- New layout: wider rule column, search, "Mandatory only" and "Needs attention" filters, highlighted unsaved and invalid
  rows, a Discard button.

## 3b. Upload template (after preview feedback)

- Columns: key fields first, then the "Based on User Input" fields grouped by SAP view in XML order.
- Row 1 names the view of each column group (colour bands); row 2 holds the column names the XML engine reads.
- Key columns and the two header rows are frozen while scrolling; mandatory column names are red; each column name has a
  note with its technical name, type and length; all cells are text, so leading zeros stay.
- Extra sheets: "Field Guide" (every column with view, technical name, required, type, length) and "How to use".
- Uploads read both the new grouped template and older templates with the column names in row 1.
- The template is built with ExcelJS, loaded only when a template is downloaded.

## 3c. Second round of preview improvements

**Field selection**
- Tick several fields and set them all to one rule (with a value for Fixed Values).
- "Copy from project": copy field mappings from another project, for one view or all views, keeping or overwriting
  fields already set. Saved straight away; fixed rules are not copied.
- "Based on Fixed Rules" fields show how many rules give them a value (or that none does yet); "Based on User Input"
  fields show the template column they become.
- A save bar stays pinned at the bottom while there are unsaved changes.

**Fixed Rules**
- Unsaved changes are guarded like field mapping (save or discard before leaving), with a Discard button.
- Uploading an Excel file asks whether to replace all rules or add to the existing ones, and shows how many rules are
  new, changed, unchanged or removed. Nothing is saved until "Save rules".
- Checks before saving: empty rows, duplicate rows, rows with the same conditions but different values, rows that set no
  value. Each can be filtered; empty and duplicate rows can be removed in one click; saving with problems asks first.
- Columns grouped as "Conditions" and "Values set" (with technical names); filters fold into a Filters button with
  removable chips; columns follow XML order.
- Faster editing: duplicate rows, select rows to duplicate or delete, "Set value…" on selected or filtered rows, and
  pasting a block copied from Excel into any cell (adds rows when needed).
- Download in the same style as the upload template (bands, frozen headers and condition columns, text cells, notes).
  Uploads read both this and the older layout.
- "Delete all" asks you to type the project name; rules can be restored from History.

**XML Generation**
- Setup check at the top: mandatory fields left blank, Fixed Values without a value, and Fixed Rules fields that no rule
  fills, each linking to the field. It does not stop generation.
- After upload, the file's columns are compared with the template: missing columns and unrecognised columns are listed.
- The SAP duplicate check is its own optional step with its result shown.
- After generation: rows per SAP view, what changed during the checks (corrections, removed rows, allowed warnings,
  duplicates left out), and a downloadable run report (Excel).

## 4. New features

- **History tab** in each workspace: the last 20 generated XML files can be downloaded again, and the last 10 versions of
  fixed rules can be restored (a restore is itself undoable).
- **Activity log** for admins: sign-ins, lockouts, saves, uploads, restores, locks, access changes, deletes.
- **Change password** from the account menu.
- **Clear SAP tenant status** in XML generation, and a progress count during duplicate checks.

## 5. Interface

- New app layout: a sidebar for projects, workspace sections, master data areas and the admin console, and a top bar with
  the current location and an account menu.
- New sign-in page, project cards (with lock badges and one-click open per master data area), a stepped XML generation
  screen, and an admin console with a section menu.
- Notifications float in the corner and close by themselves (errors stay until dismissed).
- Keyboard and screen reader support for dialogs, tabs and menus (Escape closes dialogs, labelled inputs).
- The detailed mapping, rules, exception and admin screens keep their existing layouts and behaviour inside the new frame.

## 6. Database changes

- `db/migrations/001_api.sql` (applied): additive only. Adds `app_users.failed_attempts`, `project_fixed_rules.seq` and an
  index, the tables `rule_snapshots`, `generation_runs`, `sap_tenant_configs` and `audit_log`, and transactional functions
  for rule replacement, mapping saves, locks, project delete and generation history. New objects are closed to the public
  key. Undo: `001_api_rollback.sql`.
- `db/migrations/002_lockdown.sql` (run at cutover, not before): closes all tables to the public key. This stops the old app.
  Undo: `002_lockdown_rollback.sql`.

## 7. Removed

- The direct database client and the committed `frontend/.env` with the public key.
- The old Streamlit app (`app.py`, `ui/`, `core/`, `configs/`, `templates/`, `tests/`) and the local-only `backend/`,
  whose features (SAP OData, duplicate check, credential encryption) were ported to `frontend/server/`. All of it is still on the
  backup branch.

## 8. Cutover steps (after the preview is approved)

1. Add the environment variables from the README to the production Vercel project (`LEGACY_COMPAT=1`) and merge this
   branch into `main`. The project's Root Directory (`frontend`) stays as it is.
2. Check sign-in and an XML generation on the live URL.
3. Run `002_lockdown.sql` in Supabase.
4. Set `LEGACY_COMPAT=0` and redeploy.
5. Admins re-enter SAP tenant settings (they were only in each browser before, so there was nothing on a server to move).
6. Rotate the Supabase anon key in Supabase (it was public in the old code).

## 9. After go-live: address split and SAP (27 Dec)

- **Name and street split** (`frontend/src/utils/textWrapper.ts`). This is the one change to the XML engine, made on request.
  - **Columns:** lines are found by column name, which is the same for Customer and Vendor: Name, Name 2–4 and Street, Street 2–5. The technical names (Customer `STREET_2`, Vendor `STR_SUPPL1` …) are filled too. Overflow is written even when the line was not mapped.
  - **Existing values:** lines that already hold a value are kept and skipped.
  - **Limits:** Street stays at 60 characters, the SAP field length; the other lines are 40.
  - **Material Master** is left alone.
- **Too-long warning:** text that does not fit in all the lines is listed on the XML screen after upload.
- **Duplicates inside the file** (no SAP needed), listed on the XML screen after upload:
  - identical rows;
  - the same key with a different name;
  - for Customer and Vendor, the same GSTIN, PAN or name on different records.
- **Codes in SAP:** "Check codes in SAP" asks SAP whether the plants, company codes, sales and purchasing organisations in the file exist.
  - It uses `API_PLANT_SRV`, `API_COMPANYCODE_SRV`, `API_SALESORGANIZATION_SRV` and `API_PURCHASINGORGANIZATION_SRV`.
  - These must be in the communication arrangement of the project's communication user (Material user for Material, Business Partner user otherwise).
  - A service SAP refuses is shown as "not checked".
  - Only codes in the uploaded file are checked, not codes set by fixed rules.
- **Faster SAP lookups:**
  - up to 5 records are looked up at once;
  - brief failures (timeouts, 429/502/503/504) are retried twice;
  - answers are kept for 10 minutes, so a re-run does not ask SAP again. The cache lives in one server instance only.
- **Last test result:** the last connection test per service (result, time, who) is stored and shown on SAP tenant settings, when the test used the saved settings. Database change: `db/migrations/003_sap_last_tests.sql` (one column, applied).

## 10. BOM Master (27 Dec)

- **New master, "BOM Master",** built like the other three:
  - template `frontend/public/templates/Source data for Material BOM.xml` (the file you supplied);
  - schema `frontend/src/data/bom_fields.json`, generated from that template the same way as the existing ones (checked against the Product template: same fields, order and flags);
  - 10 views: BOM Header, BOM Item, BOM Subitem, Global and Local Dependency (plus description, documentation and sources), and Item and Header Document Assignment.
- **Source file:** one row per BOM item. Header rows are taken once per material, plant, usage and alternative, because identical rows collapse.
  - Key columns in the template: Material Number, Plant, BOM Usage, Alternative BOM, BOM Item Number, Item Category, BOM Component, Component Quantity.
  - Fixed Rules conditions and `*` wildcards: Plant and BOM Usage.
- **Item ID:** filled automatically when left blank, from the BOM Item Number, or else 0010, 0020 … per BOM. The same ID goes to the item's subitem and dependency rows. Material Number and Item ID are not flagged as blank mandatory fields.
- **Checks in the file:** the same item number with a different component or quantity, and a material used as its own component. Identical rows are flagged too. Name and street wrapping does not apply.
- **SAP checks** use the project's Material communication user:
  - duplicates: does a BOM already exist for the material, plant, usage and alternative (`API_BILL_OF_MATERIAL_SRV;v=0002`, `MaterialBOM`);
  - plant check: `API_PLANT_SRV`.
  - Leaving out a duplicate drops every item of that BOM.
- **Access:** admins see BOM Master in every project. Users need it granted under Permissions.
- **No database change.** Master names are free text.

## 11. Routing Master (27 Dec)

- **New master, "Routing Master",** built like BOM Master:
  - template `frontend/public/templates/Source data for Routing.xml` (the file you supplied);
  - schema `frontend/src/data/routing_fields.json`, generated the same way;
  - 14 views, from Routing Group, Task List Header, Material Assignment and Operations to Inspection Characteristics and Dependencies.
- **Renamed column labels.** SAP gives a few different fields the same label, which would share one upload column. Technical names are unchanged:
  - KTEXT "Routing Description", LTXA1 "Operation Description", KNKTX "Dependency Description";
  - FHWRK "PRT Plant", QPMK_ZAEHL "Master Characteristic Plant", WERKS_ROOT "Root Material Plant".
- **Source file:** one row per operation. Group, header and material-assignment rows are taken once per routing.
  - Key columns: Key for Task List Group, Group Counter, Material Number, Routing Plant, Usage, Status, Operation/Activity Number, Work Center, Control Key, Operation Description, Base Quantity.
  - Fixed Rules conditions and `*` wildcards: Routing Plant and Usage.
- **File checks:**
  - the same operation number with a different work center or control key;
  - one routing with different plant, usage or status.
- **SAP:** the plant code check works (Routing, Material and Work Center Plant). The SAP duplicate check says it is not available for routings yet.
- **No database change.**

## 12. Production Version (27 Dec)

- **New master, "Production Version",** built like BOM and Routing:
  - template `frontend/public/templates/Source data for Production version.xml`;
  - schema `frontend/src/data/production_version_fields.json`, one sheet (General Data, 27 fields).
- **Source file:** one row per production version.
  - Key columns: Material Number, Plant, Production Version, Short Text, Valid-From and Valid-To dates, Task List Type, Key for Task List Group, Group Counter, Alternative BOM, BOM Usage.
  - Fixed Rules conditions and `*` wildcards: Plant.
- **Engine change:** the generator normally keeps one "General Data" row per key. That is switched off for Production Version, so several versions of one material all go into the file.
- **File checks:** the same material, plant and version with different values, and Valid-To before Valid-From.
- **Name and street wrapping** now runs only for Customer and Vendor.
- **SAP:** the plant code check works. The duplicate check says it is not available for production versions yet.
- **No database change.**

## 13. XML files over 100 MB (27 Dec)

- **Splitting:** when a generated XML would be over 100 MB, the source records are split and each part is generated separately (`frontend/src/lib/splitXml.ts`).
  - The limit is 100,000,000 bytes (decimal MB, the stricter reading). Parts are aimed at about 95 MB.
  - Records are split between keys, so one material, customer, supplier, BOM or routing is never in two files. Every sheet of that record goes in the same file.
  - A part still over the limit is split again. If one key's data alone is over 100 MB, generation stops with a message naming it.
- **Names:** files are named `…_Payload_part1of3.xml` and so on.
- **Screen:** shows each file's size and record count, with its own download button and "Download all".
- **History:** each part is saved separately, if small enough.
- **Tested** with a 600 kB limit on 300 BOMs: every part under the limit, all rows kept, no BOM in two files.

## 14. Large files: 10,000 customers with several sales areas (27 Dec)

- **Field lookups are cached** (`schemaLoader.ts`): the field-name and description lookups scanned the whole schema on every call. Results are unchanged.
- **Splitting estimates first:** inputs over 2,000 rows are sized from a 1,000-row sample and split before generating, instead of building one huge file first. Parts come out even.
- **Measured** in Node with the real engine. Five Customer views are mapped (about 280 fields), with 3 sales areas per customer:

  | Input | Data checks | Generation | Output |
  |---|---|---|---|
  | 30,000 rows (10,000 customers × 3 sales areas) | 155 s → 4.7 s | 30 s → 18 s | 3 files of 72 MB; 10,000 General Data, 30,000 Sales Data, 10,000 Company Data rows |
  | 10,000 rows, `*` Distribution Channel with 3 rules | – | 6 s | 30,000 Sales Data rows, 2 files of 77 MB |

## 15. Real 28,000-customer upload: blank key, speed, memory, PAN check (27 Dec)

Tested with a real project file: 28,061 customers with `*` Distribution Channel and Division, and 2,160 Fixed Rules, giving 335,775 sales areas.

- **Blank key column.** Rows without the key (here Customer Number, blank in every row) were silently left out, so the XML had no data.
  - Generating now stops and asks first.
  - You can fill running numbers (optional prefix and start number; values already used are skipped), leave those rows out, or cancel.
  - Filled numbers are noted in the run report.
- **Speed, with byte-identical output** (checked by hash on 3,000 rows):
  - each Fixed Rule's key values are read once, not once per row and rule;
  - the per-mapping schema lookups are done once, not once per row;
  - the per-cell schema search is gone.
  - Full file: validation 2.5 min → 11 s; generation 333 s → about 105 s.
- **Memory:** each finished file becomes a Blob straight away, so all the text is not kept at once. Peak memory went from 3.4 GB to 1.0 GB in the test. The button shows progress ("Generated file 3 …").
- **PAN check:**
  - A GSTIN in a generic Tax Number column is no longer reported as an invalid PAN (330 false alarms in the first 500 rows).
  - An Identification Type set by a Fixed Value (PAN) now makes the Identification Number column get the PAN check.
  - Result on the full file: 4 real issues.
- **Result:** 14 files of about 89 MB; 28,061 General Data, 335,775 Sales Data and 28,061 Company Data rows.

## 16. 69,000-customer upload (27 Dec)

- **Upload froze the page.** Right after reading the file, the app expanded every row into all its sales areas only to show a count. For 69,541 customers that is 832,248 rows: in Chrome the page froze for 33 s and used 1 GB.
  - Now the count is done in batches without keeping the rows, and skipped above 20,000 rows. The file is read as an ArrayBuffer.
  - Same browser test: 6 s and 270 MB.
- **The pre-generation check** now runs 2,000 source rows at a time. The results are the same, with row numbers for the whole file.
- **Child-sheet rows with no user data are left out.** Example: Tax Numbers rows with tax category IN3 from a Fixed Value but no tax number. SAP rejects them because the number is mandatory.
  - This applies to every sheet except General Data and Basic Data, and only when all of the row's user-input fields (key columns not counted) are blank.
  - In the test, Tax Numbers went from 69,541 rows to 5,418 and Identification Numbers to 6,520, matching the filled values.
- **Split target** lowered to 85% of the limit, so parts come out at 82–86 MB instead of many 48 MB halves.
- **Result for 69,541 customers:** 36 files, 2.9 GB in total, generated in about 3.5 min in Node with a peak of 0.7 GB. Every customer is in exactly one file.
