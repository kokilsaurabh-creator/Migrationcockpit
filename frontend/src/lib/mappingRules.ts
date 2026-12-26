// Field mapping state and checks, shared by Field Mapping and XML Generation.
import { FieldMapping, MappingType, MasterType, SchemaField } from '../types';
import { getLegacyViewInfo, getTechnicalFieldName, loadMasterSchema } from '../utils/schemaLoader';

export type FieldState = { mappingType: MappingType; fixedValue: string; sourceField: string };

export const BLANK: FieldState = { mappingType: 'Blank (Default)', fixedValue: '', sourceField: '' };
export const BLANK_RULES: MappingType[] = ['Blank (Default)', 'Keep Blank'];

// The XML engine copies the record key into these columns on every sheet, so they are never empty.
export const AUTO_KEY_NAMES = new Set(['product number', 'product', 'matnr', 'customer number', 'kunnr', 'supplier number', 'vendor code', 'lifnr', 'material number', 'item id', 'itmid', 'key for task list group', 'plnnr', 'group counter', 'plnal']);
export const isAutoKey = (f: SchemaField) =>
  AUTO_KEY_NAMES.has((f.description || '').trim().toLowerCase()) || AUTO_KEY_NAMES.has((f.field_name || '').trim().toLowerCase());
export const mandatoryNotAuto = (f: SchemaField) => f.is_mandatory && !isAutoKey(f);


/** Saved mappings of one view, keyed by technical name, saved name and description (same matching as before). */
export function buildViewState(mappings: FieldMapping[], view: string, viewFields: SchemaField[], master: MasterType) {
  const [cleanView] = getLegacyViewInfo(view);
  const state: Record<string, FieldState> = {};
  // Exact technical-name rows are applied after legacy description rows, so they win.
  const sorted = [...mappings].sort((a, b) => {
    const techA = viewFields.some((f) => f.field_name.toLowerCase() === a.field_name.trim().toLowerCase());
    const techB = viewFields.some((f) => f.field_name.toLowerCase() === b.field_name.trim().toLowerCase());
    if (!techA && techB) return -1;
    if (techA && !techB) return 1;
    return 0;
  });
  sorted.forEach((m) => {
    const [cleanM] = getLegacyViewInfo(m.view_name);
    if ((m.view_name === view || cleanM === cleanView) && m.field_name) {
      const entry: FieldState = {
        mappingType: m.mapping_type,
        fixedValue: m.fixed_value || '',
        sourceField: m.source_field || (m.mapping_type === 'Based on User Input' ? m.fixed_value : '') || ''
      };
      const techKey = getTechnicalFieldName(m.field_name, master);
      state[techKey] = entry;
      state[m.field_name] = entry;
      const sf = viewFields.find((f) => f.field_name === m.field_name || f.description === m.field_name || f.field_name === techKey);
      if (sf?.description) state[sf.description] = entry;
    }
  });
  return state;
}

export const stateOf = (state: Record<string, FieldState>, f: SchemaField): FieldState =>
  state[f.field_name] || (f.description ? state[f.description] : undefined) || BLANK;

/** Errors block saving (Fixed Values without a value); warnings do not (mandatory fields left blank). */
export function validateView(fields: SchemaField[], state: Record<string, FieldState>) {
  const errors: Record<string, string> = {};
  const warnings: Record<string, string> = {};
  fields.forEach((f) => {
    const s = stateOf(state, f);
    if (s.mappingType === 'Fixed Values' && !s.fixedValue.trim()) errors[f.field_name] = 'Enter the fixed value.';
    else if (mandatoryNotAuto(f) && BLANK_RULES.includes(s.mappingType)) warnings[f.field_name] = 'Mandatory field is blank: SAP may reject the record.';
  });
  return { errors, warnings };
}


/** Mandatory fields left blank and Fixed Values without a value, per view, for views that have any saved mapping. */
export function mappingHealth(master: MasterType, mappings: FieldMapping[]) {
  const schema = loadMasterSchema(master);
  return Object.keys(schema)
    .map((view) => {
      const fields = schema[view] || [];
      const st = buildViewState(mappings, view, fields, master);
      const started = fields.some((f) => stateOf(st, f).mappingType !== 'Blank (Default)');
      const { errors, warnings } = validateView(fields, st);
      return {
        view,
        started,
        fixedEmpty: fields.filter((f) => errors[f.field_name]),
        mandatoryBlank: fields.filter((f) => warnings[f.field_name])
      };
    })
    .filter((v) => v.started && (v.fixedEmpty.length || v.mandatoryBlank.length));
}
