import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FileType2,
  Globe,
  Loader2,
  Moon,
  Printer,
  Sun,
} from 'lucide-react';
import { resolveApiUrl } from '../lib/server-connection';
import { markdownToHtml, needsMarkdownReRender, sanitizeDocHtml } from '../lib/doc-markdown';
import { enhanceDocRichElements } from '../lib/doc-rich-enhancer';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';
import {
  formatDocTimestamp,
  type DocContributorInfo,
  type DocCreatorInfo,
  type DocStatsInfo,
} from '../components/DocMetadataFooter';
import { NebulaLoomLogo } from '../components/NebulaLoomLogo';
import { evaluateSheetCell, type SpreadsheetWorkbook } from '../components/SpreadsheetEditor';

interface PublicDocData {
  id: string;
  title: string;
  docType: 'richtext' | 'sheet' | 'pdf';
  contentMd: string;
  contentHtml: string | null;
  contentJson: SpreadsheetWorkbook | null;
  sourceFilename: string | null;
  previewUrl: string | null;
  version: number;
  createdAt?: string;
  updatedByName: string;
  updatedAt: string;
  creator?: DocCreatorInfo;
  contributors?: DocContributorInfo[];
  totalRevisions?: number;
  stats?: DocStatsInfo;
}

export function PublicSharedDocView({ token }: { token: string }) {
  const { l, locale, localizeText } = useI18n();
  const { effectiveTheme, cycleQuickTheme } = useTheme();
  const [doc, setDoc] = useState<PublicDocData | null>(null);
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const articleRef = useRef<HTMLDivElement | null>(null);

  const renderedPublicHtml =
    doc && doc.docType === 'richtext'
      ? sanitizeDocHtml(
          !doc.contentHtml?.trim() || needsMarkdownReRender(doc.contentMd, doc.contentHtml)
            ? markdownToHtml(doc.contentMd || '')
            : doc.contentHtml
        )
      : '';

  useEffect(() => {
    if (!articleRef.current || !renderedPublicHtml) return;
    const signal = { cancelled: false };
    void enhanceDocRichElements(articleRef.current, {
      theme: effectiveTheme === 'light' || effectiveTheme === 'warm' ? 'light' : 'dark',
      signal,
    });
    return () => {
      signal.cancelled = true;
    };
  }, [renderedPublicHtml, effectiveTheme]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    fetch(resolveApiUrl(`/api/docs/public/${encodeURIComponent(token)}`))
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as { doc?: PublicDocData; error?: string };
        if (!res.ok || !data.doc) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        if (alive) {
          setDoc(data.doc);
          setActiveSheetIdx(data.doc.contentJson?.activeSheet ?? 0);
        }
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [token]);

  const sheets = doc?.contentJson?.sheets ?? [];
  const currentSheet = sheets[activeSheetIdx] ?? sheets[0];

  return (
    <div className="min-h-[100dvh] bg-slate-950 text-slate-100 flex flex-col">
      {/* Minimal Brand Header */}
      <header className="h-14 px-4 sm:px-6 border-b border-slate-800 bg-slate-900/85 backdrop-blur flex items-center justify-between gap-3 sticky top-0 z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <a href="/" className="flex items-center gap-2 shrink-0">
            <NebulaLoomLogo size={30} />
            <span className="text-sm font-bold text-white hidden sm:inline">NebulaLoom</span>
          </a>
          <span className="text-slate-700">/</span>
          <div className="flex items-center gap-1.5 min-w-0">
            {doc?.docType === 'sheet' ? (
              <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : doc?.docType === 'pdf' ? (
              <FileType2 className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <FileText className="w-4 h-4 text-indigo-400 shrink-0" />
            )}
            <span className="text-sm font-semibold text-white truncate">
              {doc?.title ? localizeText(doc.title) : l('公开分享文档', 'Shared Document')}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] text-emerald-300">
            <Globe className="w-3 h-3" /> {l('公开只读', 'Public Read-Only')}
          </span>
          {doc?.docType === 'richtext' && (
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> {l('打印', 'Print')}
            </button>
          )}
          <button
            type="button"
            onClick={cycleQuickTheme}
            title={l('切换主题', 'Switch Theme')}
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
          >
            {effectiveTheme === 'light' || effectiveTheme === 'warm' ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4 text-indigo-400" />
            )}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex flex-col">
        {loading ? (
          <div className="flex-1 flex items-center justify-center gap-2 text-sm text-slate-400 p-8">
            <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
            {l('正在加载公开分享文档...', 'Loading shared document...')}
          </div>
        ) : error || !doc ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md w-full rounded-2xl border border-rose-500/30 bg-slate-900/80 p-6 text-center space-y-3">
              <AlertCircle className="w-10 h-10 text-rose-400 mx-auto" />
              <div className="text-base font-bold text-white">
                {l('无法打开此分享文档', 'Unable to open shared document')}
              </div>
              <p className="text-xs text-slate-400">{error || l('分享链接无效或已被关闭', 'Invalid or revoked share link')}</p>
              <a
                href="/"
                className="keep-white inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white"
              >
                {l('返回 NebulaLoom 工作台', 'Go to NebulaLoom')}
              </a>
            </div>
          </div>
        ) : doc.docType === 'pdf' ? (
          <div className="flex-1 flex flex-col min-h-[75vh]">
            <div className="px-4 py-2 border-b border-slate-800 bg-slate-900/50 flex items-center justify-between text-xs text-slate-400">
              <span>
                v{doc.version} · {l('更新者：', 'Updated by ')}{localizeText(doc.updatedByName)}
              </span>
              {doc.previewUrl && (
                <a
                  href={resolveApiUrl(doc.previewUrl)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-indigo-400 hover:underline"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> {l('新标签打开原 PDF', 'Open PDF')}
                </a>
              )}
            </div>
            {doc.previewUrl ? (
              <iframe
                title={localizeText(doc.title)}
                src={resolveApiUrl(doc.previewUrl)}
                className="flex-1 w-full min-h-[80vh] border-0 bg-slate-900"
              />
            ) : null}
          </div>
        ) : doc.docType === 'sheet' && currentSheet ? (
          <div className="max-w-6xl w-full mx-auto p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <div className="flex flex-wrap gap-1.5">
                {sheets.map((sh, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setActiveSheetIdx(idx)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                      idx === activeSheetIdx
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-900 border border-slate-800 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {sh.name}
                  </button>
                ))}
              </div>
              <span>
                v{doc.version} · {localizeText(doc.updatedByName)} · {new Date(doc.updatedAt).toLocaleString()}
              </span>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-x-auto shadow-xl">
              <table className="w-full border-collapse text-xs">
                <tbody>
                  {currentSheet.rows.map((row, rIdx) => {
                    if (row.every((cell) => !cell?.trim())) return null;
                    return (
                      <tr
                        key={rIdx}
                        className={
                          rIdx === 0
                            ? 'bg-indigo-500/15 font-semibold text-white'
                            : 'border-t border-slate-800/80 hover:bg-slate-800/30'
                        }
                      >
                        {row.map((cell, cIdx) => {
                          const evaluated = evaluateSheetCell(currentSheet.rows, rIdx, cIdx);
                          const isFormula = (cell ?? '').trim().startsWith('=');
                          return (
                            <td
                              key={cIdx}
                              title={isFormula ? cell : undefined}
                              className={`px-3 py-2 border-r border-slate-800/60 whitespace-nowrap ${
                                isFormula ? 'text-emerald-400 font-medium' : 'text-slate-200'
                              }`}
                            >
                              {evaluated}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="max-w-4xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-10">
            <article className="rounded-2xl border border-slate-800 bg-slate-900/60 px-6 sm:px-10 py-8 shadow-xl space-y-6">
              <div className="border-b border-slate-800 pb-4 space-y-1.5">
                <h1 className="text-2xl font-bold text-white">{localizeText(doc.title)}</h1>
                <div className="text-xs text-slate-400">
                  v{doc.version} · {l('最后更新：', 'Updated by ')}{localizeText(doc.updatedByName)} ·{' '}
                  {new Date(doc.updatedAt).toLocaleString()}
                </div>
              </div>
              <div
                ref={articleRef}
                className="nebulaloom-doc-editor text-slate-200 text-[15px] leading-7"
                dangerouslySetInnerHTML={{
                  __html: renderedPublicHtml,
                }}
              />
              <div className="pt-5 border-t border-slate-800 space-y-2 text-xs text-slate-400">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono text-[11px] px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                    v{doc.version} · {l(`共 ${doc.totalRevisions ?? doc.version} 次修订`, `${doc.totalRevisions ?? doc.version} revisions`)}
                  </span>
                  {doc.creator && (
                    <span>
                      {l('创建者：', 'Author: ')}
                      <strong className="text-slate-200 font-medium">{localizeText(doc.creator.name)}</strong> (
                      {formatDocTimestamp(doc.creator.createdAt, locale)})
                    </span>
                  )}
                  <span>
                    {l('最后更新：', 'Updated: ')}
                    <strong className="text-slate-200 font-medium">{localizeText(doc.updatedByName)}</strong> (
                    {formatDocTimestamp(doc.updatedAt, locale)})
                  </span>
                  {doc.stats && doc.stats.charCount > 0 && (
                    <span className="text-slate-500">
                      {l(`约 ${doc.stats.charCount} 字`, `${doc.stats.charCount} words`)}
                    </span>
                  )}
                </div>
                {doc.contributors && doc.contributors.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-slate-500">
                      {l(`参与修改人（${doc.contributors.length} 人）：`, `Contributors (${doc.contributors.length}):`)}
                    </span>
                    {doc.contributors.map((c) => (
                      <span
                        key={c.authorId}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-950/80 border border-slate-800 text-slate-300"
                      >
                        <span>{localizeText(c.authorName)}</span>
                        <span className="text-[10px] font-mono text-slate-500">
                          {l(`${c.editCount}次`, `${c.editCount} edits`)}
                        </span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </article>
          </div>
        )}
      </main>
    </div>
  );
}
