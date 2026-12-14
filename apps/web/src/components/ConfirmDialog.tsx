import React, { useEffect } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { useI18n } from '../i18n';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning' | 'primary';
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { l } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const confirmClass =
    tone === 'danger'
      ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-rose-600/20'
      : tone === 'warning'
        ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-amber-500/20'
        : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-600/20';

  const iconClass =
    tone === 'danger'
      ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
      : tone === 'warning'
        ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
        : 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30';

  return (
    <div
      className="fixed inset-0 z-[120] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nl-confirm-dialog-title"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl p-5 space-y-4 animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${iconClass}`}>
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 id="nl-confirm-dialog-title" className="text-base font-semibold text-white leading-snug">
              {title}
            </h3>
            {description && (
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed whitespace-pre-wrap">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label={l('关闭', 'Close')}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-800/70 hover:bg-slate-800 text-xs font-medium text-slate-200 disabled:opacity-40"
          >
            {cancelLabel || l('取消', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm()}
            className={`px-4 py-2 rounded-xl text-xs font-medium shadow-lg inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors ${confirmClass}`}
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {confirmLabel || l('确认', 'Confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
