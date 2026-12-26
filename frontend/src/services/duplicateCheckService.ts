// frontend/src/services/duplicateCheckService.ts
// Checks source records against the project's SAP S/4HANA tenant through the server.
// The old version silently showed made-up results when its checker was unreachable; this one never does.
import type { DuplicateCheckResult, MasterType, MatchedSAPRecord } from '../types';
import { api, ws } from '../lib/api';

const BATCH = 10;

function summarize(matches: MatchedSAPRecord[], records: number): DuplicateCheckResult {
  const tier = matches.some((m) => m.match_tier === 'HARD') ? 'HARD' : matches.length ? 'SOFT' : 'NONE';
  return {
    has_duplicates: matches.length > 0,
    highest_risk_tier: tier,
    summary: matches.length
      ? `Found ${matches.length} duplicate match(es) in SAP S/4HANA across ${records} record(s).`
      : '✅ SAP Duplicate Check Passed: No duplicates found in SAP S/4HANA!',
    matches
  };
}

/** Checks many records in batches. Throws with a clear message if SAP isn't set up for the project. */
export async function checkDuplicatesBatch(
  projectName: string,
  masterType: MasterType,
  records: Record<string, any>[],
  onProgress?: (done: number, total: number) => void
): Promise<DuplicateCheckResult> {
  const matches: MatchedSAPRecord[] = [];
  for (let i = 0; i < records.length; i += BATCH) {
    const chunk = records.slice(i, i + BATCH);
    const res = await api<{ results: MatchedSAPRecord[][] }>(`${ws(projectName, masterType)}/duplicates`, {
      body: { records: chunk }
    });
    res.results.forEach((r) => matches.push(...r));
    onProgress?.(Math.min(i + BATCH, records.length), records.length);
  }
  return summarize(matches, records.length);
}

export async function checkMasterDataDuplicates(
  projectId: string,
  masterType: MasterType,
  recordPayload: Record<string, any>
): Promise<DuplicateCheckResult> {
  return checkDuplicatesBatch(projectId, masterType, [recordPayload]);
}

export type CodeKind = 'plant' | 'company_code' | 'sales_org' | 'purchasing_org';
export type CodeCheckResult = Partial<Record<CodeKind, { checked: boolean; missing: string[]; count?: number; error?: string }>>;

/** Asks SAP whether the plants, company codes, sales and purchasing organisations in the file exist. */
export async function checkSapCodes(projectName: string, masterType: MasterType, codes: Partial<Record<CodeKind, string[]>>): Promise<CodeCheckResult> {
  return api<CodeCheckResult>(`${ws(projectName, masterType)}/sap-codes`, { body: { codes } });
}
