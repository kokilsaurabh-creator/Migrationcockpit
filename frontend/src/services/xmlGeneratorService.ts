import type { FieldMapping, FixedRuleRecord, MasterSchema, MasterType, GenerationException } from '../types';
import type { PlantSLocMapping } from './plantStorageLocationService';
import { MASTER_CONFIGS } from '../utils/constants';
import { applySmartTextWrappingToRecord } from '../utils/textWrapper';
import { getFieldDescription, getTechnicalFieldName } from '../utils/schemaLoader';

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeVal(val: any): string {
  if (val === null || val === undefined) return '';
  let s = String(val).trim();
  if (s.endsWith('.0')) {
    s = s.substring(0, s.length - 2);
  }
  return s;
}

/**
 * Expands wildcard '*' and multi-valued input records (comma/slash separated) into discrete records.
 * Supported Wildcard / Multi-Valued Fields:
 * - Material Master: Plant, Distribution Channel
 * - Customer Master: Distribution Channel, Division
 * - Vendor Master: Purchasing Organization, Company Code
 */
function expandSingleRecordFallback(record: Record<string, any>, fields: string[]): Record<string, any>[] {
  let currentBatch: Record<string, any>[] = [{ ...record }];

  fields.forEach((field) => {
    const nextBatch: Record<string, any>[] = [];
    currentBatch.forEach((item) => {
      const rawVal = normalizeVal(item[field]);
      if (rawVal !== '*' && (rawVal.includes(',') || rawVal.includes(';') || rawVal.includes('/'))) {
        const splitVals = rawVal.split(/[,;/]+/).map((s) => s.trim()).filter(Boolean);
        splitVals.forEach((v) => {
          nextBatch.push({ ...item, [field]: v });
        });
      } else {
        nextBatch.push(item);
      }
    });
    currentBatch = nextBatch;
  });

  return currentBatch;
}

function getRuleVal(
  rule: FixedRuleRecord,
  field: string,
  masterType: MasterType
): string {
  if (!rule) return '';
  let val = normalizeVal(rule[field]);
  if (val) return val;

  const tech = getTechnicalFieldName(field, masterType);
  if (tech && rule[tech] !== undefined) {
    val = normalizeVal(rule[tech]);
    if (val) return val;
  }

  const desc = getFieldDescription(field, masterType);
  if (desc && rule[desc] !== undefined) {
    val = normalizeVal(rule[desc]);
    if (val) return val;
  }

  const fLower = field.toLowerCase().trim();
  for (const k of Object.keys(rule)) {
    if (k.toLowerCase().trim() === fLower) {
      val = normalizeVal(rule[k]);
      if (val) return val;
    }
  }

  return '';
}

function getRecordVal(
  record: Record<string, any>,
  field: string,
  masterType: MasterType,
  mappingLookup: Map<string, FieldMapping>
): string {
  let val = normalizeVal(record[field]);
  if (val) return val;

  const tech = getTechnicalFieldName(field, masterType);
  if (tech && record[tech] !== undefined) {
    val = normalizeVal(record[tech]);
    if (val) return val;
  }

  const desc = getFieldDescription(field, masterType);
  if (desc && record[desc] !== undefined) {
    val = normalizeVal(record[desc]);
    if (val) return val;
  }

  const fLower = field.toLowerCase().trim();
  for (const k of Object.keys(record)) {
    if (k.toLowerCase().trim() === fLower) {
      val = normalizeVal(record[k]);
      if (val) return val;
    }
  }

  // Fallback to field_mappings
  if (mappingLookup.size > 0) {
    const mapping = mappingLookup.get(fLower) || (tech ? mappingLookup.get(tech.toLowerCase()) : undefined) || (desc ? mappingLookup.get(desc.toLowerCase()) : undefined);
    if (mapping) {
      if (mapping.mapping_type === 'Fixed Values' && mapping.fixed_value) {
        return normalizeVal(mapping.fixed_value);
      } else if (mapping.mapping_type === 'Based on User Input' && mapping.source_field) {
        return normalizeVal(record[mapping.source_field]);
      }
    }
  }

  return '';
}

