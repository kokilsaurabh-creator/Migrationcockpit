// frontend/src/components/workspace/FieldMappingTab.tsx
// Field selection: one SAP view at a time, in the same view and column order as the XML template.
// Edits must be saved (or discarded) before another view, tab, master or screen can open.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useProject } from '../../context/ProjectContext';
import { getLegacyViewInfo, loadMasterSchema, getTechnicalFieldName } from '../../utils/schemaLoader';
import { fetchMappingsForProject, saveMappingsBatch, FieldMappingItem } from '../../services/mappingService';
import { isProjectLocked, fetchProjectMasterLockStatuses } from '../../services/projectService';
import { FieldMapping, MappingType, MasterType, SchemaField } from '../../types';
import { MAPPING_OPTIONS } from '../../utils/constants';
import { viewIndex } from '../../lib/fieldOrder';
import { Toast } from '../common/Toast';
import {
  Save, Eye, EyeOff, CheckCircle2, Loader2, Layers, Search, X, ArrowUpDown, ArrowUp, ArrowDown,
  ChevronRight, Lock, AlertCircle, Undo2, KeyRound, ListFilter
} from 'lucide-react';

type FieldState = { mappingType: MappingType; fixedValue: string; sourceField: string };
type SortField = 'xml' | 'view_name' | 'field_name' | 'is_mandatory' | 'mapping_type' | 'fixed_value';

const BLANK: FieldState = { mappingType: 'Blank (Default)', fixedValue: '', sourceField: '' };
const BLANK_RULES: MappingType[] = ['Blank (Default)', 'Keep Blank'];

// The XML engine copies the record key into these columns on every sheet, so they are never empty.
const AUTO_KEY_NAMES = new Set(['product number', 'product', 'matnr', 'customer number', 'kunnr', 'supplier number', 'vendor code', 'lifnr']);
const isAutoKey = (f: SchemaField) =>
  AUTO_KEY_NAMES.has((f.description || '').trim().toLowerCase()) || AUTO_KEY_NAMES.has((f.field_name || '').trim().toLowerCase());
const blankNotAllowed = (f: SchemaField) => f.is_mandatory && !isAutoKey(f);

const RULE_STYLE: Record<string, string> = {
  'Based on User Input': 'bg-sky-50 text-sky-700 ring-sky-200',
  'Fixed Values': 'bg-violet-50 text-violet-700 ring-violet-200',
  'Based on Fixed Rules': 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  'Keep Blank': 'bg-slate-100 text-slate-600 ring-slate-200',
  'Blank (Default)': 'bg-white text-slate-400 ring-slate-200'
};

