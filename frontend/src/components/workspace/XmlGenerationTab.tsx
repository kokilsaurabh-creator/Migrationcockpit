// frontend/src/components/workspace/XmlGenerationTab.tsx
// The transformation itself (expandRawRecords, validateXmlPayload, validateDataSanity, generateXmlPayload)
// is the unchanged engine and still runs in the browser, called in the same order with the same inputs.
import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Download, Upload, Play, CheckCircle2, Loader2, FileSpreadsheet, Sparkles, ShieldAlert, ShieldCheck, AlertTriangle, Info, X
} from 'lucide-react';
import { useProject } from '../../context/ProjectContext';
import { loadMasterSchema } from '../../utils/schemaLoader';
import { buildTemplateColumns, detectHeaderRow, downloadTemplateWorkbook } from '../../lib/templateWorkbook';
import { fetchMappingsForProject } from '../../services/mappingService';
import { fetchProjectRules } from '../../services/rulesService';
import { fetchPlantSLocMappings } from '../../services/plantStorageLocationService';
import { generateXmlPayload, expandRawRecords, validateXmlPayload } from '../../services/xmlGeneratorService';
import { checkDuplicatesBatch } from '../../services/duplicateCheckService';
import { validateDataSanity } from '../../services/dataSanityService';
import { MASTER_CONFIGS } from '../../utils/constants';
import { FieldMapping, FixedRuleRecord, DuplicateCheckResult, GenerationException, DataSanityException } from '../../types';
import { DataGrid } from '../common/DataGrid';
import { Toast } from '../common/Toast';
import { DuplicateWarningModal } from './DuplicateWarningModal';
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

