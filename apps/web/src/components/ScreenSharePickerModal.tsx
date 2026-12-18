import { useEffect, useMemo, useState } from 'react';
import {
  AppWindow,
  Check,
  Film,
  FileText,
  Loader2,
  Monitor,
  MonitorUp,
  Presentation,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Volume2,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { isAndroidNativeApp, type ScreenShareQualityMode } from '../lib/android-screen-share';
import {
  listDesktopScreenSources,
  requestDesktopScreenPermission,
  type DesktopScreenSource,
  type DesktopScreenSourcesResponse,
} from '../lib/desktop-screen-share';
import { isTauriDesktop } from '../lib/desktop-updater';
import { openNativePrivacySettings } from '../lib/media-permissions';

export interface ScreenShareSelection {
  mode: ScreenShareQualityMode;
  shareAudio: boolean;
  desktopSource?: DesktopScreenSource;
  useSystemFallback?: boolean;
}

// The OS prompt cannot be cancelled from this page. Replace the picker (including
// its close, file-switch and fallback actions), but leave the room controls usable.
export function ScreenSharePending() {
  const { l } = useI18n();
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-3 top-1/3 z-[65] mx-auto flex w-fit max-w-sm items-center gap-2.5 rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-white shadow-xl"
    >
      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-emerald-400" />
      {l('正在等待系统授权，请在系统提示中确认或取消屏幕共享。',
        'Waiting for system permission. Confirm or cancel screen sharing in the system prompt.')}
    </div>
  );
}

