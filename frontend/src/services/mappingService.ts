// frontend/src/services/mappingService.ts
import { FieldMapping, MappingType, MasterType } from '../types';
import { getTechnicalFieldName } from '../utils/schemaLoader';
import { api, errorMessage, ws } from '../lib/api';

export async function fetchMappingsForProject(
  projectName: string,
  masterType: MasterType = 'Material Master'
): Promise<FieldMapping[]> {
  // The server returns this project's rows that belong to this master (the same filter as before),
  // in the same order, without the old 10,000-row cap.
  const rows = await api<any[]>(`${ws(projectName, masterType)}/mappings`);
  // Normalize field_name to the technical SAP field name (unchanged from before)
  return rows.map((item) => {
    const techKey = getTechnicalFieldName(item.field_name, masterType);
    return { ...item, field_name: techKey || item.field_name };
  }) as FieldMapping[];
}

export interface FieldMappingItem {
  fieldName: string;
  fieldDescription?: string;
  mappingType: MappingType;
  sourceField?: string;
  fixedValue?: string;
  isMandatory?: boolean;
}

export async function saveMappingsBatch(
  projectName: string,
  viewName: string,
  items: FieldMappingItem[],
  masterType: MasterType = 'Material Master'
): Promise<{ count: number; error?: string }> {
  if (!projectName || !viewName || items.length === 0) return { count: 0 };
  try {
    // Saved in one transaction on the server: either every field is saved or none.
    const res = await api<{ count: number; skipped: string[] }>(`${ws(projectName, masterType)}/mappings`, {
      method: 'PUT',
      body: { view: viewName, items }
    });
    return { count: res.count };
  } catch (err) {
    return { count: 0, error: errorMessage(err) };
  }
}

export async function saveMapping(
  projectName: string,
  viewName: string,
  fieldName: string,
  mappingType: MappingType,
  sourceField: string,
  fixedValue: string,
  isMandatory: boolean
): Promise<boolean> {
  const result = await saveMappingsBatch(projectName, viewName, [
    { fieldName, mappingType, sourceField, fixedValue, isMandatory }
  ]);
  return result.count > 0;
}
