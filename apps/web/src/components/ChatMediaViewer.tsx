import { useEffect, useState } from 'react';
import {
  Download,
  Eye,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileType2,
  Film,
  Music,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { resolveMediaUrl as resolveServerMediaUrl } from '../lib/server-connection';
import { apiRequest } from '../api';
import { useI18n } from '../i18n';

export interface ChatAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'file';
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function inferClientAttachmentKind(mimeType: string, filename: string): ChatAttachment['kind'] {
  const m = (mimeType || '').toLowerCase();
  const f = (filename || '').toLowerCase();
  if (m.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/.test(f)) return 'image';
  if (m.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv)$/.test(f)) return 'video';
  if (m.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|oga|aac|flac|opus)$/.test(f)) return 'audio';
  if (m === 'application/pdf' || f.endsWith('.pdf')) return 'pdf';
  return 'file';
}

export function resolveMediaUrl(url: string): string {
  return resolveServerMediaUrl(url);
}

/**
 * Extracts storage file ID from `/api/storage/files/:id` (with or without query string)
 * and requests a freshly signed download URL when a historical HMAC signature has expired.
 */
export async function refreshSignedMediaUrl(rawUrl: string): Promise<string | null> {
  const m = /\/api\/storage\/files\/([a-zA-Z0-9_-]+)/.exec(rawUrl);
  if (!m?.[1]) return null;
  try {
    const res = await apiRequest<{ ok?: boolean; url?: string }>(
      `/api/storage/files/${encodeURIComponent(m[1])}/refresh-url`,
      { method: 'POST' }
    );
    return res?.url ? resolveServerMediaUrl(res.url) : null;
  } catch {
    return null;
  }
}

/**
 * Gracefully upgrade legacy plain-text attachment messages sent before structured attachments existed.
 */
export function parseLegacyAttachmentFromText(text?: string): {
  cleanText: string;
  legacyAttachment: ChatAttachment | null;
} {
  if (!text) return { cleanText: '', legacyAttachment: null };
  const m = /^📎\s*附件：(.+?)\s*\((\d+)\s*bytes\)\s*\n签名下载链接：(https?:\/\/[^\s]+|\/api\/storage\/files\/[^\s]+)/m.exec(
    text
  );
  if (!m) return { cleanText: text, legacyAttachment: null };
  const filename = m[1]!.trim();
  const sizeBytes = Number(m[2]!) || 0;
  const url = m[3]!.trim();
  const kind = inferClientAttachmentKind('', filename);
  return {
    cleanText: text.replace(m[0], '').trim(),
    legacyAttachment: {
      id: `legacy_${filename}`,
      filename,
      mimeType: '',
      sizeBytes,
      url,
      kind,
    },
  };
}

function fileBadgeStyle(filename: string, kind: ChatAttachment['kind']) {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (kind === 'pdf' || ext === 'pdf') {
    return {
      icon: FileType2,
      bg: 'bg-rose-500/15 border-rose-500/30 text-rose-400',
      label: 'PDF',
    };
  }
  if (ext === 'doc' || ext === 'docx') {
    return {
      icon: FileText,
      bg: 'bg-indigo-500/15 border-indigo-500/30 text-indigo-400',
      label: ext.toUpperCase(),
    };
  }
  if (ext === 'xls' || ext === 'xlsx' || ext === 'csv') {
    return {
      icon: FileSpreadsheet,
      bg: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400',
      label: ext.toUpperCase(),
    };
  }
  if (ext === 'zip' || ext === 'rar' || ext === '7z' || ext === 'gz' || ext === 'tar') {
    return {
      icon: FileArchive,
      bg: 'bg-amber-500/15 border-amber-500/30 text-amber-400',
      label: ext.toUpperCase(),
    };
  }
  if (['ts', 'tsx', 'js', 'jsx', 'py', 'go', 'rs', 'json', 'yaml', 'yml', 'md', 'sql', 'sh'].includes(ext)) {
    return {
      icon: FileCode2,
      bg: 'bg-sky-500/15 border-sky-500/30 text-sky-400',
      label: ext.toUpperCase(),
    };
  }
  return {
    icon: FileText,
    bg: 'bg-slate-700/40 border-slate-600/40 text-slate-300',
    label: ext ? ext.toUpperCase().slice(0, 6) : 'FILE',
  };
}

