// frontend/src/components/common/Modal.tsx
import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface ModalProps {
  open?: boolean;
  isOpen?: boolean; // older name, still accepted
  title: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: string;
  maxWidth?: string; // older name, still accepted
}

export const Modal: React.FC<ModalProps> = ({ open, isOpen, title, onClose, children, footer, width, maxWidth }) => {
  const visible = Boolean(open ?? isOpen);
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, onClose]);

  if (!visible) return null;
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-[2px]" onClick={onClose} />
      <div role="dialog" aria-modal="true"
        className={`relative w-full ${width || maxWidth || 'max-w-lg'} card shadow-2xl animate-fade-in max-h-[90vh] flex flex-col`}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          <button onClick={onClose} className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-5 py-4 overflow-y-auto">{children}</div>
        {footer && <div className="px-5 py-3.5 border-t border-slate-200 flex justify-end gap-2 bg-slate-50 rounded-b-2xl">{footer}</div>}
      </div>
    </div>,
    document.body
  );
};

export const PageHeader: React.FC<{ icon?: React.ReactNode; title: string; subtitle?: React.ReactNode; actions?: React.ReactNode }> = ({
  icon,
  title,
  subtitle,
  actions
}) => (
  <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 mb-6">
    <div className="flex items-start gap-3">
      {icon && <div className="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center shrink-0">{icon}</div>}
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900">{title}</h1>
        {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
      </div>
    </div>
    {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
  </div>
);

export const EmptyState: React.FC<{ icon: React.ReactNode; title: string; children?: React.ReactNode }> = ({ icon, title, children }) => (
  <div className="py-14 text-center">
    <div className="w-12 h-12 mx-auto rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3">{icon}</div>
    <p className="text-sm font-semibold text-slate-700">{title}</p>
    {children && <div className="text-xs text-slate-500 mt-1">{children}</div>}
  </div>
);
