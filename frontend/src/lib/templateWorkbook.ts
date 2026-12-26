// Builds the source-data upload template: key columns first, then the user-input fields grouped by SAP view in
// XML order. Row 1 names the view of each column group, row 2 holds the column names the XML engine reads.
// ExcelJS is loaded only when a template is downloaded.
import { FieldMapping, MasterType, SchemaField } from '../types';
import { loadMasterSchema, getFieldDescription } from '../utils/schemaLoader';
import { MASTER_CONFIGS } from '../utils/constants';

export const KEY_GROUP = 'Key fields';

export interface TemplateColumn {
  header: string; // what the XML engine looks up (field description)
  group: string; // KEY_GROUP or the SAP view name
  field?: SchemaField;
  key: boolean;
}

/** Key columns, then each user-input field under the first view (in XML order) where it is mapped. */
export function buildTemplateColumns(master: MasterType, mappings: FieldMapping[]): TemplateColumn[] {
  const config = MASTER_CONFIGS[master];
  const schema = loadMasterSchema(master);
  const views = Object.keys(schema);
  const cols: TemplateColumn[] = [];
  const used = new Set<string>();
  const findField = (name: string): SchemaField | undefined => {
    const n = name.trim().toLowerCase();
    for (const v of views) {
      const f = (schema[v] || []).find((x) => x.description?.trim().toLowerCase() === n || x.field_name.trim().toLowerCase() === n);
      if (f) return f;
    }
    return undefined;
  };

  config.baseColumns.forEach((c) => {
    cols.push({ header: c, group: KEY_GROUP, field: findField(c), key: true });
    used.add(c);
  });

  const userInput = mappings.filter((m) => m.mapping_type === 'Based on User Input');
  views.forEach((view) => {
    const clean = (v: string) => (v.includes('. ') ? v.split('. ')[1] : v);
    const inView = userInput.filter((m) => m.view_name === view || clean(m.view_name) === view);
    if (!inView.length) return;
    (schema[view] || []).forEach((f) => {
      const hit = inView.some((m) => m.field_name === f.field_name || m.field_name === f.description);
      if (!hit) return;
      const header = getFieldDescription(f.field_name, master);
      if (used.has(header)) return;
      used.add(header);
      cols.push({ header, group: view, field: f, key: false });
    });
  });

  // Mapped fields whose saved view name is not in the schema any more: keep them, at the end.
  userInput.forEach((m) => {
    const header = getFieldDescription(m.field_name, master);
    if (used.has(header) || !findField(m.field_name)) return;
    used.add(header);
    cols.push({ header, group: 'Other', field: findField(m.field_name), key: false });
  });
  return cols;
}

// Alternating soft colours per view group, so groups are easy to tell apart.
const GROUP_FILLS = ['FFDBEAFE', 'FFDCFCE7', 'FFFEF3C7', 'FFFCE7F3', 'FFE0E7FF', 'FFCCFBF1', 'FFFFEDD5', 'FFF3E8FF'];
const KEY_FILL = 'FF1E293B';