export function expandRawRecords(
  masterType: MasterType,
  savedRules: FixedRuleRecord[],
  uploadedRecords: Record<string, any>[],
  allMappings: FieldMapping[] = []
): Record<string, any>[] {
  const expandableFields: string[] = MASTER_CONFIGS[masterType]?.ruleKeys || [];

  if (expandableFields.length === 0 || savedRules.length === 0 || uploadedRecords.length === 0) {
    const result: Record<string, any>[] = [];
    uploadedRecords.forEach((r, idx) => result.push(...expandSingleRecordFallback({ ...r, _originalIndex: idx }, expandableFields)));
    return result;
  }

  // Pre-build mapping lookup map O(1)
  const mappingLookup = new Map<string, FieldMapping>();
  allMappings.forEach((m) => {
    const tName = getTechnicalFieldName(m.field_name, masterType).toLowerCase();
    const dName = getFieldDescription(m.field_name, masterType).toLowerCase();
    const fName = m.field_name.toLowerCase();
    if (!mappingLookup.has(tName)) mappingLookup.set(tName, m);
    if (!mappingLookup.has(dName)) mappingLookup.set(dName, m);
    if (!mappingLookup.has(fName)) mappingLookup.set(fName, m);
  });

  const expandedRecords: Record<string, any>[] = [];
  // Each rule's values are read once, not once per record (same values, much faster on large files).
  const ruleVals = new Map<FixedRuleRecord, string[]>();
  savedRules.forEach((rule) => ruleVals.set(rule, expandableFields.map((field) => getRuleVal(rule, field, masterType))));

  uploadedRecords.forEach((record, idx) => {
    const recVals = expandableFields.map((field) => getRecordVal(record, field, masterType, mappingLookup));
    // 1. Find compatible rules for this specific record
    const compatibleRules = savedRules.filter((rule) => {
      const rv = ruleVals.get(rule)!;
      return expandableFields.every((field, fi) => {
        const rVal = rv[fi];
        const mVal = recVals[fi];
        
        if (!rVal || rVal === '*') return true; // Rule allows anything
        if (!mVal || mVal === '*') return true; // Record allows anything
        
        // Check if mVal is a comma-separated list containing rVal
        if (mVal.includes(',') || mVal.includes(';') || mVal.includes('/')) {
           const splitVals = mVal.split(/[,;/]+/).map((s) => s.trim().toLowerCase());
           if (splitVals.includes(rVal.toLowerCase())) return true;
        }

        return rVal.toLowerCase() === mVal.toLowerCase();
      });
    });

    if (compatibleRules.length === 0) {
      expandedRecords.push(...expandSingleRecordFallback({ ...record, _originalIndex: idx }, expandableFields));
      return;
    }

    // 2. Extract unique distinct combinations of expandable fields from compatible rules
    const uniqueCombinations = new Set<string>();
    const combinationObjects: Record<string, string>[] = [];

    compatibleRules.forEach((rule) => {
      const combo: Record<string, string> = {};
      const rv = ruleVals.get(rule)!;
      expandableFields.forEach((field, fi) => {
        const mVal = recVals[fi];
        
        if (mVal && mVal !== '*' && !mVal.includes(',') && !mVal.includes(';') && !mVal.includes('/')) {
           combo[field] = mVal;
        } else {
           combo[field] = rv[fi];
        }
      });
      
      const comboKey = JSON.stringify(combo);
      if (!uniqueCombinations.has(comboKey)) {
        uniqueCombinations.add(comboKey);
        combinationObjects.push(combo);
      }
    });

    // 3. Emit expanded records for each unique combination with fully derived values replacing '*'
    combinationObjects.forEach((combo) => {
      const derivedRecord: Record<string, any> = { ...record, _originalIndex: idx };

      Object.keys(combo).forEach((field) => {
        const derivedVal = combo[field];
        if (derivedVal) {
          derivedRecord[field] = derivedVal;

          const tech = getTechnicalFieldName(field, masterType);
          if (tech) derivedRecord[tech] = derivedVal;

          const desc = getFieldDescription(field, masterType);
          if (desc) derivedRecord[desc] = derivedVal;

          // Replace any case variant in record that was '*' or empty
          const fLower = field.toLowerCase().trim();
          Object.keys(derivedRecord).forEach((k) => {
            if (k.toLowerCase().trim() === fLower) {
              derivedRecord[k] = derivedVal;
            }
          });
        }
      });

      expandedRecords.push(derivedRecord);
    });
  });

  return expandedRecords;
}


