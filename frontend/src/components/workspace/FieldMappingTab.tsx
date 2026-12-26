// frontend/src/components/workspace/FieldMappingTab.tsx
// Field selection: one SAP view at a time, in the same view and column order as the XML template.
// Edits must be saved (or discarded) before another view, tab, master or screen can open.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useProject } from '../../context/ProjectContext';
import { getLegacyViewInfo, loadMasterSchema, getTechnicalFieldName, getFieldDescription } from '../../utils/schemaLoader';
import { fetchMappingsForProject, saveMappingsBatch, FieldMappingItem } from '../../services/mappingService';
import { isProjectLocked, fetchProjectMasterLockStatuses, fetchProjectEntries } from '../../services/projectService';
import { fetchProjectRules } from '../../services/rulesService';
import { Modal } from '../common/Modal';
import { FieldMapping, FixedRuleRecord, MappingType, SchemaField } from '../../types';
import { MAPPING_OPTIONS } from '../../utils/constants';
import { viewIndex } from '../../lib/fieldOrder';
import { BLANK_RULES, FieldState, buildViewState, isAutoKey, stateOf, validateView } from '../../lib/mappingRules';
import { Toast } from '../common/Toast';
import {
  Save, Eye, EyeOff, CheckCircle2, Loader2, Layers, Search, X, ArrowUpDown, ArrowUp, ArrowDown,
  ChevronRight, Lock, AlertCircle, Undo2, KeyRound, ListFilter, CopyPlus, Rows3
} from 'lucide-react';

type SortField = 'xml' | 'view_name' | 'field_name' | 'is_mandatory' | 'mapping_type' | 'fixed_value';

const RULE_STYLE: Record<string, string> = {
  'Based on User Input': 'bg-sky-50 text-sky-700 ring-sky-200',
  'Fixed Values': 'bg-violet-50 text-violet-700 ring-violet-200',
  'Based on Fixed Rules': 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  'Keep Blank': 'bg-slate-100 text-slate-600 ring-slate-200',
  'Blank (Default)': 'bg-white text-slate-400 ring-slate-200'
};