export async function downloadTemplateWorkbook(opts: {
  master: MasterType;
  project: string;
  columns: TemplateColumn[];
  mappings: FieldMapping[];
  fileName: string;
}): Promise<void> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SAP Migration Cockpit';
  wb.created = new Date();

  // --- Sheet 1: Source Data (read by the upload step) ---
  const keyCount = opts.columns.filter((c) => c.key).length;
  const ws = wb.addWorksheet('Source Data', {
    views: [{ state: 'frozen', xSplit: keyCount, ySplit: 2, activeCell: `A3` }]
  });

  // Row 1: group bands; row 2: column names.
  const groups: { name: string; from: number; to: number }[] = [];
  opts.columns.forEach((c, i) => {
    const last = groups[groups.length - 1];
    if (last && last.name === c.group) last.to = i + 1;
    else groups.push({ name: c.group, from: i + 1, to: i + 1 });
  });

  ws.getRow(1).height = 22;
  ws.getRow(2).height = 30;
  let colour = 0;
  groups.forEach((g) => {
    const isKey = g.name === KEY_GROUP;
    const fill = isKey ? KEY_FILL : GROUP_FILLS[colour++ % GROUP_FILLS.length];
    if (g.to > g.from) ws.mergeCells(1, g.from, 1, g.to);
    const band = ws.getCell(1, g.from);
    band.value = isKey ? 'KEY FIELDS' : g.name;
    band.font = { bold: true, size: 10, color: { argb: isKey ? 'FFFFFFFF' : 'FF1E293B' } };
    band.alignment = { horizontal: 'center', vertical: 'middle' };
    band.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
    for (let c = g.from; c <= g.to; c++) {
      const h = ws.getCell(2, c);
      const col = opts.columns[c - 1];
      h.value = col.header;
      const mandatory = Boolean(col.field?.is_mandatory) || col.key;
      h.font = { bold: true, size: 10, color: { argb: isKey ? 'FFFFFFFF' : mandatory ? 'FFB91C1C' : 'FF334155' } };
      h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isKey ? 'FF334155' : fill } };
      h.alignment = { vertical: 'middle', wrapText: true };
      h.border = { bottom: { style: 'medium', color: { argb: 'FF94A3B8' } }, right: { style: 'thin', color: { argb: 'FFCBD5E1' } } };
      const f = col.field;
      h.note = [
        col.key ? 'Key field' : `View: ${col.group}`,
        f ? `Technical name: ${f.field_name}` : '',
        f?.data_type ? `Type: ${f.data_type}${f.length ? ` (${f.length})` : ''}` : '',
        mandatory ? 'Mandatory' : 'Optional'
      ].filter(Boolean).join('\n');
      const width = Math.min(Math.max(col.header.length + 4, f?.length ? Math.min(Number(f.length) + 2, 40) : 14), 42);
      ws.getColumn(c).width = width;
      // Text format keeps leading zeros (e.g. plant 0001) when values are typed or pasted.
      ws.getColumn(c).numFmt = '@';
    }
    // Thick line at the end of each group.
    for (let r = 1; r <= 2; r++) {
      const cell = ws.getCell(r, g.to);
      cell.border = { ...(cell.border || {}), right: { style: 'medium', color: { argb: 'FF64748B' } } };
    }
  });
  ws.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: opts.columns.length } };

  // --- Sheet 2: Field guide ---
  const guide = wb.addWorksheet('Field Guide', { views: [{ state: 'frozen', ySplit: 1 }] });
  guide.columns = [
    { header: 'Column', key: 'col', width: 9 },
    { header: 'Group / SAP view', key: 'group', width: 30 },
    { header: 'Column name (do not change)', key: 'header', width: 34 },
    { header: 'Technical name', key: 'tech', width: 18 },
    { header: 'Required', key: 'req', width: 11 },
    { header: 'Type', key: 'type', width: 10 },
    { header: 'Length', key: 'len', width: 8 }
  ];
  opts.columns.forEach((c, i) => {
    guide.addRow({
      col: ws.getColumn(i + 1).letter,
      group: c.key ? 'Key fields' : c.group,
      header: c.header,
      tech: c.field?.field_name || '',
      req: c.key || c.field?.is_mandatory ? 'Mandatory' : 'Optional',
      type: c.field?.data_type || '',
      len: c.field?.length || ''
    });
  });
  guide.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  guide.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: KEY_FILL } };
  guide.autoFilter = { from: 'A1', to: 'G1' };

  // --- Sheet 3: How to use ---
  const help = wb.addWorksheet('How to use');
  help.getColumn(1).width = 110;
  [
    `${opts.master} source data template · ${opts.project}`,
    '',
    '1. Fill one row per record in the "Source Data" sheet, starting at row 3.',
    '2. Row 1 shows the SAP view of each column group (same order as the XML file). Row 2 holds the column names: do not rename, move or delete them.',
    '3. Key fields (dark columns on the left) stay visible while you scroll. Red column names are mandatory.',
    '4. Cells are formatted as text, so codes such as 0001 keep their leading zeros.',
    '5. Use * in a key column (for example Plant) to expand a record to every value defined in the Fixed Rules.',
    '6. Hover over a column name, or see the "Field Guide" sheet, for the technical name, type and length.',
    '7. Upload the file in step 2 of XML Generation. Older templates with the column names in row 1 still work.'
  ].forEach((t, i) => {
    const cell = help.getCell(i + 1, 1);
    cell.value = t;
    cell.alignment = { wrapText: true };
    if (i === 0) cell.font = { bold: true, size: 13 };
  });

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = opts.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Row index (0-based) of the column-name row: 1 for grouped templates (row 1 holds view bands), else 0. */
export function detectHeaderRow(rows: unknown[][], master: MasterType): number {
  const key = MASTER_CONFIGS[master].primaryKey.trim().toLowerCase();
  const has = (r?: unknown[]) => (r || []).some((v) => String(v ?? '').trim().toLowerCase() === key);
  if (has(rows[0])) return 0;
  if (has(rows[1])) return 1;
  const first = (rows[0] || []).map((v) => String(v ?? '').trim().toUpperCase());
  return first.includes('KEY FIELDS') ? 1 : 0;
}
