// frontend/src/services/rulesService.ts
import { FixedRuleRecord, MasterType } from '../types';
import { isKeyInMaster } from '../utils/schemaLoader';
import { api, ws } from '../lib/api';

export async function fetchProjectRules(projectName: string, masterType: MasterType): Promise<FixedRuleRecord[]> {
  // Same filtering as before; rows come back in their stored order, without the old 20,000-row cap.
  const rows = await api<{ id: string; rule_data: Record<string, any> }[]>(`${ws(projectName, masterType)}/rules`);
  return rows.map((r) => {
    const ruleObj = r.rule_data || {};
    const cleanRuleObj: Record<string, any> = {};
    for (const k of Object.keys(ruleObj)) {
      if (isKeyInMaster(k, masterType)) cleanRuleObj[k] = ruleObj[k];
    }
    return { id: r.id, project_name: projectName, master_type: masterType, ...cleanRuleObj };
  });
}

let lastSaveError = '';
export function getLastRulesSaveError(): string {
  return lastSaveError;
}

export async function saveProjectRules(
  projectName: string,
  masterType: MasterType,
  records: FixedRuleRecord[],
  onProgress?: (ratio: number) => void
): Promise<boolean> {
  lastSaveError = '';
  const rules = records.map((r) => {
    const { id, project_name, master_type, ...ruleData } = r;
    const clean: Record<string, any> = {};
    for (const k of Object.keys(ruleData)) {
      if (isKeyInMaster(k, masterType)) clean[k] = ruleData[k];
    }
    return clean;
  });
  try {
    onProgress?.(0.1);
    // Replaced in one transaction: the previous set goes to history, and nothing is lost if the save fails.
    await api(`${ws(projectName, masterType)}/rules`, { method: 'PUT', body: { rules }, compress: true });
    onProgress?.(1);
    return true;
  } catch (err) {
    lastSaveError = err instanceof Error ? err.message : String(err);
    console.error('Error saving project rules:', err);
    return false;
  }
}

export interface RuleSnapshot {
  id: number;
  at: string;
  username: string | null;
  row_count: number;
}

export async function fetchRuleHistory(projectName: string, masterType: MasterType): Promise<RuleSnapshot[]> {
  return api(`${ws(projectName, masterType)}/rules/history`);
}

export async function restoreRuleSnapshot(projectName: string, masterType: MasterType, id: number): Promise<number> {
  const res = await api<{ restored: number }>(`${ws(projectName, masterType)}/rules/history/${id}/restore`, { method: 'POST' });
  return res.restored;
}
