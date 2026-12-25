// frontend/src/components/auth/LoginForm.tsx
import React, { useState } from 'react';
import { Database, Eye, EyeOff, Loader2, Lock, User, ShieldCheck, FileCode2, Layers } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { loginUser } from '../../services/authService';

export const LoginForm: React.FC = () => {
  const { setUser, notice, clearNotice } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    clearNotice();
    if (!username.trim() || !password) {
      setErrorMsg('Enter your username and password.');
      return;
    }
    setLoading(true);
    const { user, error } = await loginUser(username.trim(), password);
    setLoading(false);
    if (user) setUser(user);
    else setErrorMsg(error || 'Invalid username or password.');
  };

  return (
    <div className="min-h-full grid lg:grid-cols-2 bg-white">
      <div className="hidden lg:flex flex-col justify-between bg-ink-950 text-white p-12 relative overflow-hidden">
        <div className="absolute -top-32 -right-32 w-[28rem] h-[28rem] rounded-full bg-brand-600/30 blur-3xl" />
        <div className="absolute bottom-0 left-0 w-72 h-72 rounded-full bg-brand-900/40 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 flex items-center justify-center">
            <Database className="w-5 h-5" />
          </div>
          <span className="text-lg font-bold tracking-tight">Migration Cockpit</span>
        </div>
        <div className="relative max-w-md">
          <h1 className="text-4xl font-bold leading-tight tracking-tight">Prepare SAP S/4HANA master data with confidence.</h1>
          <p className="mt-4 text-slate-400 text-sm leading-relaxed">
            Map fields, define fixed rules and generate Migration Cockpit XML files for Material, Vendor and Customer masters.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-slate-300">
            <li className="flex items-center gap-3"><Layers className="w-4 h-4 text-brand-300" /> Field mapping per SAP view</li>
            <li className="flex items-center gap-3"><ShieldCheck className="w-4 h-4 text-brand-300" /> Validation, data sanity and SAP duplicate checks</li>
            <li className="flex items-center gap-3"><FileCode2 className="w-4 h-4 text-brand-300" /> Ready-to-load XML payloads</li>
          </ul>
        </div>
        <p className="relative text-xs text-slate-500">Access is managed by your administrator.</p>
      </div>

      <div className="flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-sm">
          <div className="lg:hidden flex items-center gap-2.5 mb-10">
            <div className="w-9 h-9 rounded-xl bg-brand-600 text-white flex items-center justify-center"><Database className="w-4 h-4" /></div>
            <span className="font-bold">Migration Cockpit</span>
          </div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Sign in</h2>
          <p className="text-sm text-slate-500 mt-1">Use the account your administrator created for you.</p>

          <form onSubmit={handleSubmit} className="mt-8 space-y-5" noValidate>
            {(errorMsg || notice) && (
              <div role="alert" className={`rounded-xl border px-3.5 py-2.5 text-xs font-medium ${errorMsg ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
                {errorMsg || notice}
              </div>
            )}
            <div>
              <label htmlFor="username" className="label">Username</label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input id="username" className="input pl-10" autoComplete="username" autoFocus value={username}
                  onChange={(e) => setUsername(e.target.value)} placeholder="Enter your username" />
              </div>
            </div>
            <div>
              <label htmlFor="password" className="label">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input id="password" type={show ? 'text' : 'password'} className="input pl-10 pr-10" autoComplete="current-password"
                  value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Enter your password" />
                <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600"
                  aria-label={show ? 'Hide password' : 'Show password'}>
                  {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <button type="submit" disabled={loading} className="btn-primary w-full py-3 text-sm">
              {loading && <Loader2 className="w-4 h-4 animate-spin" />} {loading ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
          <p className="mt-8 text-[11px] text-slate-400">After 5 wrong passwords the account locks; an administrator can unlock it.</p>
        </div>
      </div>
    </div>
  );
};
