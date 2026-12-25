// frontend/src/components/workspace/HistoryTab.tsx
// New: earlier XML files can be downloaded again, and a previous set of fixed rules can be restored.
import React, { useEffect, useState } from 'react';
import { Download, FileCode2, History, Loader2, RotateCcw, ListChecks } from 'lucide-react';
import { useProject } from '../../context/ProjectContext';
import { api, errorMessage, ws } from '../../lib/api';
import { fetchRuleHistory, restoreRuleSnapshot, RuleSnapshot } from '../../services/rulesService';
import { Toast } from '../common/Toast';
import { EmptyState, Modal } from '../common/Modal';

interface Run {
  id: number;
  at: string;
  username: string | null;
  filename: string;
  source_records: number;
  expanded_records: number;
  size_bytes: number;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const size = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export const HistoryTab: React.FC<{ locked: boolean }> = ({ locked }) => {
  const { currentProject, selectedMaster } = useProject();
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [snapshots, setSnapshots] = useState<RuleSnapshot[] | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);
  const [confirm, setConfirm] = useState<RuleSnapshot | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    if (!currentProject) return;
    api<Run[]>(`${ws(currentProject, selectedMaster)}/runs`).then(setRuns).catch((e) => { setRuns([]); setToast({ type: 'error', msg: errorMessage(e) }); });
    fetchRuleHistory(currentProject, selectedMaster).then(setSnapshots).catch(() => setSnapshots([]));
  };
  useEffect(load, [currentProject, selectedMaster]);

  const download = async (run: Run) => {
    try {
      const res = await api<Response>(`${ws(currentProject!, selectedMaster)}/runs/${run.id}/xml`, { raw: true });
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = run.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setToast({ type: 'error', msg: errorMessage(e) });
    }
  };

  const restore = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      const n = await restoreRuleSnapshot(currentProject!, selectedMaster, confirm.id);
      setToast({ type: 'success', msg: `Restored ${n} rule rows. The rules you replaced are kept in this history too.` });
      setConfirm(null);
      load();
    } catch (e) {
      setToast({ type: 'error', msg: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      {toast && <Toast type={toast.type} message={toast.msg} onClose={() => setToast(null)} />}

      <section className="card">
        <header className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <FileCode2 className="w-4 h-4 text-brand-600" />
          <h2 className="text-sm font-bold text-slate-900">Generated XML files</h2>
          <span className="text-[11px] text-slate-500 ml-auto">Last 20 kept</span>
        </header>
        {runs === null ? (
          <div className="py-12 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-brand-600" /></div>
        ) : runs.length === 0 ? (
          <EmptyState icon={<History className="w-6 h-6" />} title="No files generated yet">Files you generate on the XML Generation tab appear here.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {runs.map((r) => (
              <li key={r.id} className="px-5 py-3 flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-slate-800 truncate">{r.filename}</p>
                  <p className="text-[11px] text-slate-500">
                    {when(r.at)} · {r.username || 'unknown'} · {r.source_records} source / {r.expanded_records} expanded records · {size(r.size_bytes)}
                  </p>
                </div>
                <button className="btn-secondary" onClick={() => download(r)}><Download className="w-3.5 h-3.5" /> Download</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <header className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <ListChecks className="w-4 h-4 text-brand-600" />
          <h2 className="text-sm font-bold text-slate-900">Earlier fixed-rule versions</h2>
          <span className="text-[11px] text-slate-500 ml-auto">Last 10 kept</span>
        </header>
        {snapshots === null ? (
          <div className="py-12 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-brand-600" /></div>
        ) : snapshots.length === 0 ? (
          <EmptyState icon={<History className="w-6 h-6" />} title="No earlier versions yet">Each time rules are saved or cleared, the previous set is kept here.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {snapshots.map((s) => (
              <li key={s.id} className="px-5 py-3 flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-slate-800">{s.row_count} rule rows</p>
                  <p className="text-[11px] text-slate-500">Replaced {when(s.at)} by {s.username || 'unknown'}</p>
                </div>
                <button className="btn-secondary" disabled={locked} title={locked ? 'Locked by an administrator' : undefined} onClick={() => setConfirm(s)}>
                  <RotateCcw className="w-3.5 h-3.5" /> Restore
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Modal open={!!confirm} onClose={() => setConfirm(null)} title="Restore this rules version?"
        footer={<>
          <button className="btn-secondary" onClick={() => setConfirm(null)}>Cancel</button>
          <button className="btn-primary" onClick={restore} disabled={busy}>{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Restore</button>
        </>}>
        <p className="text-sm text-slate-600">
          The current fixed rules for <b>{selectedMaster}</b> will be replaced with the {confirm?.row_count} rows saved before {confirm && when(confirm.at)}.
          The current rules are kept in this history, so you can switch back.
        </p>
      </Modal>
    </div>
  );
};
