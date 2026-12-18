import { IdentityPortabilityPanel } from '../components/IdentityPortabilityPanel';
import { SiteLifecyclePanel } from '../components/SiteLifecyclePanel';
import { useEffect, useState } from 'react';
import {
  BellRing,
  Check,
  CheckCheck,
  CheckCircle2,
  Download,
  ExternalLink,
  Globe,
  Info,
  Keyboard,
  KeyRound,
  Laptop,
  Loader2,
  Moon,
  Palette,
  PhoneCall,
  RefreshCw,
  RotateCw,
  Send,
  Server,
  ShieldCheck,
  Smartphone,
  Sun,
  Sunset,
  Trash2,
  Type,
  User,
  Video,
  Waves,
  WifiOff,
} from 'lucide-react';
import { getRealtimeStatus, invokePluginAction, type BootstrapData } from '../api';
import {
  OFFICIAL_DEMO_SERVER,
  getActiveServerId,
  getActiveServerProfile,
  getActiveServerUrl,
  isNativeClient,
  listServerProfiles,
  normalizeServerUrl,
  probeServerHealth,
  removeServerProfile,
  saveServerProfile,
  setActiveServerId,
  type ServerHealthInfo,
  type ServerProfile,
} from '../lib/server-connection';
import {
  CLIENT_BUILD_TIME,
  CLIENT_COMMIT,
  CLIENT_VERSION_TAG,
  GITHUB_RELEASES_URL,
  detectClientPlatform,
  getPreferredManualDownloadUrl,
  setServerClientUpdateSources,
} from '../lib/app-version';
import {
  checkForClientUpdates,
  downloadAndInstallDesktopUpdate,
  formatBytes,
  installCachedAndroidUpdate,
  relaunchDesktopApp,
  useDesktopUpdater,
} from '../lib/desktop-updater';
import { ReleaseNotesSummary } from '../components/ReleaseNotesSummary';
import {
  fetchPushGatewayConfig,
  getNativePushStatus,
  isAndroidBackgroundSyncSupported,
  listMyPushDevices,
  openAndroidFullScreenCallSettings,
  openAndroidNotificationSettings,
  requestAndroidBatteryExemption,
  requestAndroidNotificationPermission,
  savePushGatewayConfig,
  sendTestPushNotification,
  syncNativeBackgroundPushSession,
  type NativePushStatus,
  type PushGatewayPublicConfig,
  type RegisteredPushDevice,
} from '../lib/mobile-push';
import { LOCALE_OPTIONS, getIntlLocaleTag, useI18n } from '../i18n';
import { useTheme, type AccentColor, type ThemeMode } from '../theme';
import { PLAY_BUILD, PLAY_URL } from '../lib/distribution';
import { usePreferredRtcPlugin } from '../lib/rtc-preference';

const ACCENT_SWATCHES: Array<{ id: AccentColor; labelZh: string; labelEn: string; hex: string }> = [
  { id: 'indigo', labelZh: '靛蓝默认', labelEn: 'Indigo', hex: '#4f46e5' },
  { id: 'blue', labelZh: '星海蓝', labelEn: 'Ocean Blue', hex: '#2563eb' },
  { id: 'emerald', labelZh: '翡翠绿', labelEn: 'Emerald', hex: '#059669' },
  { id: 'violet', labelZh: '极光紫', labelEn: 'Violet', hex: '#7c3aed' },
  { id: 'rose', labelZh: '珊瑚红', labelEn: 'Rose', hex: '#e11d48' },
  { id: 'amber', labelZh: '琥珀橙', labelEn: 'Amber', hex: '#d97706' },
];

