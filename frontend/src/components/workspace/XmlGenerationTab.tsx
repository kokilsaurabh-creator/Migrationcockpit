// frontend/src/components/workspace/XmlGenerationTab.tsx
// The transformation itself (expandRawRecords, validateXmlPayload, validateDataSanity, generateXmlPayload)
// is the unchanged engine and still runs in the browser, called in the same order with the same inputs.
import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Download, Upload, Play, CheckCircle2, Loader2, FileSpreadsheet, Sparkles, ShieldAlert, ShieldCheck, AlertTriangle, Info, X,
  ClipboardCheck, ChevronDown, ArrowRight, FileWarning
} from 'lucide-react';
import { useProject } from '../../context/ProjectContext';
import { loadMasterSchema, getFieldDescription, getTechnicalFieldName, isKeyInMaster } from '../../utils/schemaLoader';
import { mappingHealth } from '../../lib/mappingRules';
import { findInFileDuplicates } from '../../lib/inFileChecks';
import { splitIntoFiles, byteSize, MAX_FILE_BYTES, OnPart } from '../../lib/splitXml';
import { findWrapOverflows } from '../../utils/textWrapper';
import { buildTemplateColumns, detectHeaderRow, downloadTemplateWorkbook } from '../../lib/templateWorkbook';
import { fetchMappingsForProject } from '../../services/mappingService';
import { fetchProjectRules } from '../../services/rulesService';
import { fetchPlantSLocMappings } from '../../services/plantStorageLocationService';
import { generateXmlPayload, expandRawRecords, validateXmlPayload, countExpandedRecords } from '../../services/xmlGeneratorService';
import { checkDuplicatesBatch, checkSapCodes, CodeCheckResult, CodeKind } from '../../services/duplicateCheckService';
import { validateDataSanity } from '../../services/dataSanityService';
import { MASTER_CONFIGS } from '../../utils/constants';
import { FieldMapping, FixedRuleRecord, DuplicateCheckResult, GenerationException, DataSanityException } from '../../types';
import { DataGrid } from '../common/DataGrid';
import { Toast } from '../common/Toast';
import { DuplicateWarningModal } from './DuplicateWarningModal';
import { Modal } from '../common/Modal';
import { ExceptionAlertModal } from './ExceptionAlertModal';
import { api, ApiError, errorMessage, ws } from '../../lib/api';

const MAX_HISTORY_BYTES = 4 * 1024 * 1024; // what fits in one request to the server

/**
 * Excel shows codes like 0001 when a number cell has a zero-padded format, but the stored value is 1,
 * so the old upload silently dropped the zeros. Keep the text the user sees for those cells only.
 */
export function keepLeadingZeros(ws: XLSX.WorkSheet): number {
  let fixed = 0;
  for (const addr of Object.keys(ws)) {
    if (addr[0] === '!') continue;
    const c = ws[addr] as XLSX.CellObject;
    if (c && c.t === 'n' && typeof c.w === 'string') {
      const text = c.w.trim();
      if (/^0\d+$/.test(text) && Number(text) === c.v) {
        c.t = 's';
        c.v = text;
        fixed++;
      }
    }
  }
  return fixed;
}

/** Sanity ids look like "pan_<row>_<field>". After rows are deleted, move the ids to the new row numbers. */
function remapSanityIds(ids: Set<string>, deleted: Set<number>): Set<string> {
  const out = new Set<string>();
  const removed = [...deleted].sort((a, b) => a - b);
  ids.forEach((id) => {
    const m = id.match(/^(pan|pin|gst_fmt|gst_match|mobile|email)_(\d+)_(.*)$/);
    if (!m) return out.add(id);
    const row = parseInt(m[2], 10);
    if (deleted.has(row)) return;
    const shift = removed.filter((d) => d < row).length;
    out.add(`${m[1]}_${row - shift}_${m[3]}`);
  });
  return out;
}

