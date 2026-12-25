// frontend/src/context/ProjectContext.tsx
// Which project/master is open and which section is showing. These are only UI preferences;
// access is checked by the server on every request.
import React, { createContext, useContext, useState } from 'react';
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

  const value: ProjectContextType = {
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

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
};

export const useProject = () => {
  const context = useContext(ProjectContext);
  if (!context) throw new Error('useProject must be used within ProjectProvider');
  return context;
};
