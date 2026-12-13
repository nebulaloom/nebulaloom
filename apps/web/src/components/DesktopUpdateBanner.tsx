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
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { CLIENT_VERSION_TAG } from '../lib/app-version';
import {
  dismissDesktopUpdateBanner,
  downloadAndInstallDesktopUpdate,
  formatBytes,
  installCachedAndroidUpdate,
  relaunchDesktopApp,
  useDesktopUpdater,
} from '../lib/desktop-updater';
import { ReleaseNotesSummary } from './ReleaseNotesSummary';

/**
 * Proactive floating app-update prompt shown automatically on Desktop (Tauri v2)
 * and Android (Capacitor) whenever a newer release is detected, with structured
 * release highlights ("更新摘要"), 1-click in-app update start, live progress,
 * and clean error retry.
 */
export function DesktopUpdateBanner() {
  const { l } = useI18n();
  const updater = useDesktopUpdater();

  if (!updater.supported) return null;

  const isActiveState =
    updater.status === 'available' ||
    updater.status === 'downloading' ||
    updater.status === 'installing' ||
    updater.status === 'permission-required' ||
    updater.status === 'installer-launched' ||
    updater.status === 'ready-to-relaunch' ||
    ((updater.status === 'error' || updater.status === 'unreachable') && Boolean(updater.latestVersion));

  if (!isActiveState) return null;
  if (
    (updater.status === 'available' || updater.status === 'error' || updater.status === 'unreachable') &&
    updater.dismissedVersion &&
    updater.dismissedVersion === updater.latestVersion
  ) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-label={l('客户端版本更新提示', 'Client Update Available')}
      className="fixed top-[calc(env(safe-area-inset-top,0px)+12px)] sm:top-14 left-3 right-3 sm:left-auto sm:right-4 z-[70] sm:w-[376px] rounded-2xl border border-indigo-500/45 bg-slate-900/98 backdrop-blur-xl shadow-2xl p-4 space-y-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          {updater.status === 'error' ? (
            <div className="w-8 h-8 rounded-xl bg-rose-500/15 border border-rose-500/35 flex items-center justify-center shrink-0">
              <AlertCircle className="w-4 h-4 text-rose-400" />
            </div>
          ) : updater.status === 'unreachable' ? (
            <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0">
              <WifiOff className="w-4 h-4 text-amber-400" />
            </div>
          ) : updater.status === 'ready-to-relaunch' || updater.status === 'installer-launched' ? (
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            </div>
          ) : updater.status === 'downloading' || updater.status === 'installing' ? (
            <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/35 flex items-center justify-center shrink-0">
              <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
            </div>
          ) : (
            <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/35 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-indigo-400" />
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs font-bold text-white truncate">
              {updater.status === 'error'
                ? l(`更新 ${updater.latestTag || ''} 遇到问题`, `Update ${updater.latestTag || ''} Failed`)
                : updater.status === 'unreachable'
                  ? l('暂时无法连接更新源', 'Update Source Unreachable')
                  : updater.status === 'ready-to-relaunch'
                  ? l(`NebulaLoom ${updater.latestTag} 已安装就绪`, `NebulaLoom ${updater.latestTag} Ready`)
                  : updater.status === 'permission-required'
                    ? l('请开启应用内安装权限', 'Allow App Installs')
                    : updater.status === 'installer-launched'
                      ? l(`已调起 ${updater.latestTag} 安装器`, `Installer Opened (${updater.latestTag})`)
                      : updater.status === 'installing'
                        ? l('正在校验安装包并启动安装...', 'Verifying & Launching Installer...')
                        : updater.status === 'downloading'
                          ? l(`正在下载 ${updater.latestTag}...`, `Downloading ${updater.latestTag}...`)
                          : l(`发现客户端新版本 ${updater.latestTag}`, `Update ${updater.latestTag} Available`)}
            </div>
            <div className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
              {CLIENT_VERSION_TAG} → {updater.latestTag}
            </div>
          </div>
        </div>

        {(updater.status === 'available' ||
          updater.status === 'error' ||
          updater.status === 'permission-required' ||
          updater.status === 'installer-launched') && (
          <button
            type="button"
            onClick={dismissDesktopUpdateBanner}
            title={l('稍后更新（可在顶栏随时再次打开）', 'Dismiss (reopen from top bar anytime)')}
            className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {updater.status === 'available' && (
        <>
          <ReleaseNotesSummary
            notes={updater.releaseNotes}
            publishedAt={updater.publishedAt}
            packageSize={updater.androidApk?.size}
            platformKind={updater.platformKind}
          />
          <div className="flex items-center gap-2">
            {updater.canInstallInApp ? (
              <button
                type="button"
                onClick={() => void downloadAndInstallDesktopUpdate()}
                className="keep-white flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white shadow-sm cursor-pointer transition"
              >
                <Download className="w-3.5 h-3.5" />
                {updater.platformKind === 'android'
                  ? l('立即下载并安装', 'Download & Install')
                  : l('立即更新', 'Update Now')}
              </button>
            ) : (
              <a
                href={updater.releaseUrl}
                target="_blank"
                rel="noreferrer"
                className="keep-white flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white transition"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                {l('前往下载新版', 'Download Update')}
              </a>
            )}
            <button
              type="button"
              onClick={dismissDesktopUpdateBanner}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer transition"
            >
              {l('稍后', 'Later')}
            </button>
          </div>
        </>
      )}

      {(updater.status === 'downloading' || updater.status === 'installing') && (
        <div className="space-y-2">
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
              '安装包已下载完成。请在系统设置中打开「允许来自此来源的应用」，返回后点击下方按钮即可直接安装（无需重新下载）。',
              'APK downloaded. Enable "Allow from this source" in Android Settings, then tap Continue Install.'
            )}
          </p>
          <button
            type="button"
            onClick={() => void installCachedAndroidUpdate()}
            className="keep-white w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {l('已开启权限，继续安装', 'Continue Install')}
          </button>
        </div>
      )}

      {updater.status === 'installer-launched' && (
        <div className="space-y-2">
          <p className="text-[11px] text-emerald-300 leading-relaxed">
            {l(
              '已校验安装包并调起 Android 系统安装器，请在系统弹窗中点击「更新 / 安装」。',
              'Verified APK handed to Android installer. Confirm Update in the system prompt.'
            )}
          </p>
          <button
            type="button"
            onClick={() => void installCachedAndroidUpdate()}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {l('重新调起系统安装器', 'Reopen Installer')}
          </button>
        </div>
      )}

      {updater.status === 'ready-to-relaunch' && (
        <div className="space-y-2">
          <p className="text-[11px] text-emerald-300">
            {l(
              '更新包已通过签名校验并安装完成，重启应用即可生效。',
              'Update verified and installed. Restart NebulaLoom to apply.'
            )}
          </p>
          <button
            type="button"
            onClick={() => void relaunchDesktopApp()}
            className="keep-white w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
            {l('立即重启完成更新', 'Restart & Apply Update')}
          </button>
        </div>
      )}

      {(updater.status === 'error' || updater.status === 'unreachable') && (
        <div className="space-y-2">
          {updater.error && (
            <div
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] break-words ${
                updater.status === 'unreachable'
                  ? 'bg-amber-950/60 border-amber-500/30 text-amber-200'
                  : 'bg-rose-950/60 border-rose-500/30 text-rose-200'
              }`}
            >
              {updater.error}
            </div>
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void downloadAndInstallDesktopUpdate()}
              className="keep-white flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {l('重试更新', 'Retry Update')}
            </button>
            <a
              href={updater.releaseUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              {l('手动下载', 'Manual')}
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