async function gzipBase64(data: string | Blob): Promise<string | null> {
  if (typeof CompressionStream === 'undefined') return null;
  const blob = typeof data === 'string' ? new Blob([data]) : data;
  const buf = await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Data rows added to each sheet: rows in the generated file minus rows in the empty template. */
function rowsPerSheet(xml: string): Record<string, number> {
  const out: Record<string, number> = {};
  const parts = xml.split('<Worksheet ss:Name="').slice(1);
  for (const part of parts) {
    const name = part.slice(0, part.indexOf('"'));
    const table = part.split('</Table>')[0];
    out[name] = (table.match(/<Row[\s>]/g) || []).length;
  }
  return out;
}

type RunLog = {
  corrected: { row: number; field: string; value: string }[];
  deletedRows: number;
  allowed: DataSanityException[];
  duplicatesLeftOut: string[];
};
const EMPTY_LOG: RunLog = { corrected: [], deletedRows: 0, allowed: [], duplicatesLeftOut: [] };

const Step: React.FC<{ n: number; title: string; desc: React.ReactNode; done?: boolean; children?: React.ReactNode; actions?: React.ReactNode }> = ({
  n, title, desc, done, children, actions
}) => (
  <section className="card">
    <div className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
      <div className="flex items-start gap-3.5">
        <span className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-xs font-bold ${done ? 'bg-emerald-100 text-emerald-700' : 'bg-brand-50 text-brand-700'}`}>
          {done ? <CheckCircle2 className="w-4 h-4" /> : n}
        </span>
        <div>
          <h2 className="text-sm font-bold text-slate-900">{title}</h2>
          <p className="text-xs text-slate-500 mt-0.5">{desc}</p>
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 md:justify-end">{actions}</div>}
    </div>
    {children && <div className="px-5 pb-5">{children}</div>}
  </section>
);

export const XmlGenerationTab: React.FC = () => {
  const { currentProject, selectedMaster, setWorkspaceTab, setFocus } = useProject();
  const config = MASTER_CONFIGS[selectedMaster];
  const schema = loadMasterSchema(selectedMaster);

  const [allMappings, setAllMappings] = useState<FieldMapping[]>([]);
  const [savedRules, setSavedRules] = useState<FixedRuleRecord[]>([]);
  const [templateColumns, setTemplateColumns] = useState<string[]>(config.baseColumns);
  const [uploadedRecords, setUploadedRecords] = useState<Record<string, any>[]>([]);
  const [fileName, setFileName] = useState<string>('');
  const [expandedCount, setExpandedCount] = useState<number>(0);
  const [generatedXml, setGeneratedXml] = useState<string | null>(null);
  const [parts, setParts] = useState<{ name: string; blob: Blob; bytes: number; records: number }[]>([]);
  const [genProgress, setGenProgress] = useState<string | null>(null);
  const [historyNote, setHistoryNote] = useState<string | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [executing, setExecuting] = useState<boolean>(false);
  const [duplicateChecking, setDuplicateChecking] = useState<boolean>(false);
  const [codeChecking, setCodeChecking] = useState(false);
  const [codeResult, setCodeResult] = useState<CodeCheckResult | null>(null);
  const [dupProgress, setDupProgress] = useState<{ done: number; total: number } | null>(null);
  const [duplicateResult, setDuplicateResult] = useState<DuplicateCheckResult | null>(null);
  const [showDuplicateModal, setShowDuplicateModal] = useState<boolean>(false);
  const [sapNotice, setSapNotice] = useState<string | null>(null);

  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; msg: string } | null>(null);
  const [exceptions, setExceptions] = useState<GenerationException[]>([]);
  const [sanityExceptions, setSanityExceptions] = useState<DataSanityException[]>([]);
  const [showExceptionModal, setShowExceptionModal] = useState<boolean>(false);
  const [fileHeaders, setFileHeaders] = useState<string[]>([]);
  const [runLog, setRunLog] = useState<RunLog>(EMPTY_LOG);
  const [sheetCounts, setSheetCounts] = useState<{ sheet: string; rows: number }[]>([]);
  const [showReadiness, setShowReadiness] = useState(false);

  useEffect(() => {
    if (!currentProject) return;
    setLoading(true);
    setLoadError(null);
    Promise.all([fetchMappingsForProject(currentProject, selectedMaster), fetchProjectRules(currentProject, selectedMaster)])
      .then(([mappings, rules]) => {
        setAllMappings(mappings);
        setSavedRules(rules);

        // Key columns, then user-input fields grouped by SAP view in XML order.
        setTemplateColumns(buildTemplateColumns(selectedMaster, mappings).map((c) => c.header));
      })
      .catch((err) => setLoadError(`Could not load mappings and rules: ${errorMessage(err)}`))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentProject, selectedMaster]);

  const handleDownloadTemplate = async () => {
    try {
      await downloadTemplateWorkbook({
        master: selectedMaster,
        project: currentProject || '',
        columns: buildTemplateColumns(selectedMaster, allMappings),
        mappings: allMappings,
        fileName: `${currentProject}_${selectedMaster.replace(/\s+/g, '_')}_Upload_Template.xlsx`
      });
    } catch (err) {
      setToast({ type: 'error', msg: `Could not create the template: ${errorMessage(err)}` });
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file after editing it
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const workbook = XLSX.read(evt.target?.result, { type: 'array' });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const zeros = keepLeadingZeros(sheet);
        // Grouped templates have SAP view names in row 1 and the column names in row 2.
        const topRange = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
        topRange.e.r = Math.min(topRange.e.r, topRange.s.r + 1);
        const top = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, range: topRange, defval: '' });
        const grouped = detectHeaderRow(top, selectedMaster) === 1;
        const data = XLSX.utils.sheet_to_json<Record<string, any>>(
          sheet,
          grouped ? { defval: '', range: topRange.s.r + 1 } : { defval: '' }
        );

        const headerSet = new Set<string>();
        data.forEach((r) => Object.keys(r).forEach((k) => headerSet.add(k)));
        setFileHeaders([...headerSet].filter((h) => !h.startsWith('__EMPTY')));
        setRunLog(EMPTY_LOG);
        setSheetCounts([]);
        setUploadedRecords(data);
        setFileName(file.name);
        // Counted in batches without keeping the expanded rows; very large files are counted when generating.
        const expandedN = data.length <= 20000 ? countExpandedRecords(selectedMaster, savedRules, data, allMappings) : null;
        setExpandedCount(expandedN ?? data.length);
        setGeneratedXml(null);
        setParts([]);
        setDuplicateResult(null);
        setSapNotice(null);
        setToast({
          type: data.length ? 'success' : 'info',
          msg: data.length
            ? `Loaded ${data.length} records${expandedN !== null ? ` (${expandedN} after * expansion)` : ''}.${zeros ? ` Kept leading zeros in ${zeros} cell(s).` : ''}`
            : 'The first sheet of this file has no data rows.'
        });
      } catch (err) {
        setToast({ type: 'error', msg: `Failed to read the Excel file: ${errorMessage(err)}` });
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleCheckDuplicates = async () => {
    if (uploadedRecords.length === 0) return;
    setDuplicateChecking(true);
    setSapNotice(null);
    setDupProgress({ done: 0, total: uploadedRecords.length });
    try {
      const result = await checkDuplicatesBatch(currentProject!, selectedMaster, uploadedRecords, (done, total) => setDupProgress({ done, total }));
      setDuplicateResult(result);
      if (result.has_duplicates) setShowDuplicateModal(true);
      else setToast({ type: 'success', msg: result.summary });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setSapNotice(err.message);
      else setToast({ type: 'error', msg: `Duplicate check failed: ${errorMessage(err)}` });
    } finally {
      setDuplicateChecking(false);
      setDupProgress(null);
    }
  };

  const saveToHistory = async (xml: string | Blob, records: number, expanded: number, filename: string): Promise<string> => {
    try {
      const gz = await gzipBase64(xml);
      if (!gz) return 'This browser cannot compress the file, so it was not added to History.';
      if (gz.length > MAX_HISTORY_BYTES) return 'Too large to keep in History. Download it now.';
      await api(`${ws(currentProject!, selectedMaster)}/runs`, {
        body: { filename, source_records: records, expanded_records: expanded, xml_gz: gz }
      });
      return 'Saved to History, where it can be downloaded again.';
    } catch (err) {
      return `Not saved to History (${errorMessage(err)}). Download it now.`;
    }
  };

  /** Generates one file, or several files of at most 100 MB each, split between record groups. */
  const buildParts = (records: Record<string, any>[], sLocs: Awaited<ReturnType<typeof fetchPlantSLocMappings>>, onPart: OnPart) =>
    splitIntoFiles(records, config.primaryKey, (chunk) => generateXmlPayload(selectedMaster, schema, allMappings, savedRules, chunk, sLocs), MAX_FILE_BYTES, onPart);

  // SAP Migration Cockpit cuts file names at 50 characters; a cut name loses '.xml' and the file is refused.
  const sapFileName = (name: string, suffix: string) => {
    const base = name.replace(/\.xml$/, '');
    const short = base.replace(/_Payload$/, '');
    const pick = (base + suffix + '.xml').length <= 50 ? base : short;
    return pick.slice(0, 50 - suffix.length - 4) + suffix + '.xml';
  };
  const outputName = () => `${currentProject}_${selectedMaster.replace(/\s+/g, '_')}_Payload.xml`;

  // Rows without the key column (Customer Number, Product Number …) are left out by the generator,
  // because the key links a record's rows across the SAP views. Ask before that happens.
  const keyCol = config.primaryKey;
  const [keyCheck, setKeyCheck] = useState<{ missing: number; total: number; records: Record<string, any>[] } | null>(null);
  const [keyPrefix, setKeyPrefix] = useState('');
  const [keyStart, setKeyStart] = useState('1');
  const isMissingKey = (r: Record<string, any>) => !String(r[keyCol] ?? '').trim();

  const fillKeys = () => {
    if (!keyCheck) return;
    const start = Math.max(0, parseInt(keyStart, 10) || 1);
    const taken = new Set(keyCheck.records.map((r) => String(r[keyCol] ?? '').trim()).filter(Boolean));
    let n = start;
    const width = String(start + keyCheck.missing).length;
    const filled = keyCheck.records.map((r) => {
      if (!isMissingKey(r)) return r;
      let id = `${keyPrefix}${String(n++).padStart(width, '0')}`;
      while (taken.has(id)) id = `${keyPrefix}${String(n++).padStart(width, '0')}`;
      taken.add(id);
      return { ...r, [keyCol]: id };
    });
    setRunLog((prev) => ({ ...prev, corrected: [...prev.corrected, { row: 0, field: keyCol, value: `${keyCheck.missing} blank value(s) filled with running numbers from ${keyPrefix}${String(start).padStart(width, '0')}` }] }));
    setKeyCheck(null);
    setUploadedRecords(filled);
    handleExecuteMigration(filled, undefined, true);
  };

  const handleExecuteMigration = async (recordsToUse?: Record<string, any>[], overrideAllowedSanityIds?: Set<string>, keyChecked = false) => {
    const records = recordsToUse || uploadedRecords;
    if (records.length === 0) {
      setToast({ type: 'error', msg: 'Upload the source data Excel file first.' });
      return;
    }
    if (!keyChecked) {
      const missing = records.filter(isMissingKey).length;
      if (missing > 0) {
        setKeyCheck({ missing, total: records.length, records });
        return;
      }
    }
    setExecuting(true);
    setHistoryNote(null);
    try {
      // 1. Rule & mandatory field exceptions
      const validationExceptions = validateXmlPayload(selectedMaster, schema, allMappings, savedRules, records);
      // 2. Data sanity checks (PAN format, PIN code by country, GST-PAN match, mobile, email)
      const dataSanityResult = validateDataSanity(selectedMaster, records, schema, allMappings);
      const updatedSanityResult = dataSanityResult.map((item) => ({
        ...item,
        allowed: overrideAllowedSanityIds?.has(item.id) || item.allowed
      }));
      const unallowed = updatedSanityResult.filter((s) => !s.allowed);

      if (validationExceptions.length > 0 || unallowed.length > 0) {
        setExceptions(validationExceptions);
        setSanityExceptions(updatedSanityResult);
        setShowExceptionModal(true);
        setExecuting(false);
        return;
      }

      const plantSLocMappings = await fetchPlantSLocMappings(currentProject || '');
      let before: Record<string, number> | null = null;
      try {
        before = rowsPerSheet(await fetch(`/templates/${encodeURIComponent(config.xmlTemplateFile)}`).then((r) => r.text()));
      } catch {
        before = null;
      }
      // Each file becomes a Blob as soon as it is generated, so large runs don't keep every file in memory as text.
      const files: { blob: Blob; bytes: number; records: number }[] = [];
      const total: Record<string, number> = {};
      setGenProgress('Generating the XML…');
      await new Promise((r) => setTimeout(r, 30));
      await buildParts(records, plantSLocMappings, async (xml, n) => {
        files.push({ blob: new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' }), bytes: byteSize(xml), records: n });
        if (before) Object.entries(rowsPerSheet(xml)).forEach(([k, v]) => (total[k] = (total[k] || 0) + v - (before![k] || 0)));
        setGenProgress(`Generated file ${files.length} (${files.reduce((a, f) => a + f.records, 0)} of ${records.length} source records)…`);
        await new Promise((r) => setTimeout(r, 30)); // let the screen update between files
      });
      const named = files.map((f, i) => ({
        ...f, name: sapFileName(outputName(), files.length === 1 ? '' : `_part${i + 1}of${files.length}`)
      }));
      const expandedTotal = records.length > 5000 ? null : countExpandedRecords(selectedMaster, savedRules, records, allMappings);
      setExpandedCount(expandedTotal ?? total['Sales Data'] ?? records.length);
      setParts(named);
      setGeneratedXml(named[0].name);
      setSheetCounts(before ? Object.keys(total).map((sheet) => ({ sheet, rows: total[sheet] })).filter((x) => x.rows > 0) : []);
      setToast({ type: 'success', msg: named.length === 1
        ? `XML generated (${records.length} source records).`
        : `XML generated in ${named.length} files of up to 100 MB each (${records.length} source records).` });
      (async () => {
        const notes: string[] = [];
        for (const p of named) notes.push(await saveToHistory(p.blob, p.records, expandedTotal ?? p.records, p.name));
        setHistoryNote(named.length === 1 ? notes[0] : `History: ${notes.filter((n) => n.startsWith('Saved')).length} of ${named.length} files saved. ${notes.find((n) => !n.startsWith('Saved')) || ''}`.trim());
      })();
    } catch (err) {
      setToast({ type: 'error', msg: `XML generation failed: ${errorMessage(err)}` });
    } finally {
      setExecuting(false);
      setGenProgress(null);
    }
  };

  const handleApplyCorrections = (corrections: Record<number, Record<string, string>>, deletedIndices: Set<number>, allowedSanityIds: Set<string>) => {
    setShowExceptionModal(false);
    const updatedRecords = [...uploadedRecords];
    Object.keys(corrections).forEach((rowIndexStr) => {
      const rowIndex = parseInt(rowIndexStr, 10);
      if (updatedRecords[rowIndex]) updatedRecords[rowIndex] = { ...updatedRecords[rowIndex], ...corrections[rowIndex] };
    });
    const filteredRecords = updatedRecords.filter((_, idx) => !deletedIndices.has(idx));
    setRunLog((prev) => ({
      ...prev,
      corrected: [
        ...prev.corrected,
        ...Object.entries(corrections).flatMap(([row, vals]) =>
          Object.entries(vals).map(([field, value]) => ({ row: Number(row) + 1, field, value: String(value) })))
      ],
      deletedRows: prev.deletedRows + deletedIndices.size,
      allowed: sanityExceptions.filter((x) => allowedSanityIds.has(x.id))
    }));
    setUploadedRecords(filteredRecords);
    handleExecuteMigration(filteredRecords, remapSanityIds(allowedSanityIds, deletedIndices));
  };

  const downloadPart = (p: { name: string; blob: Blob }) => {
    const url = URL.createObjectURL(p.blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', p.name);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };
  const handleDownloadXml = async () => {
    for (let i = 0; i < parts.length; i++) {
      if (i) await new Promise((r) => setTimeout(r, 800)); // browsers block several downloads fired at once
      downloadPart(parts[i]);
    }
  };

  const gridColumns = templateColumns.map((col) => ({ key: col, header: col }));

  // --- readiness: problems in the setup that would make the XML incomplete ---
  const readiness = useMemo(() => {
    const health = mappingHealth(selectedMaster, allMappings);
    const ruleFields = Array.from(new Set(
      allMappings.filter((m) => m.mapping_type === 'Based on Fixed Rules')
        .map((m) => getTechnicalFieldName(m.field_name, selectedMaster))
        .filter((f) => isKeyInMaster(f, selectedMaster))
    ));
    const noRuleValue = ruleFields.filter((f) => {
      const d = getFieldDescription(f, selectedMaster);
      return !savedRules.some((r) => String(r[f] ?? r[d] ?? '').trim());
    });
    return {
      health,
      mandatoryBlank: health.reduce((n, v) => n + v.mandatoryBlank.length, 0),
      fixedEmpty: health.reduce((n, v) => n + v.fixedEmpty.length, 0),
      noRuleValue
    };
  }, [allMappings, savedRules, selectedMaster]);
  const readinessCount = readiness.mandatoryBlank + readiness.fixedEmpty + readiness.noRuleValue.length;
  const openField = (view: string, field?: string) => {
    setFocus({ view, field });
    setWorkspaceTab('mapping');
  };

  // --- columns of the uploaded file compared with the template ---
  const columnCheck = useMemo(() => {
    if (!fileHeaders.length) return null;
    const norm = (x: string) => x.trim().toLowerCase();
    const inFile = new Set(fileHeaders.map(norm));
    const known = new Set<string>();
    Object.values(schema).forEach((fs) => fs.forEach((f) => { known.add(norm(f.field_name)); if (f.description) known.add(norm(f.description)); }));
    templateColumns.forEach((c) => known.add(norm(c)));
    return {
      missing: templateColumns.filter((c) => !inFile.has(norm(c))),
      unknown: fileHeaders.filter((h) => !known.has(norm(h)))
    };
  }, [fileHeaders, templateColumns, schema]);

  // Organisational codes in the file that SAP can be asked about.
  const fileCodes = useMemo(() => {
    const cols: Record<CodeKind, string[]> = {
      plant: ['Plant', 'WERKS', 'Routing Plant', 'Material Plant', 'Work Center Plant'], company_code: ['Company Code', 'BUKRS'],
      sales_org: ['Sales Organization', 'VKORG'], purchasing_org: ['Purchasing Organization', 'EKORG']
    };
    const out: Partial<Record<CodeKind, string[]>> = {};
    (Object.keys(cols) as CodeKind[]).forEach((k) => {
      const vals = new Set<string>();
      uploadedRecords.forEach((r) => cols[k].forEach((c) => { const v = String(r[c] ?? '').trim(); if (v) vals.add(v); }));
      if (vals.size) out[k] = Array.from(vals);
    });
    return out;
  }, [uploadedRecords]);
  useEffect(() => setCodeResult(null), [uploadedRecords]);

  const handleCheckCodes = async () => {
    setCodeChecking(true);
    try {
      setCodeResult(await checkSapCodes(currentProject!, selectedMaster, fileCodes));
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setSapNotice(err.message);
      else setToast({ type: 'error', msg: `Code check failed: ${errorMessage(err)}` });
    } finally {
      setCodeChecking(false);
    }
  };
  const CODE_LABEL: Record<CodeKind, string> = { plant: 'Plants', company_code: 'Company codes', sales_org: 'Sales organisations', purchasing_org: 'Purchasing organisations' };

  const inFileDupes = useMemo(() => findInFileDuplicates(uploadedRecords, selectedMaster), [uploadedRecords, selectedMaster]);
  const wrapOverflows = useMemo(() => findWrapOverflows(uploadedRecords, selectedMaster), [uploadedRecords, selectedMaster]);

  const downloadReport = () => {
    const wb = XLSX.utils.book_new();
    const summary = [
      { Item: 'Project', Value: currentProject || '' },
      { Item: 'Master data', Value: selectedMaster },
      { Item: 'Source file', Value: fileName },
      { Item: 'Source records used', Value: uploadedRecords.length },
      { Item: 'Record combinations in XML', Value: expandedCount },
      { Item: 'Cells corrected', Value: runLog.corrected.length },
      { Item: 'Rows removed in checks', Value: runLog.deletedRows },
      { Item: 'Data warnings allowed', Value: runLog.allowed.length },
      { Item: 'SAP duplicates left out', Value: runLog.duplicatesLeftOut.length },
      { Item: 'Generated', Value: new Date().toLocaleString() }
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), 'Summary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetCounts.map((x) => ({ 'SAP view': x.sheet, Rows: x.rows }))), 'Rows per view');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(runLog.corrected.length ? runLog.corrected.map((c) => ({ Row: c.row, Field: c.field, 'New value': c.value })) : [{ Note: 'No corrections' }]), 'Corrections');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(runLog.allowed.length ? runLog.allowed.map((a) => ({ Row: a.rowIndex + 1, Check: a.checkType, Field: a.fieldName, Value: a.currentValue, Message: a.message })) : [{ Note: 'No warnings allowed' }]), 'Allowed warnings');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(runLog.duplicatesLeftOut.length ? runLog.duplicatesLeftOut.map((id) => ({ 'Left out (SAP duplicate)': id })) : [{ Note: 'None' }]), 'Duplicates');
    XLSX.writeFile(wb, outputName().replace(/_Payload\.xml$/, '_Run_Report.xlsx'));
  };
  const wildcardInfo =
    selectedMaster === 'Material Master' ? 'Plant & Distribution Channel'
      : selectedMaster === 'Customer Master' ? 'Distribution Channel & Division'
      : selectedMaster === 'BOM Master' ? 'Plant & BOM Usage'
      : selectedMaster === 'Routing Master' ? 'Routing Plant & Usage'
      : selectedMaster === 'Production Version' ? 'Plant'
      : 'Purchasing Organization & Company Code';

  if (loading) {
    return <div className="py-20 flex justify-center"><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></div>;
  }
  if (loadError) {
    return <div className="card p-5 text-sm text-rose-700 flex items-center gap-2"><AlertTriangle className="w-4 h-4" /> {loadError}</div>;
  }

  return (
    <div className="space-y-5">
      {toast && <Toast type={toast.type} message={toast.msg} onClose={() => setToast(null)} />}

      <ExceptionAlertModal
        isOpen={showExceptionModal}
        exceptions={exceptions}
        sanityExceptions={sanityExceptions}
        uploadedRecords={uploadedRecords}
        templateColumns={templateColumns}
        onClose={() => setShowExceptionModal(false)}
        onSaveAndRetry={handleApplyCorrections}
      />

      <Modal open={!!keyCheck} onClose={() => setKeyCheck(null)} title={`${keyCheck?.missing ?? 0} of ${keyCheck?.total ?? 0} rows have no ${keyCol}`}
        footer={<>
          <button className="btn-ghost" onClick={() => setKeyCheck(null)}>Cancel</button>
          {keyCheck && keyCheck.missing < keyCheck.total && (
            <button className="btn-secondary" onClick={() => { const r = keyCheck.records; setKeyCheck(null); handleExecuteMigration(r, undefined, true); }}>
              Leave those rows out
            </button>
          )}
          <button className="btn-primary" onClick={fillKeys}>Fill running numbers and generate</button>
        </>}>
        <div className="space-y-3 text-sm text-slate-700">
          <p>
            SAP links each record's rows across the views (General Data, Sales Data, Company Data …) by <b>{keyCol}</b>.
            Rows without it are left out of the XML{keyCheck && keyCheck.missing === keyCheck.total ? ', so the file would have no data at all' : ''}.
          </p>
          <p>
            If SAP gives the numbers itself (internal number range), any unique value works here: the migration uses it only to link the rows.
            If the numbers are external, fill the real numbers in the Excel file instead.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="label">Prefix (optional)</span>
              <input className="input mt-1" value={keyPrefix} maxLength={6} onChange={(e) => setKeyPrefix(e.target.value.replace(/\s/g, '').toUpperCase())} placeholder="e.g. C" /></label>
            <label className="block"><span className="label">Start at</span>
              <input className="input mt-1" value={keyStart} inputMode="numeric" onChange={(e) => setKeyStart(e.target.value.replace(/\D/g, ''))} /></label>
          </div>
          <p className="text-xs text-slate-500">
            Example: {keyPrefix}{String(Math.max(0, parseInt(keyStart, 10) || 1)).padStart(String((parseInt(keyStart, 10) || 1) + (keyCheck?.missing ?? 0)).length, '0')}.
            Rows that already have a {keyCol} keep it; the numbers are also listed in the run report.
          </p>
        </div>
      </Modal>
      {showDuplicateModal && duplicateResult && (
        <DuplicateWarningModal
          result={duplicateResult}
          inputRecord={uploadedRecords[0]}
          onCancel={() => setShowDuplicateModal(false)}
          onProceed={(allowedSapIds: string[]) => {
            setShowDuplicateModal(false);
            const allowedSet = new Set(allowedSapIds.map((id) => id.trim().toUpperCase()));
            const bomId = (rec: Record<string, any>) => [['Material Number', 'MATNR'], ['Plant', 'WERKS'], ['BOM Usage', 'STLAN'], ['Alternative BOM', 'STLAL']]
              .map((ks) => String(rec[ks[0]] ?? rec[ks[1]] ?? '').trim()).join(' / ').toUpperCase();
            const filtered = uploadedRecords.filter((rec) => {
              const recId = selectedMaster === 'BOM Master' ? bomId(rec) : String(
                rec.Product || rec.MATNR || rec['Product Number'] || rec.Product_Number || rec.Material_Code ||
                rec['Material Code'] || rec.Material || rec.GSTIN || rec.STCD3 || rec.Name1 || ''
              ).trim().toUpperCase();
              const wasMatched = duplicateResult.matches.some((m) => m.sap_id.trim().toUpperCase() === recId);
              return wasMatched ? allowedSet.has(recId) : true;
            });
            setUploadedRecords(filtered);
            setRunLog((prev) => ({
              ...prev,
              duplicatesLeftOut: duplicateResult.matches.map((m) => m.sap_id).filter((id) => !allowedSet.has(id.trim().toUpperCase()))
            }));
            setToast({
              type: 'success',
              msg: `Continuing with ${filtered.length} records (${uploadedRecords.length - filtered.length} disallowed records left out).`
            });
            handleExecuteMigration(filtered);
          }}
        />
      )}

      {/* Readiness check */}
      <section className={`card overflow-hidden ${readinessCount ? 'border-amber-200' : 'border-emerald-200'}`}>
        <button onClick={() => setShowReadiness((v) => !v)} className="w-full flex items-center justify-between gap-3 px-5 py-3.5 text-left">
          <span className="flex items-center gap-3">
            <ClipboardCheck className={`w-5 h-5 ${readinessCount ? 'text-amber-500' : 'text-emerald-500'}`} />
            <span>
              <span className="block text-sm font-bold text-slate-900">{readinessCount ? 'Setup check: some fields will be empty in the XML' : 'Setup check: ready to generate'}</span>
              <span className="block text-[11px] text-slate-500">
                {readinessCount
                  ? [
                      readiness.mandatoryBlank && `${readiness.mandatoryBlank} mandatory field(s) left blank`,
                      readiness.fixedEmpty && `${readiness.fixedEmpty} Fixed Value(s) without a value`,
                      readiness.noRuleValue.length && `${readiness.noRuleValue.length} Fixed Rules field(s) that no rule fills`
                    ].filter(Boolean).join(' · ')
                  : 'Mappings and fixed rules have no gaps in the views you use.'}
              </span>
            </span>
          </span>
          {readinessCount > 0 && <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${showReadiness ? 'rotate-180' : ''}`} />}
        </button>
        {showReadiness && readinessCount > 0 && (
          <div className="border-t border-slate-200 px-5 py-3 space-y-3 text-xs animate-fade-in">
            {readiness.health.map((v) => (
              <div key={v.view} className="flex flex-col md:flex-row md:items-start gap-2">
                <button onClick={() => openField(v.view)} className="md:w-56 shrink-0 text-left font-semibold text-brand-700 hover:underline inline-flex items-center gap-1">
                  {v.view} <ArrowRight className="w-3 h-3" />
                </button>
                <div className="flex flex-wrap gap-1.5">
                  {v.fixedEmpty.map((f) => (
                    <button key={'f' + f.field_name} onClick={() => openField(v.view, f.field_name)} className="chip bg-rose-50 text-rose-700 ring-1 ring-rose-200 hover:ring-rose-400" title="Fixed Values without a value">
                      {f.description || f.field_name} · no value
                    </button>
                  ))}
                  {v.mandatoryBlank.map((f) => (
                    <button key={'m' + f.field_name} onClick={() => openField(v.view, f.field_name)} className="chip bg-amber-50 text-amber-800 ring-1 ring-amber-200 hover:ring-amber-400" title="Mandatory field left blank">
                      {f.description || f.field_name}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {readiness.noRuleValue.length > 0 && (
              <div className="flex flex-col md:flex-row md:items-start gap-2">
                <button onClick={() => setWorkspaceTab('rules')} className="md:w-56 shrink-0 text-left font-semibold text-brand-700 hover:underline inline-flex items-center gap-1">
                  Fixed Rules <ArrowRight className="w-3 h-3" />
                </button>
                <div className="flex flex-wrap gap-1.5">
                  {readiness.noRuleValue.map((f) => (
                    <span key={f} className="chip bg-amber-50 text-amber-800 ring-1 ring-amber-200" title="Mapped as Based on Fixed Rules, but no rule gives it a value">
                      {getFieldDescription(f, selectedMaster)} ({f}) · no rule value
                    </span>
                  ))}
                </div>
              </div>
            )}
            <p className="text-[11px] text-slate-400">These do not stop generation. Click a field to open it in Field Mapping.</p>
          </div>
        )}
      </section>

      <Step n={1} title="Download the source data template"
        desc={<>Key fields first, then the fields mapped as <b>Based on User Input</b> grouped by SAP view in XML order ({templateColumns.length} columns). Key columns stay frozen while you scroll.</>}
        actions={<button onClick={handleDownloadTemplate} className="btn-secondary"><FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Download template</button>}
      />

      <Step n={2} title="Upload source data" done={uploadedRecords.length > 0}
        desc={<>Fill in the template and upload it. <b>*</b> in {wildcardInfo} expands to every value defined in the fixed rules.</>}
        actions={
          <label className="btn-secondary cursor-pointer">
            <Upload className="w-4 h-4 text-brand-600" /> {uploadedRecords.length ? 'Replace file' : 'Select Excel file'}
            <input type="file" accept=".xlsx, .xls" onChange={handleFileUpload} className="sr-only" aria-label="Select source data Excel file" />
          </label>
        }
      >
        {uploadedRecords.length > 0 ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5">
              <span className="flex items-center gap-2 text-xs text-slate-700">
                <Sparkles className="w-4 h-4 text-amber-500" />
                <b>{fileName}</b> · {uploadedRecords.length} source records · {expandedCount} after * expansion
              </span>
            </div>
            {columnCheck && (columnCheck.missing.length > 0 || columnCheck.unknown.length > 0) ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-900 space-y-2">
                <p className="flex items-center gap-2 font-semibold"><FileWarning className="w-4 h-4 text-amber-600" /> The file's columns do not match the template</p>
                {columnCheck.missing.length > 0 && (
                  <p><span className="font-semibold">Missing ({columnCheck.missing.length}), left empty in the XML:</span> {columnCheck.missing.join(', ')}</p>
                )}
                {columnCheck.unknown.length > 0 && (
                  <p><span className="font-semibold">Not recognised ({columnCheck.unknown.length}), ignored:</span> {columnCheck.unknown.join(', ')}</p>
                )}
                <p className="text-[11px] text-amber-800/80">Download the template again if the mappings changed since this file was made.</p>
              </div>
            ) : columnCheck ? (
              <p className="flex items-center gap-2 text-xs text-emerald-700"><CheckCircle2 className="w-4 h-4" /> All {templateColumns.length} template columns found.</p>
            ) : null}
            {inFileDupes.length > 0 && (
              <details className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-900">
                <summary className="cursor-pointer font-semibold flex items-center gap-2">
                  <AlertTriangle className="inline w-4 h-4 text-amber-600" /> {inFileDupes.length} possible duplicate group(s) inside this file
                </summary>
                <ul className="mt-2 space-y-1 max-h-48 overflow-y-auto">
                  {inFileDupes.slice(0, 50).map((g, i) => (
                    <li key={i}><span className="font-semibold">{g.kind}</span>{g.kind !== 'Identical rows' && <> · <span className="font-mono">{g.value}</span></>} · rows {g.rows.join(', ')}</li>
                  ))}
                </ul>
                <p className="mt-2 text-[11px] text-amber-800/80">Row numbers count data rows from 1. These do not stop generation.</p>
              </details>
            )}
            {wrapOverflows.length > 0 && (
              <details className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-900">
                <summary className="cursor-pointer font-semibold flex items-center gap-2">
                  <AlertTriangle className="inline w-4 h-4 text-amber-600" /> {wrapOverflows.length} Name/Street value(s) too long for all the lines available
                </summary>
                <ul className="mt-2 space-y-1 max-h-48 overflow-y-auto">
                  {wrapOverflows.slice(0, 50).map((o, i) => (
                    <li key={i}>Row {o.row} · {o.overflow.field}: text cut off: <span className="font-mono">"{o.overflow.lost}"</span></li>
                  ))}
                </ul>
                <p className="mt-2 text-[11px] text-amber-800/80">Long names continue in Name 2–4 (40 each), long streets in Street 2–5 (Street 60, others 40). Lines you already filled are kept. Shorten these values or free a line.</p>
              </details>
            )}
            <DataGrid data={uploadedRecords} columns={gridColumns} pageSize={10} />
          </div>
        ) : (
          <label className="block border-2 border-dashed border-slate-200 rounded-2xl py-10 text-center cursor-pointer hover:border-brand-300 hover:bg-brand-50/30 transition">
            <Upload className="w-6 h-6 mx-auto text-slate-400 mb-2" />
            <span className="block text-xs font-semibold text-slate-700">Click to choose the filled-in template</span>
            <span className="block text-[11px] text-slate-500 mt-0.5">.xlsx or .xls · first sheet is read</span>
            <input type="file" accept=".xlsx, .xls" onChange={handleFileUpload} className="sr-only" />
          </label>
        )}
      </Step>

      <Step n={3} title="Check against SAP (optional)" done={!!duplicateResult}
        desc={uploadedRecords.length
          ? 'Looks up each record in the SAP system set up for this project and flags records that already exist. You can also check that the plants and organisations in the file exist in SAP.'
          : 'Available after you upload the source data.'}
        actions={
          <>
          {Object.keys(fileCodes).length > 0 && (
            <button onClick={handleCheckCodes} disabled={codeChecking} className="btn-secondary">
              {codeChecking ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4 text-blue-600" />}
              {codeResult ? 'Check codes again' : 'Check codes in SAP'}
            </button>
          )}
          <button onClick={handleCheckDuplicates} disabled={duplicateChecking || uploadedRecords.length === 0} className="btn-secondary">
            {duplicateChecking ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldAlert className="w-4 h-4 text-amber-600" />}
            {duplicateChecking && dupProgress ? `Checking ${dupProgress.done}/${dupProgress.total}` : duplicateResult ? 'Check again' : 'Check SAP duplicates'}
          </button>
          </>
        }
      >
        {sapNotice ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-700">
            <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
            <span className="flex-1">{sapNotice} You can still generate the XML without it.</span>
            <button onClick={() => setSapNotice(null)} aria-label="Dismiss"><X className="w-3.5 h-3.5 text-slate-400" /></button>
          </div>
        ) : duplicateResult ? (
          <div className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
            duplicateResult.highest_risk_tier === 'HARD' ? 'bg-rose-50 text-rose-700 border-rose-200'
              : duplicateResult.highest_risk_tier === 'SOFT' ? 'bg-amber-50 text-amber-700 border-amber-200'
              : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}>
            {duplicateResult.highest_risk_tier === 'NONE' ? <ShieldCheck className="w-4 h-4" /> : <ShieldAlert className="w-4 h-4" />}
            <span className="flex-1">{duplicateResult.summary}</span>
            {duplicateResult.has_duplicates && <button className="font-semibold underline" onClick={() => setShowDuplicateModal(true)}>Review</button>}
          </div>
        ) : null}
        {codeResult && (
          <ul className="mt-2 space-y-1 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs">
            {(Object.keys(codeResult) as CodeKind[]).map((k) => {
              const r = codeResult[k]!;
              return (
                <li key={k} className={!r.checked ? 'text-slate-500' : r.missing.length ? 'text-rose-700' : 'text-emerald-700'}>
                  <span className="font-semibold">{CODE_LABEL[k]}:</span>{' '}
                  {!r.checked ? `not checked. ${r.error}` : r.missing.length
                    ? <>not found in SAP: <span className="font-mono">{r.missing.join(', ')}</span></>
                    : `all ${r.count} found in SAP`}
                </li>
              );
            })}
          </ul>
        )}
      </Step>

      <Step n={4} title="Validate and generate XML" done={!!generatedXml}
        desc="Checks fixed rules, mandatory fields and data sanity first. You can fix or allow each issue before the file is built."
        actions={
          <button onClick={() => handleExecuteMigration()} disabled={executing || uploadedRecords.length === 0} className="btn-primary px-5">
            {executing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4 fill-current" />}
            {executing ? (genProgress || 'Checking…') : generatedXml ? 'Generate again' : 'Generate XML'}
          </button>
        }
      >
        {generatedXml && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 animate-fade-in">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 px-4 py-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-emerald-900">XML file ready</p>
                  <p className="text-xs text-emerald-800/80 mt-0.5">
                    {parts.length > 1 ? `${parts.length} files (SAP's 100 MB limit)` : outputName()} · {uploadedRecords.length} source records · {expandedCount} record combinations
                  </p>
                  {historyNote && <p className="text-[11px] text-emerald-800/70 mt-1">{historyNote}</p>}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button onClick={downloadReport} className="btn-secondary"><FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Run report</button>
                <button onClick={handleDownloadXml} className="btn bg-emerald-600 text-white hover:bg-emerald-700 px-5 py-2.5">
                  <Download className="w-4 h-4" /> {parts.length > 1 ? `Download all ${parts.length} files` : 'Download XML'}
                </button>
              </div>
            </div>
            {parts.length > 1 && (
              <div className="border-t border-emerald-200/70 px-4 py-3 text-xs">
                <p className="font-semibold text-slate-700 mb-1.5">The data was split so that no file is over 100 MB. Each material, BOM or routing stays in one file. Load the files one after another.</p>
                <ul className="space-y-1">
                  {parts.map((p) => (
                    <li key={p.name} className="flex items-center justify-between gap-3">
                      <span className="font-mono text-slate-700 truncate">{p.name}</span>
                      <span className="text-slate-500 shrink-0">{p.records} source records · {(p.bytes / 1_000_000).toFixed(1)} MB</span>
                      <button onClick={() => downloadPart(p)} className="btn-ghost shrink-0 px-2 py-1"><Download className="w-3.5 h-3.5" /> Download</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="border-t border-emerald-200/70 px-4 py-3 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div>
                <p className="font-semibold text-slate-700 mb-1.5">Rows per SAP view</p>
                {sheetCounts.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {sheetCounts.map((x) => <span key={x.sheet} className="chip bg-white text-slate-700 ring-1 ring-slate-200">{x.sheet} · {x.rows}</span>)}
                  </div>
                ) : <p className="text-slate-400">Not available.</p>}
              </div>
              <div>
                <p className="font-semibold text-slate-700 mb-1.5">What changed during the checks</p>
                <ul className="space-y-0.5 text-slate-600">
                  <li>{runLog.corrected.length} cell(s) corrected · {runLog.deletedRows} row(s) removed</li>
                  <li>{runLog.allowed.length} data warning(s) allowed</li>
                  <li>{runLog.duplicatesLeftOut.length} SAP duplicate(s) left out</li>
                </ul>
              </div>
            </div>
          </div>
        )}
      </Step>
    </div>
  );
};
