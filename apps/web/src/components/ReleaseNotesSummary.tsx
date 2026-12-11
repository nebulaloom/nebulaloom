import { Sparkles } from 'lucide-react';
import { getIntlLocaleTag, useI18n, type Locale } from '../i18n';
import { formatBytes, parseReleaseNotesSummary } from '../lib/desktop-updater';

function formatReleaseDate(iso?: string, locale: Locale = 'zh-CN'): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  try {
    return dt.toLocaleDateString(getIntlLocaleTag(locale), {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return null;
  }
}

/**
 * Structured, scrollable "What's New / 更新摘要" box shared by the auto-popping
 * update prompt, pre-login update strip, and Settings update panel.
 */
export function ReleaseNotesSummary({
  notes,
  publishedAt,
  packageSize,
  platformKind = 'desktop',
  compact = false,
}: {
  notes?: string | null;
  publishedAt?: string;
  packageSize?: number;
  platformKind?: 'desktop' | 'android' | 'web';
  compact?: boolean;
}) {
  const { locale, l } = useI18n();
  const items = parseReleaseNotesSummary(notes);
  const dateText = formatReleaseDate(publishedAt, locale);
  const sizeText = packageSize && packageSize > 0 ? formatBytes(packageSize) : null;

  const fallbackText =
    platformKind === 'android'
      ? l(
          '包含体验优化与问题修复，支持应用内直接下载并完成 SHA-256 校验安装。',
          'Includes improvements and fixes with SHA-256 verified in-app APK install.'
        )
      : l(
          '包含体验优化与功能更新，支持应用内 Ed25519 加密验签一键升级。',
          'Includes improvements and fixes with Ed25519-verified in-app update.'
        );

  return (
    <div
      className={`rounded-xl border border-slate-800/80 bg-slate-950/60 ${
        compact ? 'px-2.5 py-2 space-y-1' : 'px-3 py-2.5 space-y-1.5'
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-[10px] font-semibold text-slate-400">
        <span className="inline-flex items-center gap-1 text-indigo-300">
          <Sparkles className="w-3 h-3 shrink-0" />
          {l('更新摘要', "What's New")}
        </span>
        {(dateText || sizeText) && (
          <span className="font-mono text-slate-500 truncate">
            {[dateText, sizeText].filter(Boolean).join(' · ')}
          </span>
        )}
      </div>

      {items.length > 0 ? (
        <ul
          className={`space-y-1 overflow-y-auto pr-1 text-[11px] text-slate-200 leading-relaxed ${
            compact ? 'max-h-28' : 'max-h-44'
          }`}
        >
          {items.map((line, idx) => (
            <li key={`${idx}-${line.slice(0, 16)}`} className="flex items-start gap-1.5">
              <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-indigo-400 shrink-0" />
              <span className="min-w-0 break-words">{line}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[11px] text-slate-300 leading-relaxed">{fallbackText}</p>
      )}
    </div>
  );
}
