// frontend/src/components/workspace/RulesDefinitionTab.tsx
// Fixed rules: when the condition columns match a record, the value columns are written to the XML.
// Edits stay in the browser until "Save rules", which replaces the saved set (the previous set goes to History).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { orderBySchema } from '../../lib/fieldOrder';
import { downloadRulesWorkbook, RULES_BAND_CONDITIONS } from '../../lib/rulesWorkbook';
import { useProject } from '../../context/ProjectContext';
import { fetchProjectRules, saveProjectRules, getLastRulesSaveError } from '../../services/rulesService';
import { fetchMappingsForProject } from '../../services/mappingService';
import { isProjectLocked, fetchProjectMasterLockStatuses } from '../../services/projectService';
import { FixedRuleRecord } from '../../types';
import { MASTER_CONFIGS } from '../../utils/constants';
import { getFieldDescription, getTechnicalFieldName, isKeyInMaster } from '../../utils/schemaLoader';
import { Toast } from '../common/Toast';
import { Modal } from '../common/Modal';
import {
  Sliders, Download, Upload, Plus, Trash2, Save, Loader2, Search, X, ChevronLeft, ChevronRight, ChevronDown,
  Filter, RotateCcw, Lock, Copy, AlertTriangle, CheckCircle2, Undo2, ClipboardPaste, PenLine
} from 'lucide-react';

type Row = FixedRuleRecord & { __rid: number };
type IssueKind = 'empty' | 'conflict' | 'duplicate' | 'novalue';
const ISSUE_LABEL: Record<IssueKind, string> = {
  empty: 'Empty row',
  conflict: 'Same conditions, different values',
  duplicate: 'Duplicate row',
  novalue: 'Sets no value'
};

let ridSeq = 1;
const withRid = (r: FixedRuleRecord): Row => ({ ...r, __rid: ridSeq++ });
const cell = (r: FixedRuleRecord, c: string) => String(r[c] ?? '').trim();

