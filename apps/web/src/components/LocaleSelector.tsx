import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Globe } from 'lucide-react';
import { LOCALE_OPTIONS, useI18n } from '../i18n';

export function LocaleSelector({
  align = 'right',
  compact = false,
  className = '',
}: {
  align?: 'left' | 'right';
  compact?: boolean;
  className?: string;
}) {
  const { locale, localeOption, setLocale, l } = useI18n();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);

  const updatePosition = () => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = 240; // w-60
    const pad = 8;
    const rawLeft = align === 'left' ? rect.left : rect.right - menuWidth;
    const left = Math.max(pad, Math.min(rawLeft, window.innerWidth - menuWidth - pad));
    const top = Math.min(rect.bottom + 6, window.innerHeight - 160);
    const maxHeight = Math.max(180, Math.min(340, window.innerHeight - top - 12));
    setMenuPos({ top, left, maxHeight });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onResizeOrScroll = () => updatePosition();
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [open, align]);

  return (
    <div className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="listbox"
        title={l('切换界面语言', 'Switch Language')}
        className={`inline-flex items-center gap-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-slate-200 cursor-pointer transition ${
          compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-xs'
        }`}
      >
        <Globe className={compact ? 'w-3 h-3 text-indigo-400 shrink-0' : 'w-3.5 h-3.5 text-indigo-400 shrink-0'} />
        <span className="font-medium whitespace-nowrap">
          {compact ? localeOption.shortCode : localeOption.nativeName}
        </span>
        <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
      </button>

      {open &&
        menuPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: 'fixed',
              top: menuPos.top,
              left: menuPos.left,
              maxHeight: menuPos.maxHeight,
            }}
            className="w-60 overflow-y-auto rounded-xl border border-slate-700/90 bg-slate-900 shadow-2xl p-1.5 z-[200]"
          >
            <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {l('语言与地区', 'Language & Region')}
            </div>
            {LOCALE_OPTIONS.map((opt) => {
              const active = opt.code === locale;
              return (
                <button
                  key={opt.code}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    setLocale(opt.code);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition cursor-pointer ${
                    active
                      ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/35'
                      : 'text-slate-200 hover:bg-slate-800 border border-transparent'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium flex items-center gap-1.5">
                      <span>{opt.nativeName}</span>
                      {opt.brandName !== 'NebulaLoom' && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-300">
                          {opt.brandName}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-500 truncate">{opt.region}</div>
                  </div>
                  {active && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}
