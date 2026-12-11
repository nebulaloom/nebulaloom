import { useEffect, useRef, useState } from 'react';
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
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative inline-block ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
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

      {open && (
        <div
          className={`absolute ${
            align === 'left' ? 'left-0' : 'right-0'
          } mt-1.5 w-60 max-h-80 overflow-y-auto rounded-xl border border-slate-700/90 bg-slate-900 shadow-2xl p-1.5 z-[120]`}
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
        </div>
      )}
    </div>
  );
}