export function SettingsView({
  bootstrap,
  onRefreshBootstrap,
  onSwitchServer,
  onNavigate,
  onToast,
}: {
  bootstrap: BootstrapData;
  onRefreshBootstrap: () => void;
  onSwitchServer?: () => void;
  onNavigate?: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { locale, setLocale, l } = useI18n();
  const { themeMode, setThemeMode, accent, setAccent, fontScale, setFontScale } = useTheme();
  const { activeRtcPlugin, p2pEnabled, tytalkEnabled, anyRtcEnabled, setPreferred: setPreferredRtc } =
    usePreferredRtcPlugin(bootstrap);

  // Profile edit
  const [displayName, setDisplayName] = useState(bootstrap.principal?.displayName ?? '');
  const [email, setEmail] = useState(bootstrap.principal?.email ?? '');
  const [savingProfile, setSavingProfile] = useState(false);

  // Password change
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);

  // Multi-server management (Desktop / Mobile / Web switching)
  const [serverProfiles, setServerProfiles] = useState<ServerProfile[]>(() => listServerProfiles());
  const [activeServerId, setActiveSrvId] = useState<string | null>(() => getActiveServerId());
  const [serverName, setServerName] = useState('');
  const [serverUrl, setServerUrl] = useState(getActiveServerUrl());
  const [probingServer, setProbingServer] = useState(false);
  const [probeResult, setProbeResult] = useState<ServerHealthInfo | null>(null);
  const activeProfile = getActiveServerProfile();
  const nativeClient = isNativeClient();

  // Client & connected server version telemetry + Desktop In-App Updater / Releases check
  const [currentServerHealth, setCurrentServerHealth] = useState<ServerHealthInfo | null>(null);
  const updater = useDesktopUpdater();

  useEffect(() => {
    const target = getActiveServerUrl() || (typeof window !== 'undefined' ? window.location.origin : '');
    if (!target) return;
    let cancelled = false;
    void probeServerHealth(target)
      .then((info) => {
        if (!cancelled) {
          setCurrentServerHealth(info);
          if (info.clientUpdateBaseUrl || (info.clientUpdateBaseUrls && info.clientUpdateBaseUrls.length > 0)) {
            setServerClientUpdateSources(info);
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeServerId]);

  const handleCheckClientUpdate = async () => {
    const res = await checkForClientUpdates();
    if (res.status === 'available') {
      onToast(
        l(
          `发现客户端新版本 ${res.latestTag}（当前 ${CLIENT_VERSION_TAG}）`,
          `New client release ${res.latestTag} available (current ${CLIENT_VERSION_TAG})`
        )
      );
    } else if (res.status === 'up-to-date') {
      onToast(
        l(
          `当前客户端已是最新版本（${CLIENT_VERSION_TAG}）`,
          `Your client is up to date (${CLIENT_VERSION_TAG})`
        )
      );
    } else if (res.status === 'unreachable' && res.error) {
      onToast(res.error, 'error');
    } else if (res.status === 'error' && res.error) {
      onToast(res.error, 'error');
    }
  };

  const handleInstallDesktopUpdate = async () => {
    const res = await downloadAndInstallDesktopUpdate();
    if (res.status === 'ready-to-relaunch') {
      onToast(
        l(
          `NebulaLoom ${res.latestTag} 已完成安装，点击「立即重启应用」生效`,
          `NebulaLoom ${res.latestTag} installed — click Restart to apply`
        )
      );
    } else if (res.status === 'permission-required') {
      onToast(
        l(
          '安装包已下载完成，请在系统设置中允许 NebulaLoom 安装未知应用，返回后点击「继续安装」',
          'APK downloaded — enable "Allow from this source" in Settings, then tap Continue Install'
        )
      );
    } else if (res.status === 'installer-launched') {
      onToast(
        l(
          `已校验 ${res.latestTag} 安装包并调起系统安装器`,
          `Verified ${res.latestTag} APK and opened system installer`
        )
      );
    } else if (res.status === 'error' && res.error) {
      onToast(l(`下载或安装更新失败：${res.error}`, `Update install failed: ${res.error}`), 'error');
    }
  };

  // Admin IM Read-Receipt Policy
  const imEnabled = bootstrap.plugins.some(
    (p) => p.manifest.id === 'official.im' && p.status === 'enabled'
  );
  const canManageImPolicy = Boolean(
    bootstrap.principal?.permissions.includes('*') ||
      bootstrap.principal?.permissions.includes('im.settings.manage') ||
      bootstrap.principal?.permissions.includes('core.plugins.manage')
  );
  const [imReadReceipts, setImReadReceipts] = useState(true);
  const [imGroupReadDetail, setImGroupReadDetail] = useState(true);
  const [savingImPolicy, setSavingImPolicy] = useState(false);

  // Stage 2: Mobile Background Keep-Alive & Multi-Channel Push Gateway
  const androidBgSupported = isAndroidBackgroundSyncSupported();
  const canManagePushGateway = Boolean(
    bootstrap.principal?.permissions.includes('*') ||
      bootstrap.principal?.permissions.includes('core.plugins.manage') ||
      bootstrap.principal?.permissions.includes('org.roles.manage')
  );
  const [nativePushStatus, setNativePushStatus] = useState<NativePushStatus | null>(null);
  const playPush = PLAY_BUILD || nativePushStatus?.distribution === 'play';
  const [pushDevices, setPushDevices] = useState<RegisteredPushDevice[]>([]);
  const [pushConfig, setPushConfig] = useState<PushGatewayPublicConfig | null>(null);
  const [pushGatewayOpen, setPushGatewayOpen] = useState(false);
  const [fcmSaJson, setFcmSaJson] = useState('');
  const [apnsKeyId, setApnsKeyId] = useState('');
  const [apnsTeamId, setApnsTeamId] = useState('');
  const [apnsBundleId, setApnsBundleId] = useState('com.nebulaloom.mobile');
  const [apnsPrivateKey, setApnsPrivateKey] = useState('');
  const [apnsSandbox, setApnsSandbox] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [savingPushCfg, setSavingPushCfg] = useState(false);
  const [testingPush, setTestingPush] = useState(false);

  const refreshPushState = async () => {
    if (androidBgSupported) {
      const st = await getNativePushStatus();
      setNativePushStatus(st);
    }
    void listMyPushDevices()
      .then((list) => setPushDevices(list))
      .catch(() => {});
    if (canManagePushGateway) {
      void fetchPushGatewayConfig()
        .then((cfg) => {
          setPushConfig(cfg);
          setApnsKeyId(cfg.apnsKeyId || '');
          setApnsTeamId(cfg.apnsTeamId || '');
          setApnsBundleId(cfg.apnsBundleId || 'com.nebulaloom.mobile');
          setApnsSandbox(cfg.apnsSandbox);
          setWebhookUrl(cfg.webhookUrl || '');
        })
        .catch(() => {});
    }
  };

  useEffect(() => {
    void refreshPushState();
    const onVis = () => {
      if (document.visibilityState === 'visible' && androidBgSupported) {
        void getNativePushStatus().then((st) => setNativePushStatus(st));
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [androidBgSupported, canManagePushGateway]);

  const handleToggleAndroidKeepAlive = async () => {
    if (!bootstrap.principal) return;
    const nextEnabled = !(nativePushStatus?.keepAliveEnabled ?? true);
    if (nextEnabled && nativePushStatus && !nativePushStatus.notificationsGranted) {
      await requestAndroidNotificationPermission();
    }
    const updated = await syncNativeBackgroundPushSession({
      userId: bootstrap.principal.id,
      workspaceId: bootstrap.principal.workspaceId,
      instanceId: bootstrap.instanceFingerprint,
      lastEventSeq: getRealtimeStatus().lastEventSeq,
      enabledOverride: nextEnabled,
    });
    if (updated) {
      setNativePushStatus(updated);
      onToast(
        playPush
          ? !nextEnabled ? l('已关闭后台通知', 'Background notifications disabled')
            : updated.serviceRunning ? l('已注册推送设备', 'Push device registered')
              : l('推送尚未注册，请检查 Google Play 服务与服务器支持。', 'Push is not registered. Check Google Play services and server support.')
          : nextEnabled
          ? l('已开启后台保活与锁屏来电响铃服务', 'Background keep-alive & lock-screen call ringing enabled')
          : l('已关闭后台保活服务', 'Background keep-alive service stopped')
      );
      void listMyPushDevices().then((list) => setPushDevices(list)).catch(() => {});
    }
  };

  const handleSavePushGateway = async () => {
    setSavingPushCfg(true);
    try {
      const patch: Record<string, unknown> = {
        enabled: pushConfig?.enabled ?? true,
        apnsKeyId,
        apnsTeamId,
        apnsBundleId,
        apnsSandbox,
        webhookUrl,
      };
      if (fcmSaJson.trim()) patch.fcmServiceAccountJson = fcmSaJson.trim();
      if (apnsPrivateKey.trim()) patch.apnsPrivateKey = apnsPrivateKey.trim();
      if (webhookSecret.trim()) patch.webhookSecret = webhookSecret.trim();
      const updated = await savePushGatewayConfig(patch);
      setPushConfig(updated);
      setFcmSaJson('');
      setApnsPrivateKey('');
      setWebhookSecret('');
      onToast(l('推送网关配置已加密保存至 SecretVault', 'Push gateway config encrypted & saved'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingPushCfg(false);
    }
  };

  const handleSendTestPush = async () => {
    setTestingPush(true);
    try {
      const res = await sendTestPushNotification();
      onToast(
        l(
          `测试推送完成：成功 ${res.sent}，已跳过 ${res.skipped}，失败 ${res.failed}`,
          `Test push finished: ${res.sent} sent, ${res.skipped} skipped, ${res.failed} failed`
        ),
        res.failed > 0 && res.sent === 0 ? 'error' : 'info'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setTestingPush(false);
    }
  };

  useEffect(() => {
    if (!imEnabled) return;
    void invokePluginAction<{
      settings: { readReceiptsEnabled: boolean; showGroupReadDetail: boolean };
    }>('official.im', 'get_im_settings')
      .then((res) => {
        setImReadReceipts(res.result.settings.readReceiptsEnabled);
        setImGroupReadDetail(res.result.settings.showGroupReadDetail);
      })
      .catch(() => {});
  }, [imEnabled]);

  const handleSaveImPolicy = async (patch: {
    readReceiptsEnabled?: boolean;
    showGroupReadDetail?: boolean;
  }) => {
    setSavingImPolicy(true);
    try {
      const res = await invokePluginAction<{
        settings: { readReceiptsEnabled: boolean; showGroupReadDetail: boolean };
      }>('official.im', 'update_im_settings', patch);
      setImReadReceipts(res.result.settings.readReceiptsEnabled);
      setImGroupReadDetail(res.result.settings.showGroupReadDetail);
      onToast(l('消息已读/未读策略已保存', 'Chat read-receipt policy saved'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingImPolicy(false);
    }
  };

  const themeCards: Array<{
    id: ThemeMode;
    title: string;
    desc: string;
    icon: typeof Moon;
    previewBg: string;
    previewCard: string;
    previewText: string;
  }> = [
    {
      id: 'dark',
      title: l('深邃暗夜', 'Dark Mode'),
      desc: l('经典深色护眼工作台', 'Crisp slate dark workspace'),
      icon: Moon,
      previewBg: '#020617',
      previewCard: '#0f172a',
      previewText: '#e2e8f0',
    },
    {
      id: 'light',
      title: l('极简浅白', 'Clean Light'),
      desc: l('清爽明亮极简界面', 'Clean bright daylight'),
      icon: Sun,
      previewBg: '#f1f5f9',
      previewCard: '#ffffff',
      previewText: '#0f172a',
    },
    {
      id: 'warm',
      title: l('暖纸护眼', 'Warm Paper'),
      desc: l('柔和暖纸护眼阅读主题', 'Soft warm eye-care paper'),
      icon: Sunset,
      previewBg: '#f3eee6',
      previewCard: '#fbf9f5',
      previewText: '#29231b',
    },
    {
      id: 'ocean',
      title: l('午夜海蓝', 'Midnight Ocean'),
      desc: l('深邃海蓝科技主题', 'Deep navy blue dark theme'),
      icon: Waves,
      previewBg: '#040d1a',
      previewCard: '#0b192e',
      previewText: '#ddeaff',
    },
    {
      id: 'system',
      title: l('跟随系统', 'System Auto'),
      desc: l('自动同步操作系统深浅色', 'Match OS light / dark mode'),
      icon: Laptop,
      previewBg: 'linear-gradient(135deg, #0f172a 50%, #f1f5f9 50%)',
      previewCard: '#4f46e5',
      previewText: '#ffffff',
    },
  ];

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await invokePluginAction('official.auth-org', 'update_profile', {
        displayName: displayName.trim(),
        email: email.trim(),
      });
      onRefreshBootstrap();
      onToast(l('个人资料已更新', 'Profile updated'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      onToast(l('两次输入的新密码不一致', 'New passwords do not match'), 'error');
      return;
    }
    setSavingPwd(true);
    try {
      await invokePluginAction('official.auth-org', 'change_password', {
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onToast(l('登录密码已更新（已写入安全审计链）', 'Password updated and audited'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingPwd(false);
    }
  };

  const refreshServers = () => {
    setServerProfiles(listServerProfiles());
    setActiveSrvId(getActiveServerId());
  };

  const handleTestServerUrl = async () => {
    const cleaned = normalizeServerUrl(serverUrl);
    if (!cleaned) {
      onToast(l('请先输入服务器地址', 'Enter a server URL first'), 'error');
      return;
    }
    setServerUrl(cleaned);
    setProbingServer(true);
    setProbeResult(null);
    try {
      const info = await probeServerHealth(cleaned);
      setProbeResult(info);
      onToast(
        l(
          `连接成功：NebulaLoom v${info.version ?? '0.1.0'} (${info.authMode ?? 'unknown'})`,
          `Connected: NebulaLoom v${info.version ?? '0.1.0'} (${info.authMode ?? 'unknown'})`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setProbingServer(false);
    }
  };

  const handleSaveServerUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = normalizeServerUrl(serverUrl);
    if (!cleaned) {
      if (nativeClient) {
        onToast(l('客户端模式必须指定服务器地址', 'Native client requires a server URL'), 'error');
        return;
      }
      setActiveServerId(null);
      refreshServers();
      onToast(l('已恢复当前站点同源连接', 'Switched back to current web origin'));
      onRefreshBootstrap();
      return;
    }
    setProbingServer(true);
    try {
      await probeServerHealth(cleaned);
      const profile = saveServerProfile({ name: serverName.trim() || undefined, url: cleaned });
      setActiveServerId(profile.id);
      setServerName('');
      refreshServers();
      onToast(l(`已切换至服务器 ${profile.name}`, `Switched to server ${profile.name}`));
      onRefreshBootstrap();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setProbingServer(false);
    }
  };

  const handleSwitchProfile = async (profile: ServerProfile) => {
    setProbingServer(true);
    try {
      await probeServerHealth(profile.url);
      setActiveServerId(profile.id);
      setServerUrl(profile.url);
      refreshServers();
      onToast(l(`已切换至 ${profile.name}`, `Switched to ${profile.name}`));
      onRefreshBootstrap();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setProbingServer(false);
    }
  };

  const handleRemoveProfile = (id: string) => {
    removeServerProfile(id);
    refreshServers();
    if (activeServerId === id) {
      onRefreshBootstrap();
    }
  };

  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto space-y-6 overflow-y-auto h-full">
      <div>
        <h2 className="text-xl font-bold text-white flex items-center gap-2">
          <Palette className="w-5 h-5 text-indigo-400" />
          {l('外观主题与个人偏好设置', 'Appearance, Themes & Preferences')}
        </h2>
        <p className="text-xs text-slate-400 mt-1">
          {l(
            '自定义页面主题、品牌强调色、语言、个人资料与账号密码安全；设置即时生效并保存在本地。',
            'Customize page theme, brand accent color, language, profile, and account password.'
          )}
        </p>
      </div>

      {/* 1. Page Theme Picker */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="text-sm font-semibold text-white">
          {l('页面主题（Page Theme）', 'Page Theme')}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {themeCards.map((tc) => {
            const active = themeMode === tc.id;
            return (
              <button
                key={tc.id}
                onClick={() => setThemeMode(tc.id)}
                className={`rounded-xl border p-3 text-left transition cursor-pointer space-y-2.5 ${
                  active
                    ? 'border-indigo-500 ring-2 ring-indigo-500/30 bg-indigo-500/10'
                    : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                }`}
              >
                <div
                  className="h-14 rounded-lg border border-black/15 p-2 flex flex-col justify-between"
                  style={{ background: tc.previewBg }}
                >
                  <div className="flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-rose-400" />
                    <span className="w-2 h-2 rounded-full bg-amber-400" />
                    <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  </div>
                  <div
                    className="h-5 rounded px-1.5 flex items-center text-[9px] font-mono"
                    style={{ background: tc.previewCard, color: tc.previewText }}
                  >
                    NebulaLoom
                  </div>
                </div>
                <div>
                  <div className="text-xs font-semibold text-white flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5">
                      <tc.icon className="w-3.5 h-3.5 text-indigo-400" />
                      {tc.title}
                    </span>
                    {active && <Check className="w-3.5 h-3.5 text-indigo-400" />}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">{tc.desc}</div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Accent Color & Font Scale & Language */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-slate-800">
          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-300">
              {l('主题强调色', 'Brand Accent Color')}
            </div>
            <div className="flex flex-wrap gap-2">
              {ACCENT_SWATCHES.map((sw) => (
                <button
                  key={sw.id}
                  onClick={() => setAccent(sw.id)}
                  title={locale === 'en' ? sw.labelEn : sw.labelZh}
                  className={`keep-white w-7 h-7 rounded-full flex items-center justify-center cursor-pointer transition ${
                    accent === sw.id ? 'ring-2 ring-offset-2 ring-offset-slate-900 ring-indigo-400 scale-110' : 'opacity-80 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: sw.hex }}
                >
                  {accent === sw.id && <Check className="w-3.5 h-3.5 text-white" />}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-300 inline-flex items-center gap-1.5">
              <Type className="w-3.5 h-3.5 text-indigo-400" />
              {l('界面字号', 'Font Size')}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setFontScale('normal')}
                className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer border ${
                  fontScale === 'normal'
                    ? 'bg-indigo-600 text-white border-indigo-500'
                    : 'bg-slate-950 border-slate-800 text-slate-300'
                }`}
              >
                {l('标准', 'Standard')}
              </button>
              <button
                onClick={() => setFontScale('large')}
                className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer border ${
                  fontScale === 'large'
                    ? 'bg-indigo-600 text-white border-indigo-500'
                    : 'bg-slate-950 border-slate-800 text-slate-300'
                }`}
              >
                {l('舒适大字', 'Large')}
              </button>
            </div>
          </div>

          <div className="space-y-2 md:col-span-3 pt-2 border-t border-slate-800/80">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-medium text-slate-300 inline-flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-indigo-400" />
                {l('界面语言与地区（不同语言自动匹配对应品牌名称，Logo 统一）', 'Language & Region')}
              </div>
              <span className="text-[10px] text-slate-500">
                {LOCALE_OPTIONS.length} {l('种地区语言', 'regions')}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
              {LOCALE_OPTIONS.map((opt) => {
                const active = locale === opt.code;
                return (
                  <button
                    key={opt.code}
                    type="button"
                    onClick={() => setLocale(opt.code)}
                    className={`px-3 py-2 rounded-xl text-left cursor-pointer border transition ${
                      active
                        ? 'bg-indigo-600/20 text-white border-indigo-500 ring-1 ring-indigo-500/40'
                        : 'bg-slate-950 hover:bg-slate-900 border-slate-800 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold truncate">{opt.nativeName}</span>
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800/90 text-indigo-300 shrink-0">
                        {opt.brandName}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-500 truncate mt-0.5">{opt.region}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 1.5 Default Calls & Meetings Engine */}
      {anyRtcEnabled && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-white flex items-center gap-2">
                <Video className="w-4 h-4 text-emerald-400" />
                {l('默认通话与会议引擎', 'Default Calls & Meetings Engine')}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {l(
                  '决定工作台快捷入口与聊天窗口顶栏「语音 / 视频呼叫」默认使用的音视频插件；也可在聊天窗口顶栏随时临时切换。',
                  'Controls which RTC engine is used by default in Home and chat header calls (also switchable anytime from the chat header).'
                )}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {p2pEnabled && onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('/rtc-p2p')}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-[11px] text-emerald-300 cursor-pointer"
                >
                  {l('P2P STUN / TURN 配置', 'P2P ICE / TURN')}
                </button>
              )}
              {tytalkEnabled && onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('/tytalk')}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-[11px] text-indigo-300 cursor-pointer"
                >
                  {l('TyTalk 服务配置', 'TyTalk Server')}
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={!tytalkEnabled}
              onClick={() => {
                setPreferredRtc('official.rtc-tytalk');
                onToast(l('默认通话引擎已切换为 TyTalk 云端引擎', 'Default engine set to TyTalk Cloud RTC'));
              }}
              className={`text-left rounded-xl border p-3.5 transition cursor-pointer disabled:opacity-45 ${
                activeRtcPlugin === 'official.rtc-tytalk'
                  ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                  : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white inline-flex items-center gap-1.5">
                  <Video className="w-3.5 h-3.5 text-indigo-400" />
                  {l('TyTalk 云端音视频引擎（推荐）', 'TyTalk Cloud RTC (Recommended)')}
                </span>
                {activeRtcPlugin === 'official.rtc-tytalk' && (
                  <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 text-[10px] font-semibold">
                    {l('当前默认', 'Active')}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 mt-1.5 leading-relaxed">
                {l(
                  '零配置自动开通 TyTalk 云端会议（1 对 1 不限时，3 人及以上单次最长 60 分钟）；云端 SFU 抗弱网转发，支持 48kHz 语音、Simulcast 高清视频与 1080p 屏幕共享。',
                  'Zero-touch TyTalk Cloud meetings (unlimited 1v1, 60-min continuous group sessions) with global SFU relay, 48kHz audio, Simulcast HD video & 1080p screen share.'
                )}
              </p>
            </button>

            <button
              type="button"
              disabled={!p2pEnabled}
              onClick={() => {
                setPreferredRtc('official.rtc-p2p');
                onToast(l('默认通话引擎已切换为免费 WebRTC P2P', 'Default engine set to Free WebRTC P2P'));
              }}
              className={`text-left rounded-xl border p-3.5 transition cursor-pointer disabled:opacity-45 ${
                activeRtcPlugin === 'official.rtc-p2p'
                  ? 'border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/40'
                  : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white inline-flex items-center gap-1.5">
                  <PhoneCall className="w-3.5 h-3.5 text-emerald-400" />
                  {l('免费 WebRTC P2P 直连', 'Free WebRTC P2P')}
                </span>
                {activeRtcPlugin === 'official.rtc-p2p' && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-semibold">
                    {l('当前默认', 'Active')}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 mt-1.5 leading-relaxed">
                {l(
                  '零第三方费用，复用本机信令直连，适合 1v1 及 8 人以内团队；跨 4G/5G 或企业对称 NAT 建议在 P2P 页配置 TURN 中继。',
                  'Zero third-party server bills for 1-on-1 & small teams (up to 8 peers). Configure TURN in P2P settings for symmetric NAT / cellular networks.'
                )}
              </p>
            </button>
          </div>
        </section>
      )}

      {/* 2. Account Profile & Change Password */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <form
          onSubmit={handleSaveProfile}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3.5"
        >
          <div className="text-sm font-semibold text-white flex items-center gap-2">
            <User className="w-4 h-4 text-indigo-400" />
            {l('个人资料', 'Account Profile')}
          </div>
          {bootstrap.authMode !== 'multi-user' ? (
            <div className="text-xs text-slate-400 py-3">
              {l(
                '当前为个人零配置免登录模式；启用 official.auth-org 后可管理个人资料与密码。',
                'Currently in Personal Zero-Config mode. Enable official.auth-org to edit profiles & passwords.'
              )}
            </div>
          ) : (
            <>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  {l('登录账号（只读）', 'Username (Read-only)')}
                </label>
                <input
                  disabled
                  value={`@${bootstrap.principal?.username ?? ''}`}
                  className="w-full rounded-lg bg-slate-950/60 border border-slate-800 px-3 py-2 text-xs font-mono text-slate-400"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  {l('显示名称', 'Display Name')}
                </label>
                <input
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  {l('电子邮箱', 'Email')}
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {savingProfile ? l('保存中...', 'Saving...') : l('保存资料', 'Save Profile')}
              </button>
            </>
          )}
        </form>

        <form
          onSubmit={handleChangePassword}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3.5"
        >
          <div className="text-sm font-semibold text-white flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-emerald-400" />
            {l('修改登录密码', 'Change Password')}
          </div>
          {bootstrap.authMode !== 'multi-user' ? (
            <div className="text-xs text-slate-400 py-3">
              {l('个人免登录模式无需密码。', 'No password required in Personal mode.')}
            </div>
          ) : (
            <>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder={l('当前密码', 'Current password')}
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={l('新密码（至少 6 位）', 'New password (min 6 chars)')}
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
              <input
                type="password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={l('再次确认新密码', 'Confirm new password')}
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
              <button
                type="submit"
                disabled={savingPwd}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {savingPwd ? l('更新中...', 'Updating...') : l('更新密码', 'Update Password')}
              </button>
            </>
          )}
        </form>
      </div>

      {/* 3. Keyboard Shortcuts & Desktop Server Endpoint */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <div className="text-sm font-semibold text-white flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-indigo-400" />
            {l('快捷键速查', 'Keyboard Shortcuts')}
          </div>
          <div className="space-y-2 text-xs">
            {[
              ['⌘K / Ctrl+K', l('跨插件全局搜索', 'Global Search')],
              ['⌘1 ~ ⌘5', l('快速切换工作台 / 消息 / 知识库 / 会议 / AI', 'Switch Home / Chat / Docs / Meet / AI')],
              ['⌘, / Ctrl+,', l('打开外观与偏好设置', 'Open Appearance & Settings')],
              ['⌘B / Ctrl+B', l('折叠 / 展开左侧导航栏', 'Toggle Sidebar Collapse')],
              ['Esc', l('关闭当前弹窗或抽屉', 'Close Modal / Drawer')],
            ].map(([k, desc]) => (
              <div key={k} className="flex items-center justify-between py-1 border-b border-slate-800/70">
                <span className="text-slate-300">{desc}</span>
                <kbd className="px-2 py-0.5 rounded bg-slate-800 font-mono text-[11px] text-indigo-300">
                  {k}
                </kbd>
              </div>
            ))}
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSaveServerUrl(e)}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-white flex items-center gap-2">
              <Server className="w-4 h-4 text-indigo-400 shrink-0" />
              {l('多组织服务器管理（桌面/移动端）', 'Multi-Server Profiles')}
            </div>
            {onSwitchServer && (
              <button
                type="button"
                onClick={onSwitchServer}
                className="text-[11px] px-2.5 py-1 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/30 text-indigo-300 cursor-pointer"
              >
                {l('全屏切换器', 'Server Switcher')}
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-400">
            {l(
              `当前连接：${activeProfile ? `${activeProfile.name} (${activeProfile.url})` : window.location.origin}。可保存多个自部署组织服务器并一键切换。`,
              `Active: ${activeProfile ? `${activeProfile.name} (${activeProfile.url})` : window.location.origin}. Save multiple self-hosted servers and switch anytime.`
            )}
          </p>

          {serverProfiles.length > 0 && (
            <div className="space-y-1.5 max-h-36 overflow-y-auto">
              {serverProfiles.map((p) => {
                const isAct = p.id === activeServerId;
                return (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs ${
                      isAct
                        ? 'bg-indigo-600/15 border-indigo-500/40'
                        : 'bg-slate-950/70 border-slate-800'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={probingServer}
                      onClick={() => void handleSwitchProfile(p)}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="font-medium text-white truncate flex items-center gap-1.5">
                        <span className="truncate">{p.name}</span>
                        {isAct && (
                          <span className="text-[9px] px-1.5 rounded-full bg-emerald-500/20 text-emerald-300 shrink-0">
                            {l('当前', 'Active')}
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] font-mono text-slate-400 truncate">{p.url}</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveProfile(p.id)}
                      className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                      title={l('删除', 'Remove')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              value={serverName}
              onChange={(e) => setServerName(e.target.value)}
              placeholder={l('组织名称（可选）', 'Org name')}
              className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white"
            />
            <input
              value={serverUrl}
              onChange={(e) => {
                setServerUrl(e.target.value);
                setProbeResult(null);
              }}
              placeholder={l('例如 https://app.nebulaloom.com', 'e.g. https://app.nebulaloom.com')}
              className="sm:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white"
            />
          </div>

          {probeResult && (
            <div className="text-[11px] text-emerald-300 flex items-center gap-1.5 bg-emerald-950/40 border border-emerald-500/30 rounded-lg px-2.5 py-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>
                v{probeResult.version ?? '0.1.0'} · {probeResult.authMode} ·{' '}
                {probeResult.enabledPlugins?.length ?? 0} {l('个插件', 'plugins')}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={probingServer}
              onClick={() => void handleTestServerUrl()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer disabled:opacity-50"
            >
              {probingServer ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              {l('测试连通', 'Test')}
            </button>
            <button
              type="submit"
              disabled={probingServer}
              className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
            >
              {l('保存并连接', 'Save & Connect')}
            </button>
            <button
              type="button"
              onClick={() => {
                setServerUrl(OFFICIAL_DEMO_SERVER.url);
                setServerName(OFFICIAL_DEMO_SERVER.name);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-[11px] text-indigo-300 cursor-pointer"
            >
              {l('填入官方云地址', 'Use Official Cloud')}
            </button>
          </div>
        </form>

        {/* Admin IM Read / Unread Receipt Policy */}
        {imEnabled && canManageImPolicy && (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <CheckCheck className="w-4 h-4 text-emerald-400" />
              {l('团队消息已读/未读回执策略（管理员）', 'Team Chat Read-Receipt Policy (Admin)')}
            </div>
            <p className="text-xs text-slate-400">
              {l(
                '控制组织内单聊与群聊是否显示消息「已读 / 未读」状态，以及群聊发送者是否可查看已读/未读成员名单。修改后实时生效。',
                'Control whether direct and group messages display read/unread receipts and member detail lists across your organization.'
              )}
            </p>
            <div className="space-y-2.5 pt-1">
              <label className="flex items-center justify-between gap-3 rounded-xl bg-slate-950/70 border border-slate-800 px-3.5 py-2.5 cursor-pointer">
                <div>
                  <div className="text-xs font-medium text-white">
                    {l('启用消息已读 / 未读标记', 'Enable Message Read / Unread Receipts')}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {l('关闭后，所有会话气泡将不再显示已读或未读人数提示', 'When disabled, read/unread indicators are hidden across all chats')}
                  </div>
                </div>
                <input
                  type="checkbox"
                  disabled={savingImPolicy}
                  checked={imReadReceipts}
                  onChange={(e) => void handleSaveImPolicy({ readReceiptsEnabled: e.target.checked })}
                  className="w-4 h-4 accent-indigo-500"
                />
              </label>

              <label className="flex items-center justify-between gap-3 rounded-xl bg-slate-950/70 border border-slate-800 px-3.5 py-2.5 cursor-pointer">
                <div>
                  <div className="text-xs font-medium text-white">
                    {l('群聊允许查看已读 / 未读成员明细', 'Allow Group Read / Unread Member Details')}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {l('关闭后，群聊仅展示已读/未读统计数量，隐藏具体人员名单', 'When disabled, group chats show counts only without naming members')}
                  </div>
                </div>
                <input
                  type="checkbox"
                  disabled={savingImPolicy || !imReadReceipts}
                  checked={imGroupReadDetail}
                  onChange={(e) => void handleSaveImPolicy({ showGroupReadDetail: e.target.checked })}
                  className="w-4 h-4 accent-indigo-500"
                />
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Mobile Background Keep-Alive & Multi-Channel Push Gateway (Stage 2) */}
      {(androidBgSupported || canManagePushGateway || pushDevices.length > 0) && (
        <section className="rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <BellRing className="w-4 h-4 text-indigo-400" />
                {playPush ? l('移动端推送通知', 'Mobile Push Notifications') : l('移动端后台保活与推送通知', 'Mobile Background Keep-Alive & Push Notifications')}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {playPush ? l('Google Play 版使用 Firebase 接收后台消息与来电。', 'The Google Play edition uses Firebase for background messages and incoming calls.') : l(
                  '支持 Android 原生后台保活（锁屏/退后台即时来电全屏响铃，无需 Google 服务）及 FCM v1 / APNs / UnifiedPush 推送网关。',
                  'Native Android keep-alive for lock-screen incoming calls (zero-Google) plus optional FCM v1 / APNs / UnifiedPush gateway.'
                )}
              </p>
            </div>
            {pushDevices.length > 0 && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-950 border border-slate-800 text-[11px] text-slate-300">
                <Smartphone className="w-3.5 h-3.5 text-emerald-400" />
                {l(`已登记 ${pushDevices.length} 台设备`, `${pushDevices.length} registered devices`)}
              </span>
            )}
          </div>

          {androidBgSupported && (
            <div className="rounded-xl bg-slate-950/75 border border-slate-800 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-white flex items-center gap-2">
                    <span>{playPush ? l('Android 后台消息与来电通知', 'Android Messages & Calls') : l('Android 后台常驻消息与锁屏来电服务', 'Android Always-On Call & Message Service')}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                        nativePushStatus?.serviceRunning
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                          : 'bg-slate-800 text-slate-400 border border-slate-700'
                      }`}
                    >
                      {nativePushStatus?.serviceRunning
                        ? playPush ? l('已注册', 'Registered') : l('运行中', 'Running')
                        : playPush ? l('未注册', 'Not registered') : l('未启动', 'Stopped')}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {playPush ? l('后台通知需要 Google Play 服务及支持 Firebase 推送的工作区。', 'Background notifications require Google Play services and a workspace configured for Firebase push.') : l(
                      '使用长轮询零耗电通道（remoteMessaging 前台服务），切后台、锁屏或划掉卡片后仍可第一时间响铃弹屏。',
                      'Uses low-battery long-poll remoteMessaging service so calls ring over lock screen even when backgrounded.'
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleToggleAndroidKeepAlive()}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer transition ${
                    nativePushStatus?.keepAliveEnabled
                      ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                  }`}
                >
                  {nativePushStatus?.keepAliveEnabled
                    ? l('已开启 · 点击关闭', 'Enabled · Turn Off')
                    : playPush ? l('开启通知', 'Enable Notifications') : l('开启后台保活', 'Enable Keep-Alive')}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium text-white">
                      {l('系统通知权限', 'Notifications')}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {nativePushStatus?.notificationsGranted
                        ? l('已授权', 'Granted')
                        : l('未授权（必需）', 'Required')}
                    </div>
                  </div>
                  {!nativePushStatus?.notificationsGranted ? (
                    <button
                      type="button"
                      onClick={() =>
                        void requestAndroidNotificationPermission().then((st) => st && setNativePushStatus(st))
                      }
                      className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      {l('授权', 'Allow')}
                    </button>
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  )}
                </div>

                {!playPush && (
                <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium text-white">
                      {l('电池优化豁免 (Doze)', 'Ignore Battery Opt.')}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {nativePushStatus?.ignoringBatteryOptimizations
                        ? l('已加入白名单', 'Whitelisted')
                        : l('建议开启防休眠', 'Recommended')}
                    </div>
                  </div>
                  {!nativePushStatus?.ignoringBatteryOptimizations ? (
                    <button
                      type="button"
                      onClick={() =>
                        void requestAndroidBatteryExemption().then((st) => st && setNativePushStatus(st))
                      }
                      className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      {l('一键豁免', 'Exempt')}
                    </button>
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  )}
                </div>
                )}

                <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium text-white">
                      {l('锁屏全屏来电弹窗', 'Full-Screen Calls')}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {nativePushStatus?.fullScreenIntentAllowed
                        ? l('已允许全屏唤醒', 'Allowed')
                        : l('Android 14+ 需开启', 'Android 14+ Setting')}
                    </div>
                  </div>
                  {!nativePushStatus?.fullScreenIntentAllowed ? (
                    <button
                      type="button"
                      onClick={() => void openAndroidFullScreenCallSettings()}
                      className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      {l('去开启', 'Enable')}
                    </button>
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pt-1">
                <span>
                  {!playPush && l(
                    '国产手机（华为/荣耀/小米/OPPO/vivo）请在系统「应用启动管理/电池」中允许 NebulaLoom 后台活动与自启动。',
                    'On aggressive OEM ROMs, also allow Auto-Start & Background Activity in Android App Settings.'
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => void openAndroidNotificationSettings()}
                  className="text-indigo-400 hover:text-indigo-300 underline cursor-pointer shrink-0"
                >
                  {l('打开系统通知渠道设置', 'Open OS Notification Settings')}
                </button>
              </div>
            </div>
          )}

          {canManagePushGateway && (
            <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-white">
                    {l('服务端多通道推送网关（管理员）', 'Server Multi-Channel Push Gateway (Admin)')}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono ${
                      pushConfig?.fcmConfigured
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    FCM v1 {pushConfig?.fcmConfigured ? '✓' : '—'}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono ${
                      pushConfig?.apnsConfigured
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    APNs {pushConfig?.apnsConfigured ? '✓' : '—'}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono ${
                      pushConfig?.webhookConfigured
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    Webhook {pushConfig?.webhookConfigured ? '✓' : '—'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={testingPush}
                    onClick={() => void handleSendTestPush()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3 h-3 text-indigo-400" />
                    {testingPush ? l('发送中...', 'Sending...') : l('测试推送', 'Test Push')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPushGatewayOpen((v) => !v)}
                    className="px-2.5 py-1 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/35 text-[11px] font-medium text-indigo-300 cursor-pointer"
                  >
                    {pushGatewayOpen ? l('收起配置', 'Hide Config') : l('配置密钥', 'Configure')}
                  </button>
                </div>
              </div>

              {pushGatewayOpen && (
                <div className="space-y-3 pt-2 border-t border-slate-800">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-slate-300">
                      {l('Firebase FCM HTTP v1 Service Account JSON（可选，用于彻底杀进程后唤醒）', 'Firebase FCM v1 Service Account JSON (optional)')}
                    </label>
                    <textarea
                      rows={3}
                      value={fcmSaJson}
                      onChange={(e) => setFcmSaJson(e.target.value)}
                      placeholder={
                        pushConfig?.fcmConfigured
                          ? l(
                              `已配置项目 ${pushConfig.fcmProjectId}（留空则保持不变）`,
                              `Configured for project ${pushConfig.fcmProjectId} (leave blank to keep current)`
                            )
                          : '{"type":"service_account","project_id":"...","client_email":"...","private_key":"-----BEGIN PRIVATE KEY-----..."}'
                      }
                      className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="text-[11px] font-medium text-slate-300">APNs Key ID</label>
                      <input
                        type="text"
                        value={apnsKeyId}
                        onChange={(e) => setApnsKeyId(e.target.value)}
                        placeholder="ABC1234567"
                        className="mt-1 w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-300">APNs Team ID</label>
                      <input
                        type="text"
                        value={apnsTeamId}
                        onChange={(e) => setApnsTeamId(e.target.value)}
                        placeholder="DEF9876543"
                        className="mt-1 w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-300">iOS Bundle ID</label>
                      <input
                        type="text"
                        value={apnsBundleId}
                        onChange={(e) => setApnsBundleId(e.target.value)}
                        placeholder="com.nebulaloom.mobile"
                        className="mt-1 w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-200"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] font-medium text-slate-300">
                        {l('APNs .p8 私钥内容（可选，支持 iOS 普通推送与 VoIP PushKit）', 'APNs .p8 Private Key (optional, supports Alert & VoIP)')}
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={apnsSandbox}
                          onChange={(e) => setApnsSandbox(e.target.checked)}
                        />
                        <span>Sandbox</span>
                      </label>
                    </div>
                    <textarea
                      rows={2}
                      value={apnsPrivateKey}
                      onChange={(e) => setApnsPrivateKey(e.target.value)}
                      placeholder={
                        pushConfig?.apnsConfigured
                          ? l(
                              '已配置 APNs 私钥（留空则保持不变）',
                              'APNs private key configured (leave blank to keep current)'
                            )
                          : '-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----'
                      }
                      className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-slate-200"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[11px] font-medium text-slate-300">
                        {l('自建推送中继 Webhook / 厂商通道桥接 URL', 'Custom Push Relay Webhook URL')}
                      </label>
                      <input
                        type="url"
                        value={webhookUrl}
                        onChange={(e) => setWebhookUrl(e.target.value)}
                        placeholder="https://push-relay.example.com/nebulaloom"
                        className="mt-1 w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-300">
                        {l('Webhook HMAC-SHA256 签名密钥（可选）', 'Webhook HMAC Secret (optional)')}
                      </label>
                      <input
                        type="password"
                        value={webhookSecret}
                        onChange={(e) => setWebhookSecret(e.target.value)}
                        placeholder={
                          pushConfig?.hasWebhookSecret
                            ? l('已配置（留空保持不变）', 'Configured (leave blank to keep current)')
                            : 'secret...'
                        }
                        className="mt-1 w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-200"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={savingPushCfg}
                      onClick={() => void handleSavePushGateway()}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                    >
                      {savingPushCfg && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {l('加密保存推送网关配置', 'Save Push Gateway Config')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {bootstrap.principal && !bootstrap.principal.isLocalSingleUser && (
        <IdentityPortabilityPanel onToast={onToast} />
      )}
      {onNavigate &&
        (bootstrap.principal?.isServerAdmin ||
          bootstrap.principal?.isLocalSingleUser ||
          bootstrap.principal?.roles?.includes('admin') ||
          bootstrap.principal?.roles?.includes('owner') ||
          bootstrap.principal?.permissions?.includes('*')) && (
          <section className="rounded-2xl border border-emerald-500/25 bg-emerald-950/15 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="text-sm font-semibold text-white">
                {l('组织核心业务数据与合规审计导出', 'Organization Core Data & Audit Export')}
              </div>
              <p className="text-xs text-slate-400">
                {l(
                  '下载当前工作区的项目、文档、待办、群聊与防篡改审计记录（JSON / CSV），随时零锁定带走组织数据。',
                  'Download your workspace projects, docs, tasks, group chats, and audit records (JSON / CSV) with zero lock-in.'
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/plugins?tab=enterprise')}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white keep-white cursor-pointer shrink-0"
            >
              {l('前往数据导出中心 →', 'Open Data Export →')}
            </button>
          </section>
        )}
      {(bootstrap.principal?.isServerAdmin || bootstrap.principal?.isLocalSingleUser) && (
        <SiteLifecyclePanel onToast={onToast} />
      )}
      {/* 4. About NebulaLoom & Client / Server Versions + Update Checker */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-white flex items-center gap-2">
            <Info className="w-4 h-4 text-indigo-400 shrink-0" />
            {l('关于 NebulaLoom 与版本更新', 'About NebulaLoom & Version Updates')}
          </div>
          <a
            href={
              PLAY_BUILD ? PLAY_URL : bootstrap.clientUpdateBaseUrl
                ? `${bootstrap.clientUpdateBaseUrl.replace(/\/+$/, '')}/`
                : getPreferredManualDownloadUrl() || GITHUB_RELEASES_URL
            }
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:underline"
          >
            <span>
              {PLAY_BUILD ? 'Google Play' : bootstrap.clientUpdateBaseUrl
                ? l('打开客户端下载镜像', 'Download Mirror')
                : l('查看全部发布版本', 'All Releases')}
            </span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3 space-y-1">
            <div className="text-[11px] text-slate-400">{l('当前客户端版本', 'Client Version')}</div>
            <div className="text-sm font-bold font-mono text-white">{CLIENT_VERSION_TAG}</div>
            <div className="text-[10px] text-slate-400">{detectClientPlatform(locale)}</div>
          </div>

          <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3 space-y-1">
            <div className="text-[11px] text-slate-400">{l('构建标识与时间', 'Build Commit')}</div>
            <div className="text-sm font-bold font-mono text-white">{CLIENT_COMMIT}</div>
            <div className="text-[10px] font-mono text-slate-400 truncate">
              {CLIENT_BUILD_TIME
                ? new Date(CLIENT_BUILD_TIME).toLocaleString(getIntlLocaleTag(locale))
                : l('本地开发构建', 'Local build')}
            </div>
          </div>

          <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3 space-y-1">
            <div className="text-[11px] text-slate-400">
              {l('已连接服务端版本', 'Connected Server')}
            </div>
            <div className="text-sm font-bold font-mono text-white">
              {currentServerHealth?.version ? `v${currentServerHealth.version}` : '—'}
            </div>
            <div className="text-[10px] font-mono text-slate-400 truncate">
              {currentServerHealth?.authMode || bootstrap.authMode}
              {currentServerHealth?.latencyMs !== undefined
                ? ` · ${currentServerHealth.latencyMs}ms`
                : ''}
            </div>
          </div>

          <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3 space-y-1">
            <div className="text-[11px] text-slate-400">{l('组织实例指纹', 'Instance Fingerprint')}</div>
            <div className="text-xs font-bold font-mono text-white truncate">
              {bootstrap.instanceFingerprint}
            </div>
            <div className="text-[10px] text-slate-400">
              {bootstrap.plugins.filter((p) => p.status === 'enabled').length}{' '}
              {l('个活跃插件', 'active plugins')}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-4 text-xs">
          <a href="https://nebulaloom.com/delete-account/" target="_blank" rel="noopener noreferrer" className="text-sky-400 underline">
            {l('申请删除账号及关联数据', 'Request account and data deletion')}
          </a>
          <a href="https://nebulaloom.com/privacy/" target="_blank" rel="noopener noreferrer" className="text-sky-400 underline">
            {l('隐私政策', 'Privacy policy')}
          </a>
        </div>
        {PLAY_BUILD ? (
          <div className="text-xs text-slate-400">{l('请通过 Google Play 更新应用', 'Get app updates through Google Play.')}</div>
        ) : (
        <div className="space-y-3 pt-1">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={
                updater.status === 'checking' ||
                updater.status === 'downloading' ||
                updater.status === 'installing'
              }
              onClick={() => void handleCheckClientUpdate()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
            >
              {updater.status === 'checking' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              {updater.status === 'checking'
                ? l('正在检查最新版本...', 'Checking for updates...')
                : l('检查客户端新版本', 'Check for Client Updates')}
            </button>

            {updater.status === 'available' && (
              <div className="w-full rounded-xl bg-emerald-950/40 border border-emerald-500/40 p-3 space-y-2.5 text-xs text-emerald-200">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-300">
                    {l(
                      `发现新版本 ${updater.latestTag}（当前 ${CLIENT_VERSION_TAG}）`,
                      `New version ${updater.latestTag} available (current ${CLIENT_VERSION_TAG})`
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    {updater.supported && updater.canInstallInApp && (
                      <button
                        type="button"
                        onClick={() => void handleInstallDesktopUpdate()}
                        className="keep-white inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        {l('立即更新', 'Update Now')}
                      </button>
                    )}
                    <a
                      href={updater.releaseUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                        updater.supported && updater.canInstallInApp
                          ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                          : 'keep-white bg-emerald-600 hover:bg-emerald-500 text-white'
                      }`}
                    >
                      <ExternalLink className="w-3 h-3" />
                      {updater.supported && updater.canInstallInApp
                        ? l('手动下载', 'Manual')
                        : l('前往下载新版', 'Download Update')}
                    </a>
                  </div>
                </div>
                <ReleaseNotesSummary
                  notes={updater.releaseNotes}
                  publishedAt={updater.publishedAt}
                  packageSize={updater.androidApk?.size}
                  platformKind={updater.platformKind}
                />
              </div>
            )}

            {updater.status === 'permission-required' && (
              <div className="flex flex-wrap items-center gap-2.5 rounded-xl bg-amber-950/50 border border-amber-500/40 px-3 py-1.5 text-xs text-amber-200">
                <span>
                  {l(
                    '安装包已下载就绪，请先开启「允许来自此来源的应用」',
                    'APK ready — allow installs from NebulaLoom in Settings'
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => void installCachedAndroidUpdate()}
                  className="keep-white inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  {l('继续安装', 'Continue Install')}
                </button>
              </div>
            )}

            {updater.status === 'installer-launched' && (
              <div className="flex flex-wrap items-center gap-2.5 rounded-xl bg-emerald-950/60 border border-emerald-500/50 px-3 py-1.5 text-xs text-emerald-200">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  {l(
                    `已校验 ${updater.latestTag} 安装包并调起系统安装器`,
                    `${updater.latestTag} APK verified & installer opened`
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => void installCachedAndroidUpdate()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  {l('重新调起安装', 'Reopen Installer')}
                </button>
              </div>
            )}

            {updater.status === 'ready-to-relaunch' && (
              <div className="flex flex-wrap items-center gap-2.5 rounded-xl bg-emerald-950/60 border border-emerald-500/50 px-3 py-1.5 text-xs text-emerald-200">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  {l(
                    `${updater.latestTag} 已通过 Ed25519 验签并安装完成`,
                    `${updater.latestTag} verified & installed`
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => void relaunchDesktopApp()}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
                >
                  <RotateCw className="w-3 h-3" />
                  {l('立即重启应用', 'Restart Now')}
                </button>
              </div>
            )}

            {updater.status === 'up-to-date' && (
              <div className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-950/40 border border-emerald-500/30 px-3 py-1.5 text-xs text-emerald-300">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {l(
                    `已是最新版本（${CLIENT_VERSION_TAG}）`,
                    `Up to date (${CLIENT_VERSION_TAG})`
                  )}
                </span>
              </div>
            )}

            {updater.status === 'unreachable' && (
              <div className="w-full rounded-xl bg-amber-950/40 border border-amber-500/40 p-3 space-y-2 text-xs text-amber-200">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                    <WifiOff className="w-3.5 h-3.5 shrink-0" />
                    {l('网络不可达（暂时无法连接更新源）', 'Network Unreachable (Update Source Offline)')}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCheckClientUpdate()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-medium cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      {l('重试检查', 'Retry')}
                    </button>
                    <a
                      href={updater.releaseUrl || getPreferredManualDownloadUrl()}
                      target="_blank"
                      rel="noreferrer"
                      className="keep-white inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold"
                    >
                      <ExternalLink className="w-3 h-3" />
                      {l('手动下载', 'Manual Download')}
                    </a>
                  </div>
                </div>
                {updater.error && (
                  <p className="text-[11px] text-amber-200/90 leading-relaxed break-words">
                    {updater.error}
                  </p>
                )}
              </div>
            )}

            {updater.status === 'error' && updater.error && (
              <div className="w-full rounded-xl bg-rose-950/40 border border-rose-500/40 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
                <span className="break-words">{updater.error}</span>
                <a
                  href={updater.releaseUrl || getPreferredManualDownloadUrl()}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-indigo-300 text-[11px] font-medium shrink-0"
                >
                  <ExternalLink className="w-3 h-3" />
                  {l('手动下载', 'Manual Download')}
                </a>
              </div>
            )}
          </div>

          {(updater.status === 'downloading' || updater.status === 'installing') && (
            <div className="rounded-xl bg-slate-950/80 border border-indigo-500/35 p-3 space-y-2 max-w-lg">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-indigo-300">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {updater.status === 'installing'
                    ? updater.platformKind === 'android'
                      ? l('正在校验 SHA-256 并调起系统安装器...', 'Verifying SHA-256 & opening installer...')
                      : l('正在校验 Ed25519 签名并安装更新...', 'Verifying Ed25519 signature & installing...')
                    : l(`正在下载 ${updater.latestTag} 更新包...`, `Downloading ${updater.latestTag} update...`)}
                </span>
                <span className="font-mono text-slate-300">{updater.percent}%</span>
              </div>
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-indigo-500 transition-all duration-200"
                  style={{ width: `${Math.max(4, updater.percent)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3 text-emerald-400" />
                  {updater.platformKind === 'android'
                    ? l('SHA-256 完整性校验与固定签名保护', 'SHA-256 integrity & release signing')
                    : l('Ed25519 强制验签保护', 'Ed25519 signature verification')}
                </span>
                <span>
                  {updater.totalBytes > 0
                    ? `${formatBytes(updater.downloadedBytes)} / ${formatBytes(updater.totalBytes)}`
                    : formatBytes(updater.downloadedBytes)}
                </span>
              </div>
            </div>
          )}

          {updater.supported && (
            <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                {updater.platformKind === 'android'
                  ? l(
                      'Android 客户端已启用应用内自动更新：优先使用当前服务端自建镜像高速下载，支持 SHA-256 校验与一键调起安装。',
                      'Android in-app updater enabled: prefers connected server update mirror with SHA-256 verification & 1-tap install.'
                    )
                  : l(
                      '桌面客户端已启用应用内自动更新：优先连接服务端更新镜像（GitHub 仅作兜底），支持进度条下载、Ed25519 验签与一键重启升级。',
                      'Desktop in-app updater enabled: prefers connected server update mirror (GitHub fallback), Ed25519 verification & 1-click relaunch.'
                    )}
              </span>
            </div>
          )}
        </div>
        )}
      </section>
    </div>
  );
}
