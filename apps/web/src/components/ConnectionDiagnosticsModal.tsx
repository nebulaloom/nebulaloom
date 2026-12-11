import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  LogOut,
  RefreshCw,
  Server,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { forceReconnectRealtime, type RealtimeStatusSnapshot } from '../api';
import { useI18n } from '../i18n';

export function ConnectionDiagnosticsModal({
  open,
  status,
  canSwitchServer,
  canLogout,
  onRefreshBootstrap,
  onSwitchServer,
  onLogout,
  onToast,
  onClose,
}: {
  open: boolean;
  status: RealtimeStatusSnapshot;
  canSwitchServer: boolean;
  canLogout: boolean;
  onRefreshBootstrap: () => Promise<void>;
  onSwitchServer: () => void;
  onLogout: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
  onClose: () => void;
}) {
  const { l } = useI18n();
  const [testing, setTesting] = useState(false);
  const [lastResult, setLastResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!open) {
      setLastResult(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isBusy = testing || status.checking;

  const handleRunTest = async () => {
    setTesting(true);
    try {
      const res = await forceReconnectRealtime();
      setLastResult({ ok: res.ok, message: res.message });
      onToast(res.message, res.ok ? 'info' : 'error');
      if (res.ok) {
        void onRefreshBootstrap().catch(() => {});
      }
    } finally {
      setTesting(false);
    }
  };

  const stateMeta =
    status.state === 'connected'
      ? {
          label: l('已在线连接', 'Connected'),
          badge: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300',
          Icon: Wifi,
        }
      : status.state === 'degraded_http'
        ? {
            label: l('HTTP 兼容同步中', 'HTTP Fallback Sync'),
            badge: 'bg-sky-500/15 border-sky-500/35 text-sky-300',
            Icon: RefreshCw,
          }
        : status.state === 'reconnecting' || status.state === 'connecting'
          ? {
              label: l('正在重连检测...', 'Reconnecting...'),
              badge: 'bg-amber-500/15 border-amber-500/35 text-amber-300',
              Icon: RefreshCw,
            }
          : {
              label: l('当前离线', 'Offline'),
              badge: 'bg-rose-500/15 border-rose-500/35 text-rose-300',
              Icon: WifiOff,
            };

  const StateIcon = stateMeta.Icon;

  const formatTime = (ts: number | null) => {
    if (!ts) return '—';
    try {
      return new Date(ts).toLocaleTimeString();
    } catch {
      return '—';
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl overflow-hidden text-slate-100"
      >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-semibold whitespace-nowrap ${stateMeta.badge}`}>
              <StateIcon className={`w-3.5 h-3.5 shrink-0 ${isBusy ? 'animate-spin' : ''}`} />
              <span>{stateMeta.label}</span>
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Diagnostic Body */}
        <div className="p-4 space-y-3.5">
          {/* Reason Banner */}
          {(status.lastError || lastResult) && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed flex items-start gap-2 ${
                lastResult?.ok || status.state === 'connected'
                  ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                  : 'bg-rose-500/10 border-rose-500/35 text-rose-200'
              }`}
            >
              {lastResult?.ok || status.state === 'connected' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 break-words">
                <div className="font-semibold mb-0.5">
                  {lastResult?.ok || status.state === 'connected'
                    ? l('检测结果', 'Check Result')
                    : l('断线原因', 'Disconnect Reason')}
                </div>
                <div className="text-[11px] opacity-90">
                  {lastResult?.message || status.lastError}
                </div>
              </div>
            </div>
          )}

          {/* Compact Telemetry Grid */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 divide-y divide-slate-800/80 text-xs">
            <div className="px-3 py-2 flex items-center justify-between gap-3">
              <span className="text-slate-400 whitespace-nowrap">{l('当前服务器', 'Server')}</span>
              <span className="font-mono text-[11px] text-slate-200 truncate">
                {status.serverUrl || '—'}
              </span>
            </div>
            <div className="px-3 py-2 flex items-center justify-between gap-3">
              <span className="text-slate-400 whitespace-nowrap">{l('系统网络上报', 'OS Network')}</span>
              <span
                className={`text-[11px] font-medium whitespace-nowrap ${
                  status.browserOnline ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {status.browserOnline
                  ? l('在线 (navigator.onLine = true)', 'Online')
                  : l('上报离线（将忽略并直连实测）', 'Reported Offline (bypassed on probe)')}
              </span>
            </div>
            <div className="px-3 py-2 flex items-center justify-between gap-3">
              <span className="text-slate-400 whitespace-nowrap">{l('最近检测 / 延迟', 'Last Check / RTT')}</span>
              <span className="font-mono text-[11px] text-slate-300 whitespace-nowrap">
                {formatTime(status.lastCheckAt)}
                {status.latencyMs != null ? ` · ${status.latencyMs}ms` : ''}
              </span>
            </div>
            <div className="px-3 py-2 flex items-center justify-between gap-3">
              <span className="text-slate-400 whitespace-nowrap">{l('上次成功在线', 'Last Online')}</span>
              <span className="font-mono text-[11px] text-slate-300 whitespace-nowrap">
                {formatTime(status.lastConnectedAt)}
                {status.lastWsCloseCode ? ` · WS ${status.lastWsCloseCode}` : ''}
              </span>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="space-y-2 pt-1">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleRunTest()}
              className="keep-white w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isBusy ? 'animate-spin' : ''}`} />
              <span>
                {isBusy
                  ? l('正在实测服务器并重连...', 'Probing server & reconnecting...')
                  : l('立即重新检测并恢复连接', 'Test Server & Reconnect Now')}
              </span>
            </button>

            <div className="grid grid-cols-2 gap-2">
              {canSwitchServer && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSwitchServer();
                  }}
                  className="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Server className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>{l('切换服务器', 'Switch Server')}</span>
                </button>
              )}
              {status.lastErrorCode === 'auth_expired' && canLogout ? (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onLogout();
                  }}
                  className="py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-xs text-rose-200 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>{l('重新登录', 'Sign In Again')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    void onRefreshBootstrap()
                      .then(() => {
                        onToast(l('已重新同步工作台数据', 'Workspace data refreshed'));
                      })
                      .catch((err) => {
                        onToast(err instanceof Error ? err.message : String(err), 'error');
                      });
                  }}
                  className={`py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    canSwitchServer ? '' : 'col-span-2'
                  }`}
                >
                  <RefreshCw className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>{l('刷新工作台数据', 'Refresh Data')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
