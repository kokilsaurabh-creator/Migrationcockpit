// frontend/src/context/AuthContext.tsx
// The signed session token is the only thing stored in the browser. The user and role always come
// from the server, so they can't be changed by editing browser storage.
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { AppUser } from '../types';
import { getToken, setToken, SESSION_EXPIRED_EVENT } from '../lib/api';
import { fetchCurrentUser } from '../services/authService';

interface AuthContextType {
  user: AppUser | null;
  ready: boolean;
  step: number; // 0 = Login, 1 = Projects, 2 = Workspace, 4 = Admin
  setUser: (user: AppUser | null) => void;
  setStep: (step: number) => void;
  logout: (reason?: string) => void;
  notice: string | null;
  clearNotice: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);
const STEP_KEY = 'expound_step';

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUserState] = useState<AppUser | null>(null);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [step, setStepState] = useState<number>(() => {
    const saved = parseInt(localStorage.getItem(STEP_KEY) || '1', 10);
    return Number.isFinite(saved) && saved > 0 ? saved : 1;
  });

  const setStep = useCallback((s: number) => {
    setStepState(s);
    localStorage.setItem(STEP_KEY, String(s));
  }, []);

  const logout = useCallback((reason?: string) => {
    setToken(null);
    setUserState(null);
    setStepState(1);
    ['expound_user', STEP_KEY, 'expound_project', 'expound_master', 'mc_tab', 'mc_admin'].forEach((k) => localStorage.removeItem(k));
    if (reason) setNotice(reason);
  }, []);

  const setUser = useCallback(
    (u: AppUser | null) => {
      setUserState(u);
      if (u) {
        setNotice(null);
        setStep(1);
      }
    },
    [setStep]
  );

  // Restore the session on page load
  useEffect(() => {
    localStorage.removeItem('expound_user'); // old app stored the whole user here
    if (!getToken()) {
      setReady(true);
      return;
    }
    fetchCurrentUser()
      .then((u) => setUserState(u))
      .catch(() => setToken(null))
      .finally(() => setReady(true));
  }, []);

  useEffect(() => {
    const onExpired = () => logout('Your session has ended. Please sign in again.');
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [logout]);

  return (
    <AuthContext.Provider
      value={{ user, ready, step: user ? step : 0, setUser, setStep, logout, notice, clearNotice: () => setNotice(null) }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
