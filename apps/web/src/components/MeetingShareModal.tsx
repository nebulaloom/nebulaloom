import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Link2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react';
import { invokePluginAction } from '../api';
import { getActiveServerUrl } from '../lib/server-connection';
import { useI18n } from '../i18n';

export interface MeetingShareInfo {
  providerPluginId?: 'official.rtc-tytalk' | 'official.rtc-p2p';
  meetingId: string;
  roomId: string;
  roomName: string;
  hostName?: string;
  status?: 'active' | 'ended';
  shareToken: string;
  publicJoinEnabled: boolean;
  canManageShare?: boolean;
}

/**
 * Resolves the canonical HTTPS Web URL for sharing a meeting (`/meet/:shareToken`).
 * On Tauri Desktop / Capacitor Mobile (where `window.location.origin` is `tauri://localhost`
 * or `https://localhost`), uses the active NebulaLoom server base URL so external guests can
 * open the link directly in Chrome or scan the QR code from any phone.
 */
export function buildMeetingShareUrl(shareToken: string): string {
  const cleanToken = encodeURIComponent(shareToken.trim());
  const activeServer = getActiveServerUrl();
  if (activeServer && /^https?:\/\//i.test(activeServer)) {
    return `${activeServer.replace(/\/+$/, '')}/meet/${cleanToken}`;
  }
  if (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)) {
    return `${window.location.origin.replace(/\/+$/, '')}/meet/${cleanToken}`;
  }
  return `/meet/${cleanToken}`;
}