export function RichChatText({
  text,
  isSelf,
}: {
  text: string;
  isSelf: boolean;
}) {
  // Split by URLs, @mentions, and inline `code`
  const parts = text.split(/(https?:\/\/[^\s]+|@[\w\u4e00-\u9fa5.-]+|`[^`]+`)/g);
  return (
    <span className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
      {parts.map((part, idx) => {
        if (!part) return null;
        if (/^https?:\/\//i.test(part)) {
          return (
            <a
              key={idx}
              href={part}
              target="_blank"
              rel="noreferrer"
              className={`underline underline-offset-2 break-all ${
                isSelf ? 'text-white/95 hover:text-white' : 'text-indigo-400 hover:text-indigo-300'
              }`}
            >
              {part}
            </a>
          );
        }
        if (part.startsWith('@') && part.length > 1) {
          return (
            <span
              key={idx}
              className={`inline-block px-1 py-0.2 rounded font-medium ${
                isSelf
                  ? 'bg-white/20 text-white'
                  : 'bg-indigo-500/15 text-indigo-300'
              }`}
            >
              {part}
            </span>
          );
        }
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return (
            <code
              key={idx}
              className={`px-1.5 py-0.5 rounded font-mono text-[12px] break-all ${
                isSelf ? 'bg-black/25 text-white' : 'bg-slate-950/80 text-emerald-300'
              }`}
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </span>
  );
}

export function ChatAttachmentList({
  attachments,
  onOpenImage,
  onOpenPdf,
}: {
  attachments: ChatAttachment[];
  onOpenImage: (att: ChatAttachment) => void;
  onOpenPdf: (att: ChatAttachment) => void;
}) {
  const { l } = useI18n();
  if (!attachments.length) return null;

  const images = attachments.filter((a) => a.kind === 'image');
  const others = attachments.filter((a) => a.kind !== 'image');

  return (
    <div className="space-y-2 mt-1 max-w-full min-w-0">
      {/* Feishu / DingTalk Inline Image Grid with Lightbox Preview */}
      {images.length > 0 && (
        <div
          className={`grid gap-1.5 max-w-full ${
            images.length === 1 ? 'grid-cols-1' : 'grid-cols-2 sm:max-w-md'
          }`}
        >
          {images.map((img) => {
            const src = resolveMediaUrl(img.url);
            return (
              <button
                key={img.id}
                type="button"
                onClick={() => onOpenImage(img)}
                className="group relative rounded-xl overflow-hidden border border-slate-700/80 bg-slate-950/60 cursor-zoom-in text-left block max-w-full sm:max-w-[300px]"
                title={l('点击查看大图', 'Click to preview full image')}
              >
                <img
                  src={src}
                  alt={img.filename}
                  loading="lazy"
                  onError={(e) => {
                    const el = e.currentTarget;
                    if (el.dataset.sigRetried === '1') return;
                    el.dataset.sigRetried = '1';
                    void refreshSignedMediaUrl(img.url).then((fresh) => {
                      if (fresh) el.src = fresh;
                    });
                  }}
                  className={`block object-cover transition duration-200 group-hover:scale-[1.02] ${
                    images.length === 1 ? 'max-h-[260px] w-auto max-w-full sm:max-w-[300px]' : 'w-full h-36'
                  }`}
                />
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition flex items-center justify-center opacity-0 group-hover:opacity-100">
                  <span className="keep-white p-1.5 rounded-full bg-black/60 text-white">
                    <ZoomIn className="w-4 h-4 text-white" />
                  </span>
                </div>
                <div className="keep-white absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/60 text-[10px] text-white opacity-0 group-hover:opacity-100 transition">
                  {formatFileSize(img.sizeBytes)}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Video, Audio / Voice, PDF & Office File Cards */}
      {others.map((att) => {
        const src = resolveMediaUrl(att.url);

        if (att.kind === 'video') {
          return (
            <div
              key={att.id}
              className="rounded-xl overflow-hidden border border-slate-700/80 bg-slate-950 w-full max-w-full sm:max-w-[360px]"
            >
              <video
                src={src}
                controls
                playsInline
                preload="metadata"
                onError={(e) => {
                  const el = e.currentTarget;
                  if (el.dataset.sigRetried === '1') return;
                  el.dataset.sigRetried = '1';
                  void refreshSignedMediaUrl(att.url).then((fresh) => {
                    if (fresh) {
                      el.src = fresh;
                      el.load();
                    }
                  });
                }}
                className="w-full max-h-[240px] bg-black block"
              />
              <div className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] bg-slate-900/90 border-t border-slate-800">
                <span className="inline-flex items-center gap-1.5 text-slate-300 truncate">
                  <Film className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="truncate">{att.filename}</span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-slate-500">{formatFileSize(att.sizeBytes)}</span>
                  <a
                    href={src}
                    download={att.filename}
                    className="text-indigo-400 hover:underline inline-flex items-center gap-0.5"
                  >
                    <Download className="w-3 h-3" />
                  </a>
                </div>
              </div>
            </div>
          );
        }

        if (att.kind === 'audio') {
          return (
            <div
              key={att.id}
              className="rounded-xl border border-slate-700/80 bg-slate-900/95 px-3 py-2.5 space-y-1.5 w-full max-w-full sm:max-w-[320px]"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-200 truncate">
                  <Music className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">{att.filename}</span>
                </span>
                <span className="text-[10px] text-slate-500 shrink-0">
                  {formatFileSize(att.sizeBytes)}
                </span>
              </div>
              <audio src={src} controls preload="metadata" className="w-full h-8" />
            </div>
          );
        }

        const badge = fileBadgeStyle(att.filename, att.kind);
        const BadgeIcon = badge.icon;
        const isPdf = att.kind === 'pdf';

        return (
          <div
            key={att.id}
            className="w-full max-w-full sm:w-72 rounded-xl border border-slate-700/80 bg-slate-900/95 hover:border-indigo-500/50 transition p-3 flex items-center gap-3 shadow-sm"
          >
            <div
              className={`w-10 h-10 rounded-xl border flex flex-col items-center justify-center shrink-0 ${badge.bg}`}
            >
              <BadgeIcon className="w-4 h-4" />
              <span className="text-[8px] font-bold leading-none mt-0.5">{badge.label}</span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-slate-100 truncate" title={att.filename}>
                {att.filename}
              </div>
              <div className="text-[10px] text-slate-500 mt-0.5 flex items-center gap-2">
                <span>{formatFileSize(att.sizeBytes)}</span>
                <span>·</span>
                <span className="text-emerald-400">{l('已加密存储', 'Encrypted')}</span>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {isPdf && (
                <button
                  type="button"
                  onClick={() => onOpenPdf(att)}
                  title={l('在线预览 PDF', 'Preview PDF')}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-indigo-400 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                </button>
              )}
              <a
                href={src}
                download={att.filename}
                title={l('下载文件', 'Download file')}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                <Download className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function MediaPreviewModal({
  image,
  pdf,
  onClose,
}: {
  image: ChatAttachment | null;
  pdf: ChatAttachment | null;
  onClose: () => void;
}) {
  const { l } = useI18n();
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    setZoom(1);
    setRotation(0);
  }, [image?.id, pdf?.id]);

  useEffect(() => {
    if (!image && !pdf) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [image, pdf, onClose]);

  if (!image && !pdf) return null;

  const active = image ?? pdf!;
  const src = resolveMediaUrl(active.url);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex flex-col"
      onClick={onClose}
    >
      {/* Top Toolbar */}
      <div
        className="keep-white h-12 px-4 flex items-center justify-between bg-black/60 border-b border-white/10 text-white shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-medium truncate text-white">{active.filename}</span>
          <span className="text-[11px] text-white/60 shrink-0">
            ({formatFileSize(active.sizeBytes)})
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {image && (
            <>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg hover:bg-white/15 text-white cursor-pointer"
                title={l('缩小', 'Zoom out')}
              >
                <ZoomOut className="w-4 h-4 text-white" />
              </button>
              <span className="text-[11px] font-mono w-11 text-center text-white">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg hover:bg-white/15 text-white cursor-pointer"
                title={l('放大', 'Zoom in')}
              >
                <ZoomIn className="w-4 h-4 text-white" />
              </button>
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                className="p-1.5 rounded-lg hover:bg-white/15 text-white cursor-pointer"
                title={l('旋转 90°', 'Rotate 90°')}
              >
                <RotateCw className="w-4 h-4 text-white" />
              </button>
            </>
          )}
          <a
            href={src}
            download={active.filename}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-xs text-white"
          >
            <Download className="w-3.5 h-3.5 text-white" /> {l('下载', 'Download')}
          </a>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/15 text-white cursor-pointer"
          >
            <X className="w-4 h-4 text-white" />
          </button>
        </div>
      </div>

      {/* Viewer Canvas */}
      <div
        className="flex-1 flex items-center justify-center p-4 overflow-auto"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {image ? (
          <img
            src={src}
            alt={image.filename}
            style={{
              transform: `scale(${zoom}) rotate(${rotation}deg)`,
              transition: 'transform 150ms ease',
            }}
            className="max-w-[90vw] max-h-[82vh] object-contain rounded-lg shadow-2xl select-none"
          />
        ) : (
          <iframe
            title={pdf!.filename}
            src={src}
            className="w-full max-w-5xl h-[82vh] rounded-xl bg-white border-0 shadow-2xl"
          />
        )}
      </div>
    </div>
  );
}