/** Saved mappings of one view, keyed by technical name, saved name and description (same matching as before). */
function buildViewState(mappings: FieldMapping[], view: string, viewFields: SchemaField[], master: MasterType) {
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

const stateOf = (state: Record<string, FieldState>, f: SchemaField): FieldState =>
  state[f.field_name] || (f.description ? state[f.description] : undefined) || BLANK;

/** Problems that block saving, keyed by technical field name. */
function validateView(fields: SchemaField[], state: Record<string, FieldState>): Record<string, string> {
  const errors: Record<string, string> = {};
  fields.forEach((f) => {
    const s = stateOf(state, f);
    if (s.mappingType === 'Fixed Values' && !s.fixedValue.trim()) errors[f.field_name] = 'Enter the fixed value.';
    else if (blankNotAllowed(f) && BLANK_RULES.includes(s.mappingType)) errors[f.field_name] = 'Mandatory field: choose how it is filled.';
  });
  return errors;
}

export const FieldMappingTab: React.FC = () => {
  const { currentProject, selectedMaster, setUnsavedChanges, guard } = useProject();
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

  // The form shows the saved state of the open view until the user edits it.
  useEffect(() => {
    setFormState(buildViewState(savedMappings, selectedView, viewFields, selectedMaster));
    setDirtyFields(new Set());
    setShowErrors(false);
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
      const issues = configured === 0 ? 0 : Object.keys(validateView(fields, st)).length;
      out[v] = { configured, total: fields.length, issues };
    });
    return out;
  }, [viewOptions, schema, savedMappings, selectedMaster]);

  const errors = useMemo(() => validateView(viewFields, formState), [viewFields, formState]);
  const errorCount = Object.keys(errors).length;
  const mandatoryFields = viewFields.filter((f) => f.is_mandatory);
  const mandatoryDone = mandatoryFields.filter((f) => !errors[f.field_name]).length;
  const openConfigured = viewFields.filter((f) => stateOf(formState, f).mappingType !== 'Blank (Default)').length;

  const activeFields = viewFields
    .map((f, i) => ({ f, pos: i + 1 }))
    .filter(({ f }) => !filterMandatory || f.is_mandatory)
    .filter(({ f }) => !onlyIssues || errors[f.field_name])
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
      setToast({ type: 'success', msg: `Saved ${result.count} field(s) in ${selectedView}.` });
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
                ? { configured: openConfigured, total: viewFields.length, issues: openConfigured === 0 ? 0 : errorCount }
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
                    <span className="chip bg-rose-50 text-rose-600 px-1.5" title={`${st.issues} field(s) need attention`}>{st.issues}</span>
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
              <button onClick={() => setOnlyIssues((v) => !v)} disabled={!errorCount && !onlyIssues} className={onlyIssues ? 'btn-danger' : 'btn-secondary'}>
                <AlertCircle className="w-3.5 h-3.5" /> Needs attention{errorCount ? ` (${errorCount})` : ''}
              </button>
            </div>
          </div>

          {showErrors && errorCount > 0 && (
            <div className="flex items-start gap-2 px-4 py-2.5 bg-rose-50 border-b border-rose-100 text-xs text-rose-700">
              <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
              <span>Not saved. {errorCount} field(s) need attention: mandatory fields cannot be left blank, and Fixed Values need a value.</span>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="pl-4 pr-2 py-2.5 w-10" title="Column position in the XML sheet">#</th>
                  <th className="px-3 py-2.5">SAP field</th>
                  {hasTypes && <th className="px-3 py-2.5 w-24">Type</th>}
                  <th className="px-3 py-2.5 w-32">Required</th>
                  <th className="px-3 py-2.5 w-[210px]">Mapping rule</th>
                  <th className="px-3 py-2.5 w-[260px]">Fixed value / source field</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr><td colSpan={hasTypes ? 6 : 5} className="py-12 text-center text-slate-500"><Loader2 className="w-5 h-5 animate-spin mx-auto text-brand-600 mb-2" />Loading fields…</td></tr>
                ) : activeFields.length === 0 ? (
                  <tr>
                    <td colSpan={hasTypes ? 6 : 5} className="py-12 text-center">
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
                    const noBlank = blankNotAllowed(field);
                    const placeholder = noBlank && s.mappingType === 'Blank (Default)';
                    return (
                      <tr key={field.field_name} className={`transition-colors ${showErr ? 'bg-rose-50/60' : isDirty ? 'bg-amber-50/50' : 'hover:bg-slate-50/70'}`}>
                        <td className={`pl-4 pr-2 py-2.5 tabular-nums text-slate-400 border-l-2 ${showErr ? 'border-rose-500' : isDirty ? 'border-amber-400' : 'border-transparent'}`}>{pos}</td>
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
                            value={placeholder ? '' : s.mappingType}
                            onChange={(e) => handleFieldChange(field, 'mappingType', e.target.value)}
                            disabled={isLocked}
                            aria-invalid={showErr && noBlank}
                            className={`input py-1.5 w-full min-w-[190px] text-xs ${showErr && noBlank && BLANK_RULES.includes(s.mappingType) ? 'border-rose-400 ring-2 ring-rose-100' : ''} ${s.mappingType === 'Blank (Default)' && !noBlank ? 'text-slate-400' : ''}`}
                          >
                            {placeholder && <option value="" disabled>Choose a rule…</option>}
                            {MAPPING_OPTIONS.map((o) => {
                              const blocked = noBlank && BLANK_RULES.includes(o);
                              return <option key={o} value={o} disabled={blocked}>{o}{blocked ? ' (not for mandatory fields)' : ''}</option>;
                            })}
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
                            <input
                              value={s.sourceField}
                              onChange={(e) => handleFieldChange(field, 'sourceField', e.target.value)}
                              placeholder="Source column"
                              disabled={isLocked}
                              className="input py-1.5 text-xs font-mono"
                            />
                          ) : s.mappingType === 'Based on Fixed Rules' ? (
                            <span className="text-[11px] text-slate-500">Value comes from the Fixed Rules tab</span>
                          ) : (
                            <span className="text-[11px] text-slate-400">{autoKey ? 'Filled with the record key' : 'Left empty in the XML'}</span>
                          )}
                          {showErr && <p className="mt-1 text-[11px] font-medium text-rose-600">{err}</p>}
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
    </div>
  );
};
