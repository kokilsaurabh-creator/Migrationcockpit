// frontend/src/components/layout/AppShell.tsx
import React, { useState } from 'react';
import {
  LayoutGrid, Layers, ListChecks, FileCode2, History, Shield, LogOut, KeyRound, ChevronDown, Menu, X,
  Package, Building2, Users, Database
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useProject, WorkspaceTab } from '../../context/ProjectContext';
import { MasterType } from '../../types';
import { ChangePasswordModal } from './ChangePasswordModal';

const masterIcon = (m: MasterType) =>
  m === 'Material Master' ? <Package className="w-4 h-4" /> : m === 'Vendor Master' ? <Building2 className="w-4 h-4" /> : <Users className="w-4 h-4" />;

const WORKSPACE_NAV: { tab: WorkspaceTab; label: string; icon: React.ReactNode }[] = [
  { tab: 'mapping', label: 'Field Mapping', icon: <Layers className="w-4 h-4" /> },
  { tab: 'rules', label: 'Fixed Rules', icon: <ListChecks className="w-4 h-4" /> },
  { tab: 'xml', label: 'XML Generation', icon: <FileCode2 className="w-4 h-4" /> },
  { tab: 'history', label: 'History', icon: <History className="w-4 h-4" /> }
];

const NavButton: React.FC<{ active?: boolean; disabled?: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode; title?: string }> = ({
  active, disabled, onClick, icon, children, title
}) => (
  <button
    onClick={onClick}
    disabled={disabled}
    title={title}
    aria-current={active ? 'page' : undefined}
    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors ${
      active ? 'bg-white/10 text-white' : 'text-slate-400 hover:text-white hover:bg-white/5'
    } disabled:opacity-40 disabled:hover:bg-transparent disabled:cursor-not-allowed`}
  >
    <span className={active ? 'text-brand-300' : ''}>{icon}</span>
    <span className="truncate">{children}</span>
  </button>
);

export const AppShell: React.FC<{ title: React.ReactNode; children: React.ReactNode }> = ({ title, children }) => {
  const { user, step, setStep, logout } = useAuth();
  const { currentProject, selectedMaster, allowedMasters, setSelectedMaster, workspaceTab, setWorkspaceTab, guard } = useProject();
  const [menuOpen, setMenuOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);

  const goWorkspace = (tab: WorkspaceTab) => {
    setWorkspaceTab(tab);
    setStep(2);
    setNavOpen(false);
  };

  const sidebar = (
    <aside className="flex flex-col h-full w-64 bg-ink-950 text-slate-300">
      <button onClick={() => guard(() => { setStep(1); setNavOpen(false); })} className="flex items-center gap-2.5 px-5 h-16 border-b border-white/5 text-left">
        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-brand-500 to-brand-700 flex items-center justify-center shadow-lg shadow-brand-900/40">
          <Database className="w-4 h-4 text-white" />
        </div>
        <div className="leading-tight">
          <div className="text-sm font-bold text-white tracking-tight">Migration Cockpit</div>
          <div className="text-[10px] text-slate-500 font-medium">SAP S/4HANA master data</div>
        </div>
      </button>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        <div className="space-y-1">
          <NavButton active={step === 1} onClick={() => guard(() => { setStep(1); setNavOpen(false); })} icon={<LayoutGrid className="w-4 h-4" />}>
            Projects
          </NavButton>
        </div>

        <div>
          <div className="px-3 mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Workspace</div>
          {currentProject ? (
            <div className="mx-1 mb-2 px-2.5 py-2 rounded-lg bg-white/5 border border-white/5">
              <div className="text-[10px] text-slate-500">Project</div>
              <div className="text-xs font-semibold text-white truncate" title={currentProject}>{currentProject}</div>
            </div>
          ) : (
            <p className="px-3 mb-2 text-[11px] text-slate-500">Open a project to start.</p>
          )}
          <div className="space-y-1">
            {WORKSPACE_NAV.map((n) => (
              <NavButton key={n.tab} active={step === 2 && workspaceTab === n.tab} disabled={!currentProject} onClick={() => guard(() => goWorkspace(n.tab))} icon={n.icon}>
                {n.label}
              </NavButton>
            ))}
          </div>
        </div>

        {currentProject && allowedMasters.length > 0 && (
          <div>
            <div className="px-3 mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Master data</div>
            <div className="space-y-1">
              {allowedMasters.map((m) => (
                <NavButton key={m} active={step === 2 && selectedMaster === m} onClick={() => guard(() => { setSelectedMaster(m); setStep(2); setNavOpen(false); })} icon={masterIcon(m)}>
                  {m}
                </NavButton>
              ))}
            </div>
          </div>
        )}

        {user?.role === 'Admin' && (
          <div className="space-y-1">
            <div className="px-3 mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Administration</div>
            <NavButton active={step === 4} onClick={() => guard(() => { setStep(4); setNavOpen(false); })} icon={<Shield className="w-4 h-4" />}>
              Admin Console
            </NavButton>
          </div>
        )}
      </nav>
      <div className="px-5 py-3 border-t border-white/5 text-[10px] text-slate-600">v3.0</div>
    </aside>
  );

  return (
    <div className="h-full flex">
      <div className="hidden lg:block shrink-0">{sidebar}</div>
      {navOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="absolute inset-0 bg-black/50" onClick={() => setNavOpen(false)} />
          <div className="relative">{sidebar}</div>
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 shrink-0 bg-white border-b border-slate-200 flex items-center gap-3 px-4 sm:px-6">
          <button className="lg:hidden p-2 -ml-2 rounded-lg hover:bg-slate-100" onClick={() => setNavOpen(true)} aria-label="Open menu">
            {navOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <div className="flex-1 min-w-0 text-sm text-slate-500 truncate">{title}</div>

          <div className="relative">
            <button onClick={() => setMenuOpen((v) => !v)} className="flex items-center gap-2 pl-1.5 pr-2.5 py-1.5 rounded-xl hover:bg-slate-100" aria-haspopup="menu" aria-expanded={menuOpen}>
              <span className="w-8 h-8 rounded-lg bg-brand-600 text-white text-xs font-bold flex items-center justify-center uppercase">
                {user?.username.slice(0, 2)}
              </span>
              <span className="hidden sm:block text-left leading-tight">
                <span className="block text-xs font-semibold text-slate-800">{user?.username}</span>
                <span className="block text-[10px] text-slate-500">{user?.role === 'Admin' ? 'Administrator' : 'Consultant'}</span>
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            </button>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
                <div role="menu" className="absolute right-0 mt-2 w-52 z-40 card shadow-xl py-1.5 animate-fade-in">
                  <button role="menuitem" onClick={() => { setPwOpen(true); setMenuOpen(false); }} className="w-full flex items-center gap-2 px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50">
                    <KeyRound className="w-4 h-4 text-slate-400" /> Change password
                  </button>
                  <button role="menuitem" onClick={() => guard(() => logout())} className="w-full flex items-center gap-2 px-3.5 py-2 text-xs text-rose-600 hover:bg-rose-50">
                    <LogOut className="w-4 h-4" /> Sign out
                  </button>
                </div>
              </>
            )}
          </div>
        </header>
        <main className="flex-1 overflow-y-auto">
          <div className="max-w-7xl mx-auto p-4 sm:p-6 lg:p-8">{children}</div>
        </main>
      </div>
      <ChangePasswordModal open={pwOpen} onClose={() => setPwOpen(false)} />
    </div>
  );
};
