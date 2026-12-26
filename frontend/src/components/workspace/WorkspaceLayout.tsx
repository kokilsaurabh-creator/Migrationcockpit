// frontend/src/components/workspace/WorkspaceLayout.tsx
import React, { useEffect, useState } from 'react';
import { Lock, Layers, ListChecks, FileCode2, History } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useProject, WorkspaceTab } from '../../context/ProjectContext';
import { fetchProjectEntries, isProjectMasterLockedAsync, LOCK_EVENT } from '../../services/projectService';
import { AppShell } from '../layout/AppShell';
import { FieldMappingTab } from './FieldMappingTab';
import { RulesDefinitionTab } from './RulesDefinitionTab';
import { XmlGenerationTab } from './XmlGenerationTab';
import { HistoryTab } from './HistoryTab';

const TABS: { id: WorkspaceTab; label: string; icon: React.ReactNode }[] = [
  { id: 'mapping', label: 'Field Mapping', icon: <Layers className="w-4 h-4" /> },
  { id: 'rules', label: 'Fixed Rules', icon: <ListChecks className="w-4 h-4" /> },
  { id: 'xml', label: 'XML Generation', icon: <FileCode2 className="w-4 h-4" /> },
  { id: 'history', label: 'History', icon: <History className="w-4 h-4" /> }
];

export const WorkspaceLayout: React.FC = () => {
  const { setStep } = useAuth();
  const { currentProject, selectedMaster, allowedMasters, setAllowedMasters, setSelectedMaster, workspaceTab, setWorkspaceTab, guard } = useProject();
  const [locked, setLocked] = useState(false);

  // After a page reload, re-check which masters this user may open in this project.
  useEffect(() => {
    if (!currentProject) return;
    fetchProjectEntries()
      .then((entries) => {
        const entry = entries.find((e) => e.project_name === currentProject);
        if (!entry) {
          setStep(1); // project removed or access revoked
          return;
        }
        setAllowedMasters(entry.masters);
        if (!entry.masters.includes(selectedMaster) && entry.masters.length) setSelectedMaster(entry.masters[0]);
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentProject]);

  useEffect(() => {
    if (!currentProject) return;
    const check = () => isProjectMasterLockedAsync(currentProject, selectedMaster).then(setLocked);
    check();
    window.addEventListener(LOCK_EVENT, check);
    return () => window.removeEventListener(LOCK_EVENT, check);
  }, [currentProject, selectedMaster]);

  if (!currentProject) return null;

  return (
    <AppShell
      title={
        <span className="flex items-center gap-1.5 min-w-0">
          <button className="hover:text-slate-800" onClick={() => guard(() => setStep(1))}>Projects</button>
          <span className="text-slate-300">/</span>
          <span className="truncate">{currentProject}</span>
          <span className="text-slate-300">/</span>
          <span className="font-semibold text-slate-800 truncate">{selectedMaster}</span>
        </span>
      }
    >
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-5">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">{selectedMaster}</h1>
          <p className="text-xs text-slate-500 mt-0.5">{currentProject}</p>
        </div>
        {allowedMasters.length > 1 && (
          <div className="inline-flex p-1 rounded-xl bg-slate-200/70" role="tablist" aria-label="Master data area">
            {allowedMasters.map((m) => (
              <button key={m} role="tab" aria-selected={m === selectedMaster} onClick={() => guard(() => setSelectedMaster(m))}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${m === selectedMaster ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                {m.replace(' Master', '')}
              </button>
            ))}
          </div>
        )}
      </div>

      {locked && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <Lock className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">This area is locked by an administrator.</p>
            <p className="text-amber-800/80 mt-0.5">You can view mappings and rules and generate XML, but changes can't be saved until it is unlocked.</p>
          </div>
        </div>
      )}

      <div className="border-b border-slate-200 mb-6 overflow-x-auto">
        <nav className="flex gap-1 -mb-px" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={workspaceTab === t.id} onClick={() => guard(() => setWorkspaceTab(t.id))}
              className={`flex items-center gap-2 px-4 py-2.5 text-[13px] font-semibold border-b-2 transition whitespace-nowrap ${
                workspaceTab === t.id ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}>
              {t.icon} {t.label}
            </button>
          ))}
        </nav>
      </div>

      {/* key forces a clean reload of each tab when the project or master changes */}
      <div key={`${currentProject}::${selectedMaster}`} className="animate-fade-in">
        {workspaceTab === 'mapping' && <FieldMappingTab />}
        {workspaceTab === 'rules' && <RulesDefinitionTab />}
        {workspaceTab === 'xml' && <XmlGenerationTab />}
        {workspaceTab === 'history' && <HistoryTab locked={locked} />}
      </div>
    </AppShell>
  );
};
