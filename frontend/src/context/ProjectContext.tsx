// frontend/src/context/ProjectContext.tsx
// Which project/master is open and which section is showing. These are only UI preferences;
// access is checked by the server on every request.
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from '../components/common/Modal';
import { MasterType } from '../types';

export type WorkspaceTab = 'mapping' | 'rules' | 'xml' | 'history';
export type AdminSection = 'accounts' | 'create' | 'permissions' | 'projects' | 'plant_sloc' | 'sap_tenants' | 'audit';

interface ProjectContextType {
  currentProject: string | null;
  selectedMaster: MasterType;
  allowedMasters: MasterType[];
  workspaceTab: WorkspaceTab;
  adminSection: AdminSection;
  setCurrentProject: (proj: string | null) => void;
  setSelectedMaster: (master: MasterType) => void;
  setProjectAndMaster: (proj: string, master: MasterType, allowed?: MasterType[]) => void;
  setAllowedMasters: (m: MasterType[]) => void;
  setWorkspaceTab: (t: WorkspaceTab) => void;
  setAdminSection: (s: AdminSection) => void;
  /** Set by a screen with unsaved edits (a short description), or null once saved or discarded. */
  unsavedChanges: string | null;
  setUnsavedChanges: (description: string | null) => void;
  /** Runs `action` now, or asks the user first when there are unsaved edits. */
  guard: (action: () => void) => void;
  /** Set by a link on another screen: the Field Mapping tab opens this view and searches for the field. */
  focus: { view: string; field?: string } | null;
  setFocus: (f: { view: string; field?: string } | null) => void;
}

const ProjectContext = createContext<ProjectContextType | undefined>(undefined);

function persist(key: string, value: string | null) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
}

export const ProjectProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentProject, setCurrentProjectState] = useState<string | null>(() => localStorage.getItem('expound_project'));
  const [selectedMaster, setSelectedMasterState] = useState<MasterType>(
    () => (localStorage.getItem('expound_master') as MasterType) || 'Material Master'
  );
  const [allowedMasters, setAllowedMasters] = useState<MasterType[]>([]);
  const [workspaceTab, setWorkspaceTabState] = useState<WorkspaceTab>(
    () => (localStorage.getItem('mc_tab') as WorkspaceTab) || 'mapping'
  );
  const [adminSection, setAdminSectionState] = useState<AdminSection>(
    () => (localStorage.getItem('mc_admin') as AdminSection) || 'accounts'
  );

  const [unsavedChanges, setUnsavedChanges] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ view: string; field?: string } | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const [asking, setAsking] = useState(false);
  const unsavedRef = useRef<string | null>(null);
  unsavedRef.current = unsavedChanges;

  const guard = useCallback((action: () => void) => {
    if (!unsavedRef.current) return action();
    pending.current = action;
    setAsking(true);
  }, []);

  useEffect(() => {
    if (!unsavedChanges) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [unsavedChanges]);

  const discardAndGo = () => {
    setAsking(false);
    setUnsavedChanges(null);
    unsavedRef.current = null;
    const go = pending.current;
    pending.current = null;
    go?.();
  };

  const value: ProjectContextType = {
    unsavedChanges,
    setUnsavedChanges,
    focus,
    setFocus,
    guard,
    currentProject,
    selectedMaster,
    allowedMasters,
    workspaceTab,
    adminSection,
    setCurrentProject: (p) => {
      setCurrentProjectState(p);
      persist('expound_project', p);
    },
    setSelectedMaster: (m) => {
      setSelectedMasterState(m);
      persist('expound_master', m);
    },
    setProjectAndMaster: (p, m, allowed) => {
      setCurrentProjectState(p);
      setSelectedMasterState(m);
      if (allowed) setAllowedMasters(allowed);
      persist('expound_project', p);
      persist('expound_master', m);
    },
    setAllowedMasters,
    setWorkspaceTab: (t) => {
      setWorkspaceTabState(t);
      persist('mc_tab', t);
    },
    setAdminSection: (s) => {
      setAdminSectionState(s);
      persist('mc_admin', s);
    }
  };

  return (
    <ProjectContext.Provider value={value}>
      {children}
      <Modal
        open={asking}
        onClose={() => setAsking(false)}
        title="Save your changes first"
        footer={
          <>
            <button className="btn-ghost text-rose-600 hover:bg-rose-50" onClick={discardAndGo}>Discard changes</button>
            <button className="btn-primary" onClick={() => setAsking(false)} autoFocus>Go back and save</button>
          </>
        }
      >
        <div className="flex gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
          <p className="text-sm text-slate-600">
            {unsavedChanges || 'You have unsaved changes.'} Save them before you leave this screen, or discard them.
          </p>
        </div>
      </Modal>
    </ProjectContext.Provider>
  );
};

export const useProject = () => {
  const context = useContext(ProjectContext);
  if (!context) throw new Error('useProject must be used within ProjectProvider');
  return context;
};
