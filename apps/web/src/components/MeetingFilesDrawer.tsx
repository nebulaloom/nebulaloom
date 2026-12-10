import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  ExternalLink,
  File,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType2,
  FileVideo,
  FolderOpen,
  Loader2,
  Presentation,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest, invokePluginAction, resolveMediaUrl } from '../api';
import { useI18n } from '../i18n';

export type MeetingFileSourceKind = 'upload' | 'doc';
export type MeetingFileKind = 'doc' | 'sheet' | 'pdf' | 'image' | 'video' | 'audio' | 'file';

export interface MeetingSharedFile {
  id: string;
  meetingId: string;
  workspaceId: string;
  sourceKind: MeetingFileSourceKind;
  fileKind: MeetingFileKind;
  title: string;
  storageFileId: string | null;
  docId: string | null;
  mimeType: string | null;
  sizeBytes: number;
  sharedById: string;
  sharedByName: string;
  syncedToChat: boolean;
  createdAt: string;
}

export interface MeetingStagePresentation {
  meetingId: string;
  fileId: string;
  sourceKind: MeetingFileSourceKind;
  fileKind: MeetingFileKind;
  title: string;
  storageFileId: string | null;
  docId: string | null;
  mimeType: string | null;
  presenterId: string;
  presenterName: string;
  page: number;
  scrollPct: number;
  sheetIndex: number;
  zoom: number;
  startedAt: number;
  updatedAt: number;
}

interface DocsListItem {
  id: string;
  title: string;
  docType: 'richtext' | 'sheet' | 'pdf';
  version: number;
  updatedByName: string;
  updatedAt: string;
}

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MeetingFileKindIcon({
  kind,
  className = 'w-4 h-4 shrink-0',
}: {
  kind: MeetingFileKind;
  className?: string;
}) {
  switch (kind) {
    case 'sheet':
      return <FileSpreadsheet className={`${className} text-emerald-400`} />;
    case 'pdf':
      return <FileType2 className={`${className} text-rose-400`} />;
    case 'doc':
      return <FileText className={`${className} text-indigo-400`} />;
    case 'image':
      return <FileImage className={`${className} text-sky-400`} />;
    case 'video':
      return <FileVideo className={`${className} text-violet-400`} />;
    case 'audio':
      return <FileAudio className={`${className} text-amber-400`} />;
    default:
      return <File className={`${className} text-slate-400`} />;
  }
}

