import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { useI18n } from '../i18n';
import {
  CLIENT_COMMIT,
  CLIENT_VERSION_TAG,
  detectClientPlatform,
} from '../lib/app-version';
import {
  checkForClientUpdates,
  downloadAndInstallDesktopUpdate,
  formatBytes,
  installCachedAndroidUpdate,
  relaunchDesktopApp,
  useDesktopUpdater,
} from '../lib/desktop-updater';
import { ReleaseNotesSummary } from './ReleaseNotesSummary';
import { PLAY_BUILD } from '../lib/distribution';

/**
 * Compact inline version & auto-update strip embedded inside pre-login gates
 * (`ServerConnectionGate` and `AuthGate`) so Desktop & Android users can always
 * check, download, verify, and install client updates right from the login page.
 */
export function ClientUpdateStrip() {
  return PLAY_BUILD
    ? <div className="text-center text-xs text-slate-400">NebulaLoom {CLIENT_VERSION_TAG} · Google Play</div>
    : <DirectUpdateStrip />;
}

function DirectUpdateStrip() {
  const { locale, brandName, l } = useI18n();
  const updater = useDesktopUpdater();

  const isBusy =
    updater.status === 'checking' ||
    updater.status === 'downloading' ||
    updater.status === 'installing';

  const showActionCard =
    updater.status === 'available' ||
    updater.status === 'unreachable' ||
    updater.status === 'downloading' ||
    updater.status === 'installing' ||
    updater.status === 'permission-required' ||
    updater.status === 'installer-launched' ||
    updater.status === 'ready-to-relaunch' ||
    updater.status === 'error';

  return (
    <div className="space-y-2.5">
      {showActionCard && (
        <div
          className={`rounded-xl border p-3 space-y-2 ${
            updater.status === 'error'
              ? 'border-rose-500/40 bg-rose-950/40'
              : updater.status === 'unreachable'
                ? 'border-amber-500/40 bg-amber-950/35'
                : updater.status === 'ready-to-relaunch' || updater.status === 'installer-launched'
                  ? 'border-emerald-500/40 bg-emerald-950/35'
                  : 'border-indigo-500/45 bg-indigo-950/40'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {updater.status === 'error' ? (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              ) : updater.status === 'unreachable' ? (
                <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
              ) : updater.status === 'ready-to-relaunch' ||
                updater.status === 'installer-launched' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : updater.status === 'downloading' || updater.status === 'installing' ? (
                <Loader2 className="w-4 h-4 text-indigo-400 animate-spin shrink-0" />
              ) : (
                <Sparkles className="w-4 h-4 text-indigo-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">
                  {updater.status === 'error'
                    ? l('更新安装异常', 'Update Error')
                    : updater.status === 'unreachable'
                      ? l('网络不可达 · 无法连接更新源', 'Update Source Unreachable')
                      : updater.status === 'ready-to-relaunch'
                        ? l(`新版本 ${updater.latestTag} 已就绪`, `${updater.latestTag} Ready`)
                        : updater.status === 'permission-required'
                          ? l('请允许应用内安装更新', 'Allow App Installs')
                          : updater.status === 'installer-launched'
                            ? l(`已调起 ${updater.latestTag} 安装器`, `Installer Opened (${updater.latestTag})`)
                            : updater.status === 'installing'
                              ? l('正在校验安装包...', 'Verifying Package...')
                              : updater.status === 'downloading'
                                ? l(`正在下载 ${updater.latestTag}...`, `Downloading ${updater.latestTag}...`)
                                : l(`发现客户端新版本 ${updater.latestTag}`, `New Version ${updater.latestTag}`)}
                </div>
                {updater.latestTag && updater.status !== 'error' && updater.status !== 'unreachable' && (
                  <div className="text-[10px] font-mono text-slate-400">
                    {CLIENT_VERSION_TAG} → {updater.latestTag}
                  </div>
                )}
              </div>
            </div>
          </div>

          {updater.status === 'available' && (
            <div className="space-y-2">
              <ReleaseNotesSummary
                notes={updater.releaseNotes}
                publishedAt={updater.publishedAt}
                packageSize={updater.androidApk?.size}
                platformKind={updater.platformKind}
                compact
              />
              <div className="flex items-center gap-2">
                {updater.canInstallInApp ? (
                  <button
                    type="button"
                    onClick={() => void downloadAndInstallDesktopUpdate()}
                    className="keep-white flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {updater.platformKind === 'android'
                      ? l('立即下载并安装', 'Download & Install')
                      : l('立即更新客户端', 'Update Now')}
                  </button>
                ) : (
                  <a
                    href={updater.releaseUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="keep-white flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    {l('前往下载新版', 'Download Update')}
                  </a>
                )}
              </div>
            </div>
          )}

          {(updater.status === 'downloading' || updater.status === 'installing') && (
            <div className="space-y-1.5">
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-indigo-500 transition-all duration-200"
                  style={{ width: `${Math.max(4, updater.percent)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3 text-emerald-400" />
                  {updater.status === 'installing'
                    ? updater.platformKind === 'android'
                      ? l('安装包完整性校验与安装中', 'Verifying package integrity...')
                      : l('正在校验安装包安全签名', 'Verifying security signature')
                    : updater.totalBytes > 0
                      ? `${formatBytes(updater.downloadedBytes)} / ${formatBytes(updater.totalBytes)}`
                      : formatBytes(updater.downloadedBytes)}
                </span>
                <span>{updater.percent}%</span>
              </div>
            </div>
          )}

          {updater.status === 'permission-required' && (
            <div className="space-y-2">
              <p className="text-[11px] text-amber-300 leading-relaxed">
                {l(
                  '安装包已下载完成。请在系统设置开启「允许来自此来源的应用」后返回点击下方按钮继续安装。',
                  'APK downloaded. Enable "Allow from this source" in Settings, then tap Continue.'
                )}
              </p>
              <button
                type="button"
                onClick={() => void installCachedAndroidUpdate()}
                className="keep-white w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                {l('已开启权限，继续安装', 'Continue Install')}
              </button>
            </div>
          )}

          {updater.status === 'installer-launched' && (
            <button
              type="button"
              onClick={() => void installCachedAndroidUpdate()}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {l('重新调起系统安装器', 'Reopen Installer')}
            </button>
          )}

          {updater.status === 'ready-to-relaunch' && (
            <button
              type="button"
              onClick={() => void relaunchDesktopApp()}
              className="keep-white w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" />
              {l('立即重启完成更新', 'Restart & Apply Update')}
            </button>
          )}

          {(updater.status === 'error' || updater.status === 'unreachable') && (
            <div className="space-y-1.5">
              {updater.error && (
                <div
                  className={`text-[11px] leading-relaxed break-words ${
                    updater.status === 'unreachable' ? 'text-amber-200' : 'text-rose-300'
                  }`}
                >
                  {updater.error}
                </div>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void checkForClientUpdates()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  {l('重试检查', 'Retry')}
                </button>
                <a
                  href={updater.releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/35 text-[11px] font-medium text-indigo-200"
                >
                  <ExternalLink className="w-3 h-3" />
                  {l('手动下载', 'Manual Download')}
                </a>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Version + Manual Check Trigger */}
      <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-500">
        <span className="truncate">
          {brandName} {detectClientPlatform(locale)} · {CLIENT_VERSION_TAG} ({CLIENT_COMMIT})
        </span>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void checkForClientUpdates()}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800/80 hover:bg-slate-800 border border-slate-700/80 text-[10px] font-sans text-slate-300 hover:text-white cursor-pointer disabled:opacity-50 shrink-0"
        >
          {updater.status === 'checking' ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin text-indigo-400" />
              {l('检查中...', 'Checking...')}
            </>
          ) : updater.status === 'up-to-date' ? (
            <>
              <CheckCircle2 className="w-3 h-3 text-emerald-400" />
              {l('已是最新', 'Up to date')}
            </>
          ) : (
            <>
              <RefreshCw className="w-3 h-3 text-indigo-400" />
              {l('检查更新', 'Check Update')}
            </>
          )}
        </button>
      </div>
    </div>
  );
}
