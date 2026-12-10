import { useState } from 'react';
import {
  Building2,
  Clock,
  Eye,
  FileText,
  Globe,
  History,
  Lock,
  Users,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { DocShareScope } from './DocShareModal';

export interface DocCreatorInfo {
  id: string;
  name: string;
  createdAt: string;
}

export interface DocContributorInfo {
  authorId: string;
  authorName: string;
  editCount: number;
  latestVersion: number;
  firstEditedAt: string;
  lastEditedAt: string;
}

export interface DocStatsInfo {
  docType: 'richtext' | 'sheet' | 'pdf';
  charCount: number;
  readMinutes: number;
  sheetCount: number;
  filledCells: number;
}

const AVATAR_GRADIENTS = [
  'from-indigo-500 to-violet-600',
  'from-emerald-500 to-teal-600',
  'from-sky-500 to-blue-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-cyan-500 to-indigo-600',
];

function avatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length]!;
}

function initials(name: string): string {
  const s = name.trim();
  if (!s) return '?';
  if (/[\u4e00-\u9fff]/.test(s)) return s.slice(-2);
  return s.slice(0, 2).toUpperCase();
}

export function formatDocTimestamp(iso: string | undefined, locale: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = d.getFullYear();
  const m = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hh = pad(d.getHours());
  const mm = pad(d.getMinutes());
  return locale === 'en' ? `${y}-${m}-${day} ${hh}:${mm}` : `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatRelativeTime(iso: string | undefined, l: (zh: string, en: string) => string): string {
  if (!iso) return '—';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return l('刚刚', 'just now');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return l(`${diffMin} 分钟前`, `${diffMin}m ago`);
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return l(`${diffHr} 小时前`, `${diffHr}h ago`);
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return l(`${diffDay} 天前`, `${diffDay}d ago`);
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function DocMetadataFooter({
  version,
  totalRevisions,
  dirty,
  createdAt,
  updatedAt,
  updatedByName,
  spaceName,
  sourceFilename,
  shareScope = 'org_edit',
  creator,
  contributors,
  stats,
  onOpenHistory,
  onOpenShare,
}: {
  version: number;
  totalRevisions: number;
  dirty: boolean;
  createdAt: string;
  updatedAt: string;
  updatedByName: string;
  spaceName?: string;
  sourceFilename?: string | null;
  shareScope?: DocShareScope;
  creator: DocCreatorInfo | null;
  contributors: DocContributorInfo[];
  stats: DocStatsInfo | null;
  onOpenHistory: () => void;
  onOpenShare: () => void;
}) {
  const { locale, l } = useI18n();
  const [infoOpen, setInfoOpen] = useState(false);

  const visibleContributors = contributors.slice(0, 5);
  const overflowCount = Math.max(0, contributors.length - visibleContributors.length);
  const creatorName = creator?.name || updatedByName || '—';

  const scopeMeta =
    shareScope === 'public_view'
      ? { label: l('公开只读', 'Public'), Icon: Globe, cls: 'text-emerald-400' }
      : shareScope === 'restricted'
        ? { label: l('仅协作者', 'Restricted'), Icon: Lock, cls: 'text-amber-400' }
        : shareScope === 'org_view'
          ? { label: l('组织只读', 'Org View'), Icon: Eye, cls: 'text-sky-400' }
          : { label: l('组织协同', 'Org Edit'), Icon: Building2, cls: 'text-indigo-400' };
  const ScopeIcon = scopeMeta.Icon;

  return (
    <footer className="relative px-3 md:px-4 py-1.5 border-t border-slate-800 bg-slate-900/80 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 shrink-0 min-w-0">
      {/* Left: Save State, Version, Update & Create Timestamps */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
        <button
          type="button"
          onClick={onOpenHistory}
          title={l('点击查看全部历史版本与回滚', 'View revision history & restore')}
          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-slate-950/70 hover:bg-slate-800 border border-slate-800 text-slate-200 cursor-pointer whitespace-nowrap shrink-0 transition"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              dirty ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'
            }`}
          />
          <History className="w-3 h-3 text-indigo-400 shrink-0" />
          <span className="font-mono font-semibold text-indigo-300">v{version}</span>
          <span className="text-slate-500">·</span>
          <span className="text-slate-400">
            {dirty
              ? l('有未保存修改', 'Unsaved changes')
              : l(`共 ${Math.max(totalRevisions, version)} 版`, `${Math.max(totalRevisions, version)} rev`)}
          </span>
        </button>

        <span
          className="inline-flex items-center gap-1 text-slate-400 truncate max-w-[260px]"
          title={`${l('最后修改人：', 'Last edited by ')}${updatedByName} · ${formatDocTimestamp(updatedAt, locale)}`}
        >
          <Clock className="w-3 h-3 text-slate-500 shrink-0" />
          <span className="truncate">
            {l('更新于', 'Updated')} {formatRelativeTime(updatedAt, l)}
            <span className="text-slate-500"> · {updatedByName}</span>
          </span>
        </span>

        <span
          className="hidden xl:inline-flex items-center gap-1 text-slate-500 whitespace-nowrap"
          title={`${l('创建者：', 'Created by ')}${creatorName} · ${formatDocTimestamp(creator?.createdAt ?? createdAt, locale)}`}
        >
          <span>
            {l('创建：', 'Created ')}
            {creatorName} ({formatDocTimestamp(creator?.createdAt ?? createdAt, locale)})
          </span>
        </span>
      </div>

      {/* Right: Contributors Avatar Stack, Word/Sheet Stats & Access Scope */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 shrink-0">
        {/* Contributors Trigger + Upward Popover */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setInfoOpen((v) => !v)}
            title={l('点击查看文档全部修改人与详细信息', 'Click to view all contributors & document details')}
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border transition cursor-pointer whitespace-nowrap ${
              infoOpen
                ? 'bg-indigo-600/20 border-indigo-500/40 text-indigo-300'
                : 'bg-slate-950/60 hover:bg-slate-800 border-slate-800 text-slate-300'
            }`}
          >
            <Users className="w-3 h-3 text-indigo-400 shrink-0" />
            <span>{l('修改人', 'Editors')}</span>
            <div className="flex items-center -space-x-1.5 ml-0.5">
              {visibleContributors.map((c) => (
                <span
                  key={c.authorId}
                  title={`${c.authorName} · ${l(`修改 ${c.editCount} 次`, `${c.editCount} edit(s)`)} · v${c.latestVersion}`}
                  className={`keep-white w-4 h-4 rounded-full bg-gradient-to-br ${avatarTone(c.authorId)} ring-1 ring-slate-900 text-[8px] font-bold text-white flex items-center justify-center shrink-0`}
                >
                  {initials(c.authorName).slice(0, 1)}
                </span>
              ))}
              {overflowCount > 0 && (
                <span className="w-4 h-4 rounded-full bg-slate-700 ring-1 ring-slate-900 text-[8px] font-mono text-slate-200 flex items-center justify-center">
                  +{overflowCount}
                </span>
              )}
            </div>
            <span className="hidden lg:inline text-slate-400 truncate max-w-[140px]">
              {contributors
                .slice(0, 2)
                .map((c) => c.authorName)
                .join('、')}
              {contributors.length > 2 ? ` ${l(`等 ${contributors.length} 人`, `+${contributors.length - 2}`)}` : ''}
            </span>
          </button>

          {infoOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setInfoOpen(false)} />
              <div className="fixed right-4 bottom-12 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden text-xs">
                <div className="px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2 bg-slate-950/60">
                  <span className="font-semibold text-white flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-indigo-400" />
                    {l('文档管理信息与修改人', 'Document Info & Contributors')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setInfoOpen(false)}
                    className="p-0.5 rounded text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Metadata Summary */}
                <div className="p-3.5 space-y-2 border-b border-slate-800 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">{l('当前版本', 'Current Version')}</span>
                    <span className="font-mono text-indigo-300 font-semibold">
                      v{version}（{l(`共 ${Math.max(totalRevisions, version)} 次修订`, `${Math.max(totalRevisions, version)} revisions`)}）
                    </span>
                  </div>
                  {spaceName && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">{l('所属知识空间', 'Space')}</span>
                      <span className="text-slate-200 truncate max-w-[180px]">{spaceName}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">{l('文档创建者', 'Created By')}</span>
                    <span className="text-slate-200">
                      {creatorName} · {formatDocTimestamp(creator?.createdAt ?? createdAt, locale)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400">{l('最近更新', 'Last Updated')}</span>
                    <span className="text-slate-200">
                      {updatedByName} · {formatDocTimestamp(updatedAt, locale)}
                    </span>
                  </div>
                </div>

                {/* Full Contributors List */}
                <div className="p-3.5 space-y-2">
                  <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
                    <span>{l(`历史修改人（${contributors.length} 人）`, `Contributors (${contributors.length})`)}</span>
                    <span className="text-[10px] font-normal text-slate-500">
                      {l('按最近修改排序', 'Most recent first')}
                    </span>
                  </div>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                    {contributors.map((c) => {
                      const isCreator = creator?.id === c.authorId;
                      return (
                        <div
                          key={c.authorId}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800/80"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`keep-white w-6 h-6 rounded-lg bg-gradient-to-br ${avatarTone(c.authorId)} text-[10px] font-bold text-white flex items-center justify-center shrink-0`}
                            >
                              {initials(c.authorName)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs font-medium text-white truncate">
                                  {c.authorName}
                                </span>
                                {isCreator && (
                                  <span className="px-1 py-0.2 rounded bg-indigo-500/20 text-indigo-300 text-[9px] shrink-0">
                                    {l('创建者', 'Author')}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {formatDocTimestamp(c.lastEditedAt, locale)}
                              </div>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-[10px] font-mono text-emerald-400">
                              {l(`${c.editCount} 次修改`, `${c.editCount} edits`)}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500">v{c.latestVersion}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="px-3.5 py-2 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setInfoOpen(false);
                      onOpenShare();
                    }}
                    className="text-[11px] text-slate-300 hover:text-white cursor-pointer"
                  >
                    {l('管理分享权限', 'Permissions')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setInfoOpen(false);
                      onOpenHistory();
                    }}
                    className="text-[11px] text-indigo-400 hover:underline font-medium cursor-pointer"
                  >
                    {l('查看完整历史快照 →', 'Full Revision History →')}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Content Metrics */}
        {stats && (
          <span className="hidden md:inline text-slate-500 whitespace-nowrap">
            {stats.docType === 'sheet'
              ? l(
                  `${stats.sheetCount} 工作表 · ${stats.filledCells} 单元格`,
                  `${stats.sheetCount} sheet(s) · ${stats.filledCells} cells`
                )
              : stats.docType === 'pdf'
                ? sourceFilename || 'PDF'
                : l(
                    `${stats.charCount} 字 · 约 ${stats.readMinutes} 分钟`,
                    `${stats.charCount} words · ~${stats.readMinutes} min`
                  )}
          </span>
        )}

        {/* Clickable Access Scope Pill */}
        <button
          type="button"
          onClick={onOpenShare}
          title={l('点击修改分享与访问权限', 'Click to manage share & access permissions')}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950/60 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer whitespace-nowrap shrink-0 transition"
        >
          <ScopeIcon className={`w-3 h-3 ${scopeMeta.cls} shrink-0`} />
          <span>{scopeMeta.label}</span>
        </button>
      </div>
    </footer>
  );
}
