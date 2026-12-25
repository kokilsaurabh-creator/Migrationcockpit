// Runs the ORIGINAL saveMappingsBatch against a fake Supabase client and prints the
// operations it performs, for tests/test_mapping_parity.py.
import { mkdtempSync, mkdirSync, copyFileSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const src = resolve(process.cwd(), 'src');
const here = resolve(process.cwd(), '..', 'server', 'tests', 'node');
const dir = mkdtempSync(join(tmpdir(), 'mapping-oracle-'));
mkdirSync(join(dir, 'services'));
for (const d of ['utils', 'types', 'data']) symlinkSync(join(src, d), join(dir, d));
copyFileSync(join(here, 'original', 'mappingService.ts'), join(dir, 'services', 'mappingService.ts'));
writeFileSync(join(dir, 'services', 'projectService.ts'),
  'export const isProjectMasterLocked = () => false; export const isProjectMasterLockedAsync = async () => false;');
writeFileSync(join(dir, 'services', 'supabaseClient.ts'), `
export const state: any = { rows: [], ops: [] };
function builder(table: string) {
  const q: any = { _op: 'select', _filters: [] };
  q.select = () => q;
  q.eq = (c: string, v: any) => { q._filters.push([c, v]); return q; };
  q.range = () => q;
  q.delete = () => { q._op = 'delete'; return q; };
  q.in = (c: string, ids: any[]) => { state.ops.push({ op: 'delete', ids }); return Promise.resolve({ error: null }); };
  q.update = (row: any) => { q._op = 'update'; q._row = row; return { eq: (c: string, id: any) => { state.ops.push({ op: 'update', id, row }); return Promise.resolve({ error: null }); } }; };
  q.upsert = (rows: any[], opts: any) => { state.ops.push({ op: 'upsert', row: rows[0] }); return Promise.resolve({ error: null }); };
  q.then = (res: any) => res({ data: state.rows, error: null });
  return q;
}
export const supabase = { from: builder };
`);

const cases = JSON.parse(readFileSync(0, 'utf-8'));
const svc = await import(pathToFileURL(join(dir, 'services', 'mappingService.ts')).href);
const sb = await import(pathToFileURL(join(dir, 'services', 'supabaseClient.ts')).href);
const out: any[] = [];
for (const c of cases) {
  sb.state.rows = c.existing; sb.state.ops = [];
  const origWarn = console.warn; console.warn = () => {};
  await svc.saveMappingsBatch(c.project, c.view, c.items, c.master);
  console.warn = origWarn;
  out.push(sb.state.ops);
}
process.stdout.write(JSON.stringify(out));
