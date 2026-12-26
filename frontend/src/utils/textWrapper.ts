// frontend/src/utils/textWrapper.ts
import { MasterType } from '../types';
import { getTechnicalFieldName } from './schemaLoader';
/**
 * Smart Text-Wrapping Utility for SAP Master Data Migration (TypeScript / React).
 * Enforces word boundaries and character length constraints for Name and Street fields.
 */

export const NAME_LIMITS: Record<string, number> = {
  Name1: 40,
  Name2: 40,
};

export const STREET_LIMITS: Record<string, number> = {
  Street1: 60,
  Street2: 40,
  Street3: 40,
  Street4: 40,
  Street5: 40,
};

export function splitTextByWordBoundary(
  text: string | null | undefined,
  limits: number[] | Record<string, number>
): string[] | Record<string, string> {
  const isDictMode = typeof limits === 'object' && !Array.isArray(limits);
  let fieldKeys: string[] = [];
  let fieldLimits: number[] = [];

  if (isDictMode) {
    fieldKeys = Object.keys(limits as Record<string, number>);
    fieldLimits = fieldKeys.map((k) => (limits as Record<string, number>)[k]);
  } else {
    fieldLimits = [...(limits as number[])];
  }

  if (fieldLimits.length === 0) {
    return isDictMode ? {} : [];
  }

  const rawText = (text || '').trim();
  if (!rawText) {
    const emptyArray = fieldLimits.map(() => '');
    if (isDictMode) {
      const res: Record<string, string> = {};
      fieldKeys.forEach((k) => (res[k] = ''));
      return res;
    }
    return emptyArray;
  }

  const words = rawText.split(/\s+/);
  const results: string[] = [];

  let currentFieldIdx = 0;
  let currentWords: string[] = [];
  let currentLen = 0;
  const totalCapacity = fieldLimits.reduce((a, b) => a + b, 0);

  for (const word of words) {
    if (currentFieldIdx >= fieldLimits.length) {
      console.warn(
        `Input text exceeds total combined capacity (${totalCapacity} chars). Overflow text beginning with '${word}' was truncated.`
      );
      break;
    }

    let currentFieldLimit = fieldLimits[currentFieldIdx];
    const addedLen = currentLen === 0 ? word.length : word.length + 1;

    if (currentLen + addedLen <= currentFieldLimit) {
      currentWords.push(word);
      currentLen += addedLen;
    } else {
      if (currentWords.length > 0) {
        results.push(currentWords.join(' '));
        currentWords = [];
        currentLen = 0;
        currentFieldIdx++;

        if (currentFieldIdx >= fieldLimits.length) {
          console.warn(
            `Input text exceeds total combined capacity (${totalCapacity} chars). Overflow text beginning with '${word}' was truncated.`
          );
          break;
        }
      }

      currentFieldLimit = fieldLimits[currentFieldIdx];
      if (word.length <= currentFieldLimit) {
        currentWords.push(word);
        currentLen = word.length;
      } else {
        // Single word exceeds field limit
        console.warn(
          `Single word '${word.substring(0, 15)}...' (${word.length} chars) exceeds field limit (${currentFieldLimit} chars). Force splitting word.`
        );
        let remWord = word;
        while (remWord && currentFieldIdx < fieldLimits.length) {
          const cLimit = fieldLimits[currentFieldIdx];
          const part = remWord.substring(0, cLimit);
          remWord = remWord.substring(cLimit);
          if (remWord) {
            results.push(part);
            currentFieldIdx++;
            currentWords = [];
            currentLen = 0;
          } else {
            currentWords = [part];
            currentLen = part.length;
          }
        }
        if (remWord) {
          console.warn(
            `Input text exceeds total combined capacity (${totalCapacity} chars). Overflow text was truncated.`
          );
          break;
        }
      }
    }
  }

  if (currentWords.length > 0 && currentFieldIdx < fieldLimits.length) {
    results.push(currentWords.join(' '));
  }

  while (results.length < fieldLimits.length) {
    results.push('');
  }

  const finalResults = results.map((res, i) => res.trim().substring(0, fieldLimits[i]));

  if (isDictMode) {
    const resDict: Record<string, string> = {};
    fieldKeys.forEach((key, i) => {
      resDict[key] = finalResults[i];
    });
    return resDict;
  }

  return finalResults;
}

export function splitName(nameText: string | null | undefined): Record<string, string> {
  return splitTextByWordBoundary(nameText, { Name1: 40, Name2: 40 }) as Record<string, string>;
}

export function splitStreet(streetText: string | null | undefined): Record<string, string> {
  return splitTextByWordBoundary(streetText, {
    Street1: 60,
    Street2: 40,
    Street3: 40,
    Street4: 40,
    Street5: 40,
  }) as Record<string, string>;
}