export async function generateXmlPayload(
  masterType: MasterType,
  schema: MasterSchema,
  allMappings: FieldMapping[],
  savedRules: FixedRuleRecord[],
  uploadedRecords: Record<string, any>[],
  plantSLocMappings: PlantSLocMapping[] = []
): Promise<string> {
  const config = MASTER_CONFIGS[masterType];
  const templateFileName = config.xmlTemplateFile;
  const primaryKey = config.primaryKey;
  const ruleKeys = config.ruleKeys;
  const baseColumns = config.baseColumns;

  // 1. Fetch XML template content
  const response = await fetch(`/templates/${encodeURIComponent(templateFileName)}`);
  if (!response.ok) {
    throw new Error(`Failed to load core XML template: ${templateFileName}`);
  }
  let xmlContent = await response.text();
  // SAP's own downloads (e.g. release 2608) use Windows line endings, and SAP's file check expects the whole file
  // to keep them; a mix of CRLF and LF is refused or read as empty. Generated rows follow the template.
  const useCrlf = xmlContent.includes('\r\n');

  if (!xmlContent.includes('<Workbook') || !xmlContent.includes('<?xml')) {
    throw new Error(
      `Received invalid template content for ${templateFileName}. Ensure template XML exists in public/templates directory.`
    );
  }

  // 2. Expand raw records using '*' wildcard logic for Plant, Distribution Channel, Division
  const expandedRecords = expandRawRecords(masterType, savedRules, uploadedRecords, allMappings);

  // 3. Build final_sap_data structure
  const finalSapData: Record<string, Record<string, string>[]> = {};

  const validMasterDbViews = Object.keys(schema).map((view) =>
    view.includes('. ') ? view.split('. ')[1] : view
  );

  // Deduplicate mappings by (sheetName, field_name), prioritizing active non-blank mapping types
  const mappingMap = new Map<string, FieldMapping>();
  allMappings.forEach((m) => {
    const sheetName = m.view_name.includes('. ') ? m.view_name.split('. ')[1] : m.view_name;
    const isMasterView = validMasterDbViews.includes(sheetName) || Object.keys(schema).includes(sheetName);
    if (!isMasterView) return;

    const key = `${sheetName}||${m.field_name}`;
    const existing = mappingMap.get(key);

    if (!existing) {
      mappingMap.set(key, m);
    } else {
      // If existing mapping is 'Blank (Default)', overwrite with active non-blank mapping
      if (existing.mapping_type === 'Blank (Default)' && m.mapping_type !== 'Blank (Default)') {
        mappingMap.set(key, m);
      }
    }
  });

  const activeMappings = Array.from(mappingMap.values());

  // Pre-build mapping lookup map O(1)
  const mappingLookup = new Map<string, FieldMapping>();
  allMappings.forEach((m) => {
    const tName = getTechnicalFieldName(m.field_name, masterType).toLowerCase();
    const dName = getFieldDescription(m.field_name, masterType).toLowerCase();
    const fName = m.field_name.toLowerCase();
    if (!mappingLookup.has(tName)) mappingLookup.set(tName, m);
    if (!mappingLookup.has(dName)) mappingLookup.set(dName, m);
    if (!mappingLookup.has(fName)) mappingLookup.set(fName, m);
  });

  // Sort rules by specificity (fewer wildcards = higher priority)
  const sortedRules = [...savedRules].sort((a, b) => {
    const aScore = ruleKeys.filter((k) => a[k] && a[k] !== '*').length;
    const bScore = ruleKeys.filter((k) => b[k] && b[k] !== '*').length;
    return bScore - aScore; // Descending order
  });


  // Per-mapping lookups that do not depend on the record, done once instead of once per record.
  const preparedMappings = activeMappings.map((mapConfig) => {
    const rawView = mapConfig.view_name;
    const sheetName = rawView.includes('. ') ? rawView.split('. ')[1] : rawView;
    const fieldName = mapConfig.field_name;
    const sf = (schema[sheetName] || []).find((f) => f.field_name === fieldName || f.description === fieldName);
    const isRule = mapConfig.mapping_type === 'Based on Fixed Rules';
    return {
      mapConfig, sheetName, sf, descName: sf?.description || fieldName,
      techName: isRule ? getTechnicalFieldName(fieldName, masterType) : '',
      descStr: isRule ? getFieldDescription(fieldName, masterType) : ''
    };
  });

  // Each rule's key values are read once (lower-cased), not once per record.
  const sortedRuleVals = sortedRules.map((rule) => ruleKeys.map((key) => getRuleVal(rule, key, masterType).toLowerCase()));

    expandedRecords.forEach((material, matIndex) => {
    // Find matching rule with wildcard '*' support (in both saved rules AND raw material input)
    let matchedRule: FixedRuleRecord = {};
    const matVals = ruleKeys.map((key) => getRecordVal(material, key, masterType, mappingLookup).toLowerCase());
    for (let ri = 0; ri < sortedRules.length; ri++) {
      const rule = sortedRules[ri];
      const rv = sortedRuleVals[ri];
      let isMatch = true;
      for (let ki = 0; ki < ruleKeys.length; ki++) {
        const rVal = rv[ki];
        const mVal = matVals[ki];
        
        // '*' or empty value in rule (rVal) OR in input material (mVal) matches ANY value
        if (
          rVal &&
          rVal !== '*' &&
          mVal &&
          mVal !== '*' &&
          rVal !== mVal
        ) {
          isMatch = false;
          break;
        }
      }
      if (isMatch) {
        matchedRule = rule;
        break;
      }
    }


    // Determine primary key value for this record
    const pkVal =
      normalizeVal(material[primaryKey]) ||
      normalizeVal(material['Product Number']) ||
      normalizeVal(material['PRODUCT']) ||
      normalizeVal(material['MATNR']) ||
      normalizeVal(material['Material']) ||
      normalizeVal(material['Customer Number']) ||
      normalizeVal(material['Customer']) ||
      normalizeVal(material['Supplier Number']) ||
      normalizeVal(material['Vendor Code']);

    // Resolve mappings for each field across all sheets
    preparedMappings.forEach(({ mapConfig, sheetName, sf, descName, techName: preTech, descStr: preDesc }) => {
      if (!schema[sheetName]) return;

      const fieldName = mapConfig.field_name;
      const mappingType = mapConfig.mapping_type;

      if (!finalSapData[sheetName]) {
        finalSapData[sheetName] = [];
      }

      while (finalSapData[sheetName].length <= matIndex) {
        finalSapData[sheetName].push({});
      }

      const rowDict = finalSapData[sheetName][matIndex];

      // Auto-populate primary key on child sheet row if present
      if (pkVal) {
        rowDict[primaryKey] = pkVal;
        rowDict['PRODUCT'] = pkVal;
        rowDict['Product Number'] = pkVal;
        rowDict['Customer Number'] = pkVal;
        rowDict['Supplier Number'] = pkVal;
        rowDict['Vendor Code'] = pkVal;
      }

      // Auto-populate global plant to prevent data isolation issues on child sheets
      const globalPlant = normalizeVal(material['WERKS']) || normalizeVal(material['Plant']);
      if (globalPlant) {
        rowDict['__GLOBAL_PLANT'] = globalPlant;
      }

      let resolvedValue = '';
      if (mappingType === 'Fixed Values') {
        resolvedValue = mapConfig.fixed_value || '';
      } else if (mappingType === 'Based on Fixed Rules') {
        const techName = preTech;
        const descStr = preDesc;

        let valFromRule =
          normalizeVal(matchedRule[fieldName]) ||
          normalizeVal(matchedRule[descName]) ||
          normalizeVal(matchedRule[techName]) ||
          normalizeVal(matchedRule[descStr]);

        if (!valFromRule && matchedRule) {
          // Fallback: Case-insensitive search across matchedRule keys
          const targetKeys = [fieldName, descName, techName, descStr]
            .filter(Boolean)
            .map((k) => k.toLowerCase().trim());

          for (const rKey of Object.keys(matchedRule)) {
            const cleanRKey = rKey.toLowerCase().trim();
            if (targetKeys.includes(cleanRKey)) {
              valFromRule = normalizeVal(matchedRule[rKey]);
              if (valFromRule) break;
            }
          }
        }

        resolvedValue = valFromRule;
      } else if (mappingType === 'Based on User Input') {
        resolvedValue =
          normalizeVal(material[fieldName]) ||
          normalizeVal(material[descName]) ||
          (mapConfig.fixed_value && normalizeVal(material[mapConfig.fixed_value])) ||
          (mapConfig.source_field && normalizeVal(material[mapConfig.source_field])) ||
          '';
      }

      // Fallback for key columns (Plant, Distribution Channel, Sales Org, etc.)
      if (
        !resolvedValue &&
        (baseColumns.includes(fieldName) ||
          baseColumns.includes(descName) ||
          material[fieldName] !== undefined ||
          material[descName] !== undefined)
      ) {
        resolvedValue = normalizeVal(material[fieldName]) || normalizeVal(material[descName]);
      }

      // Automatic Valuation Area (BWKEY) = Plant (WERKS) rule for Material Master
      if (
        masterType === 'Material Master' &&
        (fieldName === 'BWKEY' || fieldName === 'Valuation Area' || descName === 'Valuation Area') &&
        (!resolvedValue || resolvedValue === '*')
      ) {
        resolvedValue =
          normalizeVal(material['WERKS']) ||
          normalizeVal(material['Plant']) ||
          normalizeVal(rowDict['WERKS']) ||
          normalizeVal(rowDict['Plant']) ||
          normalizeVal(material['BWKEY']) ||
          normalizeVal(material['Valuation Area']);
          
        if (resolvedValue === '*') {
          resolvedValue = '';
        }
      }

      // Assign to both technical field_name AND description so both lookups succeed
      if (resolvedValue !== '') {
        rowDict[fieldName] = resolvedValue;
        if (sf) {
          if (sf.field_name) rowDict[sf.field_name] = resolvedValue;
          if (sf.description) rowDict[sf.description] = resolvedValue;
        }
      }
    });
  });

  // 4. Apply smart text wrapping on Name and Street fields across all sheets & rows
  for (const sheetName of Object.keys(finalSapData)) {
    finalSapData[sheetName] = finalSapData[sheetName].map((row) => applySmartTextWrappingToRecord(row, masterType));
  }

  // 4.2. BOM: Item ID links an item to its subitems and dependencies. When the source leaves it blank, use the
  // BOM Item Number, or a running number within the BOM, so every sheet of the same source row gets the same ID.
  if (masterType === 'BOM Master') {
    const pick = (r: Record<string, string>, ...keys: string[]) => keys.map((k) => String(r[k] ?? '').trim()).find(Boolean) || '';
    const counters = new Map<string, number>();
    const idBySource = new Map<string, string>();
    for (const sheetName of Object.keys(finalSapData)) {
      if (!(schema[sheetName] || []).some((f) => f.field_name === 'ITMID')) continue;
      finalSapData[sheetName] = finalSapData[sheetName].map((row, i) => {
        if (pick(row, 'Item ID', 'ITMID')) return row;
        const bomKey = ['Material Number', 'Plant', 'BOM Usage', 'Alternative BOM'].map((k) => pick(row, k)).join('|');
        const srcKey = `${i}|${bomKey}`;
        let id = idBySource.get(srcKey) || pick(row, 'BOM Item Number', 'POSNR');
        if (!id) {
          const n = (counters.get(bomKey) || 0) + 1;
          counters.set(bomKey, n);
          id = String(n * 10).padStart(4, '0');
        }
        idBySource.set(srcKey, id);
        return { ...row, 'Item ID': id, ITMID: id };
      });
    }
  }

  // 4.5. Wildcard '*' Storage Location Expansion for Plant Data / Store Location sheet
  if (masterType === 'Material Master' && plantSLocMappings.length > 0) {
    for (const sheetName of Object.keys(finalSapData)) {
      const isSLocSheet =
        sheetName.toLowerCase().includes('store location') ||
        sheetName.toLowerCase().includes('storage location');

      if (!isSLocSheet) continue;

      const rowsList = finalSapData[sheetName];
      const expandedSLocRows: Record<string, string>[] = [];

      rowsList.forEach((row) => {
        const slocVal = (row['LGORT'] || row['Storage Location'] || '').trim();
        const plantVal = (row['WERKS'] || row['Plant'] || row['Valuation Area'] || row['__GLOBAL_PLANT'] || '').trim().toUpperCase();

        if ((slocVal === '*' || slocVal === '') && plantVal && plantVal !== '*') {
          const matchedSLocs = plantSLocMappings
            .filter((m: PlantSLocMapping) => m.plant_code.trim().toUpperCase() === plantVal)
            .map((m: PlantSLocMapping) => m.storage_location_code.trim().toUpperCase());

          if (matchedSLocs.length > 0) {
            matchedSLocs.forEach((slocCode: string) => {
              const newRow = { ...row };
              newRow['LGORT'] = slocCode;
              newRow['Storage Location'] = slocCode;
              newRow['WERKS'] = plantVal;
              newRow['Plant'] = plantVal;
              expandedSLocRows.push(newRow);
            });
          } else {
            row['WERKS'] = plantVal;
            row['Plant'] = plantVal;
            expandedSLocRows.push(row);
          }
        } else {
          row['WERKS'] = plantVal;
          row['Plant'] = plantVal;
          expandedSLocRows.push(row);
        }
      });

      finalSapData[sheetName] = expandedSLocRows;
    }
  }

  // 4.6. Ensure Valuation Area (BWKEY) is automatically set to Plant (WERKS) for Material Master
  if (masterType === 'Material Master') {
    for (const sheetName of Object.keys(finalSapData)) {
      finalSapData[sheetName].forEach((row) => {
        const plantVal = (row['WERKS'] || row['Plant'] || row['__GLOBAL_PLANT'] || '').trim();

        if (plantVal && plantVal !== '*') {
          row['WERKS'] = plantVal;
          row['Plant'] = plantVal;
          
          const currentBwkey = (row['BWKEY'] || row['Valuation Area'] || '').trim();
          if (!currentBwkey || currentBwkey === '*') {
            row['BWKEY'] = plantVal;
            row['Valuation Area'] = plantVal;
          }
        }
      });
    }
  }

  // 5. Process each sheet and inject XML rows with deduplication
  for (const sheetName of Object.keys(finalSapData)) {
    const rowsList = finalSapData[sheetName];
    const sheetStartTag = `<Worksheet ss:Name="${sheetName}"`;

    if (!xmlContent.includes(sheetStartTag)) continue;

    const hasPrimaryKeyVal = (rowDict: Record<string, string>): boolean => {
      const val = rowDict[primaryKey];
      if (val && String(val).trim()) return true;
      const alternatives = [
        'Vendor Code',
        'Vendor code',
        'Supplier Number',
        'Vendor Number',
        'Supplier',
        'Product Number',
        'Customer Number',
        'Product',
        'Customer',
        'Vendor',
        'PRODUCT',
        'MATNR'
      ];
      for (const alt of alternatives) {
        if (rowDict[alt] && String(rowDict[alt]).trim()) return true;
      }
      return false;
    };

    const validRows = rowsList.filter(hasPrimaryKeyVal);
    if (validRows.length === 0) continue;

    let activeRows = validRows;

    // --- OUTPUT TAX SLASH EXPANSION (Customer Master) ---
    if (masterType === 'Customer Master' && sheetName === 'Output Tax') {
      const expandedOutputTaxRows: Record<string, string>[] = [];
      for (const r of validRows) {
        const catVal = normalizeVal(r['Tax Category'] || r['TATYP'] || '');
        const classVal = normalizeVal(r['Tax Classification'] || r['TAXKD'] || '');

        const catList = catVal.includes('/')
          ? catVal.split('/').map((x) => x.trim()).filter(Boolean)
          : catVal ? [catVal] : [];
        const classList = classVal.includes('/')
          ? classVal.split('/').map((x) => x.trim()).filter(Boolean)
          : classVal ? [classVal] : [];

        const numSplits = Math.max(catList.length, classList.length);
        if (numSplits > 1) {
          for (let i = 0; i < numSplits; i++) {
            const newR = { ...r };
            if (catList.length > 0) {
              const cItem = i < catList.length ? catList[i] : catList[catList.length - 1];
              newR['Tax Category'] = cItem;
              newR['TATYP'] = cItem;
            }
            if (classList.length > 0) {
              const clItem = i < classList.length ? classList[i] : classList[classList.length - 1];
              newR['Tax Classification'] = clItem;
              newR['TAXKD'] = clItem;
            }
            expandedOutputTaxRows.push(newR);
          }
        } else {
          expandedOutputTaxRows.push(r);
        }
      }
      activeRows = expandedOutputTaxRows;
    }

    const schemaFields = schema[sheetName] || [];
    const exactColumnOrder = schemaFields.map((f) => f.description || f.field_name);
    // Each column uses its own schema entry. When two columns share a description (e.g. Postal Code and PO Box
    // Postal Code in Supplier), only the first may take the value by description; later ones only by technical name.
    const seenDesc = new Set<string>();
    const columnFields = schemaFields.map((sf, i) => {
      const field = exactColumnOrder[i];
      const byDesc = !seenDesc.has(field);
      seenDesc.add(field);
      return { field, sf, byDesc };
    });

    // On a child sheet, a row whose user-input fields are all blank carries only Fixed Values (e.g. tax category IN3
    // with no tax number). SAP rejects such rows, so they are left out. Key columns don't count as user data.
    const KEY_NAMES = new Set(['kunnr', 'lifnr', 'matnr', 'product', 'plnnr', primaryKey.toLowerCase()]);
    const userInputFields = activeMappings
      .filter((m) => m.mapping_type === 'Based on User Input')
      .filter((m) => (m.view_name.includes('. ') ? m.view_name.split('. ')[1] : m.view_name) === sheetName)
      .map((m) => schemaFields.find((f) => f.field_name === m.field_name || f.description === m.field_name))
      .filter((f): f is NonNullable<typeof f> => !!f)
      .filter((f) => !KEY_NAMES.has((f.field_name || '').toLowerCase()) && !KEY_NAMES.has((f.description || '').toLowerCase()));
    const hasNoUserData = (r: Record<string, string>) =>
      userInputFields.length > 0 && userInputFields.every((f) => !normalizeVal(r[f.field_name] || r[f.description] || ''));

    // DEDUPLICATION LOGIC
    const dedupedRows: Record<string, string>[] = [];
    const seenKeys = new Set<string>();
    const seenTuples = new Set<string>();
    // One row per key on header sheets; a material can have several production versions, so not for those.
    const isHeaderSheet = masterType !== 'Production Version' && (sheetName === 'Basic Data' || sheetName === 'General Data');

    for (const r of activeRows) {
      let pkVal = normalizeVal(r[primaryKey]);
      if (!pkVal) {
        for (const alt of [
          'Vendor Code',
          'Vendor code',
          'Supplier Number',
          'Vendor Number',
          'Supplier',
          'Product Number',
          'Customer Number',
          'Product',
          'Customer',
          'Vendor',
          'PRODUCT',
          'MATNR'
        ]) {
          pkVal = normalizeVal(r[alt]);
          if (pkVal) break;
        }
      }

      if (isHeaderSheet && pkVal) {
        if (seenKeys.has(pkVal)) continue;
        seenKeys.add(pkVal);
      }
      if (!isHeaderSheet && sheetName !== 'Basic Data' && sheetName !== 'General Data' && hasNoUserData(r)) continue;

      const rowTuple = columnFields
        .map(({ field, sf, byDesc }) => {
          const v =
            (byDesc ? r[field] : '') ||
            (sf && sf.field_name ? r[sf.field_name] : '') ||
            (byDesc && sf && sf.description ? r[sf.description] : '') ||
            '';
          return normalizeVal(v);
        })
        .join('||');

      if (seenTuples.has(rowTuple)) continue;
      seenTuples.add(rowTuple);

      dedupedRows.push(r);
    }

    const numNewRows = dedupedRows.length;
    if (numNewRows === 0) continue;

    let sheetXmlRows = '';
    for (const rowDict of dedupedRows) {
      sheetXmlRows += '    <Row>\n';
      for (const { field, sf, byDesc } of columnFields) {
        const val =
          (byDesc ? rowDict[field] : '') ||
          (sf && sf.field_name ? rowDict[sf.field_name] : '') ||
          (byDesc && sf && sf.description ? rowDict[sf.description] : '') ||
          '';
        const safeVal = escapeXml(val);
        sheetXmlRows += `        <Cell><Data ss:Type="String">${safeVal}</Data></Cell>\n`;
      }
      sheetXmlRows += '    </Row>\n';
    }

    const parts = xmlContent.split(sheetStartTag);
    const beforeSheet = parts[0];
    const sheetAndAfter = parts[1];

    const tableParts = sheetAndAfter.split('</Table>');
    let insideTable = tableParts[0];
    const afterTable = tableParts.slice(1).join('</Table>');

    // Update ExpandedRowCount
    insideTable = insideTable.replace(/ss:ExpandedRowCount="(\d+)"/, (_, oldCount) => {
      const newCount = parseInt(oldCount, 10) + numNewRows;
      return `ss:ExpandedRowCount="${newCount}"`;
    });

    xmlContent = `${beforeSheet}${sheetStartTag}${insideTable}${sheetXmlRows}    </Table>${afterTable}`;
  }

  return useCrlf ? xmlContent.replace(/\r?\n/g, '\r\n') : xmlContent;
}