// ---------------------------------------------------------------------------------------------------------------
const MultiSelectFilter: React.FC<{ label: string; options: string[]; selected: string[]; onChange: (s: string[]) => void }> = ({
  label, options, selected, onChange
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const filtered = options.filter((o) => o.toLowerCase().includes(search.toLowerCase().trim()));
  return (
    <div className="relative">
      <label className="label truncate">{label}</label>
      <button type="button" onClick={() => setOpen(!open)}
        className={`input flex items-center justify-between py-1.5 text-left ${selected.length ? 'border-brand-400 bg-brand-50 text-brand-900 font-semibold' : ''}`}>
        <span className="truncate">{selected.length === 0 ? `All (${options.length})` : selected.length === 1 ? selected[0] : `${selected.length} selected`}</span>
        <ChevronDown className={`w-3.5 h-3.5 ml-1 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full mt-1 w-60 card shadow-xl z-20 p-2.5 space-y-2 text-xs">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
              <input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${label}`} className="input pl-7 py-1" />
            </div>
            <div className="flex justify-between text-[11px] font-semibold">
              <button type="button" onClick={() => onChange([...options])} className="text-brand-600">Select all</button>
              <button type="button" onClick={() => onChange([])} className="text-slate-400">Clear</button>
            </div>
            <div className="max-h-48 overflow-y-auto">
              {filtered.length === 0 ? <p className="p-2 text-slate-400">No values</p> : filtered.map((o) => (
                <label key={o} className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-slate-50 cursor-pointer">
                  <input type="checkbox" checked={selected.includes(o)} onChange={() => onChange(selected.includes(o) ? selected.filter((x) => x !== o) : [...selected, o])} />
                  <span className="truncate">{o}</span>
                </label>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------------------------------------------
export const RulesDefinitionTab: React.FC = () => {
  const { currentProject, selectedMaster, setUnsavedChanges } = useProject();
  const [isLocked, setIsLocked] = useState<boolean>(() => isProjectLocked(currentProject || '', selectedMaster));

  useEffect(() => {
    let alive = true;
    const update = async () => {
      await fetchProjectMasterLockStatuses();
      if (alive) setIsLocked(isProjectLocked(currentProject || '', selectedMaster));
    };
    update();
    window.addEventListener('project_lock_updated', update);
    return () => {
      alive = false;
      window.removeEventListener('project_lock_updated', update);
    };
  }, [currentProject, selectedMaster]);

  const config = MASTER_CONFIGS[selectedMaster];
  const ruleKeys = config.ruleKeys;

  const [ruleFields, setRuleFields] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const savedRef = useRef<FixedRuleRecord[]>([]);
  const [dirty, setDirty] = useState(false);

  const [searchTerm, setSearchTerm] = useState('');
  const [multiFilters, setMultiFilters] = useState<Record<string, string[]>>({});
  const [columnFilters, setColumnFilters] = useState<Record<string, string>>({});
  const [issueFilter, setIssueFilter] = useState<IssueKind | 'any' | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; msg: string } | null>(null);

  // dialogs
  const [pendingUpload, setPendingUpload] = useState<{ name: string; rules: FixedRuleRecord[] } | null>(null);
  const [confirmSave, setConfirmSave] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState('');
  const [bulk, setBulk] = useState<{ col: string; value: string } | null>(null);

  const allColumns = useMemo(() => [...ruleKeys, ...ruleFields], [ruleKeys, ruleFields]);

  const load = useCallback(() => {
    if (!currentProject) return;
    setLoading(true);
    fetchMappingsForProject(currentProject, selectedMaster)
      .then((mappings) => {
        const target = mappings
          .filter((m) => m.mapping_type === 'Based on Fixed Rules')
          .map((m) => getTechnicalFieldName(m.field_name, selectedMaster))
          .filter((f) => isKeyInMaster(f, selectedMaster));
        // XML order (view, then column), so the grid and the downloaded file follow the template.
        setRuleFields(orderBySchema(selectedMaster, Array.from(new Set(target))));
      })
      .catch(() => undefined);
    fetchProjectRules(currentProject, selectedMaster)
      .then((rules) => {
        savedRef.current = rules;
        setRows(rules.map(withRid));
        setDirty(false);
        setSelected(new Set());
        setLoading(false);
      })
      .catch((err) => {
        setLoading(false);
        setToast({ type: 'error', msg: `Could not load the saved rules: ${err?.message || err}. Reload before saving.` });
      });
  }, [currentProject, selectedMaster]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    setUnsavedChanges(dirty ? 'You have unsaved changes in Fixed Rules.' : null);
  }, [dirty, setUnsavedChanges]);
  useEffect(() => () => setUnsavedChanges(null), [setUnsavedChanges]);

  const edit = (fn: (prev: Row[]) => Row[]) => {
    setRows(fn);
    setDirty(true);
  };

  // --- validation -------------------------------------------------------------------------------------------
  const issues = useMemo(() => {
    const out = new Map<number, IssueKind>();
    const byKey = new Map<string, Row[]>();
    rows.forEach((r) => {
      if (allColumns.every((c) => !cell(r, c))) return void out.set(r.__rid, 'empty');
      const k = ruleKeys.map((c) => cell(r, c).toLowerCase()).join('\u0001');
      byKey.set(k, [...(byKey.get(k) || []), r]);
    });
    byKey.forEach((group) => {
      if (group.length < 2) return;
      const vals = (r: Row) => ruleFields.map((c) => cell(r, c)).join('\u0001');
      const distinct = new Set(group.map(vals));
      group.forEach((r, i) => {
        if (distinct.size > 1) out.set(r.__rid, 'conflict');
        else if (i > 0) out.set(r.__rid, 'duplicate');
      });
    });
    if (ruleFields.length) {
      rows.forEach((r) => {
        if (!out.has(r.__rid) && ruleFields.every((c) => !cell(r, c))) out.set(r.__rid, 'novalue');
      });
    }
    return out;
  }, [rows, allColumns, ruleKeys, ruleFields]);

  const issueCounts = useMemo(() => {
    const c: Record<IssueKind, number> = { empty: 0, conflict: 0, duplicate: 0, novalue: 0 };
    issues.forEach((k) => c[k]++);
    return c;
  }, [issues]);
  const issueTotal = issues.size;

  // --- filtering --------------------------------------------------------------------------------------------
  const uniqueKeyOptions = useMemo(() => {
    const o: Record<string, string[]> = {};
    ruleKeys.forEach((k) => (o[k] = Array.from(new Set(rows.map((r) => cell(r, k)).filter(Boolean))).sort()));
    return o;
  }, [rows, ruleKeys]);

  const filteredRows = rows.filter((r) => {
    if (issueFilter === 'any' && !issues.has(r.__rid)) return false;
    if (issueFilter && issueFilter !== 'any' && issues.get(r.__rid) !== issueFilter) return false;
    const q = searchTerm.toLowerCase().trim();
    if (q && !allColumns.some((c) => cell(r, c).toLowerCase().includes(q))) return false;
    for (const k of ruleKeys) {
      const sel = multiFilters[k] || [];
      if (sel.length && !sel.includes(cell(r, k))) return false;
    }
    for (const c of allColumns) {
      const terms = (columnFilters[c] || '').toLowerCase().split(',').map((t) => t.trim()).filter(Boolean);
      if (terms.length && !terms.some((t) => cell(r, c).toLowerCase().includes(t))) return false;
    }
    return true;
  });

  const totalRecords = filteredRows.length;
  const totalPages = Math.ceil(totalRecords / pageSize) || 1;
  const page = Math.min(currentPage, totalPages);
  const startIndex = (page - 1) * pageSize;
  const pageRows = filteredRows.slice(startIndex, startIndex + pageSize);

  const activeFilters: { label: string; clear: () => void }[] = [
    ...(searchTerm ? [{ label: `Search: ${searchTerm}`, clear: () => setSearchTerm('') }] : []),
    ...ruleKeys.filter((k) => (multiFilters[k] || []).length).map((k) => ({
      label: `${getFieldDescription(k, selectedMaster)}: ${multiFilters[k].join(', ')}`,
      clear: () => setMultiFilters((p) => ({ ...p, [k]: [] }))
    })),
    ...allColumns.filter((c) => (columnFilters[c] || '').trim()).map((c) => ({
      label: `${getFieldDescription(c, selectedMaster)} contains ${columnFilters[c]}`,
      clear: () => setColumnFilters((p) => ({ ...p, [c]: '' }))
    })),
    ...(issueFilter ? [{ label: issueFilter === 'any' ? 'Rows with issues' : ISSUE_LABEL[issueFilter], clear: () => setIssueFilter(null) }] : [])
  ];
  const resetFilters = () => {
    setSearchTerm('');
    setMultiFilters({});
    setColumnFilters({});
    setIssueFilter(null);
    setCurrentPage(1);
  };

  // --- editing ----------------------------------------------------------------------------------------------
  const blankRow = (): Row => {
    const r = withRid({ project_name: currentProject || '', master_type: selectedMaster });
    allColumns.forEach((c) => (r[c] = ''));
    return r;
  };
  const addRow = () => {
    edit((p) => [blankRow(), ...p]);
    resetFilters();
  };
  const setCell = (rid: number, col: string, val: string) => edit((p) => p.map((r) => (r.__rid === rid ? { ...r, [col]: val } : r)));
  const removeRows = (rids: Set<number>) => {
    edit((p) => p.filter((r) => !rids.has(r.__rid)));
    setSelected(new Set());
  };
  const duplicateRows = (rids: Set<number>) => {
    edit((p) => p.flatMap((r) => (rids.has(r.__rid) ? [r, withRid(r)] : [r])));
    setToast({ type: 'info', msg: `Duplicated ${rids.size} row(s). Change the copies and save.` });
  };
  const removeIssueRows = (kind: IssueKind) => {
    const rids = new Set([...issues].filter(([, k]) => k === kind).map(([rid]) => rid));
    removeRows(rids);
    setToast({ type: 'success', msg: `Removed ${rids.size} row(s): ${ISSUE_LABEL[kind].toLowerCase()}. Save to keep the change.` });
  };
  const applyBulk = () => {
    if (!bulk) return;
    const targets = selected.size ? selected : new Set(filteredRows.map((r) => r.__rid));
    edit((p) => p.map((r) => (targets.has(r.__rid) ? { ...r, [bulk.col]: bulk.value } : r)));
    setToast({ type: 'success', msg: `Set ${getFieldDescription(bulk.col, selectedMaster)} to "${bulk.value}" on ${targets.size} row(s).` });
    setBulk(null);
  };

  /** Pasting a block copied from Excel fills cells to the right and down, adding rows when needed. */
  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>, rid: number, col: string) => {
    const text = e.clipboardData.getData('text');
    if (!text.includes('\t') && !text.includes('\n')) return;
    e.preventDefault();
    const lines = text.replace(/\r/g, '').split('\n');
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    const grid = lines.map((l) => l.split('\t'));
    const startCol = allColumns.indexOf(col);
    const order = filteredRows.map((r) => r.__rid);
    const startPos = order.indexOf(rid);
    let added = 0;
    edit((prev) => {
      const next = [...prev];
      const idx = new Map(next.map((r, i) => [r.__rid, i]));
      grid.forEach((vals, i) => {
        let target: Row;
        const targetRid = order[startPos + i];
        if (targetRid !== undefined) target = { ...next[idx.get(targetRid)!] };
        else {
          target = blankRow();
          next.push(target);
          idx.set(target.__rid, next.length - 1);
          added++;
        }
        vals.forEach((v, j) => {
          const c = allColumns[startCol + j];
          if (c) target[c] = v.trim();
        });
        next[idx.get(target.__rid)!] = target;
      });
      return next;
    });
    setToast({ type: 'success', msg: `Pasted ${grid.length} row(s) × ${grid[0]?.length || 0} column(s)${added ? `, ${added} new row(s) added at the end` : ''}.` });
  };

  // --- upload -----------------------------------------------------------------------------------------------
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const workbook = XLSX.read(evt.target?.result, { type: 'binary' });
        const ws = workbook.Sheets[workbook.SheetNames[0]];
        // Files downloaded from this screen have a "CONDITIONS / VALUES SET" band in row 1.
        const ref = XLSX.utils.decode_range(ws['!ref'] || 'A1');
        const firstCell = String(ws[XLSX.utils.encode_cell({ r: ref.s.r, c: ref.s.c })]?.v ?? '').trim().toUpperCase();
        const banded = firstCell === RULES_BAND_CONDITIONS;
        const data = XLSX.utils.sheet_to_json<Record<string, any>>(ws, banded ? { defval: '', range: ref.s.r + 1 } : { defval: '' });

        let isTwoRowHeader = false;
        const techKeyMapping: Record<string, string> = {};
        if (data.length > 0) {
          const firstRow = data[0];
          const colsToCheck = Object.keys(firstRow).slice(0, 3);
          let match = 0;
          for (const header of colsToCheck) {
            const val = String(firstRow[header] || '').trim();
            const expected = getTechnicalFieldName(header, selectedMaster);
            if (val && (val === expected || val === header)) match++;
          }
          if (colsToCheck.length > 0 && match === colsToCheck.length) {
            isTwoRowHeader = true;
            Object.keys(firstRow).forEach((h) => (techKeyMapping[h] = String(firstRow[h] || '').trim()));
          }
        }
        const actual = isTwoRowHeader ? data.slice(1) : data;
        const imported: FixedRuleRecord[] = actual.map((row) => {
          const rec: FixedRuleRecord = { project_name: currentProject || '', master_type: selectedMaster };
          Object.keys(row).forEach((header) => {
            const techKey = isTwoRowHeader && techKeyMapping[header] ? techKeyMapping[header] : getTechnicalFieldName(header, selectedMaster);
            const val = String(row[header] || '').trim();
            if (techKey && isKeyInMaster(techKey, selectedMaster)) rec[techKey] = val;
            if (isKeyInMaster(header, selectedMaster)) rec[header] = val;
          });
          return rec;
        });
        setPendingUpload({ name: file.name, rules: imported });
      } catch (err: any) {
        setToast({ type: 'error', msg: `Failed to read the Excel file: ${err.message}` });
      }
    };
    reader.readAsBinaryString(file);
  };

  const keyOf = (r: FixedRuleRecord) => ruleKeys.map((c) => cell(r, c).toLowerCase()).join('\u0001');
  const fullOf = (r: FixedRuleRecord) => allColumns.map((c) => cell(r, c)).join('\u0001');

  const uploadPlan = useMemo(() => {
    if (!pendingUpload) return null;
    const cur = new Map<string, string[]>();
    rows.forEach((r) => cur.set(keyOf(r), [...(cur.get(keyOf(r)) || []), fullOf(r)]));
    const next = new Map<string, string[]>();
    pendingUpload.rules.forEach((r) => next.set(keyOf(r), [...(next.get(keyOf(r)) || []), fullOf(r)]));
    let added = 0, changed = 0, same = 0, removed = 0;
    next.forEach((v, k) => {
      const c = cur.get(k);
      if (!c) added += v.length;
      else if (v.slice().sort().join('|') === c.slice().sort().join('|')) same += v.length;
      else changed += v.length;
    });
    cur.forEach((v, k) => !next.has(k) && (removed += v.length));
    const existingFull = new Set(rows.map(fullOf));
    const appendNew = pendingUpload.rules.filter((r) => !existingFull.has(fullOf(r))).length;
    return { added, changed, same, removed, appendNew, appendSkip: pendingUpload.rules.length - appendNew };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingUpload, rows, allColumns]);

  const applyUpload = (mode: 'replace' | 'append') => {
    if (!pendingUpload) return;
    if (mode === 'replace') edit(() => pendingUpload.rules.map(withRid));
    else {
      const existing = new Set(rows.map(fullOf));
      edit((p) => [...p, ...pendingUpload.rules.filter((r) => !existing.has(fullOf(r))).map(withRid)]);
    }
    setToast({ type: 'info', msg: `${mode === 'replace' ? 'Replaced the grid with' : 'Added'} rules from ${pendingUpload.name}. Review, then click Save rules.` });
    setPendingUpload(null);
    resetFilters();
  };

  // --- save / delete ----------------------------------------------------------------------------------------
  const doSave = async (records: FixedRuleRecord[], okMsg: string) => {
    if (!currentProject) return;
    setSaving(true);
    const ok = await saveProjectRules(currentProject, selectedMaster, records);
    setSaving(false);
    if (ok) {
      savedRef.current = records;
      setDirty(false);
      setToast({ type: 'success', msg: okMsg });
    } else {
      const reason = getLastRulesSaveError();
      if (/locked/i.test(reason)) setIsLocked(true);
      setToast({ type: 'error', msg: reason || 'Rules could not be saved. Nothing was changed.' });
    }
    return ok;
  };
  const handleSave = () => {
    if (issueTotal > 0) setConfirmSave(true);
    else doSave(rows, `Saved ${rows.length.toLocaleString()} rules. The previous version is in History.`);
  };
  const saveAnyway = (dropEmpty: boolean) => {
    setConfirmSave(false);
    const records = dropEmpty ? rows.filter((r) => issues.get(r.__rid) !== 'empty') : rows;
    if (dropEmpty) setRows(records as Row[]);
    doSave(records, `Saved ${records.length.toLocaleString()} rules. The previous version is in History.`);
  };
  const discard = () => {
    setRows(savedRef.current.map(withRid));
    setDirty(false);
    setSelected(new Set());
  };
  const handleDeleteAll = async () => {
    setDeleteOpen(false);
    setDeleteText('');
    const ok = await doSave([], `Deleted all rules for '${currentProject}' (${selectedMaster}). You can restore them from History.`);
    if (ok) {
      setRows([]);
      setCurrentPage(1);
    }
  };

  const handleDownload = async () => {
    try {
      await downloadRulesWorkbook({
        master: selectedMaster,
        project: currentProject || '',
        ruleKeys,
        ruleFields,
        rows,
        fileName: `${currentProject}_${selectedMaster.replace(/\s+/g, '_')}_Rules.xlsx`
      });
    } catch (err: any) {
      setToast({ type: 'error', msg: `Could not create the file: ${err?.message || err}` });
    }
  };

  const pageAllSelected = pageRows.length > 0 && pageRows.every((r) => selected.has(r.__rid));
  const togglePage = () => {
    const next = new Set(selected);
    pageRows.forEach((r) => (pageAllSelected ? next.delete(r.__rid) : next.add(r.__rid)));
    setSelected(next);
  };

  const label = (c: string) => getFieldDescription(c, selectedMaster);
  const disabled = isLocked || saving;

  return (
    <div className="space-y-4">
      {toast && <Toast type={toast.type} message={toast.msg} onClose={() => setToast(null)} />}

      {isLocked && (
        <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
          <Lock className="w-4 h-4 text-amber-600 shrink-0" />
          <p className="text-xs"><span className="font-semibold">Read only.</span> An admin has locked rules for {currentProject} ({selectedMaster}).</p>
        </div>
      )}

      {/* Header */}
      <div className="card px-4 py-3 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center shrink-0"><Sliders className="w-4 h-4" /></div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Fixed rules</h2>
            <p className="text-[11px] text-slate-500">
              When a record matches the <span className="font-semibold text-sky-700">conditions</span>, the <span className="font-semibold text-emerald-700">values</span> are written to the XML ·{' '}
              {rows.length.toLocaleString()} rules
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {dirty && <span className="chip bg-amber-50 text-amber-700 ring-1 ring-amber-200">Unsaved changes</span>}
          <button onClick={handleDownload} className="btn-secondary" disabled={loading}><Download className="w-4 h-4" /> Download Excel</button>
          <label className={`btn-secondary ${disabled ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
            <Upload className="w-4 h-4" /> Upload Excel
            <input type="file" accept=".xlsx, .xls" onChange={handleFileUpload} disabled={disabled} className="sr-only" />
          </label>
          <button onClick={() => setDeleteOpen(true)} disabled={disabled || rows.length === 0} className="btn-ghost text-rose-600 hover:bg-rose-50">
            <Trash2 className="w-4 h-4" /> Delete all
          </button>
          {dirty && <button onClick={discard} className="btn-ghost" disabled={saving}><Undo2 className="w-4 h-4" /> Discard</button>}
          <button onClick={handleSave} disabled={disabled || !dirty} className="btn-primary">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : isLocked ? <Lock className="w-4 h-4" /> : <Save className="w-4 h-4" />}
            {saving ? 'Saving…' : isLocked ? 'Locked' : 'Save rules'}
          </button>
        </div>
      </div>

      {/* Checks */}
      {!loading && rows.length > 0 && (
        issueTotal === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
            <CheckCircle2 className="w-4 h-4" /> No problems found: no empty rows, duplicates or conflicting rules.
          </div>
        ) : (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 flex flex-col md:flex-row md:items-center gap-2">
            <span className="flex items-center gap-2 font-semibold"><AlertTriangle className="w-4 h-4 text-amber-600" /> {issueTotal} row(s) to check:</span>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(issueCounts) as IssueKind[]).filter((k) => issueCounts[k]).map((k) => (
                <span key={k} className="inline-flex items-center gap-1">
                  <button onClick={() => { setIssueFilter(issueFilter === k ? null : k); setCurrentPage(1); }}
                    className={`chip ring-1 ${issueFilter === k ? 'bg-amber-600 text-white ring-amber-600' : 'bg-white text-amber-800 ring-amber-300'}`}>
                    {ISSUE_LABEL[k]} · {issueCounts[k]}
                  </button>
                  {(k === 'empty' || k === 'duplicate') && !disabled && (
                    <button onClick={() => removeIssueRows(k)} className="text-[11px] font-semibold text-amber-700 underline">remove</button>
                  )}
                </span>
              ))}
            </div>
          </div>
        )
      )}

      {/* Grid */}
      <div className="card overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 px-4 py-3 border-b border-slate-200">
          <div className="flex flex-1 items-center gap-2 max-w-xl">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input value={searchTerm} onChange={(e) => { setSearchTerm(e.target.value); setCurrentPage(1); }} placeholder="Search all columns (e.g. ZSPR, VW58, 3150)" className="input pl-9" />
            </div>
            <button onClick={() => setShowFilters((v) => !v)} className={showFilters ? 'btn-primary' : 'btn-secondary'}>
              <Filter className="w-4 h-4" /> Filters{activeFilters.length ? ` (${activeFilters.length})` : ''}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {selected.size > 0 && (
              <>
                <span className="text-xs font-semibold text-slate-600">{selected.size} selected</span>
                <button onClick={() => duplicateRows(selected)} disabled={disabled} className="btn-secondary"><Copy className="w-3.5 h-3.5" /> Duplicate</button>
                <button onClick={() => removeRows(selected)} disabled={disabled} className="btn-secondary text-rose-600"><Trash2 className="w-3.5 h-3.5" /> Delete</button>
              </>
            )}
            <button onClick={() => setBulk({ col: allColumns[0] || '', value: '' })} disabled={disabled || !allColumns.length} className="btn-secondary"
              title="Set one column to the same value on the selected rows (or on all rows shown)">
              <PenLine className="w-3.5 h-3.5" /> Set value…
            </button>
            <button onClick={addRow} disabled={disabled} className="btn-secondary text-brand-700"><Plus className="w-4 h-4" /> Add row</button>
          </div>
        </div>

        {showFilters && (
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/60 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 animate-fade-in">
            {ruleKeys.map((k) => (
              <MultiSelectFilter key={k} label={label(k)} options={uniqueKeyOptions[k] || []} selected={multiFilters[k] || []}
                onChange={(s) => { setMultiFilters((p) => ({ ...p, [k]: s })); setCurrentPage(1); }} />
            ))}
          </div>
        )}
        {activeFilters.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 px-4 py-2 border-b border-slate-200 text-xs">
            {activeFilters.map((f, i) => (
              <span key={i} className="chip bg-brand-50 text-brand-800 ring-1 ring-brand-200">
                {f.label}
                <button onClick={() => { f.clear(); setCurrentPage(1); }} aria-label="Remove filter"><X className="w-3 h-3" /></button>
              </span>
            ))}
            <button onClick={resetFilters} className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-slate-800"><RotateCcw className="w-3 h-3" /> Clear all</button>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="text-[10px] font-bold uppercase tracking-wider">
                <th colSpan={2} className="bg-slate-50" />
                <th colSpan={ruleKeys.length} className="px-3 py-1.5 bg-sky-100 text-sky-800 border-r-2 border-white">Conditions · when the record has</th>
                {ruleFields.length > 0 && <th colSpan={ruleFields.length} className="px-3 py-1.5 bg-emerald-100 text-emerald-800">Values set · then write</th>}
                <th className="bg-slate-50" />
              </tr>
              <tr className="text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                <th className="pl-3 py-2 w-8 bg-slate-50"><input type="checkbox" checked={pageAllSelected} onChange={togglePage} aria-label="Select rows on this page" /></th>
                <th className="px-2 py-2 w-10 bg-slate-50">#</th>
                {ruleKeys.map((k) => <th key={k} className="px-2 py-2 bg-sky-50/70 min-w-[120px]" title={k}>{label(k)}</th>)}
                {ruleFields.map((f) => (
                  <th key={f} className="px-2 py-2 bg-emerald-50/70 min-w-[130px]" title={`Technical name ${f}`}>
                    {label(f)}<span className="block font-mono text-[10px] font-normal text-emerald-700/70">{f}</span>
                  </th>
                ))}
                <th className="px-2 py-2 w-20 bg-slate-50" />
              </tr>
              <tr className="border-b border-slate-200 bg-white">
                <th colSpan={2} className="p-1 text-center"><Filter className="w-3 h-3 mx-auto text-slate-300" /></th>
                {allColumns.map((c) => (
                  <th key={c} className="p-1">
                    <input value={columnFilters[c] || ''} onChange={(e) => { setColumnFilters((p) => ({ ...p, [c]: e.target.value })); setCurrentPage(1); }}
                      placeholder="Filter (a, b)" className={`w-full rounded border px-2 py-1 text-[11px] font-normal ${columnFilters[c] ? 'border-brand-400 bg-brand-50' : 'border-slate-200'}`} />
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={allColumns.length + 3} className="py-12 text-center text-slate-500"><Loader2 className="w-5 h-5 animate-spin mx-auto text-brand-600 mb-2" />Loading rules…</td></tr>
              ) : pageRows.length === 0 ? (
                <tr><td colSpan={allColumns.length + 3} className="py-12 text-center text-xs text-slate-400">
                  {activeFilters.length ? 'No rules match these filters.' : 'No rules yet. Add a row, paste from Excel or upload a file.'}
                </td></tr>
              ) : (
                pageRows.map((r, i) => {
                  const issue = issues.get(r.__rid);
                  return (
                    <tr key={r.__rid} className={`group ${selected.has(r.__rid) ? 'bg-brand-50/50' : issue ? 'bg-amber-50/40' : 'hover:bg-slate-50/70'}`}>
                      <td className={`pl-3 py-1.5 border-l-2 ${issue ? 'border-amber-400' : 'border-transparent'}`}>
                        <input type="checkbox" checked={selected.has(r.__rid)} aria-label="Select row"
                          onChange={() => setSelected((p) => { const n = new Set(p); n.has(r.__rid) ? n.delete(r.__rid) : n.add(r.__rid); return n; })} />
                      </td>
                      <td className="px-2 py-1.5 font-mono text-[11px] text-slate-400" title={issue ? ISSUE_LABEL[issue] : undefined}>
                        {startIndex + i + 1}{issue && <AlertTriangle className="inline w-3 h-3 ml-1 text-amber-500" />}
                      </td>
                      {allColumns.map((c) => {
                        const isVal = !ruleKeys.includes(c);
                        return (
                          <td key={c} className="px-1.5 py-1.5">
                            <input value={r[c] ?? ''} disabled={disabled}
                              onChange={(e) => setCell(r.__rid, c, e.target.value)}
                              onPaste={(e) => handlePaste(e, r.__rid, c)}
                              className={`w-full rounded-md border px-2 py-1 font-mono text-xs focus:outline-none focus:ring-2 ${isVal ? 'border-emerald-200 bg-emerald-50/30 focus:ring-emerald-400' : 'border-slate-200 bg-white focus:ring-brand-400'}`} />
                          </td>
                        );
                      })}
                      <td className="px-2 py-1.5 text-right whitespace-nowrap">
                        <button onClick={() => duplicateRows(new Set([r.__rid]))} disabled={disabled} className="p-1 rounded text-slate-400 hover:text-brand-600 hover:bg-brand-50" title="Duplicate row"><Copy className="w-3.5 h-3.5" /></button>
                        <button onClick={() => removeRows(new Set([r.__rid]))} disabled={disabled} className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50" title="Delete row"><Trash2 className="w-3.5 h-3.5" /></button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 bg-slate-50 text-xs text-slate-600">
          <div className="flex items-center gap-3">
            <span>Showing <b>{totalRecords ? startIndex + 1 : 0}</b>–<b>{Math.min(startIndex + pageSize, totalRecords)}</b> of <b>{totalRecords.toLocaleString()}</b>{totalRecords !== rows.length && ` (of ${rows.length.toLocaleString()})`}</span>
            <span className="hidden md:inline-flex items-center gap-1 text-[11px] text-slate-400"><ClipboardPaste className="w-3 h-3" /> Tip: paste a block copied from Excel into any cell.</span>
          </div>
          <div className="flex items-center gap-2">
            <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setCurrentPage(1); }} className="input py-1 w-auto">
              {[25, 50, 100, 500].map((n) => <option key={n} value={n}>{n} / page</option>)}
            </select>
            <button onClick={() => setCurrentPage(page - 1)} disabled={page === 1} className="btn-secondary px-2"><ChevronLeft className="w-4 h-4" /></button>
            <span>Page <b>{page}</b> of <b>{totalPages}</b></span>
            <button onClick={() => setCurrentPage(page + 1)} disabled={page === totalPages} className="btn-secondary px-2"><ChevronRight className="w-4 h-4" /></button>
          </div>
        </div>
      </div>

      {/* Upload: replace or add */}
      <Modal open={!!pendingUpload} onClose={() => setPendingUpload(null)} title={`Load rules from ${pendingUpload?.name || ''}`} width="max-w-xl"
        footer={<button className="btn-ghost" onClick={() => setPendingUpload(null)}>Cancel</button>}>
        {pendingUpload && uploadPlan && (
          <div className="space-y-3 text-sm">
            <p className="text-slate-600">The file has <b>{pendingUpload.rules.length.toLocaleString()}</b> rules. The grid now has <b>{rows.length.toLocaleString()}</b>. Nothing is saved until you click Save rules.</p>
            <button onClick={() => applyUpload('replace')} className="w-full text-left rounded-xl border border-slate-200 p-3 hover:border-brand-400 hover:bg-brand-50/40">
              <p className="font-semibold text-slate-900">Replace all rules with the file</p>
              <p className="text-xs text-slate-500 mt-1">
                Compared by conditions: <span className="text-emerald-700 font-semibold">{uploadPlan.added} new</span> ·{' '}
                <span className="text-amber-700 font-semibold">{uploadPlan.changed} changed</span> · {uploadPlan.same} unchanged ·{' '}
                <span className="text-rose-700 font-semibold">{uploadPlan.removed} removed</span>
              </p>
            </button>
            <button onClick={() => applyUpload('append')} className="w-full text-left rounded-xl border border-slate-200 p-3 hover:border-brand-400 hover:bg-brand-50/40">
              <p className="font-semibold text-slate-900">Add the file's rules to the existing ones</p>
              <p className="text-xs text-slate-500 mt-1"><span className="text-emerald-700 font-semibold">{uploadPlan.appendNew} added</span> · {uploadPlan.appendSkip} skipped (already in the grid exactly)</p>
            </button>
          </div>
        )}
      </Modal>

      {/* Save with issues */}
      <Modal open={confirmSave} onClose={() => setConfirmSave(false)} title="Save rules with problems?"
        footer={
          <>
            <button className="btn-ghost" onClick={() => setConfirmSave(false)}>Go back and fix</button>
            {issueCounts.empty > 0 && <button className="btn-secondary" onClick={() => saveAnyway(true)}>Remove empty rows and save</button>}
            <button className="btn-primary" onClick={() => saveAnyway(false)}>Save anyway</button>
          </>
        }>
        <ul className="text-sm text-slate-600 space-y-1">
          {(Object.keys(issueCounts) as IssueKind[]).filter((k) => issueCounts[k]).map((k) => <li key={k}>• {ISSUE_LABEL[k]}: <b>{issueCounts[k]}</b></li>)}
        </ul>
        <p className="mt-3 text-xs text-slate-500">Rows with the same conditions but different values make it unclear which value the XML gets.</p>
      </Modal>

      {/* Delete all */}
      <Modal open={deleteOpen} onClose={() => { setDeleteOpen(false); setDeleteText(''); }} title="Delete all rules"
        footer={
          <>
            <button className="btn-ghost" onClick={() => { setDeleteOpen(false); setDeleteText(''); }}>Cancel</button>
            <button className="btn-danger" disabled={deleteText.trim() !== (currentProject || '').trim()} onClick={handleDeleteAll}>Delete {rows.length.toLocaleString()} rules</button>
          </>
        }>
        <p className="text-sm text-slate-600">This deletes all <b>{rows.length.toLocaleString()}</b> rules for <b>{selectedMaster}</b> in <b>{currentProject}</b>. You can restore them from the History tab.</p>
        <label className="label mt-4">Type the project name to confirm</label>
        <input value={deleteText} onChange={(e) => setDeleteText(e.target.value)} placeholder={currentProject || ''} className="input" autoFocus />
      </Modal>

      {/* Set value on many rows */}
      <Modal open={!!bulk} onClose={() => setBulk(null)} title="Set a value on many rows"
        footer={<><button className="btn-ghost" onClick={() => setBulk(null)}>Cancel</button><button className="btn-primary" onClick={applyBulk}>Apply</button></>}>
        {bulk && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">Applies to the <b>{selected.size || filteredRows.length}</b> {selected.size ? 'selected' : 'rows shown (after filters)'} row(s).</p>
            <div>
              <label className="label">Column</label>
              <select className="input" value={bulk.col} onChange={(e) => setBulk({ ...bulk, col: e.target.value })}>
                <optgroup label="Conditions">{ruleKeys.map((k) => <option key={k} value={k}>{label(k)}</option>)}</optgroup>
                {ruleFields.length > 0 && <optgroup label="Values set">{ruleFields.map((f) => <option key={f} value={f}>{label(f)} ({f})</option>)}</optgroup>}
              </select>
            </div>
            <div>
              <label className="label">Value (leave empty to clear)</label>
              <input className="input font-mono" value={bulk.value} onChange={(e) => setBulk({ ...bulk, value: e.target.value })} autoFocus />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