// Lines are found by their column names (descriptions), which are the same in Customer and Vendor even where the
// technical names differ (Customer "Street 2" = STREET_2, Vendor "Street 2" = STR_SUPPL1).
const NAME_LINES: { col: string; limit: number }[] = [
  { col: 'Name', limit: 40 }, { col: 'Name 2', limit: 40 }, { col: 'Name 3', limit: 40 }, { col: 'Name 4', limit: 40 }
];
const STREET_LINES: { col: string; limit: number }[] = [
  { col: 'Street', limit: 60 }, { col: 'Street 2', limit: 40 }, { col: 'Street 3', limit: 40 }, { col: 'Street 4', limit: 40 }, { col: 'Street 5', limit: 40 }
];
// Older source files and rows keyed by technical name only.
const NAME_ALIASES = ['NAME', 'NAME1', 'NAME_FIRST', 'NAME_ORG1', 'Name 1', 'Name1', 'Customer Name', 'Supplier Name', 'Vendor Name'];
const STREET_ALIASES = ['STREET', 'STREET1', 'STRAS', 'Street 1', 'Street1', 'Address', 'Address 1', 'Address1', 'Full Address'];

export interface WrapOverflow { field: 'Name' | 'Street'; text: string; lost: string }

function techKey(col: string, master?: MasterType): string | undefined {
  if (!master) return undefined;
  const t = getTechnicalFieldName(col, master);
  return t && t !== col ? t : undefined;
}

/**
 * Splits a long Name or Street at word boundaries into the following lines. Lines that already hold a value are
 * kept and skipped; the overflow goes to the next empty lines. Text that fits nowhere is reported, not hidden.
 */
function wrapGroup(
  record: Record<string, string>,
  lines: { col: string; limit: number }[],
  aliases: string[],
  field: 'Name' | 'Street',
  master: MasterType | undefined,
  overflows: WrapOverflow[]
) {
  const keysFor = (col: string) => [col, techKey(col, master)].filter(Boolean) as string[];
  const valueOf = (col: string) => {
    for (const k of keysFor(col)) if (String(record[k] ?? '').trim()) return String(record[k]).trim();
    return '';
  };
  let firstKeys = keysFor(lines[0].col);
  let text = valueOf(lines[0].col);
  if (!text) {
    const alias = aliases.find((k) => String(record[k] ?? '').trim());
    if (!alias) return;
    text = String(record[alias]).trim();
    firstKeys = [alias];
  }
  if (text.length <= lines[0].limit) return;

  // First line plus the following lines that are still empty.
  const targets = [{ keys: firstKeys, limit: lines[0].limit }, ...lines.slice(1).filter((l) => !valueOf(l.col)).map((l) => ({ keys: keysFor(l.col), limit: l.limit }))];
  const parts = splitTextByWordBoundary(text, targets.map((t) => t.limit)) as string[];
  targets.forEach((t, i) => {
    if (i > 0 && !parts[i]) return;
    t.keys.forEach((k) => (record[k] = parts[i] || ''));
  });
  const used = parts.join(' ').replace(/\s+/g, ' ').trim();
  const full = text.replace(/\s+/g, ' ').trim();
  if (used.length < full.length) overflows.push({ field, text: full, lost: full.slice(used.length).trim() || full.slice(-20) });
}

/** Name and Street wrapping for one row. Pass the master so technical column names are filled too. */
export function applySmartTextWrappingToRecord(
  record: Record<string, string>,
  master?: MasterType,
  overflows: WrapOverflow[] = []
): Record<string, string> {
  if (master === 'Material Master' || master === 'BOM Master' || master === 'Routing Master') return { ...record };
  const updated = { ...record };
  wrapGroup(updated, NAME_LINES, NAME_ALIASES, 'Name', master, overflows);
  wrapGroup(updated, STREET_LINES, STREET_ALIASES, 'Street', master, overflows);
  return updated;
}

/** Source rows whose Name or Street will not fit in all the lines available (for a warning before generation). */
export function findWrapOverflows(records: Record<string, any>[], master: MasterType): { row: number; overflow: WrapOverflow }[] {
  const out: { row: number; overflow: WrapOverflow }[] = [];
  if (master === 'Material Master' || master === 'BOM Master' || master === 'Routing Master') return out;
  records.forEach((r, i) => {
    const list: WrapOverflow[] = [];
    const strRec: Record<string, string> = {};
    Object.keys(r).forEach((k) => (strRec[k] = String(r[k] ?? '')));
    applySmartTextWrappingToRecord(strRec, master, list);
    list.forEach((o) => out.push({ row: i + 1, overflow: o }));
  });
  return out;
}
