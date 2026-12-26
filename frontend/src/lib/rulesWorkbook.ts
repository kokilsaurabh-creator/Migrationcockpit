// Fixed rules download: a "CONDITIONS / VALUES SET" band in row 1, column names in row 2, technical names in row 3,
// rules from row 4. Uploading this file reads it back (the band row is skipped).
import { MasterType, FixedRuleRecord } from '../types';
import { getFieldDescription, loadMasterSchema } from '../utils/schemaLoader';

export const RULES_BAND_CONDITIONS = 'CONDITIONS';

export async function downloadRulesWorkbook(opts: {
  master: MasterType;
  project: string;
  ruleKeys: string[];
  ruleFields: string[];
  rows: FixedRuleRecord[];
  fileName: string;
}): Promise<void> {
  const { default: ExcelJS } = await import('exceljs');
  const { master, ruleKeys, ruleFields } = opts;
  const cols = [...ruleKeys, ...ruleFields];
  const label = (c: string) => getFieldDescription(c, master);
  const schemaField = (c: string) => {
    const schema = loadMasterSchema(master);
    for (const v of Object.keys(schema)) {
      const f = (schema[v] || []).find((x) => x.field_name === c || x.description === c);
      if (f) return { ...f, view: v };
    }
    return undefined;
  };

  const wb = new ExcelJS.Workbook();
  wb.creator = 'SAP Migration Cockpit';
  const ws = wb.addWorksheet('Fixed Rules', { views: [{ state: 'frozen', xSplit: ruleKeys.length, ySplit: 3, activeCell: 'A4' }] });

  const band = (from: number, to: number, text: string, fill: string, color: string) => {
    if (to < from) return;
    if (to > from) ws.mergeCells(1, from, 1, to);
    const c = ws.getCell(1, from);
    c.value = text;
    c.font = { bold: true, size: 10, color: { argb: color } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
  };
  band(1, ruleKeys.length, RULES_BAND_CONDITIONS, 'FF0369A1', 'FFFFFFFF');
  band(ruleKeys.length + 1, cols.length, 'VALUES SET', 'FF047857', 'FFFFFFFF');
  ws.getRow(1).height = 20;

  cols.forEach((c, i) => {
    const isKey = i < ruleKeys.length;
    const h = ws.getCell(2, i + 1);
    h.value = label(c);
    h.font = { bold: true, size: 10, color: { argb: isKey ? 'FF075985' : 'FF065F46' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isKey ? 'FFE0F2FE' : 'FFD1FAE5' } };
    h.alignment = { vertical: 'middle', wrapText: true };
    const t = ws.getCell(3, i + 1);
    t.value = c;
    t.font = { size: 9, italic: true, color: { argb: 'FF64748B' } };
    t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    t.border = { bottom: { style: 'medium', color: { argb: 'FF94A3B8' } } };
    const f = schemaField(c);
    if (f) h.note = [`Technical name: ${f.field_name}`, `View: ${f.view}`, f.data_type ? `Type: ${f.data_type}${f.length ? ` (${f.length})` : ''}` : ''].filter(Boolean).join('\n');
    ws.getColumn(i + 1).width = Math.min(Math.max(label(c).length + 4, 14), 36);
    ws.getColumn(i + 1).numFmt = '@';
  });
  if (ruleKeys.length && ruleFields.length) {
    for (let r = 1; r <= 3; r++) ws.getCell(r, ruleKeys.length).border = { ...(ws.getCell(r, ruleKeys.length).border || {}), right: { style: 'medium', color: { argb: 'FF334155' } } };
  }

  opts.rows.forEach((rec) => {
    ws.addRow(cols.map((c) => String(rec[c] ?? rec[label(c)] ?? '')));
  });
  if (cols.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: cols.length } };

  const help = wb.addWorksheet('How to use');
  help.getColumn(1).width = 110;
  [
    `${master} fixed rules · ${opts.project}`,
    '',
    'Each row is one rule. When a record has the values in the CONDITIONS columns, the VALUES SET columns are written to the XML.',
    'Keep rows 1 to 3 as they are: row 2 holds the column names and row 3 the technical names that the upload reads.',
    'Leave a condition empty when it should not be checked. Cells are text, so codes such as 0001 keep their leading zeros.',
    'Upload the file on the Fixed Rules screen, then choose whether it replaces the current rules or is added to them.'
  ].forEach((t, i) => {
    const c = help.getCell(i + 1, 1);
    c.value = t;
    c.alignment = { wrapText: true };
    if (i === 0) c.font = { bold: true, size: 13 };
  });

  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = opts.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
