// Splits XML generation into files under SAP's 100 MB upload limit, keeping each record group in one file.

// Decimal MB, the stricter reading of "100 MB". Aim a little lower so parts are not cut too fine.
export const MAX_FILE_BYTES = 100_000_000;
const TARGET_RATIO = 0.95;

export const byteSize = (text: string) => new Blob([text]).size;

const KEY_ALTERNATIVES = ['Product Number', 'Product', 'MATNR', 'Material Number', 'Customer Number', 'KUNNR', 'Vendor Code', 'Supplier Number', 'LIFNR', 'PLNNR'];

/** Source records grouped by key, in file order, so one material, BOM or routing never spans two files. */
export function groupByKey(records: Record<string, any>[], primaryKey: string): Record<string, any>[][] {
  const keys = [primaryKey, ...KEY_ALTERNATIVES];
  const groups = new Map<string, Record<string, any>[]>();
  records.forEach((r, i) => {
    const key = keys.map((k) => String(r[k] ?? '').trim()).find(Boolean) || `__row${i}`;
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  });
  return Array.from(groups.values());
}

/** Generates the XML; when it is over the limit, splits the records between groups and generates each part. */
export async function splitIntoFiles(
  records: Record<string, any>[],
  primaryKey: string,
  generate: (records: Record<string, any>[]) => Promise<string>,
  maxBytes: number = MAX_FILE_BYTES
): Promise<{ xml: string; records: number }[]> {
  const xml = await generate(records);
  const size = byteSize(xml);
  if (size <= maxBytes) return [{ xml, records: records.length }];
  const groups = groupByKey(records, primaryKey);
  if (groups.length < 2) {
    const key = String(records[0]?.[primaryKey] ?? 'one record');
    throw new Error(`The data for "${key}" alone makes a file over ${Math.round(maxBytes / 1_000_000)} MB, so it cannot be split further.`);
  }
  const n = Math.min(groups.length, Math.ceil(size / (maxBytes * TARGET_RATIO)));
  const perChunk = Math.ceil(records.length / n);
  const chunks: Record<string, any>[][] = [];
  let cur: Record<string, any>[] = [];
  for (const g of groups) {
    if (cur.length && cur.length + g.length > perChunk) {
      chunks.push(cur);
      cur = [];
    }
    cur.push(...g);
  }
  if (cur.length) chunks.push(cur);
  const out: { xml: string; records: number }[] = [];
  for (const c of chunks) out.push(...(await splitIntoFiles(c, primaryKey, generate, maxBytes)));
  return out;
}