export function ScreenSharePickerModal({
  open,
  busy,
  onClose,
  onStart,
  onOpenFileShare,
}: {
  open: boolean;
  busy?: boolean;
  onClose: () => void;
  onStart: (selection: ScreenShareSelection) => void;
  onOpenFileShare?: () => void;
}) {
  const { l } = useI18n();
  const isAndroid = isAndroidNativeApp();
  const isDesktop = isTauriDesktop();

  const [loading, setLoading] = useState(false);
  const [desktopResp, setDesktopResp] = useState<DesktopScreenSourcesResponse | null>(null);
  const [tab, setTab] = useState<'all' | 'display' | 'window'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<ScreenShareQualityMode>(() => (isAndroid ? 'video' : 'document'));
  const [shareAudio, setShareAudio] = useState<boolean>(true);

  const loadSources = async () => {
    if (!isDesktop) return;
    setLoading(true);
    try {
      const res = await listDesktopScreenSources();
      setDesktopResp(res);
      if (res.supported && res.sources.length > 0) {
        setSelectedId((prev) =>
          prev && res.sources.some((s) => s.id === prev) ? prev : res.sources[0]!.id
        );
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    if (isDesktop) {
      void loadSources();
    }
  }, [open, isDesktop]);

  const sources = desktopResp?.sources ?? [];
  const displays = useMemo(() => sources.filter((s) => s.kind === 'display'), [sources]);
  const windows = useMemo(() => sources.filter((s) => s.kind === 'window'), [sources]);
  const visibleSources = useMemo(() => {
    if (tab === 'display') return displays;
    if (tab === 'window') return windows;
    return sources;
  }, [tab, displays, windows, sources]);

  const selectedSource = useMemo(
    () => sources.find((s) => s.id === selectedId) ?? sources[0] ?? null,
    [sources, selectedId]
  );

  if (!open) return null;
  if (busy) return <ScreenSharePending />;

  const isNativeMacPicker = Boolean(desktopResp?.supported);
  const needsMacPermission = isNativeMacPicker && !desktopResp?.hasPermission;
  const canStart = isNativeMacPicker ? Boolean(selectedSource && !needsMacPermission) : true;

  const handleConfirm = (overrideSource?: DesktopScreenSource) => {
    if (isNativeMacPicker) {
      const target = overrideSource ?? selectedSource;
      if (!target) return;
      onStart({
        mode,
        shareAudio: shareAudio && Boolean(desktopResp?.supportsSystemAudio),
        desktopSource: target,
      });
    } else {
      onStart({ mode, shareAudio });
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-3 sm:p-5 bg-slate-950/75 backdrop-blur-sm">
      <div
        className={`w-full ${
          isNativeMacPicker ? 'max-w-3xl' : 'max-w-lg'
        } rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]`}
      >
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <MonitorUp className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white truncate">
                {isNativeMacPicker
                  ? l('选择共享屏幕或应用窗口', 'Choose Screen or Window to Share')
                  : isAndroid
                    ? l('手机屏幕共享设置', 'Android Screen Share Settings')
                    : l('屏幕共享设置', 'Screen Share Settings')}
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                {isNativeMacPicker
                  ? l(
                      '支持单窗口隐私共享、多显示器选择与免驱动零回声电脑伴音',
                      'Share a single window or monitor with zero-echo system audio'
                    )
                  : isAndroid
                    ? l(
                        '自动适配横竖屏切换（看全屏视频自动切 720p 横屏），支持抗花屏流畅模式',
                        'Auto landscape/portrait resize & anti-pixelation video mode'
                      )
                    : l(
                        '点击「开始共享」后可在系统窗口中选择整个屏幕、单个应用或标签页',
                        'Choose a monitor, application window, or browser tab in the next prompt'
                      )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isNativeMacPicker && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadSources()}
                title={l('刷新屏幕和窗口列表', 'Refresh screens & windows')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">{l('刷新', 'Refresh')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
          {onOpenFileShare && (
            <div className="rounded-xl border border-indigo-500/35 bg-indigo-500/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-indigo-500/20 border border-indigo-500/35 flex items-center justify-center text-indigo-300 shrink-0">
                  <Presentation className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">
                    {l('想直接共享文档、表格、PDF 或图片？', 'Want to share a doc, sheet, PDF, or image?')}
                  </div>
                  <div className="text-[11px] text-indigo-200/80">
                    {l(
                      '无需系统录屏权限 · 手机/桌面/Web 全端清晰跟看演示',
                      'No screen-recording permission needed · Synced presenter view across all devices'
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenFileShare}
                className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer shrink-0"
              >
                <Presentation className="w-3.5 h-3.5" />
                <span>{l('共享文档 / 文件', 'Share Doc / File')}</span>
              </button>
            </div>
          )}

          {/* Native macOS Display & Window Picker */}
          {isNativeMacPicker && (
            <>
              {loading && sources.length === 0 ? (
                <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
                  <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
                  <span>{l('正在扫描桌面显示器与已打开窗口...', 'Scanning displays & open windows...')}</span>
                </div>
              ) : needsMacPermission ? (
                <div className="rounded-xl bg-amber-950/40 border border-amber-500/35 p-4 space-y-3">
                  <div className="flex items-start gap-3">
                    <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-amber-200">
                        {l('需要开启 macOS「录屏与系统录音」权限', 'macOS Screen Recording Permission Required')}
                      </div>
                      <p className="text-[11px] text-amber-200/80 leading-relaxed">
                        {l(
                          '授权后即可在列表里自由选择「单个应用窗口」或「外接显示器」，并支持免驱动共享电脑声音。若刚升级过客户端，请在系统设置里选中 NebulaLoom 点下方「-」删除后，再点「+」重新添加并完全退出重启客户端（或直接点击上方「共享文档 / 文件」免权限演示）。',
                          'Grant Screen Recording permission to pick individual app windows, monitors, and share Mac audio. After upgrading the app, select NebulaLoom, click "-" to remove it, then "+" to re-add and restart.'
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pl-8">
                    <button
                      type="button"
                      onClick={() => {
                        void requestDesktopScreenPermission();
                        void openNativePrivacySettings('screen');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold cursor-pointer"
                    >
                      {l('打开系统录屏权限设置', 'Open Screen Recording Settings')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadSources()}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
                    >
                      {l('已授权，刷新列表', 'Refresh Now')}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onStart({ mode, shareAudio: false, useSystemFallback: true })
                      }
                      className="px-2.5 py-1.5 text-[11px] text-slate-400 hover:text-white underline cursor-pointer"
                    >
                      {l('改用默认全屏共享', 'Use basic full-screen fallback')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Category Filter Tabs */}
                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        { id: 'all', label: l(`全部 (${sources.length})`, `All (${sources.length})`) },
                        { id: 'display', label: l(`桌面屏幕 (${displays.length})`, `Screens (${displays.length})`) },
                        { id: 'window', label: l(`应用窗口 (${windows.length})`, `Windows (${windows.length})`) },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTab(t.id)}
                        className={`px-3 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
                          tab === t.id
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  {/* Preview Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-[42vh] overflow-y-auto pr-1">
                    {visibleSources.map((src) => {
                      const active = selectedSource?.id === src.id;
                      return (
                        <button
                          key={src.id}
                          type="button"
                          onClick={() => setSelectedId(src.id)}
                          onDoubleClick={() => handleConfirm(src)}
                          className={`group text-left rounded-xl overflow-hidden border transition cursor-pointer flex flex-col bg-slate-950/90 ${
                            active
                              ? 'border-indigo-500 ring-2 ring-indigo-500/40'
                              : 'border-slate-800 hover:border-slate-600'
                          }`}
                        >
                          <div className="relative aspect-[16/10] w-full bg-slate-900 flex items-center justify-center overflow-hidden">
                            {src.thumbnail ? (
                              <img
                                src={src.thumbnail}
                                alt={src.title}
                                className="w-full h-full object-contain bg-slate-950"
                              />
                            ) : (
                              <div className="flex flex-col items-center gap-1.5 text-slate-500">
                                {src.kind === 'display' ? (
                                  <Monitor className="w-7 h-7 text-indigo-400/70" />
                                ) : (
                                  <AppWindow className="w-7 h-7 text-emerald-400/70" />
                                )}
                                <span className="text-[10px] font-mono">
                                  {src.width}×{src.height}
                                </span>
                              </div>
                            )}

                            <span
                              className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[9px] font-semibold backdrop-blur-sm ${
                                src.kind === 'display'
                                  ? 'bg-indigo-600/85 text-white'
                                  : 'bg-slate-900/85 text-slate-200 border border-slate-700'
                              }`}
                            >
                              {src.kind === 'display'
                                ? src.isMain
                                  ? l('主屏幕', 'Main')
                                  : l('显示器', 'Display')
                                : src.appName}
                            </span>

                            {active && (
                              <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-indigo-500 text-white flex items-center justify-center shadow">
                                <Check className="w-3 h-3" />
                              </span>
                            )}
                          </div>

                          <div className="px-2.5 py-2 min-w-0">
                            <div className="text-xs font-medium text-white truncate" title={src.title}>
                              {src.title}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate font-mono mt-0.5">
                              {src.kind === 'window' ? `${src.appName} · ` : ''}
                              {src.width}×{src.height}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          {/* Compact Platform Banner for Android / Web / Windows */}
          {!isNativeMacPicker && (
            <div className="rounded-xl bg-slate-950/75 border border-slate-800 p-3.5 flex items-start gap-3">
              {isAndroid ? (
                <Smartphone className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <Monitor className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
              )}
              <div className="text-xs text-slate-300 leading-relaxed">
                {isAndroid
                  ? l(
                      '开启共享后可直接切换到任意视频或办公 App。手机横屏全屏播放时，画面会自动切换为宽屏高清，无需手动调整。',
                      'Switch to any app after starting. Rotating to landscape fullscreen automatically switches to widescreen HD.'
                    )
                  : l(
                      '点击下方「开始共享」后，浏览器/系统将弹出源选择窗口，可自由选择整个屏幕、单个应用窗口或指定标签页。',
                      'Click Start Sharing to pick an entire screen, individual window, or tab in the system selector.'
                    )}
              </div>
            </div>
          )}

          {/* Quality Mode Selector (DingTalk / Feishu style) */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-200">
              {l('画面优化模式', 'Share Optimization Mode')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setMode('document')}
                className={`p-3 rounded-xl border text-left transition cursor-pointer flex items-start gap-2.5 ${
                  mode === 'document'
                    ? 'bg-indigo-600/15 border-indigo-500 ring-1 ring-indigo-500/40'
                    : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                }`}
              >
                <FileText className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-semibold text-white">
                    {l('清晰度优先（PPT / 代码 / 文档）', 'Clarity First (Docs / Code)')}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {l('更高分辨率与文字锐度，适合演示文稿与表格', 'Sharp text and high resolution for slides & tables')}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setMode('video')}
                className={`p-3 rounded-xl border text-left transition cursor-pointer flex items-start gap-2.5 ${
                  mode === 'video'
                    ? 'bg-emerald-600/15 border-emerald-500 ring-1 ring-emerald-500/40'
                    : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                }`}
              >
                <Film className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-semibold text-white">
                    {l('流畅度优先（视频 / 动画 / 抗花屏）', 'Motion Smooth (Video / Clips)')}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {l('更高帧率与动态码率，显著减少视频播放花屏', 'Higher FPS & motion rate control for smooth video playback')}
                  </div>
                </div>
              </button>
            </div>
          </div>

          {/* Share System / App Audio Toggle */}
          <label className="flex items-center justify-between gap-3 rounded-xl bg-slate-950/80 border border-slate-800 px-3.5 py-3 cursor-pointer hover:border-slate-700 transition">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-indigo-500/15 text-indigo-300 flex items-center justify-center shrink-0">
                <Volume2 className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white">
                  {isAndroid
                    ? l('同时共享手机应用声音（视频 / 音乐）', 'Share App Audio (Video / Music)')
                    : l('同时共享电脑声音（独立立体声音轨）', 'Share Computer Audio (Stereo Track)')}
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  {isNativeMacPicker && desktopResp && !desktopResp.supportsSystemAudio
                    ? l('需要 macOS 13.0 或更高版本才支持免驱动系统声音', 'Requires macOS 13.0+ for driverless system audio')
                    : l(
                        '走 128kbps 独立伴音通道，闭麦也能正常共享声音，自动排除会议回声',
                        'Dedicated 128kbps stereo track — works even when muted, zero meeting echo'
                      )}
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={
                isNativeMacPicker && desktopResp && !desktopResp.supportsSystemAudio
                  ? false
                  : shareAudio
              }
              disabled={Boolean(
                isNativeMacPicker && desktopResp && !desktopResp.supportsSystemAudio
              )}
              onChange={(e) => setShareAudio(e.target.checked)}
              className="w-4 h-4 accent-emerald-500 shrink-0"
            />
          </label>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-3">
          <div className="text-[11px] text-slate-400 truncate">
            {isNativeMacPicker && selectedSource
              ? l(`已选：${selectedSource.title}`, `Selected: ${selectedSource.title}`)
              : mode === 'video'
                ? l('当前：视频流畅抗花屏模式', 'Mode: Smooth Video')
                : l('当前：文档清晰演示模式', 'Mode: Document Clarity')}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
            >
              {l('取消', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={!canStart}
              onClick={() => handleConfirm()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-45"
            >
              <MonitorUp className="w-3.5 h-3.5" />
              {l('开始共享', 'Start Sharing')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
