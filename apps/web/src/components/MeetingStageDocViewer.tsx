import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  ExternalLink,
  Eye,
  FolderOpen,
  Loader2,
  Presentation,
  Square,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { invokePluginAction, resolveMediaUrl } from '../api';
import { markdownToHtml, needsMarkdownReRender, sanitizeDocHtml } from '../lib/doc-markdown';
import { enhanceDocRichElements } from '../lib/doc-rich-enhancer';
import { useI18n } from '../i18n';
import { evaluateSheetCell, type SpreadsheetWorkbook } from './SpreadsheetEditor';
import { MeetingFileKindIcon, type MeetingStagePresentation } from './MeetingFilesDrawer';

interface StageDocPayload {
  id: string;
  title: string;
  docType: 'richtext' | 'sheet' | 'pdf';
  contentMd: string;
  contentHtml: string | null;
  contentJson: SpreadsheetWorkbook | null;
  sourceBlobId: string | null;
  sourceFilename: string | null;
  previewUrl: string | null;
  version: number;
  updatedByName: string;
  updatedAt: string;
}

const ZOOM_STEPS = [0.75, 1, 1.25, 1.5, 2];

function isTextPreviewable(mimeType?: string | null, title?: string | null): boolean {
  const mime = (mimeType ?? '').toLowerCase();
  const name = (title ?? '').toLowerCase();
  if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') {
    return true;
  }
  return /\.(txt|md|markdown|json|csv|log|yml|yaml|xml|ts|tsx|js|jsx|py|sh|sql)$/.test(name);
}