export const FieldMappingTab: React.FC = () => {
  const { currentProject, selectedMaster, setUnsavedChanges, guard, focus, setFocus } = useProject();
  const [isLocked, setIsLocked] = useState<boolean>(() => isProjectLocked(currentProject || '', selectedMaster));

  useEffect(() => {
    let alive = true;
    const updateLock = async () => {
      await fetchProjectMasterLockStatuses();
      if (alive) setIsLocked(isProjectLocked(currentProject || '', selectedMaster));
    };
    updateLock();
    window.addEventListener('project_lock_updated', updateLock);
    return () => {
      alive = false;
      window.removeEventListener('project_lock_updated', updateLock);
    };
  }, [currentProject, selectedMaster]);

  const schema = useMemo(() => loadMasterSchema(selectedMaster), [selectedMaster]);
  const viewOptions = useMemo(() => Object.keys(schema), [schema]);
  const [selectedView, setSelectedView] = useState<string>(viewOptions[0] || '');
  const [filterMandatory, setFilterMandatory] = useState(false);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [viewSearch, setViewSearch] = useState('');
  const [showSaved, setShowSaved] = useState(false);
  const [dirtyFields, setDirtyFields] = useState<Set<string>>(new Set());
  const [showErrors, setShowErrors] = useState(false);

  const [drawerSearch, setDrawerSearch] = useState('');
  const [drawerRuleFilter, setDrawerRuleFilter] = useState('all');
  const [drawerViewFilter, setDrawerViewFilter] = useState('all');
  const [sortField, setSortField] = useState<SortField>('xml');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');

  const [savedMappings, setSavedMappings] = useState<FieldMapping[]>([]);
  const [formState, setFormState] = useState<Record<string, FieldState>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkRule, setBulkRule] = useState<MappingType>('Based on User Input');
  const [bulkValue, setBulkValue] = useState('');
  const [rules, setRules] = useState<FixedRuleRecord[]>([]);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyProjects, setCopyProjects] = useState<string[]>([]);
  const [copyFrom, setCopyFrom] = useState('');
  const [copyScope, setCopyScope] = useState<'view' | 'all'>('view');
  const [copyMode, setCopyMode] = useState<'missing' | 'overwrite'>('missing');
  const [copying, setCopying] = useState(false);

  const viewFields = useMemo(() => schema[selectedView] || [], [schema, selectedView]);
  const hasTypes = viewFields.some((f) => f.data_type || f.length);
  const dirty = dirtyFields.size > 0;

  // Tell the app about unsaved edits, so other screens ask before leaving.
  useEffect(() => {
    setUnsavedChanges(dirty ? `You changed ${dirtyFields.size} field(s) in "${selectedView}" and have not saved them.` : null);
  }, [dirty, dirtyFields.size, selectedView, setUnsavedChanges]);
  useEffect(() => () => setUnsavedChanges(null), [setUnsavedChanges]);

  useEffect(() => {
    setSearchTerm('');
    setSelectedView((v) => (viewOptions.includes(v) ? v : viewOptions[0] || ''));
    setDirtyFields(new Set());
  }, [viewOptions]);

  const reload = useCallback(() => {
    if (!currentProject) return Promise.resolve();
    setLoading(true);
    return fetchMappingsForProject(currentProject, selectedMaster)
      .then(setSavedMappings)
      .catch((err) => setToast({ type: 'error', msg: `Could not load saved mappings: ${err?.message || err}` }))
      .finally(() => setLoading(false));
  }, [currentProject, selectedMaster]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    if (!currentProject) return;
    fetchProjectRules(currentProject, selectedMaster).then(setRules).catch(() => setRules([]));
  }, [currentProject, selectedMaster]);
  const ruleCountFor = (f: SchemaField) =>
    rules.filter((r) => String(r[f.field_name] ?? (f.description ? r[f.description] : '') ?? '').trim()).length;

  // The form shows the saved state of the open view until the user edits it.
  useEffect(() => {
    setFormState(buildViewState(savedMappings, selectedView, viewFields, selectedMaster));
    setDirtyFields(new Set());
    setShowErrors(false);
    setPicked(new Set());
  }, [savedMappings, selectedView, viewFields, selectedMaster]);

  const masterSavedMappings = useMemo(() => {
    const clean = viewOptions.map((k) => getLegacyViewInfo(k)[0]);
    return savedMappings.filter((m) => viewOptions.includes(m.view_name) || clean.includes(getLegacyViewInfo(m.view_name)[0]));
  }, [savedMappings, viewOptions]);

  // Saved progress of every view, for the view list.
  const savedViewStats = useMemo(() => {
    const out: Record<string, { configured: number; total: number; issues: number }> = {};
    viewOptions.forEach((v) => {
      const fields = schema[v] || [];
      const st = buildViewState(savedMappings, v, fields, selectedMaster);
      const configured = fields.filter((f) => stateOf(st, f).mappingType !== 'Blank (Default)').length;
      // A view nobody has started is not flagged; a started view with gaps is.
      const r = validateView(fields, st);
      const issues = configured === 0 ? 0 : Object.keys(r.errors).length + Object.keys(r.warnings).length;
      out[v] = { configured, total: fields.length, issues };
    });
    return out;
  }, [viewOptions, schema, savedMappings, selectedMaster]);

  const { errors, warnings } = useMemo(() => validateView(viewFields, formState), [viewFields, formState]);
  const errorCount = Object.keys(errors).length;
  const warningCount = Object.keys(warnings).length;
  const issueCount = errorCount + warningCount;
  const mandatoryFields = viewFields.filter((f) => f.is_mandatory);
  const mandatoryDone = mandatoryFields.filter((f) => !errors[f.field_name] && !warnings[f.field_name]).length;
  const openConfigured = viewFields.filter((f) => stateOf(formState, f).mappingType !== 'Blank (Default)').length;

  const activeFields = viewFields
    .map((f, i) => ({ f, pos: i + 1 }))
    .filter(({ f }) => !filterMandatory || f.is_mandatory)
    .filter(({ f }) => !onlyIssues || errors[f.field_name] || warnings[f.field_name])
    .filter(({ f }) => {
      const term = searchTerm.toLowerCase().trim();
      if (!term) return true;
      return f.field_name.toLowerCase().includes(term) || (f.description || '').toLowerCase().includes(term) || (f.data_type || '').toLowerCase().includes(term);
    });

  const openView = (v: string, search = '') => {
    setDirtyFields(new Set());
    setSelectedView(v);
    setSearchTerm(search);
    setOnlyIssues(false);
  };
  // Opened from a link on another screen (e.g. the XML readiness check).
  useEffect(() => {
    if (!focus || loading) return;
    const match = viewOptions.find((v) => v === focus.view);
    if (match) openView(match, focus.field || '');
    setFocus(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, loading, viewOptions]);

  const changeView = (v: string) => {
    if (v !== selectedView) guard(() => openView(v));
  };

  const handleFieldChange = (field: SchemaField, key: keyof FieldState, val: string) => {
    const next: FieldState = { ...stateOf(formState, field), [key]: val } as FieldState;
    setFormState((prev) => ({ ...prev, [field.field_name]: next, ...(field.description ? { [field.description]: next } : {}) }));
    setDirtyFields((prev) => new Set(prev).add(field.field_name));
  };

  const discard = () => {
    setFormState(buildViewState(savedMappings, selectedView, viewFields, selectedMaster));
    setDirtyFields(new Set());
    setShowErrors(false);
    setUnsavedChanges(null);
  };

  const applyBulk = () => {
    const targets = viewFields.filter((f) => picked.has(f.field_name));
    setFormState((prev) => {
      const next = { ...prev };
      targets.forEach((f) => {
        const st: FieldState = { ...stateOf(prev, f), mappingType: bulkRule, ...(bulkRule === 'Fixed Values' ? { fixedValue: bulkValue } : {}) };
        next[f.field_name] = st;
        if (f.description) next[f.description] = st;
      });
      return next;
    });
    setDirtyFields((prev) => new Set([...prev, ...targets.map((f) => f.field_name)]));
    setToast({ type: 'success', msg: `Set ${targets.length} field(s) to ${bulkRule}. Click Save view to keep it.` });
    setPicked(new Set());
  };
  const togglePick = (name: string) => setPicked((p) => { const n = new Set(p); n.has(name) ? n.delete(name) : n.add(name); return n; });
  const allShownPicked = activeFields.length > 0 && activeFields.every(({ f }) => picked.has(f.field_name));
  const togglePickAll = () => setPicked(allShownPicked ? new Set() : new Set(activeFields.map(({ f }) => f.field_name)));

  const openCopy = () => {
    if (dirty) {
      setToast({ type: 'error', msg: 'Save or discard your changes before copying from another project.' });
      return;
    }
    fetchProjectEntries()
      .then((entries) => {
        const list = entries.filter((e) => e.project_name !== currentProject && e.masters.includes(selectedMaster)).map((e) => e.project_name);
        setCopyProjects(list);
        setCopyFrom(list[0] || '');
        setCopyOpen(true);
      })
      .catch((err) => setToast({ type: 'error', msg: `Could not load projects: ${err?.message || err}` }));
  };
  const runCopy = async () => {
    if (!currentProject || !copyFrom) return;
    setCopying(true);
    try {
      const source = await fetchMappingsForProject(copyFrom, selectedMaster);
      const views = copyScope === 'view' ? [selectedView] : viewOptions;
      let saved = 0, viewsDone = 0;
      const failed: string[] = [];
      for (const v of views) {
        const fields = schema[v] || [];
        const src = buildViewState(source, v, fields, selectedMaster);
        const dst = buildViewState(savedMappings, v, fields, selectedMaster);
        const items: FieldMappingItem[] = fields
          .filter((f) => {
            const s = stateOf(src, f);
            if (s.mappingType === 'Blank (Default)') return false;
            if (s.mappingType === 'Fixed Values' && !s.fixedValue.trim()) return false;
            return copyMode === 'overwrite' || stateOf(dst, f).mappingType === 'Blank (Default)';
          })
          .map((f) => {
            const s = stateOf(src, f);
            return { fieldName: f.field_name, fieldDescription: f.description, mappingType: s.mappingType, sourceField: s.sourceField, fixedValue: s.fixedValue, isMandatory: f.is_mandatory };
          });
        if (!items.length) continue;
        const res = await saveMappingsBatch(currentProject, v, items, selectedMaster);
        if (res.count > 0) { saved += res.count; viewsDone++; }
        else if (res.error) failed.push(`${v}: ${res.error}`);
      }
      setCopyOpen(false);
      await reload();
      setToast(failed.length
        ? { type: 'error', msg: `Copied ${saved} field(s) in ${viewsDone} view(s); failed: ${failed.join('; ')}` }
        : { type: 'success', msg: saved ? `Copied ${saved} field mapping(s) from ${copyFrom} into ${viewsDone} view(s).` : `Nothing to copy: ${copyFrom} has no mappings that are missing here.` });
    } catch (err: any) {
      setToast({ type: 'error', msg: `Copy failed: ${err?.message || err}` });
    } finally {
      setCopying(false);
    }
  };

  const handleSave = async () => {
    if (!currentProject || !selectedView) return;
    const changed = viewFields.filter((f) => dirtyFields.has(f.field_name));
    if (changed.length === 0) {
      setToast({ type: 'success', msg: `No changes to save in ${selectedView}.` });
      return;
    }
    if (errorCount > 0) {
      setShowErrors(true);
      setToast({ type: 'error', msg: `Not saved: fix the ${errorCount} field(s) marked in red first.` });
      return;
    }
    setSaving(true);
    setToast(null);
    const items: FieldMappingItem[] = changed.map((field) => {
      const s = stateOf(formState, field);
      return {
        fieldName: field.field_name,
        fieldDescription: field.description,
        mappingType: s.mappingType,
        sourceField: s.sourceField,
        fixedValue: s.mappingType === 'Fixed Values' ? s.fixedValue.trim() : s.fixedValue,
        isMandatory: field.is_mandatory
      };
    });
    const result = await saveMappingsBatch(currentProject, selectedView, items, selectedMaster);
    setSaving(false);
    if (result.count > 0) {
      setToast({
        type: 'success',
        msg: `Saved ${result.count} field(s) in ${selectedView}.${warningCount ? ` Note: ${warningCount} mandatory field(s) in this view are still blank.` : ''}`
      });
      setDirtyFields(new Set());
      setUnsavedChanges(null);
      reload();
    } else {
      if (result.error && result.error.toLowerCase().includes('locked')) setIsLocked(true);
      setToast({ type: 'error', msg: result.error || 'Failed to save field mappings.' });
    }
  };

  // Saved mappings panel (all views), XML order by default
  const displayedSaved = masterSavedMappings
    .filter((m) => {
      if (drawerViewFilter !== 'all') {
        const [a] = getLegacyViewInfo(m.view_name);
        const [b] = getLegacyViewInfo(drawerViewFilter);
        if (m.view_name !== drawerViewFilter && a !== b) return false;
      }
      if (drawerRuleFilter !== 'all' && m.mapping_type !== drawerRuleFilter) return false;
      const q = drawerSearch.toLowerCase().trim();
      if (q) {
        const sf = (schema[m.view_name] || []).find((f) => f.field_name === m.field_name || f.description === m.field_name);
        const hay = [m.view_name, m.field_name, m.source_field, m.fixed_value, sf?.description].map((x) => (x || '').toLowerCase());
        if (!hay.some((h) => h.includes(q))) return false;
      }
      return true;
    })
    .map((m) => {
      const vi = viewIndex(selectedMaster, m.view_name);
      const fields = schema[viewOptions[vi]] || [];
      const tech = getTechnicalFieldName(m.field_name, selectedMaster);
      const fi = fields.findIndex((f) => f.field_name === m.field_name || f.description === m.field_name || f.field_name === tech);
      return { m, vi, fi: fi < 0 ? 9999 : fi };
    })
    .sort((a, b) => {
      let d: number;
      if (sortField === 'xml') d = a.vi - b.vi || a.fi - b.fi;
      else {
        const va = a.m[sortField] ?? '';
        const vb = b.m[sortField] ?? '';
        const na = typeof va === 'boolean' ? Number(va) : String(va).toLowerCase();
        const nb = typeof vb === 'boolean' ? Number(vb) : String(vb).toLowerCase();
        d = na < nb ? -1 : na > nb ? 1 : 0;
      }
      return sortOrder === 'asc' ? d : -d;
    })
    .map((x) => x.m);

  const handleSort = (f: SortField) => {
    if (sortField === f) setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    else {
      setSortField(f);
      setSortOrder('asc');
    }
  };
  const sortHead = (f: SortField, label: string) => (
    <th onClick={() => handleSort(f)} className="px-3 py-2.5 cursor-pointer select-none hover:text-slate-900">
      <span className="inline-flex items-center gap-1">
        {label}
        {sortField === f ? (sortOrder === 'asc' ? <ArrowUp className="w-3 h-3 text-brand-600" /> : <ArrowDown className="w-3 h-3 text-brand-600" />) : <ArrowUpDown className="w-3 h-3 text-slate-300" />}
      </span>
    </th>
  );

  const ruleCounts = MAPPING_OPTIONS.reduce<Record<string, number>>((acc, o) => {
    acc[o] = masterSavedMappings.filter((m) => m.mapping_type === o).length;
    return acc;
  }, {});

  const filteredViews = viewOptions.filter((v) => !viewSearch.trim() || v.toLowerCase().includes(viewSearch.toLowerCase().trim()));

  return (
    <div className="space-y-4">
      {toast && <Toast type={toast.type} message={toast.msg} onClose={() => setToast(null)} />}

      {isLocked && (
        <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
          <Lock className="w-4 h-4 text-amber-600 shrink-0" />
          <p className="text-xs"><span className="font-semibold">Read only.</span> An admin has locked field mappings for this project and master.</p>
        </div>
      )}

      {/* Toolbar */}
      <div className="card px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center shrink-0"><Layers className="w-4 h-4" /></div>
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 truncate">{selectedView || 'Field mapping'}</h2>
            <p className="text-[11px] text-slate-500">
              View {viewOptions.indexOf(selectedView) + 1} of {viewOptions.length} · {openConfigured}/{viewFields.length} fields set ·{' '}
              <span className={mandatoryDone === mandatoryFields.length ? 'text-emerald-600 font-semibold' : 'text-rose-600 font-semibold'}>
                {mandatoryDone}/{mandatoryFields.length} mandatory ready
              </span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {dirty && <span className="chip bg-amber-50 text-amber-700 ring-1 ring-amber-200">{dirtyFields.size} unsaved change{dirtyFields.size > 1 ? 's' : ''}</span>}
          <button onClick={openCopy} disabled={isLocked} className="btn-secondary" title="Copy field mappings from another project">
            <CopyPlus className="w-4 h-4" /> Copy from project
          </button>
          <button onClick={() => setShowSaved((v) => !v)} className="btn-secondary">
            {showSaved ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />} {showSaved ? 'Hide saved mappings' : 'All saved mappings'}
          </button>
          {dirty && <button onClick={discard} className="btn-ghost" disabled={saving}><Undo2 className="w-4 h-4" /> Discard</button>}
          <button onClick={handleSave} disabled={saving || isLocked || !dirty} className="btn-primary">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : isLocked ? <Lock className="w-4 h-4" /> : <Save className="w-4 h-4" />}
            {saving ? 'Saving…' : isLocked ? 'Locked' : 'Save view'}
          </button>
        </div>
      </div>

      {/* Saved mappings across all views */}
      {showSaved && (
        <div className="card p-4 space-y-3 animate-fade-in">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Saved mappings · {masterSavedMappings.length} fields</h3>
              <p className="text-[11px] text-slate-500">All views of {selectedMaster}, in XML order unless you sort by a column.</p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {MAPPING_OPTIONS.filter((o) => ruleCounts[o]).map((o) => (
                <button key={o} onClick={() => setDrawerRuleFilter(drawerRuleFilter === o ? 'all' : o)}
                  className={`chip ring-1 ${RULE_STYLE[o]} ${drawerRuleFilter === o ? 'ring-2 ring-brand-500' : ''}`}>
                  {o} · {ruleCounts[o]}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select value={drawerViewFilter} onChange={(e) => setDrawerViewFilter(e.target.value)} className="input">
              <option value="all">All views ({viewOptions.length})</option>
              {viewOptions.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
            <select value={drawerRuleFilter} onChange={(e) => setDrawerRuleFilter(e.target.value)} className="input">
              <option value="all">All rules</option>
              {MAPPING_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input value={drawerSearch} onChange={(e) => setDrawerSearch(e.target.value)} placeholder="Search view, field or value" className="input pl-8" />
            </div>
          </div>
          {displayedSaved.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">No saved mappings match these filters.</p>
          ) : (
            <div className="max-h-80 overflow-auto rounded-xl border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-500 border-b border-slate-200">
                  <tr>
                    {sortHead('xml', '#')}
                    {sortHead('view_name', 'View')}
                    {sortHead('field_name', 'Field')}
                    {sortHead('is_mandatory', 'Required')}
                    {sortHead('mapping_type', 'Rule')}
                    {sortHead('fixed_value', 'Value')}
                    <th className="px-3 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedSaved.map((m, i) => (
                    <tr key={m.id || i} className="group hover:bg-slate-50">
                      <td className="px-3 py-2 text-slate-400 tabular-nums">{i + 1}</td>
                      <td className="px-3 py-2 text-slate-600">{m.view_name}</td>
                      <td className="px-3 py-2 font-mono text-slate-900">{m.field_name}</td>
                      <td className="px-3 py-2">{m.is_mandatory ? <span className="chip bg-rose-50 text-rose-700">Mandatory</span> : <span className="text-slate-400">Optional</span>}</td>
                      <td className="px-3 py-2"><span className={`chip ring-1 ${RULE_STYLE[m.mapping_type] || ''}`}>{m.mapping_type}</span></td>
                      <td className="px-3 py-2 font-mono text-slate-700">{m.fixed_value || <span className="text-slate-300">–</span>}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          onClick={() => {
                            const match = viewOptions.find((v) => v === m.view_name || getLegacyViewInfo(v)[0] === getLegacyViewInfo(m.view_name)[0]);
                            if (match) guard(() => openView(match, m.field_name));
                          }}
                          className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center text-[11px] font-semibold text-brand-600 hover:text-brand-700"
                        >
                          Edit <ChevronRight className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start">
        {/* View list, in XML sheet order */}
        <aside className="card p-2 lg:sticky lg:top-20 lg:max-h-[calc(100vh-7rem)] flex flex-col">
          <div className="px-2 pt-1 pb-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">SAP views · XML order</p>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input value={viewSearch} onChange={(e) => setViewSearch(e.target.value)} placeholder="Find a view" className="input pl-8 py-1.5" />
            </div>
          </div>
          <nav className="overflow-y-auto space-y-0.5 pr-0.5" aria-label="SAP views">
            {filteredViews.map((v) => {
              const active = v === selectedView;
              const st = active
                ? { configured: openConfigured, total: viewFields.length, issues: openConfigured === 0 ? 0 : issueCount }
                : savedViewStats[v];
              const n = viewOptions.indexOf(v) + 1;
              return (
                <button key={v} onClick={() => changeView(v)} aria-current={active ? 'true' : undefined}
                  className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${active ? 'bg-brand-50 ring-1 ring-brand-200' : 'hover:bg-slate-50'}`}>
                  <span className={`w-5 h-5 shrink-0 rounded-md text-[10px] font-bold flex items-center justify-center ${active ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500'}`}>{n}</span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-xs ${active ? 'font-semibold text-brand-800' : 'text-slate-700'}`}>{v}</span>
                    <span className="block h-1 mt-1 rounded-full bg-slate-100 overflow-hidden">
                      <span className="block h-full bg-brand-500" style={{ width: `${st && st.total ? (st.configured / st.total) * 100 : 0}%` }} />
                    </span>
                  </span>
                  {active && dirty ? (
                    <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" title="Unsaved changes" />
                  ) : st?.issues ? (
                    <span className="chip bg-amber-50 text-amber-700 px-1.5" title={`${st.issues} field(s) need attention`}>{st.issues}</span>
                  ) : st?.configured ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  ) : null}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Fields of the open view */}
        <section className="card overflow-hidden">
          <div className="flex flex-col md:flex-row md:items-center gap-2 px-4 py-3 border-b border-slate-200">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} placeholder="Search fields in this view (e.g. WERKS, Plant)" className="input pl-9 pr-8" />
              {searchTerm && (
                <button onClick={() => setSearchTerm('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" aria-label="Clear search"><X className="w-3.5 h-3.5" /></button>
              )}
            </div>
            <div className="flex gap-1.5">
              <button onClick={() => setFilterMandatory((v) => !v)} className={filterMandatory ? 'btn-primary' : 'btn-secondary'}>
                <ListFilter className="w-3.5 h-3.5" /> Mandatory only
              </button>
              <button onClick={() => setOnlyIssues((v) => !v)} disabled={!issueCount && !onlyIssues} className={onlyIssues ? 'btn-primary' : 'btn-secondary'}>
                <AlertCircle className="w-3.5 h-3.5" /> Needs attention{issueCount ? ` (${issueCount})` : ''}
              </button>
            </div>
          </div>

          {showErrors && errorCount > 0 && (
            <div className="flex items-start gap-2 px-4 py-2.5 bg-rose-50 border-b border-rose-100 text-xs text-rose-700">
              <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
              <span>Not saved. {errorCount} field(s) set to Fixed Values need a value.</span>
            </div>
          )}

          {picked.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 bg-brand-50 border-b border-brand-100 text-xs animate-fade-in">
              <Rows3 className="w-4 h-4 text-brand-600" />
              <span className="font-semibold text-brand-900">{picked.size} field(s) selected · set rule to</span>
              <select value={bulkRule} onChange={(e) => setBulkRule(e.target.value as MappingType)} className="input py-1 w-auto text-xs">
                {MAPPING_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
              {bulkRule === 'Fixed Values' && (
                <input value={bulkValue} onChange={(e) => setBulkValue(e.target.value)} placeholder="Value" maxLength={255} className="input py-1 w-40 text-xs font-mono" />
              )}
              <button onClick={applyBulk} disabled={isLocked || (bulkRule === 'Fixed Values' && !bulkValue.trim())} className="btn-primary py-1">Apply</button>
              <button onClick={() => setPicked(new Set())} className="btn-ghost py-1">Clear selection</button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="pl-4 pr-1 py-2.5 w-8"><input type="checkbox" checked={allShownPicked} onChange={togglePickAll} disabled={isLocked} aria-label="Select all fields shown" /></th>
                  <th className="px-2 py-2.5 w-10" title="Column position in the XML sheet">#</th>
                  <th className="px-3 py-2.5">SAP field</th>
                  {hasTypes && <th className="px-3 py-2.5 w-24">Type</th>}
                  <th className="px-3 py-2.5 w-32">Required</th>
                  <th className="px-3 py-2.5 w-[210px]">Mapping rule</th>
                  <th className="px-3 py-2.5 w-[260px]">Fixed value / source field</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr><td colSpan={hasTypes ? 7 : 6} className="py-12 text-center text-slate-500"><Loader2 className="w-5 h-5 animate-spin mx-auto text-brand-600 mb-2" />Loading fields…</td></tr>
                ) : activeFields.length === 0 ? (
                  <tr>
                    <td colSpan={hasTypes ? 7 : 6} className="py-12 text-center">
                      <p className="text-xs text-slate-500">No fields match these filters.</p>
                      <button onClick={() => { setSearchTerm(''); setFilterMandatory(false); setOnlyIssues(false); }} className="mt-1 text-xs font-semibold text-brand-600 hover:underline">Clear filters</button>
                    </td>
                  </tr>
                ) : (
                  activeFields.map(({ f: field, pos }) => {
                    const s = stateOf(formState, field);
                    const err = errors[field.field_name];
                    const isDirty = dirtyFields.has(field.field_name);
                    const showErr = Boolean(err) && (showErrors || isDirty);
                    const autoKey = field.is_mandatory && isAutoKey(field);
                    const warn = warnings[field.field_name];
                    return (
                      <tr key={field.field_name} className={`transition-colors ${showErr ? 'bg-rose-50/60' : isDirty ? 'bg-sky-50/50' : 'hover:bg-slate-50/70'}`}>
                        <td className={`pl-4 pr-1 py-2.5 border-l-2 ${showErr ? 'border-rose-500' : warn ? 'border-amber-400' : isDirty ? 'border-sky-400' : 'border-transparent'}`}>
                          <input type="checkbox" checked={picked.has(field.field_name)} onChange={() => togglePick(field.field_name)} disabled={isLocked} aria-label={`Select ${field.field_name}`} />
                        </td>
                        <td className="px-2 py-2.5 tabular-nums text-slate-400">{pos}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-slate-900">{field.description || field.field_name}</div>
                          <div className="font-mono text-[11px] text-slate-400">{field.field_name}</div>
                        </td>
                        {hasTypes && <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">{field.data_type}{field.length ? ` (${field.length})` : ''}</td>}
                        <td className="px-3 py-2.5">
                          {autoKey ? (
                            <span className="chip whitespace-nowrap bg-slate-100 text-slate-600" title="The XML engine fills the record key on every sheet"><KeyRound className="w-3 h-3" /> Key · auto</span>
                          ) : field.is_mandatory ? (
                            <span className="chip whitespace-nowrap bg-rose-50 text-rose-700">Mandatory</span>
                          ) : (
                            <span className="text-[11px] text-slate-400">Optional</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <select
                            value={s.mappingType}
                            onChange={(e) => handleFieldChange(field, 'mappingType', e.target.value)}
                            disabled={isLocked}
                            className={`input py-1.5 w-full min-w-[190px] text-xs ${warn ? 'border-amber-400 ring-2 ring-amber-100' : ''} ${s.mappingType === 'Blank (Default)' && !warn ? 'text-slate-400' : ''}`}
                          >
                            {MAPPING_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
                          </select>
                        </td>
                        <td className="px-3 py-2.5">
                          {s.mappingType === 'Fixed Values' ? (
                            <input
                              value={s.fixedValue}
                              onChange={(e) => handleFieldChange(field, 'fixedValue', e.target.value)}
                              placeholder="Value (required)"
                              maxLength={255}
                              disabled={isLocked}
                              aria-invalid={showErr}
                              className={`input py-1.5 text-xs font-mono ${showErr ? 'border-rose-400 ring-2 ring-rose-100' : ''}`}
                            />
                          ) : s.mappingType === 'Based on User Input' ? (
                            <>
                              <input
                                value={s.sourceField}
                                onChange={(e) => handleFieldChange(field, 'sourceField', e.target.value)}
                                placeholder="Source column"
                                disabled={isLocked}
                                className="input py-1.5 text-xs font-mono"
                              />
                              <p className="mt-1 text-[11px] text-slate-500">Template column: <span className="font-semibold text-slate-700">{getFieldDescription(field.field_name, selectedMaster)}</span></p>
                            </>
                          ) : s.mappingType === 'Based on Fixed Rules' ? (
                            ruleCountFor(field) ? (
                              <span className="text-[11px] text-emerald-700">Filled by {ruleCountFor(field).toLocaleString()} rule(s) in Fixed Rules</span>
                            ) : (
                              <span className="text-[11px] text-amber-700">No rule gives this field a value yet · add it in Fixed Rules</span>
                            )
                          ) : (
                            <span className="text-[11px] text-slate-400">{autoKey ? 'Filled with the record key' : 'Left empty in the XML'}</span>
                          )}
                          {showErr && <p className="mt-1 text-[11px] font-medium text-rose-600">{err}</p>}
                          {!showErr && warn && <p className="mt-1 text-[11px] font-medium text-amber-700">{warn}</p>}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {dirty && (
        <div className="sticky bottom-4 z-20 flex justify-center pointer-events-none">
          <div className="pointer-events-auto flex items-center gap-3 rounded-2xl bg-slate-900 text-white px-4 py-2.5 shadow-2xl">
            <span className="text-xs">{dirtyFields.size} unsaved change(s) in <b>{selectedView}</b>{errorCount ? ` · ${errorCount} to fix` : ''}</span>
            <button onClick={discard} className="btn-ghost text-slate-200 hover:bg-white/10 py-1" disabled={saving}><Undo2 className="w-4 h-4" /> Discard</button>
            <button onClick={handleSave} disabled={saving || isLocked} className="btn-primary py-1">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save view
            </button>
          </div>
        </div>
      )}

      <Modal open={copyOpen} onClose={() => !copying && setCopyOpen(false)} title="Copy field mappings from another project"
        footer={<>
          <button className="btn-ghost" onClick={() => setCopyOpen(false)} disabled={copying}>Cancel</button>
          <button className="btn-primary" onClick={runCopy} disabled={copying || !copyFrom}>
            {copying ? <Loader2 className="w-4 h-4 animate-spin" /> : <CopyPlus className="w-4 h-4" />} Copy and save
          </button>
        </>}>
        {copyProjects.length === 0 ? (
          <p className="text-sm text-slate-600">No other project with {selectedMaster} is available to you.</p>
        ) : (
          <div className="space-y-4 text-sm">
            <div>
              <label className="label">Copy from</label>
              <select className="input" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
                {copyProjects.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Views</label>
              <div className="flex gap-4 text-xs">
                <label className="flex items-center gap-1.5"><input type="radio" checked={copyScope === 'view'} onChange={() => setCopyScope('view')} /> Only {selectedView}</label>
                <label className="flex items-center gap-1.5"><input type="radio" checked={copyScope === 'all'} onChange={() => setCopyScope('all')} /> All {viewOptions.length} views</label>
              </div>
            </div>
            <div>
              <label className="label">Fields already set in {currentProject}</label>
              <div className="flex flex-col gap-1.5 text-xs">
                <label className="flex items-center gap-1.5"><input type="radio" checked={copyMode === 'missing'} onChange={() => setCopyMode('missing')} /> Keep them (copy only fields not set here)</label>
                <label className="flex items-center gap-1.5"><input type="radio" checked={copyMode === 'overwrite'} onChange={() => setCopyMode('overwrite')} /> Overwrite them with the other project's mapping</label>
              </div>
            </div>
            <p className="text-[11px] text-slate-500">Copied mappings are saved straight away. Fixed rules are not copied.</p>
          </div>
        )}
      </Modal>
    </div>
  );
};