/**
 * Same checks as before, done 2,000 source records at a time so large files don't build every expanded row at once.
 * Row numbers are those of the whole file.
 */
export function validateXmlPayload(
  masterType: MasterType,
  schema: MasterSchema,
  allMappings: FieldMapping[],
  savedRules: FixedRuleRecord[],
  uploadedRecords: Record<string, any>[]
): GenerationException[] {
  const CHUNK = 2000;
  if (uploadedRecords.length <= CHUNK) return validateXmlPayloadChunk(masterType, schema, allMappings, savedRules, uploadedRecords);
  const out: GenerationException[] = [];
  for (let start = 0; start < uploadedRecords.length; start += CHUNK) {
    const part = validateXmlPayloadChunk(masterType, schema, allMappings, savedRules, uploadedRecords.slice(start, start + CHUNK));
    part.forEach((ex) => out.push({ ...ex, rowIndex: ex.rowIndex + start }));
  }
  return out;
}

/** Number of rows after '*' expansion, counted in batches without keeping the expanded rows. */
export function countExpandedRecords(
  masterType: MasterType,
  savedRules: FixedRuleRecord[],
  uploadedRecords: Record<string, any>[],
  allMappings: FieldMapping[] = []
): number {
  let n = 0;
  for (let start = 0; start < uploadedRecords.length; start += 2000) {
    n += expandRawRecords(masterType, savedRules, uploadedRecords.slice(start, start + 2000), allMappings).length;
  }
  return n;
}

