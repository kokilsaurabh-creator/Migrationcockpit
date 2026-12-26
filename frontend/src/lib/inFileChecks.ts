// Duplicates inside one uploaded file, found without SAP.
import { MasterType } from '../types';
import { MASTER_CONFIGS } from '../utils/constants';

export interface InFileGroup { kind: string; value: string; rows: number[] }

const norm = (v: unknown) => String(v ?? '').trim().toUpperCase();
const findCol = (headers: string[], patterns: RegExp[]) => headers.find((h) => patterns.some((p) => p.test(h)));

export function findInFileDuplicates(records: Record<string, any>[], master: MasterType): InFileGroup[] {
  if (!records.length) return [];
  const headers = Array.from(new Set(records.flatMap((r) => Object.keys(r))));
  const key = MASTER_CONFIGS[master].primaryKey;
  const nameCol = master === 'BOM Master' || master === 'Routing Master' ? undefined : master === 'Material Master'
    ? findCol(headers, [/^product description$/i, /^maktx$/i, /description/i])
    : findCol(headers, [/^name$/i, /^(customer|supplier|vendor) name$/i, /^name_?(org)?1$/i]);
  const groups: InFileGroup[] = [];
  const collect = (kind: string, valueOf: (r: Record<string, any>) => string, distinctBy?: (r: Record<string, any>) => string) => {
    const by = new Map<string, number[]>();
    records.forEach((r, i) => {
      const v = valueOf(r);
      if (v) by.set(v, [...(by.get(v) || []), i]);
    });
    by.forEach((idx, v) => {
      if (idx.length < 2) return;
      if (distinctBy && new Set(idx.map((i) => distinctBy(records[i]))).size < 2) return;
      groups.push({ kind, value: v, rows: idx.map((i) => i + 1) });
    });
  };

  // Identical rows (every column the same).
  collect('Identical rows', (r) => headers.map((h) => norm(r[h])).join('\u0001'));
  // Same key, different name/description: likely a typo or two records sharing a number.
  if (nameCol) collect(`Same ${key}, different ${nameCol}`, (r) => norm(r[key]), (r) => norm(r[nameCol]));
  if (master === 'Customer Master' || master === 'Vendor Master') {
    const gst = findCol(headers, [/gst/i, /^stcd3$/i, /tax number 3/i]);
    const pan = findCol(headers, [/\bpan\b/i, /^j_1ipanno$/i]);
    // The same tax number on different records means one business partner was entered twice.
    if (gst) collect(`Same ${gst} on different records`, (r) => norm(r[gst]), (r) => norm(r[key]));
    if (pan) collect(`Same ${pan} on different records`, (r) => norm(r[pan]), (r) => norm(r[key]));
    if (nameCol) collect(`Same ${nameCol} on different records`, (r) => norm(r[nameCol]).replace(/[^A-Z0-9]/g, ''), (r) => norm(r[key]));
  }
  if (master === 'BOM Master') {
    const val = (r: Record<string, any>, ...ks: string[]) => ks.map((k) => norm(r[k])).find(Boolean) || '';
    collect('Same BOM item number with a different component or quantity',
      (r) => { const pos = val(r, 'BOM Item Number', 'POSNR'); return pos ? [val(r, 'Material Number', 'MATNR'), val(r, 'Plant', 'WERKS'), val(r, 'BOM Usage', 'STLAN'), val(r, 'Alternative BOM', 'STLAL'), pos].join(' / ') : ''; },
      (r) => [val(r, 'BOM Component', 'IDNRK'), val(r, 'Component Quantity', 'MENGE')].join('|'));
    collect('Material used as its own component',
      (r) => { const m = val(r, 'Material Number', 'MATNR'); return m && m === val(r, 'BOM Component', 'IDNRK') ? m : ''; });
  }
  if (master === 'Routing Master') {
    const val = (r: Record<string, any>, ...ks: string[]) => ks.map((k) => norm(r[k])).find(Boolean) || '';
    const routing = (r: Record<string, any>) => [val(r, 'Key for Task List Group', 'PLNNR'), val(r, 'Group Counter', 'PLNAL')].join(' / ');
    collect('Same operation number with a different work center or control key',
      (r) => { const op = val(r, 'Operation/Activity Number', 'VORNR'); return op ? `${routing(r)} / ${val(r, 'Sequence', 'PLNFL')} / ${op}` : ''; },
      (r) => [val(r, 'Work Center', 'WORK_CNTR'), val(r, 'Control Key', 'STEUS')].join('|'));
    collect('Same routing with different header values (plant, usage or status)',
      (r) => routing(r).replace(/^ \/ $/, ''),
      (r) => [val(r, 'Routing Plant', 'WERKS'), val(r, 'Usage', 'VERWE'), val(r, 'Status', 'STATU')].join('|'));
  }
  return groups;
}