export function MeetingFilesDrawer({
  meetingId,
  channelId,
  currentUserId,
  isHost,
  files,
  activeStage,
  defaultPresentMode = false,
  onClose,
  onFileShared,
  onFileRemoved,
  onStartStage,
  onToast,
}: {
  meetingId: string;
  channelId?: string | null;
  currentUserId?: string;
  isHost: boolean;
  files: MeetingSharedFile[];
  activeStage: MeetingStagePresentation | null;
  defaultPresentMode?: boolean;
  onClose: () => void;
  onFileShared: (file: MeetingSharedFile, stage: MeetingStagePresentation | null) => void;
  onFileRemoved: (fileId: string, stageCleared: boolean) => void;
  onStartStage: (file: MeetingSharedFile) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<'files' | 'docs'>('files');
  const [syncToChat, setSyncToChat] = useState<boolean>(Boolean(channelId));
  const [presentImmediately, setPresentImmediately] = useState<boolean>(defaultPresentMode);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [docsLoading, setDocsLoading] = useState(false);
  const [docsLoaded, setDocsLoaded] = useState(false);
  const [docsError, setDocsError] = useState('');
  const [docsList, setDocsList] = useState<DocsListItem[]>([]);
  const [docQuery, setDocQuery] = useState('');

  useEffect(() => {
    setPresentImmediately(defaultPresentMode);
  }, [defaultPresentMode]);

  const loadKnowledgeDocs = async () => {
    setDocsLoading(true);
    setDocsError('');
    try {
      const res = await invokePluginAction<{ docs?: DocsListItem[] }>('official.docs', 'list_docs', {});
      setDocsList(Array.isArray(res.result.docs) ? res.result.docs : []);
      setDocsLoaded(true);
    } catch (err) {
      setDocsError(
        err instanceof Error ? err.message : l('未能加载知识库文档列表', 'Failed to load docs')
      );
    } finally {
      setDocsLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'docs' && !docsLoaded && !docsLoading) {
      void loadKnowledgeDocs();
    }
  }, [tab, docsLoaded, docsLoading]);

  const filteredDocs = useMemo(() => {
    const q = docQuery.trim().toLowerCase();
    if (!q) return docsList;
    return docsList.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        (d.updatedByName ?? '').toLowerCase().includes(q)
    );
  }, [docsList, docQuery]);

  const handleUploadFiles = async (selectedFiles: FileList | null) => {
    if (!selectedFiles || selectedFiles.length === 0) return;
    const list = Array.from(selectedFiles).slice(0, 5);
    setUploading(true);
    try {
      for (let i = 0; i < list.length; i++) {
        const f = list[i]!;
        if (f.size > MAX_UPLOAD_BYTES) {
          onToast(
            l(
              `文件「${f.name}」超过 25MB 限制，请压缩后再共享`,
              `"${f.name}" exceeds the 25MB limit`
            ),
            'error'
          );
          continue;
        }
        const buf = await f.arrayBuffer();
        const dataBase64 = arrayBufferToBase64(buf);
        const mimeType = f.type || 'application/octet-stream';
        const uploaded = await apiRequest<{
          file: { id: string; filename: string; mimeType: string; sizeBytes: number };
        }>('/api/storage/upload', {
          method: 'POST',
          body: { filename: f.name, mimeType, dataBase64 },
        });
        const shouldPresent = presentImmediately && i === list.length - 1;
        const shared = await invokePluginAction<{
          file: MeetingSharedFile;
          activeStage: MeetingStagePresentation | null;
        }>('official.rtc-tytalk', 'share_meeting_file', {
          meetingId,
          sourceKind: 'upload',
          title: uploaded.file.filename,
          storageFileId: uploaded.file.id,
          mimeType: uploaded.file.mimeType,
          sizeBytes: uploaded.file.sizeBytes,
          syncToChat: Boolean(channelId && syncToChat),
          presentImmediately: shouldPresent,
        });
        onFileShared(shared.result.file, shared.result.activeStage ?? null);
      }
      onToast(
        presentImmediately
          ? l('文件已上传并开始主舞台投屏演示', 'Uploaded and presenting on stage')
          : l('文件已共享到会议', 'Shared file to meeting')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleShareDoc = async (doc: DocsListItem, presentNow: boolean) => {
    setBusyId(`doc:${doc.id}`);
    try {
      const shared = await invokePluginAction<{
        file: MeetingSharedFile;
        activeStage: MeetingStagePresentation | null;
      }>('official.rtc-tytalk', 'share_meeting_file', {
        meetingId,
        sourceKind: 'doc',
        docId: doc.id,
        docType: doc.docType,
        title: doc.title,
        syncToChat: Boolean(channelId && syncToChat),
        presentImmediately: presentNow,
      });
      onFileShared(shared.result.file, shared.result.activeStage ?? null);
      setTab('files');
      onToast(
        presentNow
          ? l(`已将「${doc.title}」投屏到会议主舞台`, `Presenting "${doc.title}" on stage`)
          : l(`已将「${doc.title}」共享到会议文件`, `Shared "${doc.title}"`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveFile = async (file: MeetingSharedFile) => {
    setBusyId(`del:${file.id}`);
    try {
      const res = await invokePluginAction<{ removed: boolean; stageCleared: boolean }>(
        'official.rtc-tytalk',
        'remove_meeting_file',
        { meetingId, fileId: file.id }
      );
      onFileRemoved(file.id, Boolean(res.result.stageCleared));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <aside className="absolute inset-y-0 right-0 z-20 w-80 sm:w-96 max-w-[92vw] shadow-2xl lg:static lg:shadow-none border-l border-slate-800 bg-slate-950/95 flex flex-col shrink-0">
      {/* Header */}
      <div className="h-12 px-4 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="text-xs font-semibold text-white truncate">
            {l(`会议文件与演示 (${files.length})`, `Meeting Files (${files.length})`)}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded text-slate-400 hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Mode Tabs */}
      <div className="px-3 pt-3 pb-2 border-b border-slate-800/80 space-y-2.5 shrink-0">
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-900 border border-slate-800">
          <button
            type="button"
            onClick={() => setTab('files')}
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-medium transition cursor-pointer ${
              tab === 'files'
                ? 'keep-white bg-indigo-600 text-white shadow'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>{l(`已共享 (${files.length})`, `Shared (${files.length})`)}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('docs')}
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-medium transition cursor-pointer ${
              tab === 'docs'
                ? 'keep-white bg-indigo-600 text-white shadow'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>{l('知识库文档', 'Knowledge Docs')}</span>
          </button>
        </div>

        {/* Share Options */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-slate-300">
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={presentImmediately}
              onChange={(e) => setPresentImmediately(e.target.checked)}
              className="accent-emerald-500 rounded"
            />
            <span>{l('共享后直接投屏演示', 'Present immediately')}</span>
          </label>
          {channelId && (
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={syncToChat}
                onChange={(e) => setSyncToChat(e.target.checked)}
                className="accent-indigo-500 rounded"
              />
              <span>{l('同步沉淀到群聊', 'Sync to chat')}</span>
            </label>
          )}
        </div>
      </div>

      {/* Body */}
      {tab === 'files' ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-3 min-h-0">
          {/* Local Upload Dropzone Button */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => void handleUploadFiles(e.target.files)}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="w-full rounded-xl border border-dashed border-emerald-500/45 bg-emerald-500/10 hover:bg-emerald-500/15 px-3 py-3 text-left flex items-center gap-3 transition cursor-pointer disabled:opacity-50"
          >
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-500/35 flex items-center justify-center text-emerald-300 shrink-0">
              {uploading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-white">
                {uploading
                  ? l('正在上传并分发给参会人...', 'Uploading and sharing...')
                  : l('上传本地文件（PDF / 图片 / 音视频 / 附件）', 'Upload Local File (PDF / Image / Media)')}
              </div>
              <div className="text-[10px] text-emerald-200/80 truncate mt-0.5">
                {l('免录屏权限 · 全员秒收 · 支持主舞台跟看演示', 'No screen permission needed · Instant sync')}
              </div>
            </div>
          </button>

          {/* Shared File List */}
          {files.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5 text-center space-y-2">
              <FolderOpen className="w-7 h-7 text-slate-600 mx-auto" />
              <div className="text-xs font-medium text-slate-300">
                {l('当前会议还没有共享文件', 'No files shared yet')}
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                {l(
                  '可上传本地 PDF、图片或资料，也可以切到「知识库文档」一键投屏在线文档与 Excel 表格。',
                  'Upload PDFs/images/files above, or switch to Knowledge Docs to present docs & sheets.'
                )}
              </p>
              <button
                type="button"
                onClick={() => setTab('docs')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-indigo-300 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                {l('去选一份知识库文档', 'Pick from Knowledge Base')}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {files.map((f) => {
                const isPresenting = activeStage?.fileId === f.id;
                const canDelete = Boolean(isHost || (currentUserId && f.sharedById === currentUserId));
                const downloadUrl = f.storageFileId
                  ? resolveMediaUrl(`/api/storage/files/${encodeURIComponent(f.storageFileId)}`)
                  : null;
                const docHref = f.docId ? `/docs?doc=${encodeURIComponent(f.docId)}` : null;

                return (
                  <div
                    key={f.id}
                    className={`rounded-xl border p-2.5 space-y-2 transition ${
                      isPresenting
                        ? 'border-emerald-500/60 bg-emerald-500/10'
                        : 'border-slate-800 bg-slate-900/80 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-center shrink-0 mt-0.5">
                        <MeetingFileKindIcon kind={f.fileKind} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-white truncate" title={f.title}>
                            {f.title}
                          </span>
                          {isPresenting && (
                            <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-[10px] font-semibold text-emerald-300">
                              {l('演示中', 'Live')}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
                          <span>{f.sharedByName}</span>
                          <span>·</span>
                          <span>
                            {f.sourceKind === 'doc'
                              ? l('知识库', 'KB Doc')
                              : formatBytes(f.sizeBytes) || l('附件', 'File')}
                          </span>
                          {f.syncedToChat && (
                            <>
                              <span>·</span>
                              <span className="text-indigo-300">{l('已沉淀到群', 'In Chat')}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-800/70">
                      <button
                        type="button"
                        onClick={() => onStartStage(f)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                          isPresenting
                            ? 'bg-emerald-600/30 text-emerald-200 border border-emerald-500/40'
                            : 'keep-white bg-indigo-600 hover:bg-indigo-500 text-white'
                        }`}
                      >
                        <Presentation className="w-3 h-3" />
                        <span>
                          {isPresenting ? l('正在主舞台演示', 'Presenting') : l('投屏演示', 'Present')}
                        </span>
                      </button>

                      <div className="flex items-center gap-1">
                        {downloadUrl && (
                          <a
                            href={downloadUrl}
                            target="_blank"
                            rel="noreferrer"
                            download={f.title}
                            title={l('下载或新窗口预览', 'Download / Open')}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </a>
                        )}
                        {docHref && (
                          <a
                            href={docHref}
                            target="_blank"
                            rel="noreferrer"
                            title={l('在知识库中打开', 'Open in Knowledge Base')}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            disabled={busyId === `del:${f.id}`}
                            onClick={() => void handleRemoveFile(f)}
                            title={l('从会议移除', 'Remove')}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-400 hover:text-white cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Knowledge Base Document Picker Tab */
        <div className="flex-1 flex flex-col p-3 gap-2.5 min-h-0">
          <div className="relative shrink-0">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={docQuery}
              onChange={(e) => setDocQuery(e.target.value)}
              placeholder={l('搜索知识库文档、Excel 表格、PDF...', 'Search docs, sheets, PDFs...')}
              className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="flex-1 overflow-y-auto space-y-2 min-h-0">
            {docsLoading ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                {l('正在加载知识库...', 'Loading docs...')}
              </div>
            ) : docsError ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-950/30 p-3 text-xs text-rose-300 space-y-2">
                <div>{docsError}</div>
                <button
                  type="button"
                  onClick={() => void loadKnowledgeDocs()}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                >
                  {l('重试', 'Retry')}
                </button>
              </div>
            ) : filteredDocs.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                {l('没有匹配的知识库文档', 'No matching documents')}
              </div>
            ) : (
              filteredDocs.map((doc) => {
                const kind: MeetingFileKind =
                  doc.docType === 'sheet' ? 'sheet' : doc.docType === 'pdf' ? 'pdf' : 'doc';
                const busy = busyId === `doc:${doc.id}`;
                return (
                  <div
                    key={doc.id}
                    className="rounded-xl border border-slate-800 bg-slate-900/80 hover:border-slate-700 p-2.5 space-y-2"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-center shrink-0">
                        <MeetingFileKindIcon kind={kind} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-white truncate" title={doc.title}>
                          {doc.title}
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          v{doc.version} · {doc.updatedByName}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 pt-1 border-t border-slate-800/70">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleShareDoc(doc, true)}
                        className="keep-white flex-1 inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50"
                      >
                        {busy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Presentation className="w-3 h-3" />
                        )}
                        <span>{l('投屏演示', 'Present')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleShareDoc(doc, false)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer disabled:opacity-50"
                      >
                        {l('仅共享', 'Share')}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
