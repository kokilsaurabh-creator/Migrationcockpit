// frontend/src/components/projects/ProjectSetupHub.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Building2, Layers, Workflow, GitBranch, FolderOpen, Loader2, Lock, Package, PlusCircle, Search, Users, LayoutGrid, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useProject } from '../../context/ProjectContext';
import { fetchProjectEntries, ProjectEntry } from '../../services/projectService';
import { MasterType } from '../../types';
import { AppShell } from '../layout/AppShell';
import { EmptyState, PageHeader } from '../common/Modal';
import { CreateProjectModal } from './CreateProjectModal';
import { errorMessage } from '../../lib/api';

const ORDER: MasterType[] = ['Material Master', 'Vendor Master', 'Customer Master', 'BOM Master', 'Routing Master', 'Production Version'];
const META: Record<MasterType, { icon: React.ReactNode; tone: string; hint: string }> = {
  'Material Master': { icon: <Package className="w-4 h-4" />, tone: 'text-sky-700 bg-sky-50 border-sky-200', hint: 'Products (MM)' },
  'Vendor Master': { icon: <Building2 className="w-4 h-4" />, tone: 'text-violet-700 bg-violet-50 border-violet-200', hint: 'Suppliers (P2P)' },
  'Customer Master': { icon: <Users className="w-4 h-4" />, tone: 'text-emerald-700 bg-emerald-50 border-emerald-200', hint: 'Customers (SD)' },
  'BOM Master': { icon: <Layers className="w-4 h-4" />, tone: 'text-orange-700 bg-orange-50 border-orange-200', hint: 'Bills of material (PP)' },
  'Routing Master': { icon: <Workflow className="w-4 h-4" />, tone: 'text-teal-700 bg-teal-50 border-teal-200', hint: 'Routings (PP)' },
  'Production Version': { icon: <GitBranch className="w-4 h-4" />, tone: 'text-rose-700 bg-rose-50 border-rose-200', hint: 'Production versions (PP)' }
};

export const ProjectSetupHub: React.FC = () => {
  const { user, setStep } = useAuth();
  const { currentProject, setProjectAndMaster, setWorkspaceTab } = useProject();
  const [entries, setEntries] = useState<ProjectEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);

  const load = () => {
    setLoading(true);
    setError(null);
    fetchProjectEntries()
      .then((e) => setEntries(e.map((x) => ({ ...x, masters: ORDER.filter((m) => x.masters.includes(m)) }))))
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false));
  };
  useEffect(load, [user]);

  const filtered = useMemo(
    () => entries.filter((e) => e.project_name.toLowerCase().includes(query.trim().toLowerCase())),
    [entries, query]
  );

  const open = (entry: ProjectEntry, master: MasterType) => {
    setProjectAndMaster(entry.project_name, master, entry.masters);
    setWorkspaceTab('mapping');
    setStep(2);
  };

  return (
    <AppShell title={<span className="font-semibold text-slate-800">Projects</span>}>
      <PageHeader
        icon={<LayoutGrid className="w-5 h-5" />}
        title="Projects"
        subtitle={user?.role === 'Admin' ? 'All migration projects. Open a master data area to work on it.' : 'Projects and master data areas you have access to.'}
        actions={
          <>
            <button className="btn-secondary" onClick={load} disabled={loading}><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
            {user?.role === 'Admin' && (
              <button className="btn-primary" onClick={() => setIsModalOpen(true)}><PlusCircle className="w-4 h-4" /> New project</button>
            )}
          </>
        }
      />

      {entries.length > 6 && (
        <div className="relative max-w-sm mb-5">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input className="input pl-10" placeholder="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search projects" />
        </div>
      )}

      {loading ? (
        <div className="py-20 flex justify-center"><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></div>
      ) : error ? (
        <div className="card p-6 text-sm text-rose-700">{error}</div>
      ) : entries.length === 0 ? (
        <div className="card">
          <EmptyState icon={<FolderOpen className="w-6 h-6" />} title="No projects yet">
            {user?.role === 'Admin' ? 'Create the first project to get started.' : 'Ask an administrator to give you access to a project.'}
          </EmptyState>
        </div>
      ) : filtered.length === 0 ? (
        <div className="card"><EmptyState icon={<Search className="w-6 h-6" />} title="No matching projects" /></div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((entry) => (
            <div key={entry.project_name} className={`card p-5 flex flex-col animate-fade-in ${entry.project_name === currentProject ? 'ring-2 ring-brand-500/40' : ''}`}>
              <div className="flex items-start justify-between gap-2 mb-4">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center shrink-0"><FolderOpen className="w-4 h-4" /></div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-slate-900 truncate" title={entry.project_name}>{entry.project_name}</h3>
                    <p className="text-[11px] text-slate-500">{entry.masters.length} master data area{entry.masters.length === 1 ? '' : 's'}</p>
                  </div>
                </div>
                {entry.project_name === currentProject && <span className="chip bg-brand-50 text-brand-700">Last opened</span>}
              </div>
              <div className="space-y-2 mt-auto">
                {entry.masters.map((m) => (
                  <button key={m} onClick={() => open(entry, m)}
                    className="group w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-slate-200 hover:border-brand-300 hover:bg-brand-50/40 transition-colors text-left">
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span className={`w-7 h-7 rounded-lg border flex items-center justify-center ${META[m].tone}`}>{META[m].icon}</span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-slate-800">{m}</span>
                        <span className="block text-[10px] text-slate-500">{META[m].hint}</span>
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      {entry.locks[m] && <span className="chip bg-amber-50 text-amber-700 border border-amber-200"><Lock className="w-3 h-3" /> Locked</span>}
                      <ArrowRight className="w-4 h-4 text-slate-300 group-hover:text-brand-600 group-hover:translate-x-0.5 transition" />
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <CreateProjectModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={() => load()}
        existingProjects={entries.map((e) => e.project_name)}
      />
    </AppShell>
  );
};
