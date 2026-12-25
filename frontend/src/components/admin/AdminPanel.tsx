// frontend/src/components/admin/AdminPanel.tsx
import React from 'react';
import { Shield, Users, UserPlus, Key, FolderCog, Building2, Server, ScrollText } from 'lucide-react';
import { AdminSection, useProject } from '../../context/ProjectContext';
import { AppShell } from '../layout/AppShell';
import { PageHeader } from '../common/Modal';
import { UserAccountsTable } from './UserAccountsTable';
import { CreateUserForm } from './CreateUserForm';
import { PermissionManager } from './PermissionManager';
import { SAPTenantAdmin } from './SAPTenantAdmin';
import { ProjectManager } from './ProjectManager';
import { PlantStorageLocationAdmin } from './PlantStorageLocationAdmin';
import { AuditLog } from './AuditLog';

const SECTIONS: { id: AdminSection; label: string; icon: React.ReactNode; hint: string }[] = [
  { id: 'accounts', label: 'User accounts', icon: <Users className="w-4 h-4" />, hint: 'Lock, unlock and reset passwords' },
  { id: 'create', label: 'Create user', icon: <UserPlus className="w-4 h-4" />, hint: 'Add a consultant or admin' },
  { id: 'permissions', label: 'Access', icon: <Key className="w-4 h-4" />, hint: 'Who can open which project' },
  { id: 'projects', label: 'Projects & locks', icon: <FolderCog className="w-4 h-4" />, hint: 'Lock areas, delete projects' },
  { id: 'plant_sloc', label: 'Storage locations', icon: <Building2 className="w-4 h-4" />, hint: 'Plant to storage location list' },
  { id: 'sap_tenants', label: 'SAP tenants', icon: <Server className="w-4 h-4" />, hint: 'Connection for duplicate checks' },
  { id: 'audit', label: 'Activity log', icon: <ScrollText className="w-4 h-4" />, hint: 'Who did what, and when' }
];

export const AdminPanel: React.FC = () => {
  const { adminSection, setAdminSection } = useProject();
  const active = SECTIONS.find((s) => s.id === adminSection) || SECTIONS[0];

  return (
    <AppShell title={<span><span>Admin Console</span><span className="text-slate-300 mx-1.5">/</span><span className="font-semibold text-slate-800">{active.label}</span></span>}>
      <PageHeader icon={<Shield className="w-5 h-5" />} title="Admin Console" subtitle="Users, access, projects and system settings." />
      <div className="grid gap-6 lg:grid-cols-[15rem_1fr]">
        <nav className="card p-2 h-max lg:sticky lg:top-0" aria-label="Admin sections">
          {SECTIONS.map((s) => (
            <button key={s.id} onClick={() => setAdminSection(s.id)} aria-current={s.id === active.id ? 'page' : undefined}
              className={`w-full text-left flex items-start gap-2.5 px-3 py-2.5 rounded-xl transition ${s.id === active.id ? 'bg-brand-50 text-brand-800' : 'text-slate-600 hover:bg-slate-50'}`}>
              <span className={`mt-0.5 ${s.id === active.id ? 'text-brand-600' : 'text-slate-400'}`}>{s.icon}</span>
              <span>
                <span className="block text-xs font-semibold">{s.label}</span>
                <span className="block text-[10px] text-slate-500">{s.hint}</span>
              </span>
            </button>
          ))}
        </nav>
        <div className="card min-w-0 overflow-hidden animate-fade-in" key={active.id}>
          {active.id === 'accounts' && <UserAccountsTable />}
          {active.id === 'create' && <CreateUserForm onUserCreated={() => setAdminSection('accounts')} />}
          {active.id === 'permissions' && <PermissionManager />}
          {active.id === 'sap_tenants' && <SAPTenantAdmin />}
          {active.id === 'projects' && <ProjectManager />}
          {active.id === 'plant_sloc' && <PlantStorageLocationAdmin />}
          {active.id === 'audit' && <AuditLog />}
        </div>
      </div>
    </AppShell>
  );
};
