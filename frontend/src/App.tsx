// frontend/src/App.tsx
import React from 'react';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ProjectProvider, useProject } from './context/ProjectContext';
import { LoginForm } from './components/auth/LoginForm';
import { ProjectSetupHub } from './components/projects/ProjectSetupHub';
import { WorkspaceLayout } from './components/workspace/WorkspaceLayout';
import { AdminPanel } from './components/admin/AdminPanel';

const AppRouter: React.FC = () => {
  const { user, ready, step } = useAuth();
  const { currentProject } = useProject();

  if (!ready) {
    return (
      <div className="h-full flex items-center justify-center text-slate-500">
        <Loader2 className="w-6 h-6 animate-spin text-brand-600" />
      </div>
    );
  }
  if (!user || step === 0) return <LoginForm />;
  if (step === 2 && currentProject) return <WorkspaceLayout />;
  if (step === 4 && user.role === 'Admin') return <AdminPanel />;
  return <ProjectSetupHub />;
};

export default function App() {
  return (
    <AuthProvider>
      <ProjectProvider>
        <AppRouter />
      </ProjectProvider>
    </AuthProvider>
  );
}
