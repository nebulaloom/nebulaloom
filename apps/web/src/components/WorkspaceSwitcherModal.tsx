import { useState } from 'react';
import {
  Building2,
  Check,
  Copy,
  Globe,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  acceptUniversalOrgInviteApi,
  createWorkspaceApi,
  joinPublicLobbyApi,
  openFederatedOrgSeamless,
  regenerateWorkspaceInviteCodeApi,
  removeFederatedJoinedOrgApi,
  switchWorkspaceApi,
  updateWorkspaceCreationPolicyApi,
  type BootstrapData,
} from '../api';
import { useI18n } from '../i18n';

export function WorkspaceSwitcherModal({
  open,
  bootstrap,
  onClose,
  onWorkspaceSwitched,
  onRefreshBootstrap,
  onToast,
}: {
  open: boolean;
  bootstrap: BootstrapData;
  onClose: () => void;
  onWorkspaceSwitched: (workspaceId: string, toastMessage?: string) => void;
  onRefreshBootstrap: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const [tab, setTab] = useState<'list' | 'create' | 'join'>('list');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);

  if (!open) return null;

  const workspaces = bootstrap.workspaces ?? [];
  const activeWs =
    bootstrap.activeWorkspace ??
    workspaces.find((w) => w.id === bootstrap.principal?.workspaceId) ??
    workspaces[0] ??
    null;
  const isServerAdmin = Boolean(
    bootstrap.principal?.isServerAdmin || bootstrap.principal?.isLocalSingleUser
  );
  const isMultiUser = bootstrap.authMode === 'multi-user';

  const handleSwitch = async (wsId: string, wsName: string) => {
    if (wsId === bootstrap.principal?.workspaceId) {
      onClose();
      return;
    }
    setBusyId(wsId);
    try {
      await switchWorkspaceApi(wsId);
      onWorkspaceSwitched(wsId, l(`已切换至团队「${wsName}」`, `Switched to "${wsName}"`));
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusyId('create');
    try {
      const res = await createWorkspaceApi({
        name: name.trim(),
        description: description.trim() || undefined,
      });
      setName('');
      setDescription('');
      setTab('list');
      onWorkspaceSwitched(
        res.workspace.id,
        l(`已创建并进入新团队「${res.workspace.name}」`, `Created workspace "${res.workspace.name}"`)
      );
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteCodeInput.trim()) return;
    setBusyId('join');
    try {
      const res = await acceptUniversalOrgInviteApi(inviteCodeInput.trim());
      setInviteCodeInput('');
      setTab('list');
      if (res.kind === 'local' && res.workspace) {
        onWorkspaceSwitched(
          res.workspace.id,
          l(`已加入并切换至团队「${res.workspace.name}」`, `Joined workspace "${res.workspace.name}"`)
        );
        onClose();
      } else if (res.kind === 'federated' && res.remoteWorkspace) {
        onRefreshBootstrap();
        onToast(
          l(
            `已免密接入外部站点组织「${res.remoteWorkspace.name}」(${res.remoteWorkspace.hostDomain})`,
            `Joined federated org "${res.remoteWorkspace.name}" on ${res.remoteWorkspace.hostDomain}`
          )
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyInviteCode = (code: string) => {
    void navigator.clipboard?.writeText(code).catch(() => {});
    setCopiedCode(true);
    onToast(l(`已复制团队邀请码：${code}`, `Copied invite code: ${code}`));
    window.setTimeout(() => setCopiedCode(false), 2000);
  };

  const handleRegenerateInviteCode = async () => {
    if (!activeWs) return;
    setBusyId('regen');
    try {
      const res = await regenerateWorkspaceInviteCodeApi(activeWs.id);
      onRefreshBootstrap();
      onToast(
        l(`邀请码已重置为 ${res.inviteCode}（旧邀请码已失效）`, `Invite code rotated to ${res.inviteCode}`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleJoinLobby = async () => {
    setBusyId('lobby');
    try {
      const res = await joinPublicLobbyApi();
      onWorkspaceSwitched(
        res.workspace.id,
        l(`已加入并切换至「${res.workspace.name}」`, `Joined "${res.workspace.name}"`)
      );
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePolicy = async () => {
    setBusyId('policy');
    try {
      const next = !bootstrap.allowMemberCreateWorkspace;
      await updateWorkspaceCreationPolicyApi(next);
      onRefreshBootstrap();
      onToast(
        next
          ? l('已开启：普通成员也可自由创建新团队', 'Enabled: all members can now create workspaces')
          : l('已收紧：仅管理员可创建新团队', 'Restricted: only admins can create workspaces')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center p-3 sm:p-5 bg-slate-950/75 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
              <Building2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white truncate">
                {l('团队空间切换与管理', 'Team Workspaces')}
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                {l(
                  '各团队通讯录、消息、知识库、审批与待办完全数据隔离',
                  'Isolated channels, docs, directory, approvals & tasks per team'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        {isMultiUser && (
          <div className="px-5 pt-3 flex items-center gap-1.5 border-b border-slate-800/80 pb-3">
            <button
              type="button"
              onClick={() => setTab('list')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                tab === 'list'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {l(`我的团队 (${workspaces.length})`, `My Teams (${workspaces.length})`)}
            </button>
            <button
              type="button"
              onClick={() => setTab('create')}
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                tab === 'create'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              {l('创建新团队', 'Create Team')}
            </button>
            <button
              type="button"
              onClick={() => setTab('join')}
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                tab === 'join'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              {l('加入 / 跨站接入', 'Join / Cross-Site')}
            </button>
          </div>
        )}

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1 min-h-0">
          {tab === 'list' && (
            <>
              <div className="space-y-2">
                {workspaces.map((ws) => {
                  const isCurrent = ws.id === bootstrap.principal?.workspaceId;
                  const loadingThis = busyId === ws.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      disabled={Boolean(busyId)}
                      onClick={() => void handleSwitch(ws.id, ws.name)}
                      className={`w-full text-left p-3.5 rounded-xl border transition flex items-center justify-between gap-3 cursor-pointer ${
                        isCurrent
                          ? 'bg-indigo-600/15 border-indigo-500 ring-1 ring-indigo-500/40'
                          : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-white truncate">
                            {localizeText(ws.name)}
                          </span>
                          {isCurrent && (
                            <span className="px-1.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 text-[10px] font-semibold">
                              {l('当前', 'Active')}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-slate-400">
                          <span className="inline-flex items-center gap-1">
                            <Users className="w-3 h-3" />
                            {ws.memberCount ?? 1} {l('人', 'members')}
                          </span>
                          <span>·</span>
                          <span className="font-mono text-[10px] text-slate-500">
                            {ws.roleKeys.join(', ')}
                          </span>
                          {ws.description && (
                            <>
                              <span>·</span>
                              <span className="truncate max-w-[190px]">{localizeText(ws.description)}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0">
                        {loadingThis ? (
                          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                        ) : isCurrent ? (
                          <Check className="w-4 h-4 text-indigo-400" />
                        ) : (
                          <span className="text-xs text-indigo-400 font-medium">
                            {l('切换 →', 'Switch →')}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Federated External Organizations Joined via Cross-Site Invite */}
              {(bootstrap.federatedJoinedOrgs ?? []).length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="text-[11px] font-semibold text-cyan-300 flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5" />
                    {l(
                      `跨站互联组织 (${bootstrap.federatedJoinedOrgs!.length})`,
                      `Federated External Orgs (${bootstrap.federatedJoinedOrgs!.length})`
                    )}
                  </div>
                  {bootstrap.federatedJoinedOrgs!.map((org) => (
                    <div
                      key={org.id}
                      className="p-3 rounded-xl border border-cyan-500/25 bg-cyan-950/20 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">
                          {org.remoteWorkspaceName}
                        </div>
                        <div className="text-[10px] font-mono text-cyan-300/80 truncate">
                          {org.remoteDomain} · {org.role}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            setBusyId(org.id);
                            try {
                              const launched = await openFederatedOrgSeamless(org.id);
                              if (launched.mode === 'in_app') {
                                window.location.reload();
                              }
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : String(err), 'error');
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-[11px] font-semibold text-white cursor-pointer"
                        >
                          {l('免密进入 ↗', 'SSO Open ↗')}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await removeFederatedJoinedOrgApi(org.id).catch(() => {});
                            onRefreshBootstrap();
                          }}
                          className="p-1 rounded-lg text-slate-400 hover:text-rose-300 cursor-pointer"
                          title={l('移除记录', 'Remove')}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Active Workspace Admin Invite Code */}
              {isMultiUser && activeWs?.inviteCode && (
                <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-emerald-400" />
                      {l(
                        `「${activeWs.name}」团队邀请码`,
                        `Invite Code for "${localizeText(activeWs.name)}"`
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busyId === 'regen'}
                      onClick={() => void handleRegenerateInviteCode()}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${busyId === 'regen' ? 'animate-spin' : ''}`} />
                      {l('重置', 'Rotate')}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-lg px-3 py-2">
                    <code className="text-sm font-mono font-bold tracking-wider text-emerald-300">
                      {activeWs.inviteCode}
                    </code>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopyInviteCode(activeWs.inviteCode!)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                      >
                        {copiedCode ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedCode ? l('已复制', 'Copied') : l('复制码', 'Code')}
                      </button>
                      {bootstrap.localDomain && (
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyInviteCode(`nl-fed://${bootstrap.localDomain}/${activeWs.inviteCode!}`)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600/20 border border-emerald-500/35 hover:bg-emerald-600/30 text-xs text-emerald-300 cursor-pointer"
                        >
                          <Globe className="w-3 h-3" />
                          {l('跨站码', 'Fed Code')}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    {l(
                      '支持同站直接加入，也支持其他自建站/官方站用户复制「跨站码」免密联邦加入（各自数据严格隔离）。',
                      'Works for both same-site users and cross-site federated users via the portable Fed Code.'
                    )}
                  </p>
                </div>
              )}

              {/* 1-Click Join Official Public Demo Lobby */}
              {isMultiUser && bootstrap.publicLobby && !bootstrap.publicLobby.joined && (
                <div className="rounded-xl bg-gradient-to-r from-sky-950/60 to-indigo-950/60 border border-sky-500/35 p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-sky-200 flex items-center gap-1.5">
                      <Globe className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      <span className="truncate">{localizeText(bootstrap.publicLobby.name)}</span>
                    </div>
                    <p className="text-[11px] text-slate-300/85 mt-0.5 leading-relaxed">
                      {l(
                        '想和其他体验者一起测群聊与连麦？一键加入公开体验大厅（不会暴露您的个人体验空间数据）。',
                        'Join the shared demo lobby to test group chat & calls with other visitors without exposing your private workspace.'
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(busyId)}
                    onClick={() => void handleJoinLobby()}
                    className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white shrink-0 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    {busyId === 'lobby' && <Loader2 className="w-3 h-3 animate-spin" />}
                    {l('一键加入', 'Join Lobby')}
                  </button>
                </div>
              )}

              {/* System Policy Switch for Workspace Creation (Server Super Admin Only) */}
              {isMultiUser && isServerAdmin && (
                <label className="flex items-center justify-between gap-3 rounded-xl bg-slate-950/75 border border-slate-800 px-3.5 py-3 cursor-pointer hover:border-slate-700">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <ShieldCheck className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white">
                        {l('允许普通成员自由创建新团队', 'Allow all members to create new teams')}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {bootstrap.allowMemberCreateWorkspace
                          ? l('当前已放开：所有登录成员均可新建独立团队空间', 'Enabled: any signed-in user can create a workspace')
                          : l('当前为默认受控模式：仅管理员可创建新团队', 'Default: only admins can create new workspaces')}
                      </div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(bootstrap.allowMemberCreateWorkspace)}
                    disabled={busyId === 'policy'}
                    onChange={() => void handleTogglePolicy()}
                    className="w-4 h-4 accent-indigo-500 shrink-0 cursor-pointer"
                  />
                </label>
              )}
            </>
          )}

          {tab === 'create' && (
            <>
              {!bootstrap.canCreateWorkspace ? (
                <div className="rounded-xl bg-amber-950/35 border border-amber-500/35 p-4 text-xs text-amber-200 leading-relaxed">
                  {l(
                    '当前系统已设为「仅管理员可创建新团队」。如需建团队，请联系管理员创建或由管理员放开「允许普通成员自由创建新团队」开关。',
                    'Workspace creation is currently restricted to administrators. Ask an admin to create a team or enable member creation.'
                  )}
                </div>
              ) : (
                <form onSubmit={(e) => void handleCreate(e)} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      {l('新团队名称 *', 'Team Name *')}
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={60}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={l('例如：创新业务部 / 项目组 B', 'e.g. Product Lab / Team Beta')}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      {l('团队简介（可选）', 'Description (optional)')}
                    </label>
                    <textarea
                      rows={2}
                      maxLength={160}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder={l('简短说明团队定位与协作范围', 'Brief team description')}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-indigo-500 resize-none"
                    />
                  </div>
                  <div className="rounded-xl bg-slate-950/75 border border-slate-800 p-3 text-[11px] text-slate-400 leading-relaxed">
                    {l(
                      '新团队将拥有独立的全员协同大厅、知识库空间、组织架构、审批单与待办看板，与原有团队数据完全隔离；你将自动成为新团队的超级管理员。',
                      'The new team starts with its own isolated chat, knowledge base, directory, approvals & tasks. You become its administrator.'
                    )}
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setTab('list')}
                      className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                    >
                      {l('返回', 'Back')}
                    </button>
                    <button
                      type="submit"
                      disabled={busyId === 'create' || !name.trim()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                    >
                      {busyId === 'create' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                      {l('创建并切换进入', 'Create & Enter')}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}

          {tab === 'join' && (
            <form onSubmit={(e) => void handleJoin(e)} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  {l('组织邀请码 / 跨站联邦邀请码', 'Workspace or Cross-Site Federation Invite')}
                </label>
                <input
                  type="text"
                  required
                  value={inviteCodeInput}
                  onChange={(e) => setInviteCodeInput(e.target.value)}
                  placeholder="NL-XXXX-XXXX  或  nl-fed://app.nebulaloom.com/NL-XXXX-XXXX"
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                {l(
                  '支持直接粘贴：本站邀请码（NL-XXXX-XXXX）、官方站/伙伴站的网页邀请链接（https://app.nebulaloom.com/?inviteCode=...）或跨站联邦码（nl-fed://域名/邀请码）。跨站加入无需重新注册账号，直接通过 Ed25519 联邦免密互联。',
                  'Paste a local code, a web invite link (https://app.nebulaloom.com/?inviteCode=...), or a portable code (nl-fed://domain/code) for zero-password federated joining.'
                )}
              </p>
              {bootstrap.siteFederationEnabled === false && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 leading-relaxed">
                  {l(
                    '提示：当前站点尚未开启跨站联邦。如需加入官方站或其他站点组织，请联系本站管理员在「组织与权限 → 跨站联邦接入」点一次「一键连接」即可全员生效。',
                    'Note: Cross-site federation is currently OFF on this server. Ask your server admin to click 1-Click Connect in Org → Federation.'
                  )}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setTab('list')}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                >
                  {l('返回', 'Back')}
                </button>
                <button
                  type="submit"
                  disabled={busyId === 'join' || !inviteCodeInput.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {busyId === 'join' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="w-3.5 h-3.5" />
                  )}
                  {l('验证并加入团队', 'Join Workspace')}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
