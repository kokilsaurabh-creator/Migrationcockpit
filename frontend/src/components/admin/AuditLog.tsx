// frontend/src/components/admin/AuditLog.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw, Search, ScrollText } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { EmptyState } from '../common/Modal';

interface Entry {
  id: number;
  at: string;
  username: string | null;
  action: string;
  project_name: string | null;
  master_type: string | null;
  details: Record<string, unknown>;
}

const label = (a: string) => a.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const tone = (a: string) =>
  /deleted|cleared|locked_after|revoked/.test(a) ? 'bg-rose-50 text-rose-700' :
  /locked|reset|password/.test(a) ? 'bg-amber-50 text-amber-700' :
  a === 'login' ? 'bg-slate-100 text-slate-600' : 'bg-brand-50 text-brand-700';

const detailText = (d: Record<string, unknown>) =>
  Object.entries(d || {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');

export const AuditLog: React.FC = () => {
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');

  const load = () => {
    setRows(null);
    api<Entry[]>('/api/admin/audit').then(setRows).catch((e) => { setError(errorMessage(e)); setRows([]); });
  };
  useEffect(load, []);

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!rows || !t) return rows || [];
    return rows.filter((r) => [r.username, r.action, r.project_name, r.master_type, detailText(r.details)].join(' ').toLowerCase().includes(t));
  }, [rows, q]);

  return (
    <div className="p-5 space-y-4">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Activity log</h2>
          <p className="text-xs text-slate-500">Sign-ins, saves, uploads and admin changes (latest 300).</p>
        </div>
        <div className="flex gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input className="input pl-9 py-2 text-xs w-60" placeholder="Filter by user, action, project" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter activity" />
          </div>
          <button className="btn-secondary" onClick={load}><RefreshCw className="w-3.5 h-3.5" /> Refresh</button>
        </div>
      </div>
      {error && <p className="text-xs text-rose-600">{error}</p>}
      {rows === null ? (
        <div className="py-12 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-brand-600" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState icon={<ScrollText className="w-6 h-6" />} title="No activity found" />
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 text-left">
              <tr>
                <th className="px-3 py-2 font-semibold">When</th>
                <th className="px-3 py-2 font-semibold">User</th>
                <th className="px-3 py-2 font-semibold">Action</th>
                <th className="px-3 py-2 font-semibold">Project</th>
                <th className="px-3 py-2 font-semibold">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((r) => (
                <tr key={r.id} className="align-top">
                  <td className="px-3 py-2 whitespace-nowrap text-slate-500">{new Date(r.at).toLocaleString()}</td>
                  <td className="px-3 py-2 font-medium text-slate-800">{r.username || '—'}</td>
                  <td className="px-3 py-2"><span className={`chip ${tone(r.action)}`}>{label(r.action)}</span></td>
                  <td className="px-3 py-2 text-slate-600">{[r.project_name, r.master_type].filter(Boolean).join(' / ') || '—'}</td>
                  <td className="px-3 py-2 text-slate-500 break-all">{detailText(r.details) || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
