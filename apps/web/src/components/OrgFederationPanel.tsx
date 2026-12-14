import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import {
  acceptUniversalOrgInviteApi,
  getWorkspaceFederationPolicyApi,
  listFederationPeersApi,
  openFederatedOrgSeamless,
  quickConnectFederationApi,
  regenerateWorkspaceInviteCodeApi,
  retrustFederationPeerApi,
  rotateFederationInstanceKeyApi,
  updateWorkspaceFederationPolicyApi,
  type BootstrapData,
  type FederationPeerTrustSummary,
  type WorkspaceFederationPolicy,
} from '../api';
import { ScanQr } from './ScanQr';
import { teamQrValue } from '../lib/scan';
import { useI18n } from '../i18n';

export function OrgFederationPanel({
  bootstrap,
  canManage,
  onRefreshBootstrap,
  onToast,
}: {
  bootstrap: BootstrapData;
  canManage: boolean;
  onRefreshBootstrap: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const wsId = bootstrap.activeWorkspace?.id || bootstrap.principal?.workspaceId || '';
  const isServerAdmin = Boolean(
    bootstrap.principal?.isServerAdmin || bootstrap.principal?.isLocalSingleUser
  );
  const federationPluginEnabled = bootstrap.plugins.some(
    (p) => p.manifest.id === 'official.federation' && p.status === 'enabled'
  );

  const [loading, setLoading] = useState(true);
  const [policy, setPolicy] = useState<WorkspaceFederationPolicy | null>(null);
  const [siteEnabled, setSiteEnabled] = useState(Boolean(bootstrap.siteFederationEnabled));
  const [localDomain, setLocalDomain] = useState(bootstrap.localDomain || '');
  const [inviteCode, setInviteCode] = useState<string | null>(
    bootstrap.activeWorkspace?.inviteCode ?? null
  );
  const [portableInvite, setPortableInvite] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Policy form
  const [allowExternalJoin, setAllowExternalJoin] = useState(true);
  const [mode, setMode] = useState<'open' | 'allowlist' | 'closed'>('open');
  const [allowlistText, setAllowlistText] = useState('');
  const [denylistText, setDenylistText] = useState('');
  const [savingPolicy, setSavingPolicy] = useState(false);

  // 1-Click Quick Connect to Official Cloud or any peer site
  const [targetDomain, setTargetDomain] = useState('app.nebulaloom.com');
  const [connecting, setConnecting] = useState(false);
  const [connectResult, setConnectResult] = useState<{
    ok: boolean;
    mutualVerified: boolean;
    diagnosis: string;
    latencyMs: number;
  } | null>(null);

  // Universal Join Remote Org input
  const [joinInput, setJoinInput] = useState('');
  const [joining, setJoining] = useState(false);

  // Peer trust pinning & key rotation (v2.7.0)
  const [peers, setPeers] = useState<FederationPeerTrustSummary[]>([]);
  const [rotatingKey, setRotatingKey] = useState(false);
  const [retrustingDomain, setRetrustingDomain] = useState<string | null>(null);

  const loadPolicy = useCallback(async () => {
    if (!wsId || wsId === '__personal__') return;
    setLoading(true);
    try {
      const res = await getWorkspaceFederationPolicyApi(wsId);
      setPolicy(res.policy);
      setSiteEnabled(res.siteFederationEnabled);
      setLocalDomain(res.localDomain);
      setInviteCode(res.inviteCode);
      setPortableInvite(res.portableInvite);
      if (res.policy) {
        setAllowExternalJoin(res.policy.allowExternalJoin);
        setMode(res.policy.mode);
        setAllowlistText(res.policy.allowlistDomains.join(', '));
        setDenylistText(res.policy.denylistDomains.join(', '));
      }
      if (isServerAdmin) {
        const peerRes = await listFederationPeersApi().catch(() => ({ ok: false, peers: [] }));
        setPeers(peerRes.peers ?? []);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  }, [wsId, isServerAdmin, onToast]);

  useEffect(() => {
    void loadPolicy();
  }, [loadPolicy]);

  const copyText = (key: string, text: string, label: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    onToast(l(`已复制${label}`, `Copied ${label}`));
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleSavePolicy = async () => {
    if (!wsId) return;
    setSavingPolicy(true);
    try {
      const res = await updateWorkspaceFederationPolicyApi(wsId, {
        allowExternalJoin,
        mode,
        allowlistDomains: allowlistText
          .split(/[,\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        denylistDomains: denylistText
          .split(/[,\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setPolicy(res.policy);
      onToast(l('组织跨站联邦接入策略已保存', 'Organization federation policy saved'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleQuickConnect = async (domainOverride?: string) => {
    setConnecting(true);
    setConnectResult(null);
    try {
      const res = await quickConnectFederationApi({
        targetDomain: (domainOverride ?? targetDomain).trim() || 'app.nebulaloom.com',
      });
      setConnectResult({
        ok: res.ok,
        mutualVerified: res.mutualVerified,
        diagnosis: res.diagnosis,
        latencyMs: res.latencyMs,
      });
      if (res.ok || res.outboundReachable) {
        setSiteEnabled(true);
      }
      if (res.localDomain) setLocalDomain(res.localDomain);
      onRefreshBootstrap();
      if (res.ok) {
        onToast(l(`已连通 ${res.targetDomain} (${res.latencyMs}ms)`, `Connected to ${res.targetDomain}`));
      }
    } catch (err) {
      setConnectResult({
        ok: false,
        mutualVerified: false,
        latencyMs: 0,
        diagnosis: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setConnecting(false);
    }
  };

  const handleRotateKey = async () => {
    setRotatingKey(true);
    try {
      const res = await rotateFederationInstanceKeyApi();
      onToast(
        l(
          `站点密钥已轮换（实例指纹保持不变：${res.identity.instanceFingerprint.slice(0, 10)}）`,
          `Instance key rotated (fingerprint preserved: ${res.identity.instanceFingerprint.slice(0, 10)})`
        )
      );
      onRefreshBootstrap();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRotatingKey(false);
    }
  };

  const handleRetrustPeer = async (domain: string) => {
    setRetrustingDomain(domain);
    try {
      await retrustFederationPeerApi(domain);
      await loadPolicy();
      onToast(l(`已确认并重新信任对端站点 ${domain} 的新指纹`, `Approved updated fingerprint for ${domain}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRetrustingDomain(null);
    }
  };

  const handleJoinUniversal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinInput.trim()) return;
    setJoining(true);
    try {
      const res = await acceptUniversalOrgInviteApi(joinInput.trim());
      setJoinInput('');
      onRefreshBootstrap();
      if (res.kind === 'federated' && res.remoteWorkspace) {
        onToast(
          l(
            `已通过星云联邦免密加入外部组织「${res.remoteWorkspace.name}」(${res.remoteWorkspace.hostDomain})`,
            `Joined federated org "${res.remoteWorkspace.name}" on ${res.remoteWorkspace.hostDomain}`
          )
        );
      } else if (res.workspace) {
        onToast(l(`已加入组织「${res.workspace.name}」`, `Joined "${res.workspace.name}"`));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setJoining(false);
    }
  };

  const handleRotateCode = async () => {
    if (!wsId) return;
    try {
      const res = await regenerateWorkspaceInviteCodeApi(wsId);
      setInviteCode(res.inviteCode);
      setPortableInvite(localDomain ? `nl-fed://${localDomain}/${res.inviteCode}` : res.inviteCode);
      onRefreshBootstrap();
      onToast(l(`邀请码已重置为 ${res.inviteCode}`, `Invite code rotated to ${res.inviteCode}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const webInviteUrl =
    inviteCode && typeof window !== 'undefined'
      ? `${window.location.origin}/?inviteCode=${encodeURIComponent(inviteCode)}`
      : '';

  const joinedOrgs = bootstrap.federatedJoinedOrgs ?? [];

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-5">
      {/* 1. Zero-Friction Invite Links (Same-Site + Cross-Site Universal) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Link2 className="w-4 h-4 text-emerald-400" />
              {l('邀请同事或外部站点用户加入本组织', 'Invite Members & External Site Collaborators')}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {l(
                '复制一条链接或邀请码即可：无账号用户可 10 秒注册直接加入；其他自建站或官方站用户可直接跨站免密加入成为外部协作者。',
                'Share one invite link or portable federation code: new users join right after signup; users on other NebulaLoom sites join via Ed25519 federation without creating a second password.'
              )}
            </p>
          </div>
          {canManage && inviteCode && (
            <button
              type="button"
              onClick={() => void handleRotateCode()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-300 hover:text-white cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              {l('重置邀请码', 'Rotate Code')}
            </button>
          )}
        </div>

        {inviteCode ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2">
              <div className="text-[11px] font-semibold text-slate-300">
                {l('方式 A · 网页邀请链接（发给同事/微信/邮件）', 'Option A · Web Signup & Join Link')}
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-[11px] font-mono text-indigo-300 bg-slate-900 px-2.5 py-1.5 rounded-lg truncate">
                  {webInviteUrl || inviteCode}
                </code>
                <button
                  type="button"
                  onClick={() => copyText('web', webInviteUrl || inviteCode, l('网页邀请链接', 'invite link'))}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer shrink-0"
                >
                  {copiedKey === 'web' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {l('复制链接', 'Copy')}
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2">
              <div className="text-[11px] font-semibold text-slate-300">
                {l('方式 B · 跨站联邦邀请码（任意自建站/官方站一键粘贴）', 'Option B · Cross-Site Portable Federation Code')}
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-[11px] font-mono text-emerald-300 bg-slate-900 px-2.5 py-1.5 rounded-lg truncate">
                  {portableInvite || inviteCode}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    copyText('fed', portableInvite || inviteCode, l('跨站联邦邀请码', 'federation invite'))
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer shrink-0"
                >
                  {copiedKey === 'fed' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {l('复制跨站码', 'Copy')}
                </button>
              </div>
            </div>
            <details className="md:col-span-2 rounded-xl border border-slate-800 bg-slate-950/50 px-3.5 py-2.5 text-xs text-emerald-300">
              <summary className="cursor-pointer font-medium">
                {l('展开团队邀请二维码（手机/桌面端扫码直达）', 'Show Team Invite QR Code')}
              </summary>
              <div className="pt-3 flex flex-col items-center gap-2">
                <ScanQr
                  value={teamQrValue(
                    inviteCode,
                    localDomain || (typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol) ? window.location.host : '')
                  )}
                  label={bootstrap.activeWorkspace?.name || l('团队邀请二维码', 'Team Invite QR')}
                />
                {!localDomain && (
                  <p className="text-[11px] text-slate-400 text-center">
                    {l('当前未配置公网域名，扫码默认指向当前访问地址。', 'No public domain configured yet; QR resolves to the current host.')}
                  </p>
                )}
              </div>
            </details>
          </div>
        ) : (
          <div className="text-xs text-slate-500">
            {loading ? l('加载邀请码中...', 'Loading invite code...') : l('仅组织管理员可查看邀请码', 'Admin required to view invite code')}
          </div>
        )}
      </div>

      {/* 2. 1-Click Connect Self-Hosted Site to Official Network or Any Peer Site */}
      {isServerAdmin && (
        <div className="rounded-2xl border border-indigo-500/30 bg-indigo-950/20 p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Zap className="w-4 h-4 text-amber-400" />
                {l('一键接入星云联邦网络（官方站 / 任意自建站）', '1-Click Nebula Federation Connect')}
              </h3>
              <p className="text-xs text-slate-300/85 mt-0.5">
                {l(
                  '自动开启 Ed25519 站点身份并完成双向签名握手探活，让本站用户与官方站或任意合作自建站无缝互通。',
                  'Automatically enables Ed25519 site identity and verifies bidirectional signature handshake with official cloud or any self-hosted peer.'
                )}
              </p>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${
                siteEnabled
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : federationPluginEnabled
                    ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400'
              }`}
            >
              {siteEnabled
                ? l(`联邦已开启 · ${localDomain || 'local'}`, `Federation ON · ${localDomain || 'local'}`)
                : federationPluginEnabled
                  ? l('插件已启用 · 待握手连接', 'Plugin Enabled · Ready to Connect')
                  : l('联邦插件未启用', 'Federation Plugin OFF')}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={targetDomain}
              onChange={(e) => setTargetDomain(e.target.value)}
              placeholder="app.nebulaloom.com"
              className="flex-1 min-w-[200px] rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={connecting}
              onClick={() => void handleQuickConnect()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
            >
              {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
              {l('一键连接并双向验签', '1-Click Connect & Verify')}
            </button>
          </div>

          {connectResult && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                connectResult.ok
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
              }`}
            >
              {connectResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              )}
              <div className="leading-relaxed">
                {connectResult.diagnosis}
                {connectResult.latencyMs > 0 && (
                  <span className="ml-2 font-mono text-[11px] opacity-80">
                    ({connectResult.latencyMs}ms)
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-indigo-500/20 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-400">
              {l(
                '站点密钥安全：支持保留站点指纹进行无损密钥轮换；若对端域名更换指纹，将自动冻结并待人工复核。',
                'Key security: rotate keys while keeping your site fingerprint; peer fingerprint changes freeze trust pending review.'
              )}
            </span>
            <button
              type="button"
              disabled={rotatingKey}
              onClick={() => void handleRotateKey()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
            >
              {rotatingKey ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              {l('轮换本机签名密钥', 'Rotate Site Key')}
            </button>
          </div>

          {peers.length > 0 && (
            <div className="space-y-2 pt-1">
              {peers.map((peer) => {
                const isConflict = peer.trustStatus === 'fingerprint_conflict';
                return (
                  <div
                    key={peer.domain}
                    className={`rounded-xl border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                      isConflict
                        ? 'border-rose-500/45 bg-rose-950/30 text-rose-200'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-semibold text-white">{peer.domain}</span>
                        {isConflict ? (
                          <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-[10px] font-semibold">
                            {l('指纹冲突已冻结', 'Fingerprint Conflict Frozen')}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px]">
                            {l('指纹已锁定', 'Pinned')} · #{peer.keyRotationCount}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono opacity-80 truncate">
                        {isConflict && peer.conflictFingerprint
                          ? l(
                              `疑似域名过户或重装：原 ${peer.instanceFingerprint.slice(0, 10)} → 新 ${peer.conflictFingerprint.slice(0, 10)}`,
                              `Fingerprint changed: ${peer.instanceFingerprint.slice(0, 10)} → ${peer.conflictFingerprint.slice(0, 10)}`
                            )
                          : `${l('指纹', 'FP')}: ${peer.instanceFingerprint.slice(0, 12)}...`}
                      </div>
                    </div>
                    {isConflict && (
                      <button
                        type="button"
                        disabled={retrustingDomain === peer.domain}
                        onClick={() => void handleRetrustPeer(peer.domain)}
                        className="rounded-lg bg-rose-600 hover:bg-rose-500 px-3 py-1.5 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50"
                      >
                        {retrustingDomain === peer.domain
                          ? l('确认中...', 'Approving...')
                          : l('核实并重新信任', 'Approve New Fingerprint')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 3. Join Any External Site Organization & View Joined Federated Orgs */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-cyan-400" />
          {l('加入其他站点的组织（无需重新注册账号）', 'Join External Site Organizations (Zero Re-Signup)')}
        </h3>
        <form onSubmit={(e) => void handleJoinUniversal(e)} className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={joinInput}
            onChange={(e) => setJoinInput(e.target.value)}
            placeholder={l(
              '粘贴跨站邀请码 nl-fed://app.nebulaloom.com/NL-XXXX-XXXX 或本站邀请码',
              'Paste nl-fed://app.nebulaloom.com/NL-XXXX-XXXX or local code'
            )}
            className="flex-1 min-w-[240px] rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={joining || !joinInput.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
          >
            {joining && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {l('免密加入', 'Join Now')}
          </button>
        </form>

        {joinedOrgs.length > 0 && (
          <div className="space-y-2 pt-2">
            <div className="text-[11px] font-semibold text-slate-400">
              {l(`我已接入的跨站组织 (${joinedOrgs.length})`, `Joined Federated Organizations (${joinedOrgs.length})`)}
            </div>
            {joinedOrgs.map((org) => (
              <div
                key={org.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white flex items-center gap-2">
                    <span>{org.remoteWorkspaceName}</span>
                    <span className="rounded bg-cyan-500/15 border border-cyan-500/30 px-1.5 py-0.5 text-[10px] font-mono text-cyan-300">
                      {org.remoteDomain}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 truncate">{org.hostOrgUri}</div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const launched = await openFederatedOrgSeamless(org.id);
                      if (launched.mode === 'in_app') {
                        window.location.reload();
                      }
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err), 'error');
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600/20 border border-indigo-500/35 px-3 py-1.5 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-600/30 cursor-pointer"
                >
                  <ExternalLink className="w-3 h-3" />
                  {l('一键免密进入', '1-Click SSO Open')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 4. Organization-Level External Access Policy */}
      {canManage && policy && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-indigo-400" />
              <h3 className="text-sm font-bold text-white">
                {l('本组织外部站点接入权限策略（组织自治）', 'Organization External Federation Policy')}
              </h3>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={allowExternalJoin}
                onChange={(e) => setAllowExternalJoin(e.target.checked)}
                className="accent-indigo-500"
              />
              <span>{allowExternalJoin ? l('允许外部站点接入', 'External Join ON') : l('已关闭外部接入', 'External Join OFF')}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block text-slate-400 mb-1">{l('来源站点准入模式', 'Access Mode')}</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as 'open' | 'allowlist' | 'closed')}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                <option value="open">{l('开放所有可信联邦站点（推荐）', 'Open to any verified site')}</option>
                <option value="allowlist">{l('仅允许白名单站点', 'Allowlist domains only')}</option>
                <option value="closed">{l('禁止外部站点加入', 'Closed')}</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">
                {l('允许站点白名单（逗号分隔）', 'Allowlist Domains')}
              </label>
              <input
                value={allowlistText}
                onChange={(e) => setAllowlistText(e.target.value)}
                placeholder="openloom.tytalk.cn, app.nebulaloom.com"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">
                {l('屏蔽站点黑名单（逗号分隔）', 'Denylist Domains')}
              </label>
              <input
                value={denylistText}
                onChange={(e) => setDenylistText(e.target.value)}
                placeholder="spam.example"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={savingPolicy}
              onClick={() => void handleSavePolicy()}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
            >
              {savingPolicy ? l('保存中...', 'Saving...') : l('保存本组织联邦策略', 'Save Policy')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
