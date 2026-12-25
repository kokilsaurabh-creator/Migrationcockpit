// frontend/src/components/common/Toast.tsx
// Floating notification. Success and info messages close by themselves; errors stay until dismissed.
import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

interface ToastProps {
  type: 'success' | 'error' | 'info';
  message: string;
  onClose?: () => void;
}

export const Toast: React.FC<ToastProps> = ({ type, message, onClose }) => {
  useEffect(() => {
    if (!onClose || type === 'error') return;
    const t = window.setTimeout(onClose, 6000);
    return () => window.clearTimeout(t);
  }, [message, type, onClose]);

  if (!message) return null;

  const styles =
    type === 'success'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
      : type === 'error'
      ? 'border-rose-200 bg-rose-50 text-rose-900'
      : 'border-brand-200 bg-brand-50 text-brand-900';
  const icon =
    type === 'success' ? (
      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
    ) : type === 'error' ? (
      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
    ) : (
      <Info className="w-4 h-4 text-brand-600 shrink-0 mt-0.5" />
    );

  return createPortal(
    <div className="fixed top-4 right-4 z-[100] w-[min(26rem,calc(100vw-2rem))] animate-slide-in">
      <div role={type === 'error' ? 'alert' : 'status'}
        className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs font-medium shadow-lg ${styles}`}>
        {icon}
        <span className="flex-1 leading-relaxed">{message}</span>
        {onClose && (
          <button onClick={onClose} className="p-0.5 rounded hover:bg-black/5" aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>,
    document.body
  );
};
