import { useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Globe,
  Loader2,
  Moon,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';
import { NebulaLoomLogo } from './NebulaLoomLogo';
import { ClientUpdateStrip } from './ClientUpdateStrip';
import { setServerClientUpdateSources } from '../lib/app-version';
import { handleTitlebarDoubleClick, isMacDesktop } from '../lib/desktop-shell';
import { CLIENT_VERSION_TAG, evaluateServerClientCompatibility } from '../lib/app-version';
import {
  OFFICIAL_DEMO_SERVER,
  getActiveServerId,
  getActiveServerUrl,
  getClientPlatform,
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

export function ServerConnectionGate({
  reason,
  canDismiss = false,
  onConnected,
  onCancel,
}: {
  reason?: string;
  canDismiss?: boolean;
  onConnected: () => void;
  onCancel?: () => void;
}) {
  const { locale, toggleLocale, l } = useI18n();
  const { effectiveTheme, cycleQuickTheme } = useTheme();
  const native = isNativeClient();
  const platform = getClientPlatform();
  const macDesktop = isMacDesktop();

  const [profiles, setProfiles] = useState<ServerProfile[]>(() => listServerProfiles());
  const [activeId, setActiveId] = useState<string | null>(() => getActiveServerId());
  const [urlInput, setUrlInput] = useState<string>(() => getActiveServerUrl() || '');
  const [nameInput, setNameInput] = useState<string>('');
  const [showCustomForm, setShowCustomForm] = useState<boolean>(false);
  const [probing, setProbing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectingUrl, setConnectingUrl] = useState<string>('');
  const [health, setHealth] = useState<ServerHealthInfo | null>(null);
  const [error, setError] = useState<string>(reason ?? '');

  const validateServerAddressOrThrow = (raw: string): string => {
    const normalized = normalizeServerUrl(raw);
    if (!normalized) {
      throw new Error(l('请输入有效的 NebulaLoom 服务器地址', 'Please enter a valid NebulaLoom server URL'));
    }
    let host = '';
    try {
      host = new URL(normalized).hostname.toLowerCase();
    } catch {
      throw new Error(
        l(
          `「${raw.trim()}」不是有效的服务器地址。请输入如 https://test.nebulaloom.com 的域名，或先点击上方「官方体验集群」后再输入账号密码登录。`,
          `"${raw.trim()}" is not a valid server URL. Enter a domain like https://test.nebulaloom.com, or tap Official Demo Server above before entering your account credentials.`
        )
      );
    }
    const looksLikeRealHost =
      host === 'localhost' || host.includes('.') || host.includes(':') || host.startsWith('[');
    if (!looksLikeRealHost) {
      throw new Error(
        l(
          `「${raw.trim()}」看起来不是服务器域名或 IP。当前是选择服务器页，请先点击上方「官方体验集群」连接，再在下一页输入您的账号和密码登录。`,
          `"${raw.trim()}" is not a valid server domain/IP. Please tap Official Demo Server above first, then enter your username & password on the next step.`
        )
      );
    }
    return normalized;
  };

  const refreshProfiles = () => {
    setProfiles(listServerProfiles());
    setActiveId(getActiveServerId());
  };

  const handleTest = async (targetUrl = urlInput) => {
    setError('');
    setHealth(null);
    setProbing(true);
    try {
      const normalized = validateServerAddressOrThrow(targetUrl);
      setUrlInput(normalized);
      const info = await probeServerHealth(normalized);
      setHealth(info);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const handleConnectUrl = async (targetUrl: string, customName?: string) => {
    setError('');
    setConnecting(true);
    setConnectingUrl(targetUrl);
    try {
      const normalized = validateServerAddressOrThrow(targetUrl);
      const info = await probeServerHealth(normalized);
      setHealth(info);
      setServerClientUpdateSources(info);
      const profile = saveServerProfile({
        url: normalized,
        name: customName?.trim() || undefined,
        clientUpdateBaseUrl: info.clientUpdateBaseUrl ?? null,
        clientUpdateBaseUrls: info.clientUpdateBaseUrls ?? null,
      });
      setActiveServerId(profile.id);
      refreshProfiles();
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnecting(false);
      setConnectingUrl('');
    }
  };

  const handleSelectProfile = async (profile: ServerProfile) => {
    setError('');
    setConnecting(true);
    try {
      const info = await probeServerHealth(profile.url);
      setServerClientUpdateSources(info);
      saveServerProfile({
        id: profile.id,
        url: profile.url,
        clientUpdateBaseUrl: info.clientUpdateBaseUrl ?? null,
        clientUpdateBaseUrls: info.clientUpdateBaseUrls ?? null,
      });
      setActiveServerId(profile.id);
      refreshProfiles();
      onConnected();
    } catch (err) {
      setError(
        `${profile.name}: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleDeleteProfile = (id: string) => {
    removeServerProfile(id);
    refreshProfiles();
  };

  const handleResetSameOrigin = () => {
    setActiveServerId(null);
    refreshProfiles();
    onConnected();
  };

  return (
    <div
      className={`min-h-[100dvh] bg-slate-950 text-slate-100 flex items-center justify-center p-4 sm:p-6 safe-pt safe-pb overflow-y-auto ${
        macDesktop ? 'pt-12' : ''
      }`}
    >
      {macDesktop && (
        <div
          data-tauri-drag-region
          onDoubleClick={(e) => void handleTitlebarDoubleClick(e)}
          className="fixed top-0 inset-x-0 h-10 z-30"
        />
      )}
      <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-slate-900/95 p-5 sm:p-7 shadow-2xl space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <NebulaLoomLogo size={44} className="shadow-lg rounded-xl" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-base sm:text-lg font-bold text-white">
                  {l('连接 NebulaLoom 组织服务器', 'Connect to NebulaLoom Server')}
                </h1>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                  {platform === 'desktop'
                    ? l('桌面客户端', 'Desktop')
                    : platform === 'mobile'
                      ? l('移动客户端', 'Mobile')
                      : 'Web'}
                </span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                  {CLIENT_VERSION_TAG}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                {l(
                  '第 1 步：请先点击选择要连接的组织服务器，连接后即可输入账号和密码登录。',
                  'Step 1: Tap an organization server below, then sign in with your account on the next screen.'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={cycleQuickTheme}
              title={l('切换主题', 'Switch Theme')}
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
            >
              {effectiveTheme === 'light' || effectiveTheme === 'warm' ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-indigo-400" />
              )}
            </button>
            <button
              type="button"
              onClick={toggleLocale}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] font-mono text-slate-200 cursor-pointer"
            >
              <Globe className="w-3 h-3 text-indigo-400" />
              {locale === 'en' ? '中文' : 'EN'}
            </button>
            {canDismiss && onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
                title={l('关闭', 'Close')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Saved Server Profiles */}
        {profiles.length > 0 && (
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {l('已保存的组织服务器', 'Saved Organization Servers')}
            </div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
              {profiles.map((p) => {
                const isActive = p.id === activeId;
                return (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border transition ${
                      isActive
                        ? 'bg-indigo-600/15 border-indigo-500/50'
                        : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={connecting}
                      onClick={() => void handleSelectProfile(p)}
                      className="flex-1 min-w-0 text-left cursor-pointer disabled:opacity-50"
                    >
                      <div className="flex items-center gap-2">
                        <Server className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        <span className="text-xs font-semibold text-white truncate">{p.name}</span>
                        {isActive && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shrink-0">
                            {l('当前', 'Active')}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
                        {p.url}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteProfile(p.id)}
                      title={l('移除服务器', 'Remove server')}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-slate-800 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Quick 1-Click Presets */}
        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {l('点击一键连接服务器', 'Tap to Connect Server')}
          </div>
          <div className={`grid grid-cols-1 ${platform === 'mobile' ? '' : 'sm:grid-cols-2'} gap-2`}>
            <button
              type="button"
              disabled={connecting || probing}
              onClick={() =>
                void handleConnectUrl(
                  OFFICIAL_DEMO_SERVER.url,
                  l('NebulaLoom 官方体验集群', OFFICIAL_DEMO_SERVER.name)
                )
              }
              className="flex items-center justify-between gap-2.5 p-3.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/50 text-left transition cursor-pointer disabled:opacity-50"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Wifi className="w-4 h-4 text-indigo-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white truncate">
                    {l('官方体验集群', 'Official Demo Server')}
                  </div>
                  <div className="text-[11px] font-mono text-indigo-300 truncate">
                    test.nebulaloom.com
                  </div>
                </div>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-[11px] font-semibold text-white keep-white shrink-0">
                {connecting && connectingUrl === OFFICIAL_DEMO_SERVER.url ? (
                  <>
                    <Loader2 className="w-3 h-3 animate-spin" />
                    {l('连接中', 'Connecting')}
                  </>
                ) : (
                  <>
                    {l('连接并登录', 'Connect')}
                    <ArrowRight className="w-3 h-3" />
                  </>
                )}
              </span>
            </button>

            {platform !== 'mobile' && (
              <button
                type="button"
                disabled={connecting || probing}
                onClick={() =>
                  void handleConnectUrl(
                    'http://127.0.0.1:3100',
                    l('本机开发服务器', 'Local Server')
                  )
                }
                className="flex items-center justify-between gap-2.5 p-3.5 rounded-xl bg-slate-950/70 hover:bg-slate-800/80 border border-slate-800 text-left transition cursor-pointer disabled:opacity-50"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white truncate">
                      {l('本机个人节点', 'Localhost Instance')}
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 truncate">
                      http://127.0.0.1:3100
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              </button>
            )}
          </div>
        </div>

        {error && !showCustomForm && (
          <div className="rounded-xl bg-rose-950/70 border border-rose-500/40 px-3 py-2.5 text-xs text-rose-200 leading-relaxed break-all">
            {error}
          </div>
        )}

        {/* Collapsible Custom Self-Hosted Server Form (collapsed by default so users never mistake it for username/password!) */}
        <div className="pt-2 border-t border-slate-800 space-y-3">
          <button
            type="button"
            onClick={() => setShowCustomForm((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] font-semibold text-slate-400 hover:text-slate-200 cursor-pointer py-0.5"
          >
            <span className="inline-flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-indigo-400" />
              {l('连接其他自部署服务器地址（私有部署）', 'Connect Custom Self-Hosted Server URL')}
            </span>
            {showCustomForm ? (
              <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
            )}
          </button>

          {showCustomForm && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleConnectUrl(urlInput, nameInput);
              }}
              className="space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    {l('服务器备注名（可选）', 'Server Label (optional)')}
                  </label>
                  <input
                    type="text"
                    autoComplete="organization"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder={l('例如：公司内网', 'e.g. Acme Corp')}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-slate-400 mb-1">
                    {l('服务器域名 / URL（非登录密码）', 'Server Domain / URL (not password)')}
                  </label>
                  <input
                    type="url"
                    inputMode="url"
                    autoComplete="url"
                    value={urlInput}
                    onChange={(e) => {
                      setUrlInput(e.target.value);
                      setHealth(null);
                    }}
                    required
                    placeholder="https://loom.company.com"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {health && (() => {
                const compat = evaluateServerClientCompatibility(health);
                return (
                  <div
                    className={`rounded-xl border px-3 py-2.5 text-xs flex flex-wrap items-center gap-x-3 gap-y-1 ${
                      compat.tier === 'incompatible_too_old'
                        ? 'bg-rose-950/60 border-rose-500/50 text-rose-200'
                        : 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      {compat.tier === 'incompatible_too_old'
                        ? l(`需要升级客户端（服务器最低要求 v${compat.minClientVersion}）`, `Client update required (server requires >= v${compat.minClientVersion})`)
                        : l('节点连通正常', 'Server Healthy')}
                    </span>
                    <span className="font-mono text-[11px] opacity-90">
                      Core v{compat.coreVersion} · Proto v{compat.protocolVersion} · {health.authMode ?? 'unknown'} ·{' '}
                      {health.enabledPlugins?.length ?? 0} {l('个插件', 'plugins')}
                      {health.latencyMs !== undefined ? ` · ${health.latencyMs}ms` : ''}
                    </span>
                  </div>
                );
              })()}

              {error && (
                <div className="rounded-xl bg-rose-950/70 border border-rose-500/40 px-3 py-2 text-xs text-rose-200 leading-relaxed break-all">
                  {error}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={probing || connecting || !urlInput.trim()}
                  onClick={() => void handleTest()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
                >
                  {probing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  {l('测试 /api/health', 'Test Health')}
                </button>

                <button
                  type="submit"
                  disabled={connecting || probing || !urlInput.trim()}
                  className="keep-white flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {connecting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {l('连接中...', 'Connecting...')}
                    </>
                  ) : (
                    l('保存并连接服务器', 'Save & Connect Server')
                  )}
                </button>

                {!native && activeId && (
                  <button
                    type="button"
                    onClick={handleResetSameOrigin}
                    className="px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                  >
                    {l('恢复当前站点', 'Use Current Origin')}
                  </button>
                )}
              </div>
            </form>
          )}
        </div>

        <div className="pt-3 border-t border-slate-800 space-y-2.5 text-[11px] text-slate-400">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              {l(
                '客户端直连您指定的自部署服务器，数据与会话令牌仅保留在本地设备与您的组织服务器之间。',
                'Direct connection to your self-hosted NebulaLoom server — zero third-party relay.'
              )}
            </span>
          </div>
          <ClientUpdateStrip />
        </div>
      </div>
    </div>
  );
}