async function gzipBase64(text: string): Promise<string | null> {
  if (typeof CompressionStream === 'undefined') return null;
  const buf = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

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
  const { currentProject, selectedMaster } = useProject();
  const config = MASTER_CONFIGS[selectedMaster];
  const schema = loadMasterSchema(selectedMaster);

  const [allMappings, setAllMappings] = useState<FieldMapping[]>([]);
  const [savedRules, setSavedRules] = useState<FixedRuleRecord[]>([]);
  const [templateColumns, setTemplateColumns] = useState<string[]>(config.baseColumns);
  const [uploadedRecords, setUploadedRecords] = useState<Record<string, any>[]>([]);
  const [fileName, setFileName] = useState<string>('');
  const [expandedCount, setExpandedCount] = useState<number>(0);
  const [generatedXml, setGeneratedXml] = useState<string | null>(null);
  const [historyNote, setHistoryNote] = useState<string | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [executing, setExecuting] = useState<boolean>(false);
  const [duplicateChecking, setDuplicateChecking] = useState<boolean>(false);
  const [dupProgress, setDupProgress] = useState<{ done: number; total: number } | null>(null);
  const [duplicateResult, setDuplicateResult] = useState<DuplicateCheckResult | null>(null);
  const [showDuplicateModal, setShowDuplicateModal] = useState<boolean>(false);
  const [sapNotice, setSapNotice] = useState<string | null>(null);

  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; msg: string } | null>(null);
  const [exceptions, setExceptions] = useState<GenerationException[]>([]);
  const [sanityExceptions, setSanityExceptions] = useState<DataSanityException[]>([]);
  const [showExceptionModal, setShowExceptionModal] = useState<boolean>(false);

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
        const workbook = XLSX.read(evt.target?.result, { type: 'binary' });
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

        setUploadedRecords(data);
        setFileName(file.name);
        const expanded = expandRawRecords(selectedMaster, savedRules, data, allMappings);
        setExpandedCount(expanded.length);
        setGeneratedXml(null);
        setDuplicateResult(null);
        setSapNotice(null);
        setToast({
          type: data.length ? 'success' : 'info',
          msg: data.length
            ? `Loaded ${data.length} records (${expanded.length} after * expansion).${zeros ? ` Kept leading zeros in ${zeros} cell(s).` : ''}`
            : 'The first sheet of this file has no data rows.'
        });
      } catch (err) {
        setToast({ type: 'error', msg: `Failed to read the Excel file: ${errorMessage(err)}` });
      }
    };
    reader.readAsBinaryString(file);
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

  const saveToHistory = async (xml: string, records: number, expanded: number, filename: string) => {
    try {
      const gz = await gzipBase64(xml);
      if (!gz) return setHistoryNote('This browser cannot compress the file, so it was not added to History.');
      if (gz.length > MAX_HISTORY_BYTES) return setHistoryNote('This file is too large to keep in History. Download it now.');
      await api(`${ws(currentProject!, selectedMaster)}/runs`, {
        body: { filename, source_records: records, expanded_records: expanded, xml_gz: gz }
      });
      setHistoryNote('Saved to History, where it can be downloaded again.');
    } catch (err) {
      setHistoryNote(`Not saved to History (${errorMessage(err)}). Download it now.`);
    }
  };

  const outputName = () => `${currentProject}_${selectedMaster.replace(/\s+/g, '_')}_Payload.xml`;

  const handleExecuteMigration = async (recordsToUse?: Record<string, any>[], overrideAllowedSanityIds?: Set<string>) => {
    const records = recordsToUse || uploadedRecords;
    if (records.length === 0) {
      setToast({ type: 'error', msg: 'Upload the source data Excel file first.' });
      return;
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
      const xmlResult = await generateXmlPayload(selectedMaster, schema, allMappings, savedRules, records, plantSLocMappings);
      const expanded = expandRawRecords(selectedMaster, savedRules, records, allMappings);
      setExpandedCount(expanded.length);
      setGeneratedXml(xmlResult);
      setToast({ type: 'success', msg: `XML generated for ${expanded.length} record combinations (${records.length} source records).` });
      saveToHistory(xmlResult, records.length, expanded.length, outputName());
    } catch (err) {
      setToast({ type: 'error', msg: `XML generation failed: ${errorMessage(err)}` });
    } finally {
      setExecuting(false);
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
    setUploadedRecords(filteredRecords);
    handleExecuteMigration(filteredRecords, remapSanityIds(allowedSanityIds, deletedIndices));
  };

  const handleDownloadXml = () => {
    if (!generatedXml) return;
    const blob = new Blob([generatedXml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', outputName());
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const gridColumns = templateColumns.map((col) => ({ key: col, header: col }));
  const wildcardInfo =
    selectedMaster === 'Material Master' ? 'Plant & Distribution Channel'
      : selectedMaster === 'Customer Master' ? 'Distribution Channel & Division'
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

      {showDuplicateModal && duplicateResult && (
        <DuplicateWarningModal
          result={duplicateResult}
          inputRecord={uploadedRecords[0]}
          onCancel={() => setShowDuplicateModal(false)}
          onProceed={(allowedSapIds: string[]) => {
            setShowDuplicateModal(false);
            const allowedSet = new Set(allowedSapIds.map((id) => id.trim().toUpperCase()));
            const filtered = uploadedRecords.filter((rec) => {
              const recId = String(
                rec.Product || rec.MATNR || rec['Product Number'] || rec.Product_Number || rec.Material_Code ||
                rec['Material Code'] || rec.Material || rec.GSTIN || rec.STCD3 || rec.Name1 || ''
              ).trim().toUpperCase();
              const wasMatched = duplicateResult.matches.some((m) => m.sap_id.trim().toUpperCase() === recId);
              return wasMatched ? allowedSet.has(recId) : true;
            });
            setUploadedRecords(filtered);
            setToast({
              type: 'success',
              msg: `Continuing with ${filtered.length} records (${uploadedRecords.length - filtered.length} disallowed records left out).`
            });
            handleExecuteMigration(filtered);
          }}
        />
      )}

      <Step n={1} title="Download the source data template"
        desc={<>Excel template with the key fields first, then the fields mapped as <b>Based on User Input</b> grouped by SAP view in XML order ({templateColumns.length} columns). Key columns stay frozen while you scroll.</>}
        actions={<button onClick={handleDownloadTemplate} className="btn-secondary"><FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Download template</button>}
      />

      <Step n={2} title="Upload source data" done={uploadedRecords.length > 0}
        desc={<>Fill in the template and upload it. <b>*</b> in {wildcardInfo} expands to every value defined in the fixed rules.</>}
        actions={
          <>
            <label className="btn-secondary cursor-pointer">
              <Upload className="w-4 h-4 text-brand-600" /> {uploadedRecords.length ? 'Replace file' : 'Select Excel file'}
              <input type="file" accept=".xlsx, .xls" onChange={handleFileUpload} className="sr-only" aria-label="Select source data Excel file" />
            </label>
            <button onClick={handleCheckDuplicates} disabled={duplicateChecking || uploadedRecords.length === 0} className="btn-secondary">
              {duplicateChecking ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldAlert className="w-4 h-4 text-amber-600" />}
              {duplicateChecking && dupProgress ? `Checking SAP ${dupProgress.done}/${dupProgress.total}` : 'Check SAP duplicates'}
            </button>
          </>
        }
      >
        {sapNotice && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-700">
            <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
            <span className="flex-1">{sapNotice} You can still generate the XML without it.</span>
            <button onClick={() => setSapNotice(null)} aria-label="Dismiss"><X className="w-3.5 h-3.5 text-slate-400" /></button>
          </div>
        )}
        {uploadedRecords.length > 0 ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5">
              <span className="flex items-center gap-2 text-xs text-slate-700">
                <Sparkles className="w-4 h-4 text-amber-500" />
                <b>{fileName}</b> · {uploadedRecords.length} source records · {expandedCount} after * expansion
              </span>
              {duplicateResult && (
                <span className={`chip border ${
                  duplicateResult.highest_risk_tier === 'HARD' ? 'bg-rose-50 text-rose-700 border-rose-200'
                    : duplicateResult.highest_risk_tier === 'SOFT' ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}>
                  {duplicateResult.highest_risk_tier === 'NONE' ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldAlert className="w-3.5 h-3.5" />}
                  SAP duplicates: {duplicateResult.highest_risk_tier === 'NONE' ? 'none found' : `${duplicateResult.highest_risk_tier} risk`}
                </span>
              )}
            </div>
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

      <Step n={3} title="Validate and generate XML" done={!!generatedXml}
        desc="Checks fixed rules, mandatory fields and data sanity first. You can fix or allow each issue before the file is built."
        actions={
          <button onClick={() => handleExecuteMigration()} disabled={executing || uploadedRecords.length === 0} className="btn-primary px-5">
            {executing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4 fill-current" />}
            {executing ? 'Generating…' : 'Generate XML'}
          </button>
        }
      >
        {generatedXml && (
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-4 animate-fade-in">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-emerald-900">XML file ready</p>
                <p className="text-xs text-emerald-800/80 mt-0.5">{outputName()} · {expandedCount} record combinations.</p>
                {historyNote && <p className="text-[11px] text-emerald-800/70 mt-1">{historyNote}</p>}
              </div>
            </div>
            <button onClick={handleDownloadXml} className="btn bg-emerald-600 text-white hover:bg-emerald-700 px-5 py-2.5">
              <Download className="w-4 h-4" /> Download XML
            </button>
          </div>
        )}
      </Step>
    </div>
  );
};