function validateXmlPayloadChunk(
  masterType: MasterType,
  schema: MasterSchema,
  allMappings: FieldMapping[],
  savedRules: FixedRuleRecord[],
  uploadedRecords: Record<string, any>[]
): GenerationException[] {
  const exceptions: GenerationException[] = [];
  const ruleKeys = MASTER_CONFIGS[masterType]?.ruleKeys || [];
  
  // Set of normalized Key Fields to exclude them from being checked as target fields
  const keyFieldsSet = new Set<string>();
  ruleKeys.forEach((k) => {
    keyFieldsSet.add(k.toLowerCase().trim());
    const tech = getTechnicalFieldName(k, masterType);
    if (tech) keyFieldsSet.add(tech.toLowerCase().trim());
    const desc = getFieldDescription(k, masterType);
    if (desc) keyFieldsSet.add(desc.toLowerCase().trim());
  });

  const expandedRecords = expandRawRecords(masterType, savedRules, uploadedRecords, allMappings);
  
  const validMasterDbViews = Object.keys(schema).map((view) =>
    view.includes('. ') ? view.split('. ')[1] : view
  );
  
  const mappingMap = new Map<string, FieldMapping>();
  allMappings.forEach((m) => {
    const sheetName = m.view_name.includes('. ') ? m.view_name.split('. ')[1] : m.view_name;
    const isMasterView = validMasterDbViews.includes(sheetName) || Object.keys(schema).includes(sheetName);
    if (!isMasterView) return;

    const key = `${sheetName}||${m.field_name}`;
    const existing = mappingMap.get(key);

    if (!existing) {
      mappingMap.set(key, m);
    } else {
      if (existing.mapping_type === 'Blank (Default)' && m.mapping_type !== 'Blank (Default)') {
        mappingMap.set(key, m);
      }
    }
  });

  const activeMappings = Array.from(mappingMap.values());
  

  // Pre-build O(1) mapping lookup map
  const mappingLookup = new Map<string, FieldMapping>();
  allMappings.forEach((m) => {
    const tName = getTechnicalFieldName(m.field_name, masterType).toLowerCase();
    const dName = getFieldDescription(m.field_name, masterType).toLowerCase();
    const fName = m.field_name.toLowerCase();
    if (!mappingLookup.has(tName)) mappingLookup.set(tName, m);
    if (!mappingLookup.has(dName)) mappingLookup.set(dName, m);
    if (!mappingLookup.has(fName)) mappingLookup.set(fName, m);
  });

  // Sort rules by specificity (fewer wildcards = higher priority)
  const sortedRules = [...savedRules].sort((a, b) => {
    const aScore = ruleKeys.filter((k) => a[k] && a[k] !== '*').length;
    const bScore = ruleKeys.filter((k) => b[k] && b[k] !== '*').length;
    return bScore - aScore;
  });

  // Each rule's key values are read once (lower-cased), not once per record.
  const sortedRuleVals = sortedRules.map((rule) => ruleKeys.map((key) => getRuleVal(rule, key, masterType).toLowerCase()));

  expandedRecords.forEach((record) => {
    const rowIndex = record._originalIndex ?? 0;

    // Find matching rule with wildcard '*' support for the key fields
    let matchedRule: FixedRuleRecord | null = null;
    if (sortedRules.length > 0) {
      const recVals = ruleKeys.map((key) => getRecordVal(record, key, masterType, mappingLookup).toLowerCase());
      for (let ri = 0; ri < sortedRules.length; ri++) {
        const rule = sortedRules[ri];
        let isMatch = true;
        for (let ki = 0; ki < ruleKeys.length; ki++) {
          const rVal = sortedRuleVals[ri][ki];
          const mVal = recVals[ki];
          
          if (
            rVal &&
            rVal !== '*' &&
            mVal &&
            mVal !== '*' &&
            rVal !== mVal
          ) {
            isMatch = false;
            break;
          }
        }
        if (isMatch) {
          matchedRule = rule;
          break;
        }
      }
    }

    // If no matching rule is found for the key fields, flag it. We no longer check non-key fields.
    if (!matchedRule && sortedRules.length > 0) {
      exceptions.push({
        rowIndex,
        fieldName: 'Key Fields Configuration',
        expectedRule: 'Matching Fixed Rule Required',
        currentValue: "No matching fixed rule found for this record's key fields"
      });
    }
  });

  const deduped: GenerationException[] = [];
  const seen = new Set<string>();
  for (const ex of exceptions) {
    const k = `${ex.rowIndex}||${ex.fieldName}`;
    if (!seen.has(k)) {
      seen.add(k);
      deduped.push(ex);
    }
  }

  return deduped;
}