export function MeetingStageDocViewer({
  stage,
  currentUserId,
  isHost,
  onSync,
  onStop,
  onOpenDrawer,
}: {
  stage: MeetingStagePresentation;
  currentUserId?: string;
  isHost: boolean;
  onSync: (patch: { page?: number; scrollPct?: number; sheetIndex?: number; zoom?: number }) => void;
  onStop: () => void;
  onOpenDrawer: () => void;
}) {
  const { l } = useI18n();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollSyncTimerRef = useRef<number | null>(null);
  const programmaticScrollRef = useRef(false);

  const isPresenter = Boolean(currentUserId && stage.presenterId === currentUserId);
  const canStop = isPresenter || isHost;

  // Follow Mode for viewers (default true -> automatically follows presenter's page/sheet/scroll/zoom)
  const [followPresenter, setFollowPresenter] = useState(true);
  const [localPage, setLocalPage] = useState(stage.page || 1);
  const [localSheetIdx, setLocalSheetIdx] = useState(stage.sheetIndex || 0);
  const [localZoom, setLocalZoom] = useState(stage.zoom || 1);

  // Loaded Knowledge Base Doc or Text File preview
  const [docData, setDocData] = useState<StageDocPayload | null>(null);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const docBodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!docBodyRef.current) return;
    const signal = { cancelled: false };
    void enhanceDocRichElements(docBodyRef.current, { theme: 'dark', signal });
    return () => {
      signal.cancelled = true;
    };
  }, [docData, textPreview]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  // Reset follow mode & local state when switching to a different file on stage
  useEffect(() => {
    setFollowPresenter(true);
    setLocalPage(stage.page || 1);
    setLocalSheetIdx(stage.sheetIndex || 0);
    setLocalZoom(stage.zoom || 1);
  }, [stage.fileId]);

  // Keep viewer synced when followPresenter is active
  useEffect(() => {
    if (isPresenter || !followPresenter) return;
    setLocalPage(stage.page || 1);
    setLocalSheetIdx(stage.sheetIndex || 0);
    setLocalZoom(stage.zoom || 1);

    const el = scrollContainerRef.current;
    if (el && typeof stage.scrollPct === 'number') {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const targetTop = Math.round(maxScroll * Math.min(1, Math.max(0, stage.scrollPct)));
      if (Math.abs(el.scrollTop - targetTop) > 12) {
        programmaticScrollRef.current = true;
        el.scrollTo({ top: targetTop, behavior: 'smooth' });
        window.setTimeout(() => {
          programmaticScrollRef.current = false;
        }, 350);
      }
    }
  }, [stage.page, stage.sheetIndex, stage.zoom, stage.scrollPct, isPresenter, followPresenter]);

  // Fetch Knowledge Base doc content or plain-text file preview
  useEffect(() => {
    let alive = true;
    setDocData(null);
    setTextPreview(null);
    setLoadError('');

    if (stage.sourceKind === 'doc' && stage.docId) {
      setLoading(true);
      void invokePluginAction<{ doc?: StageDocPayload }>('official.docs', 'get_doc', {
        docId: stage.docId,
      })
        .then((res) => {
          if (!alive) return;
          if (!res.result.doc) {
            setLoadError(l('无法读取该知识库文档（可能无访问权限或已删除）', 'Unable to load document'));
            return;
          }
          setDocData(res.result.doc);
        })
        .catch((err) => {
          if (alive) {
            setLoadError(err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    } else if (
      stage.sourceKind === 'upload' &&
      stage.storageFileId &&
      stage.fileKind === 'file' &&
      isTextPreviewable(stage.mimeType, stage.title)
    ) {
      const url = resolveMediaUrl(`/api/storage/files/${encodeURIComponent(stage.storageFileId)}`);
      setLoading(true);
      void fetch(url, { credentials: 'include' })
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return (await r.text()).slice(0, 120_000);
        })
        .then((txt) => {
          if (alive) setTextPreview(txt);
        })
        .catch(() => {
          // Non-fatal: fall back to clean download card
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }

    return () => {
      alive = false;
    };
  }, [stage.fileId, stage.sourceKind, stage.docId, stage.storageFileId, stage.fileKind]);

  useEffect(() => {
    return () => {
      if (scrollSyncTimerRef.current !== null) {
        window.clearTimeout(scrollSyncTimerRef.current);
      }
    };
  }, []);

  const displayPage = isPresenter ? localPage : followPresenter ? stage.page : localPage;
  const displaySheetIdx = isPresenter
    ? localSheetIdx
    : followPresenter
      ? stage.sheetIndex
      : localSheetIdx;
  const displayZoom = isPresenter ? localZoom : followPresenter ? stage.zoom : localZoom;

  const updatePage = (next: number) => {
    const clamped = Math.max(1, next);
    setLocalPage(clamped);
    if (isPresenter) {
      onSync({ page: clamped });
    } else {
      setFollowPresenter(false);
    }
  };

  const updateSheetIdx = (idx: number) => {
    setLocalSheetIdx(idx);
    if (isPresenter) {
      onSync({ sheetIndex: idx, scrollPct: 0 });
    } else {
      setFollowPresenter(false);
    }
  };

  const stepZoom = (delta: number) => {
    const currentIdx = ZOOM_STEPS.findIndex((z) => Math.abs(z - displayZoom) < 0.05);
    const nextIdx = Math.min(
      ZOOM_STEPS.length - 1,
      Math.max(0, (currentIdx === -1 ? 1 : currentIdx) + delta)
    );
    const nextZoom = ZOOM_STEPS[nextIdx]!;
    setLocalZoom(nextZoom);
    if (isPresenter) {
      onSync({ zoom: nextZoom });
    } else {
      setFollowPresenter(false);
    }
  };

  const handleSnapBackToPresenter = () => {
    setFollowPresenter(true);
    setLocalPage(stage.page || 1);
    setLocalSheetIdx(stage.sheetIndex || 0);
    setLocalZoom(stage.zoom || 1);
    const el = scrollContainerRef.current;
    if (el) {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTo({
        top: Math.round(maxScroll * Math.min(1, Math.max(0, stage.scrollPct || 0))),
        behavior: 'smooth',
      });
    }
  };

  const handleScroll = () => {
    if (!isPresenter || programmaticScrollRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) return;
    const pct = Math.min(1, Math.max(0, el.scrollTop / maxScroll));
    if (scrollSyncTimerRef.current !== null) {
      window.clearTimeout(scrollSyncTimerRef.current);
    }
    scrollSyncTimerRef.current = window.setTimeout(() => {
      scrollSyncTimerRef.current = null;
      onSync({ scrollPct: Number(pct.toFixed(4)) });
    }, 280);
  };

  const directFileUrl = useMemo(() => {
    if (stage.sourceKind === 'upload' && stage.storageFileId) {
      return resolveMediaUrl(`/api/storage/files/${encodeURIComponent(stage.storageFileId)}`);
    }
    if (stage.sourceKind === 'doc' && docData?.docType === 'pdf') {
      if (docData.previewUrl) return resolveMediaUrl(docData.previewUrl);
      if (docData.sourceBlobId) {
        return resolveMediaUrl(`/api/storage/files/${encodeURIComponent(docData.sourceBlobId)}`);
      }
    }
    return '';
  }, [stage.sourceKind, stage.storageFileId, docData]);

  const effectiveKind = useMemo(() => {
    if (stage.sourceKind === 'doc' && docData) {
      return docData.docType === 'sheet'
        ? 'sheet'
        : docData.docType === 'pdf'
          ? 'pdf'
          : 'doc';
    }
    return stage.fileKind;
  }, [stage.sourceKind, stage.fileKind, docData]);

  const sheets = docData?.contentJson?.sheets ?? [];
  const currentSheet = sheets[displaySheetIdx] ?? sheets[0] ?? null;

  const showZoomControls =
    effectiveKind === 'pdf' || effectiveKind === 'image' || effectiveKind === 'doc';

  return (
    <div className="flex-1 flex flex-col rounded-2xl border border-emerald-500/40 bg-slate-900/95 overflow-hidden min-h-[300px] shadow-2xl">
      {/* Top Presenter & Follow Control Bar */}
      <div className="px-3 sm:px-4 py-2 border-b border-slate-800 bg-slate-950/90 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-semibold text-emerald-300 shrink-0">
            <Presentation className="w-3.5 h-3.5" />
            <span>{isPresenter ? l('我正在演示', 'Presenting') : `${stage.presenterName}`}</span>
          </span>
          <MeetingFileKindIcon kind={effectiveKind} className="w-4 h-4 shrink-0" />
          <span className="text-xs sm:text-sm font-semibold text-white truncate max-w-[180px] sm:max-w-xs">
            {stage.title}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* PDF Page Controls */}
          {effectiveKind === 'pdf' && (
            <div className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-200">
              <button
                type="button"
                disabled={displayPage <= 1}
                onClick={() => updatePage(displayPage - 1)}
                className="p-1 rounded hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
                title={l('上一页', 'Previous page')}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-1.5 font-mono text-[11px] tabular-nums">
                {l(`第 ${displayPage} 页`, `P.${displayPage}`)}
              </span>
              <button
                type="button"
                onClick={() => updatePage(displayPage + 1)}
                className="p-1 rounded hover:bg-slate-800 cursor-pointer"
                title={l('下一页', 'Next page')}
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Zoom Controls */}
          {showZoomControls && (
            <div className="hidden sm:inline-flex items-center gap-0.5 px-1 py-0.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-200">
              <button
                type="button"
                onClick={() => stepZoom(-1)}
                className="p-1 rounded hover:bg-slate-800 cursor-pointer"
                title={l('缩小', 'Zoom out')}
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="px-1 font-mono text-[11px] tabular-nums w-10 text-center">
                {Math.round(displayZoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => stepZoom(1)}
                className="p-1 rounded hover:bg-slate-800 cursor-pointer"
                title={l('放大', 'Zoom in')}
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Viewer Follow Mode Pill */}
          {!isPresenter && (
            followPresenter ? (
              <button
                type="button"
                onClick={() => setFollowPresenter(false)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-[11px] font-medium text-emerald-300 cursor-pointer"
                title={l('当前自动跟随主讲人滚动与翻页，点击切为自由浏览', 'Following presenter — click to browse freely')}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>{l('跟随主讲人', 'Following')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSnapBackToPresenter}
                className="keep-white inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-[11px] font-semibold text-slate-950 cursor-pointer"
              >
                <Compass className="w-3.5 h-3.5" />
                <span>{l('回到主讲位置', 'Sync to Presenter')}</span>
              </button>
            )
          )}

          {/* Open / Download Link */}
          {directFileUrl && (
            <a
              href={directFileUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200"
              title={l('新窗口打开原文件', 'Open original file')}
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span className="hidden md:inline">{l('原文件', 'Open')}</span>
            </a>
          )}

          {/* Switch File Button */}
          <button
            type="button"
            onClick={onOpenDrawer}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
            title={l('切换会议共享文件', 'Switch shared file')}
          >
            <FolderOpen className="w-3.5 h-3.5 text-indigo-300" />
            <span className="hidden sm:inline">{l('切换文件', 'Files')}</span>
          </button>

          {/* Stop Presentation */}
          {canStop && (
            <button
              type="button"
              onClick={onStop}
              className="keep-white inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-[11px] font-semibold text-white cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>{l('结束演示', 'Stop')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Viewer Canvas */}
      <div className="flex-1 min-h-0 flex flex-col relative bg-slate-950/60">
        {loading ? (
          <div className="flex-1 flex items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
            <span>{l('正在加载演示文件...', 'Loading presentation...')}</span>
          </div>
        ) : loadError ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-2.5">
            <AlertCircle className="w-8 h-8 text-rose-400" />
            <div className="text-sm font-semibold text-white">{l('文件加载失败', 'Failed to load file')}</div>
            <p className="text-xs text-slate-400 max-w-md">{loadError}</p>
          </div>
        ) : effectiveKind === 'pdf' && directFileUrl ? (
          <div className="flex-1 flex flex-col min-h-0">
            <iframe
              key={`${stage.fileId}-${displayPage}-${Math.round(displayZoom * 100)}`}
              title={stage.title}
              src={`${directFileUrl}#page=${displayPage}&zoom=${Math.round(displayZoom * 100)}`}
              className="flex-1 w-full border-0 bg-slate-900"
            />
          </div>
        ) : effectiveKind === 'sheet' && currentSheet ? (
          <div className="flex-1 flex flex-col min-h-0">
            {/* Synced Sheet Tabs */}
            <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
              <div className="flex items-center gap-1.5">
                {sheets.map((sh, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => updateSheetIdx(idx)}
                    className={`px-3 py-1 rounded-lg text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                      idx === displaySheetIdx
                        ? 'keep-white bg-indigo-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {sh.name}
                  </button>
                ))}
              </div>
              {docData && (
                <span className="text-[11px] text-slate-400 shrink-0">
                  v{docData.version} · {docData.updatedByName}
                </span>
              )}
            </div>

            <div
              ref={scrollContainerRef}
              onScroll={handleScroll}
              className="flex-1 overflow-auto p-3 sm:p-4"
            >
              <div className="rounded-xl border border-slate-800 bg-slate-900/90 overflow-x-auto inline-block min-w-full">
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
                              : 'border-t border-slate-800/80 hover:bg-slate-800/40'
                          }
                        >
                          <td className="px-2.5 py-2 border-r border-slate-800/70 text-[10px] font-mono text-slate-500 bg-slate-950/60 select-none w-9 text-center">
                            {rIdx + 1}
                          </td>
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
          </div>
        ) : effectiveKind === 'doc' && docData ? (
          <div
            ref={scrollContainerRef}
            onScroll={handleScroll}
            className="flex-1 overflow-y-auto px-4 sm:px-8 py-5"
          >
            <article
              className="max-w-4xl mx-auto rounded-2xl border border-slate-800 bg-slate-900/90 px-5 sm:px-9 py-6 shadow-xl space-y-4"
              style={{ fontSize: `${Math.round(15 * displayZoom)}px` }}
            >
              <div className="border-b border-slate-800 pb-3 space-y-1">
                <h1 className="text-xl sm:text-2xl font-bold text-white">{docData.title}</h1>
                <div className="text-xs text-slate-400">
                  v{docData.version} · {l('最近更新：', 'Updated by ')}
                  {docData.updatedByName} · {new Date(docData.updatedAt).toLocaleString()}
                </div>
              </div>
              {docData.contentHtml || docData.contentMd ? (
                <div
                  ref={docBodyRef}
                  className="nebulaloom-doc-editor text-slate-200 leading-7"
                  dangerouslySetInnerHTML={{
                    __html: sanitizeDocHtml(
                      !docData.contentHtml?.trim() || needsMarkdownReRender(docData.contentMd, docData.contentHtml)
                        ? markdownToHtml(docData.contentMd || '')
                        : docData.contentHtml
                    ),
                  }}
                />
              ) : (
                <div className="text-slate-400 text-sm">{l('（空文档）', '(Empty document)')}</div>
              )}
            </article>
          </div>
        ) : effectiveKind === 'image' && directFileUrl ? (
          <div
            ref={scrollContainerRef}
            onScroll={handleScroll}
            className="flex-1 overflow-auto flex items-center justify-center p-4 bg-black/40"
          >
            <img
              src={directFileUrl}
              alt={stage.title}
              style={{ transform: `scale(${displayZoom})`, transformOrigin: 'center center' }}
              className="max-w-full max-h-full object-contain rounded-xl shadow-2xl transition-transform"
            />
          </div>
        ) : effectiveKind === 'video' && directFileUrl ? (
          <div className="flex-1 flex items-center justify-center p-4 bg-black">
            <video
              src={directFileUrl}
              controls
              playsInline
              className="max-w-full max-h-full rounded-xl"
            />
          </div>
        ) : effectiveKind === 'audio' && directFileUrl ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 gap-4 text-center">
            <div className="w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center">
              <MeetingFileKindIcon kind="audio" className="w-8 h-8" />
            </div>
            <div className="text-sm font-semibold text-white">{stage.title}</div>
            <audio src={directFileUrl} controls className="w-full max-w-md" />
          </div>
        ) : textPreview !== null ? (
          <div
            ref={scrollContainerRef}
            onScroll={handleScroll}
            className="flex-1 overflow-auto p-4 sm:p-6"
          >
            {/\.(md|markdown)$/i.test(stage.title) ? (
              <article className="max-w-4xl mx-auto rounded-2xl border border-slate-800 bg-slate-900/90 px-5 sm:px-9 py-6 shadow-xl">
                <div
                  ref={docBodyRef}
                  className="nebulaloom-doc-editor text-slate-200 leading-7"
                  dangerouslySetInnerHTML={{ __html: markdownToHtml(textPreview) }}
                />
              </article>
            ) : (
              <pre className="max-w-5xl mx-auto rounded-xl border border-slate-800 bg-slate-900/90 p-4 sm:p-6 text-xs sm:text-sm font-mono text-slate-200 whitespace-pre-wrap leading-relaxed">
                {textPreview}
              </pre>
            )}
          </div>
        ) : (
          /* Generic Binary File Download Card */
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
            <div className="w-16 h-16 rounded-2xl bg-indigo-500/15 border border-indigo-500/35 flex items-center justify-center">
              <MeetingFileKindIcon kind={effectiveKind} className="w-8 h-8" />
            </div>
            <div className="space-y-1 max-w-md">
              <div className="text-sm font-semibold text-white break-all">{stage.title}</div>
              <p className="text-xs text-slate-400">
                {l(
                  '此文件格式暂不支持浏览器内直渲预览，请下载后在本地应用中查看；若为表格/文档，也可先导入 NebulaLoom 知识库实现实时跟看。',
                  'Inline preview is not available for this binary format. Download to view locally.'
                )}
              </p>
            </div>
            {directFileUrl && (
              <a
                href={directFileUrl}
                target="_blank"
                rel="noreferrer"
                download={stage.title}
                className="keep-white inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white"
              >
                <Download className="w-4 h-4" />
                <span>{l('下载到本地查看', 'Download File')}</span>
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
