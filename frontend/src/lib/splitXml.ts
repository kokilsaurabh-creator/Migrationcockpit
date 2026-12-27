// Splits XML generation into files under SAP's 100 MB upload limit, keeping each record group in one file.

// Decimal MB, the stricter reading of "100 MB". Aim a little lower so parts are not cut too fine.
export const MAX_FILE_BYTES = 100_000_000;
const TARGET_RATIO = 0.95;

/** Receives each finished file as soon as it is generated. */
export type OnPart = (xml: string, records: number) => void | Promise<void>;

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
  maxBytes: number = MAX_FILE_BYTES,
  onPart?: OnPart
): Promise<{ xml: string; records: number }[]> {
  const groups = groupByKey(records, primaryKey);
  // Large input: estimate the size from the first groups instead of building one huge file first.
  if (records.length > SAMPLE_RECORDS * 2 && groups.length > 1) {
    const sample: Record<string, any>[] = [];
    for (const g of groups) {
      if (sample.length >= SAMPLE_RECORDS) break;
      sample.push(...g);
    }
    const estimate = (byteSize(await generate(sample)) / sample.length) * records.length;
    if (estimate > maxBytes * TARGET_RATIO) return splitGroups(groups, records.length, estimate, primaryKey, generate, maxBytes, onPart);
  }
  const xml = await generate(records);
  const size = byteSize(xml);
  if (size <= maxBytes) {
    if (!onPart) return [{ xml, records: records.length }];
    await onPart(xml, records.length);
    return [{ xml: '', records: records.length }]; // handed over; not kept here, so large runs don't hold every file in memory
  }
  if (groups.length < 2) {
    const key = String(records[0]?.[primaryKey] ?? 'one record');
    throw new Error(`The data for "${key}" alone makes a file over ${Math.round(maxBytes / 1_000_000)} MB, so it cannot be split further.`);
  }
  return splitGroups(groups, records.length, size, primaryKey, generate, maxBytes, onPart);
}

const SAMPLE_RECORDS = 1000;

/** Cuts the groups into about size / 95 MB even parts, then generates each (splitting again if one is still too big). */
async function splitGroups(
  groups: Record<string, any>[][],
  total: number,
  size: number,
  primaryKey: string,
  generate: (records: Record<string, any>[]) => Promise<string>,
  maxBytes: number,
  onPart?: OnPart
): Promise<{ xml: string; records: number }[]> {
  // Aim at about 85% of the limit: the size per record varies, and a part that ends up just over the limit
  // would be halved, giving many half-size files.
  const n = Math.min(groups.length, Math.max(2, Math.ceil(size / (maxBytes * 0.85))));
  const perChunk = Math.ceil(total / n);
  const chunks: Record<string, any>[][] = [];
  let cur: Record<string, any>[] = [];
  for (const g of groups) {
    cur.push(...g);
    if (cur.length >= perChunk) {
      chunks.push(cur);
      cur = [];
    }
  }
  if (cur.length) chunks.push(cur);
  const out: { xml: string; records: number }[] = [];
  for (const c of chunks) out.push(...(await splitIntoFiles(c, primaryKey, generate, maxBytes, onPart)));
  return out;
}