export function MeetingShareModal({
  open,
  providerPluginId = 'official.rtc-tytalk',
  meetingId,
  roomId,
  roomName,
  hostName,
  initialShareToken,
  initialPublicJoinEnabled = true,
  isGuestViewer = false,
  onShareUpdated,
  onClose,
  onToast,
}: {
  open: boolean;
  providerPluginId?: 'official.rtc-tytalk' | 'official.rtc-p2p';
  meetingId: string;
  roomId: string;
  roomName: string;
  hostName?: string;
  initialShareToken?: string | null;
  initialPublicJoinEnabled?: boolean;
  isGuestViewer?: boolean;
  onShareUpdated?: (info: MeetingShareInfo) => void;
  onClose: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const [shareToken, setShareToken] = useState<string>(initialShareToken || '');
  const [publicJoinEnabled, setPublicJoinEnabled] = useState<boolean>(initialPublicJoinEnabled);
  const [canManageShare, setCanManageShare] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [updating, setUpdating] = useState<boolean>(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedMode, setCopiedMode] = useState<'url' | 'invite' | null>(null);

  useEffect(() => {
    if (initialShareToken) setShareToken(initialShareToken);
  }, [initialShareToken]);

  useEffect(() => {
    setPublicJoinEnabled(initialPublicJoinEnabled);
  }, [initialPublicJoinEnabled]);

  useEffect(() => {
    if (!open || isGuestViewer || !meetingId) return;
    let alive = true;
    setLoading(true);
    invokePluginAction<MeetingShareInfo>(providerPluginId, 'get_share_info', { meetingId })
      .then((res) => {
        if (!alive) return;
        const info = res.result;
        setShareToken(info.shareToken);
        setPublicJoinEnabled(info.publicJoinEnabled);
        setCanManageShare(Boolean(info.canManageShare));
        onShareUpdated?.(info);
      })
      .catch((err) => {
        if (!alive) return;
        if (!initialShareToken) {
          onToast(err instanceof Error ? err.message : String(err), 'error');
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, isGuestViewer, meetingId, providerPluginId]);

  const shareUrl = shareToken ? buildMeetingShareUrl(shareToken) : '';

  useEffect(() => {
    if (!open || !shareUrl) {
      setQrDataUrl('');
      return;
    }
    let alive = true;
    QRCode.toDataURL(shareUrl, {
      width: 248,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (alive) setQrDataUrl(url);
      })
      .catch(() => {
        if (alive) setQrDataUrl('');
      });
    return () => {
      alive = false;
    };
  }, [open, shareUrl]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const displayTitle = localizeText(roomName);

  const handleCopyUrl = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedMode('url');
      onToast(l('已复制会议 Web 入会链接，可直接用 Chrome 打开', 'Copied Chrome meeting link'));
      window.setTimeout(() => setCopiedMode((c) => (c === 'url' ? null : c)), 2000);
    } catch {
      onToast(l('复制失败，请手动选中链接复制', 'Copy failed — please copy manually'), 'error');
    }
  };

  const handleCopyInviteText = async () => {
    if (!shareUrl) return;
    const isP2p = providerPluginId === 'official.rtc-p2p';
    const engineTitleZh = isP2p ? '免费 WebRTC P2P 音视频房间' : 'TyTalk 视频会议';
    const engineTitleEn = isP2p ? 'Free WebRTC P2P Room' : 'TyTalk Video Meeting';
    const inviteText = l(
      `${hostName ? `${hostName} 邀请你加入 ${engineTitleZh}` : `邀请你加入 ${engineTitleZh}`}\n会议主题：${displayTitle}\n房间号：${roomId}\nChrome 浏览器直接入会（无需登录）：${shareUrl}`,
      `${hostName ? `${hostName} invited you to a ${engineTitleEn}` : `You are invited to a ${engineTitleEn}`}\nTopic: ${displayTitle}\nRoom ID: ${roomId}\nJoin directly in Chrome (no sign-in required): ${shareUrl}`
    );
    try {
      await navigator.clipboard.writeText(inviteText);
      setCopiedMode('invite');
      onToast(l('已复制完整会议邀请信息', 'Copied full meeting invitation'));
      window.setTimeout(() => setCopiedMode((c) => (c === 'invite' ? null : c)), 2000);
    } catch {
      onToast(l('复制失败，请手动复制', 'Copy failed'), 'error');
    }
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    const prefix = providerPluginId === 'official.rtc-p2p' ? 'p2p-meeting' : 'tytalk-meeting';
    a.download = `${prefix}-${roomId || meetingId}-qr.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleUpdateShare = async (opts: { publicJoinEnabled?: boolean; resetToken?: boolean }) => {
    setUpdating(true);
    try {
      const res = await invokePluginAction<MeetingShareInfo>(
        providerPluginId,
        'update_share_settings',
        {
          meetingId,
          ...opts,
        }
      );
      const info = res.result;
      setShareToken(info.shareToken);
      setPublicJoinEnabled(info.publicJoinEnabled);
      onShareUpdated?.(info);
      if (opts.resetToken) {
        onToast(l('已生成新的分享链接与二维码，旧链接立即失效', 'Share link & QR code reset'));
      } else {
        onToast(
          info.publicJoinEnabled
            ? l('已开启外部浏览器免登录链接入会', 'Public browser link join enabled')
            : l('已关闭外部浏览器链接入会', 'Public browser link join disabled')
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl overflow-hidden text-slate-100"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center shrink-0">
              <QrCode className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white truncate">
                {l('分享会议链接与二维码', 'Share Meeting Link & QR Code')}
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                {l('扫码或用 Chrome 打开链接，免登录直接入会', 'Scan QR or open in Chrome — no sign-in needed')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Meeting summary strip */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white truncate">{displayTitle}</div>
              <div className="text-[11px] text-slate-400 font-mono mt-0.5 truncate">
                {l('会议号：', 'Room ID: ')}
                {roomId}
              </div>
            </div>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-medium border shrink-0 ${
                publicJoinEnabled
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
              }`}
            >
              {publicJoinEnabled ? l('浏览器免登录可入', 'Open Web Join') : l('外部入会已关闭', 'Guest Join Off')}
            </span>
          </div>

          {/* QR Code Showcase */}
          <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
            {loading && !qrDataUrl ? (
              <div className="w-[216px] h-[216px] rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center text-xs text-slate-400">
                {l('正在生成二维码...', 'Generating QR...')}
              </div>
            ) : qrDataUrl ? (
              <div
                className={`p-3 rounded-2xl bg-white shadow-lg transition ${
                  publicJoinEnabled ? '' : 'opacity-40 grayscale'
                }`}
              >
                <img
                  src={qrDataUrl}
                  alt={l('会议入会二维码', 'Meeting Join QR Code')}
                  className="w-[192px] h-[192px] block"
                />
              </div>
            ) : (
              <div className="w-[216px] h-[216px] rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center text-xs text-slate-500">
                {l('暂未获取到分享链接', 'Share link unavailable')}
              </div>
            )}
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <Globe className="w-3.5 h-3.5 text-emerald-400" />
              <span>{l('手机扫码或电脑 Chrome 打开即可直接进入会议', 'Scan on mobile or open in Chrome to join')}</span>
            </div>
            {qrDataUrl && (
              <button
                type="button"
                onClick={handleDownloadQr}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                {l('保存二维码图片', 'Download QR PNG')}
              </button>
            )}
          </div>

          {/* Copyable Link Box */}
          <div className="space-y-2">
            <label className="text-[11px] font-medium text-slate-400 flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-indigo-400" />
              {l('Web 直接入会链接', 'Web Direct-Join Link')}
            </label>
            <div className="flex items-center gap-1.5">
              <input
                readOnly
                value={shareUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="flex-1 min-w-0 rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                disabled={!shareUrl}
                onClick={() => void handleCopyUrl()}
                className="keep-white inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-40 shrink-0"
              >
                {copiedMode === 'url' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedMode === 'url' ? l('已复制', 'Copied') : l('复制链接', 'Copy Link')}
              </button>
            </div>

            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={!shareUrl}
                onClick={() => void handleCopyInviteText()}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-100 cursor-pointer disabled:opacity-40"
              >
                {copiedMode === 'invite' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-indigo-400" />
                )}
                {copiedMode === 'invite'
                  ? l('已复制邀请文案', 'Invite Copied')
                  : l('复制完整邀请文案', 'Copy Full Invite')}
              </button>
              {shareUrl && (
                <a
                  href={shareUrl}
                  target="_blank"
                  rel="noreferrer"
                  title={l('在新标签页打开 Web 入会页', 'Open Web Join Page in New Tab')}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs text-slate-300 shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  {l('打开', 'Open')}
                </a>
              )}
            </div>
          </div>

          {/* Host / Admin Guest Access Controls */}
          {canManageShare && !isGuestViewer && (
            <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
              <button
                type="button"
                disabled={updating}
                onClick={() => void handleUpdateShare({ publicJoinEnabled: !publicJoinEnabled })}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer disabled:opacity-50 ${
                  publicJoinEnabled
                    ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/20'
                    : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {publicJoinEnabled ? (
                  <ShieldCheck className="w-3.5 h-3.5" />
                ) : (
                  <ShieldOff className="w-3.5 h-3.5 text-amber-400" />
                )}
                {publicJoinEnabled
                  ? l('外部免登录入会：已开启', 'Guest Link Join: ON')
                  : l('外部免登录入会：已关闭', 'Guest Link Join: OFF')}
              </button>

              <button
                type="button"
                disabled={updating}
                onClick={() => void handleUpdateShare({ resetToken: true })}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-300 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${updating ? 'animate-spin' : ''}`} />
                {l('重置链接', 'Reset Link')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
