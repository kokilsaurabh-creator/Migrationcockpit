// Orders field names the way the SAP XML template does: by view (sheet) order, then by column order
// inside the view. The schema JSON files follow the template, so their order is the XML order.
import { MasterType } from '../types';
import { loadMasterSchema } from '../utils/schemaLoader';

type Position = { view: string; viewIndex: number; fieldIndex: number };
const cache = new Map<MasterType, Map<string, Position>>();

function positions(master: MasterType): Map<string, Position> {
  let map = cache.get(master);
  if (map) return map;
  map = new Map();
  const schema = loadMasterSchema(master);
  Object.keys(schema).forEach((view, viewIndex) => {
    (schema[view] || []).forEach((f, fieldIndex) => {
      for (const key of [f.field_name, f.description]) {
        const k = (key || '').trim().toLowerCase();
        if (k && !map!.has(k)) map!.set(k, { view, viewIndex, fieldIndex });
      }
    });
  });
  cache.set(master, map);
  return map;
}

/** Where a field (technical name or description) first appears in the XML template. */
export function fieldPosition(master: MasterType, name: string): Position | undefined {
  return positions(master).get((name || '').trim().toLowerCase());
}

/** Sorts names into XML order. Names not in the schema keep their order, after the known ones. */
export function orderBySchema<T>(master: MasterType, items: T[], nameOf: (item: T) => string = (x) => String(x)): T[] {
  const pos = positions(master);
  return items
    .map((item, i) => ({ item, i, p: pos.get((nameOf(item) || '').trim().toLowerCase()) }))
    .sort((a, b) => {
      if (a.p && b.p) return a.p.viewIndex - b.p.viewIndex || a.p.fieldIndex - b.p.fieldIndex || a.i - b.i;
      if (a.p) return -1;
      if (b.p) return 1;
      return a.i - b.i;
    })
    .map((x) => x.item);
}

/** Index of a view in the XML template (unknown views sort last). */
export function viewIndex(master: MasterType, view: string): number {
  const views = Object.keys(loadMasterSchema(master));
  const i = views.indexOf(view);
  if (i >= 0) return i;
  const clean = view.includes('. ') ? view.split('. ')[1] : view;
  const j = views.indexOf(clean);
  return j >= 0 ? j : views.length;
}
