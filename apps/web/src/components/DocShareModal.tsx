import {ProjectAccess} from './ProjectAccess';
import { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Check,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  Hash,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Send,
  Share2,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { invokePluginAction } from '../api';
import { getActiveServerUrl } from '../lib/server-connection';
import { useI18n } from '../i18n';

export type DocShareScope = 'org_edit' | 'org_view' | 'restricted' | 'public_view';
export type DocAccessLevel = 'view' | 'edit' | 'manage';

interface ShareMember {
  docId: string;
  principalId: string;
  displayName: string;
  username: string;
  accessLevel: DocAccessLevel;
  grantedBy: string;
  createdAt: string;
}

interface ExternalDocGrant {
  expiresAt?: string | null;
  id: string;
  docId: string;
  originWorkspaceId: string;
  granteeUserId?: string | null;
  granteeHandle: string;
  granteeDisplayName: string;
  granteeDomain: string;
  accessLevel: 'view' | 'edit';
  grantedBy: string;
  grantedByName: string;
  revoked: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ExternalContactOption {
  id: string;
  peerHandle: string;
  peerDisplayName: string;
  peerDomain: string;
  isRemote: boolean;
}

interface DirectoryUserOption {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
}

interface ChannelOption {
  id: string;
  type: 'direct' | 'group';
  name: string;
  memberIds: string[];
}

interface ShareSettingsPayload {
  docId: string;
  title: string;
  docType: string;
  version: number;
  createdBy: string;
  accessLevel: 'none' | DocAccessLevel;
  canManageShare: boolean;
  canManageProjects?: boolean;
  shareScope: DocShareScope;
  publicShareToken: string | null;
  publicExpiresAt?: string | null;
  internalPath: string;
  publicPath: string | null;
  members: ShareMember[];
  directoryUsers: DirectoryUserOption[];
  channels: ChannelOption[];
}

export function DocShareModal({
  open,
  docId,
  docTitle,
  projectDocs,
  docVersion,
  currentUserId,
  onClose,
  onShareSettingsChanged,
  onToast,
}: {
  open: boolean;
  docId: string;
  docTitle: string;
  projectDocs?: {id:string;title:string}[];
  docVersion: number;
  currentUserId?: string;
  onClose: () => void;
  onShareSettingsChanged?: (nextScope: DocShareScope, publicToken: string | null) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const [tab, setTab] = useState<'send' | 'access'>('send');
  const [loading, setLoading] = useState(false);
  const [settings, setSettings] = useState<ShareSettingsPayload | null>(null);

  // Send-to-targets state (NEVER pre-selects any group!)
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [selectedChannelIds, setSelectedChannelIds] = useState<string[]>([]);
  const [shareNote, setShareNote] = useState('');
  const [grantAccess, setGrantAccess] = useState<'none' | 'view' | 'edit'>('none');
  const [sending, setSending] = useState(false);

  // Link & ACL management state
  const [savingScope, setSavingScope] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [addMemberUserId, setAddMemberUserId] = useState('');
  const [addMemberLevel, setAddMemberLevel] = useState<DocAccessLevel>('edit');
  const [updatingAcl, setUpdatingAcl] = useState(false);

  // Cross-org external grants state
  const [externalGrants, setExternalGrants] = useState<ExternalDocGrant[]>([]);
  const [extContacts, setExtContacts] = useState<ExternalContactOption[]>([]);
  const [extHandleInput, setExtHandleInput] = useState('');
  const [extAccessLevel, setExtAccessLevel] = useState<'view' | 'edit'>('view');
  const [guestHours, setGuestHours] = useState(24);
  const [projectHours, setProjectHours] = useState(168);
  const supportsExpiry = settings && 'publicExpiresAt' in settings;
  const duration = (value: number, update: (value: number) => void, label: string) => (
    <label className="flex flex-wrap gap-2 items-center text-xs text-slate-300">
      {label}
      <select className="rounded-lg bg-slate-950 p-2 border border-slate-700" value={value}
        onChange={e => update(Number(e.target.value))}>
        <option value={1}>{l('1 小时','1 hour')}</option><option value={24}>{l('1 天','1 day')}</option>
        <option value={168}>{l('7 天','7 days')}</option><option value={720}>{l('30 天','30 days')}</option>
        <option value={0}>{l('直到撤销','Until revoked')}</option>
      </select>
    </label>
  );
  const [updatingExtGrant, setUpdatingExtGrant] = useState(false);

  const originBase = useMemo(() => {
    const srv = getActiveServerUrl();
    if (srv) return srv.replace(/\/+$/, '');
    return window.location.origin;
  }, []);

  const loadSettings = async () => {
    if (!docId) return;
    setLoading(true);
    try {
      const res = await invokePluginAction<ShareSettingsPayload>(
        'official.docs',
        'get_share_settings',
        { docId }
      );
      setSettings(res.result);
      if (res.result.canManageShare) {
        const [grantsRes, contactsRes] = await Promise.all([
          invokePluginAction<{ externalGrants: ExternalDocGrant[] }>(
            'official.docs',
            'list_external_grants',
            { docId }
          ).catch(() => null),
          invokePluginAction<{ accepted: ExternalContactOption[] }>(
            'official.auth-org',
            'list_contacts',
            {}
          ).catch(() => null),
        ]);
        setExternalGrants(grantsRes?.result?.externalGrants ?? []);
        setExtContacts(contactsRes?.result?.accepted ?? []);
      } else {
        setExternalGrants([]);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !docId) return;
    setTab('send');
    setSearchQuery('');
    setSelectedUserIds([]);
    setSelectedChannelIds([]);
    setShareNote('');
    setGrantAccess('none');
    setAddMemberUserId('');
    setExtHandleInput('');
    setExtAccessLevel('view');
    void loadSettings();
  }, [open, docId]);

  if (!open) return null;

  const colleagues = (settings?.directoryUsers ?? []).filter((u) => u.id !== currentUserId);
  const groupChannels = (settings?.channels ?? []).filter((c) => c.type === 'group');

  const q = searchQuery.trim().toLowerCase();
  const filteredColleagues = q
    ? colleagues.filter(
        (u) =>
          u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)
      )
    : colleagues;
  const filteredGroups = q
    ? groupChannels.filter((c) => c.name.toLowerCase().includes(q))
    : groupChannels;

  const totalSelected = selectedUserIds.length + selectedChannelIds.length;
  const internalUrl = `${originBase}${settings?.internalPath ?? `/docs?doc=${encodeURIComponent(docId)}`}`;
  const publicUrl = settings?.publicPath ? `${originBase}${settings.publicPath}` : null;

  const copyLink = async (key: string, url: string, label: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2200);
      onToast(l(`已复制${label}`, `Copied ${label}`));
    } catch {
      onToast(url);
    }
  };

  const toggleUser = (uid: string) => {
    setSelectedUserIds((prev) =>
      prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]
    );
  };

  const toggleChannel = (cid: string) => {
    setSelectedChannelIds((prev) =>
      prev.includes(cid) ? prev.filter((x) => x !== cid) : [...prev, cid]
    );
  };

  const handleSendShare = async () => {
    if (totalSelected === 0) return;
    setSending(true);
    try {
      const res = await invokePluginAction<{ shared: boolean; sentCount: number }>(
        'official.docs',
        'share_to_targets',
        {
          docId,
          channelIds: selectedChannelIds,
          userIds: selectedUserIds,
          note: shareNote.trim() || undefined,
          grantAccess: selectedUserIds.length > 0 ? grantAccess : 'none',
        }
      );
      onToast(
        l(
          `已将文档分享卡片发送至 ${res.result.sentCount} 个会话！`,
          `Shared document card to ${res.result.sentCount} conversation(s)!`
        )
      );
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSending(false);
    }
  };

  const handleGrantExternal = async () => {
    const granteeHandle = extHandleInput.trim();
    if (!granteeHandle || updatingExtGrant) return;
    setUpdatingExtGrant(true);
    try {
      const res = await invokePluginAction<{
        grant: ExternalDocGrant;
        externalGrants: ExternalDocGrant[];
      }>('official.docs', 'grant_external_access', {
        docId,
        granteeHandle,
        accessLevel: extAccessLevel,
        expiresInHours: supportsExpiry ? projectHours : undefined,
      });
      setExternalGrants(res.result.externalGrants ?? []);
      setExtHandleInput('');
      onToast(
        l(
          `已授权外部联系人 ${res.result.grant.granteeHandle}（${extAccessLevel === 'edit' ? '可编辑' : '仅阅读'}）`,
          `Granted ${extAccessLevel} access to ${res.result.grant.granteeHandle}`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setUpdatingExtGrant(false);
    }
  };

  const handleRevokeExternal = async (grantId: string, handle: string) => {
    setUpdatingExtGrant(true);
    try {
      const res = await invokePluginAction<{ externalGrants: ExternalDocGrant[] }>(
        'official.docs',
        'revoke_external_access',
        { docId, grantId }
      );
      setExternalGrants(res.result.externalGrants ?? []);
      onToast(
        l(`已撤销外部协作者 ${handle} 的文档访问权限`, `Revoked external access for ${handle}`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setUpdatingExtGrant(false);
    }
  };

  const handleChangeScope = async (
    nextScope: DocShareScope,
    opts?: { regeneratePublicToken?: boolean; revokePublicToken?: boolean }
  ) => {
    setSavingScope(true);
    try {
      const res = await invokePluginAction<{
        shareScope: DocShareScope;
        publicShareToken: string | null;
        publicExpiresAt?: string | null;
        internalPath: string;
        publicPath: string | null;
      }>('official.docs', 'update_share_settings', {
        docId,
        shareScope: nextScope,
        expiresInHours: supportsExpiry && nextScope === 'public_view' ? guestHours : undefined,
        ...opts,
      });
      setSettings((prev) =>
        prev
          ? {
              ...prev,
              shareScope: res.result.shareScope,
              publicShareToken: res.result.publicShareToken,
              publicPath: res.result.publicPath,
              ...(supportsExpiry ? {publicExpiresAt: res.result.publicExpiresAt} : {}),
            }
          : prev
      );
      onShareSettingsChanged?.(res.result.shareScope, res.result.publicShareToken);
      onToast(
        opts?.regeneratePublicToken
          ? l('已重新生成公开链接（旧链接已立即失效）', 'Public link regenerated (previous link revoked)')
          : l('文档访问权限已更新', 'Document access settings updated')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingScope(false);
    }
  };

  const handleAddCollaborator = async () => {
    if (!addMemberUserId) return;
    setUpdatingAcl(true);
    try {
      const res = await invokePluginAction<{ members: ShareMember[] }>(
        'official.docs',
        'upsert_doc_collaborator',
        { docId, principalId: addMemberUserId, accessLevel: addMemberLevel }
      );
      setSettings((prev) => (prev ? { ...prev, members: res.result.members } : prev));
      setAddMemberUserId('');
      onToast(l('已添加协作者权限', 'Collaborator access granted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setUpdatingAcl(false);
    }
  };

  const handleChangeMemberLevel = async (principalId: string, accessLevel: DocAccessLevel) => {
    setUpdatingAcl(true);
    try {
      const res = await invokePluginAction<{ members: ShareMember[] }>(
        'official.docs',
        'upsert_doc_collaborator',
        { docId, principalId, accessLevel }
      );
      setSettings((prev) => (prev ? { ...prev, members: res.result.members } : prev));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setUpdatingAcl(false);
    }
  };

  const handleRemoveCollaborator = async (principalId: string) => {
    setUpdatingAcl(true);
    try {
      const res = await invokePluginAction<{ members: ShareMember[] }>(
        'official.docs',
        'remove_doc_collaborator',
        { docId, principalId }
      );
      setSettings((prev) => (prev ? { ...prev, members: res.result.members } : prev));
      onToast(l('已移除协作者权限', 'Collaborator removed'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setUpdatingAcl(false);
    }
  };

  const scopeOptions: Array<{
    id: DocShareScope;
    title: string;
    desc: string;
    icon: typeof Building2;
    tone: string;
  }> = [
    {
      id: 'org_edit',
      title: l('组织内获得链接可编辑', 'Workspace members can edit'),
      desc: l('组织成员均可查看、协同编辑与评论', 'Anyone in your organization can view and edit'),
      icon: Building2,
      tone: 'text-indigo-400',
    },
    {
      id: 'org_view',
      title: l('组织内获得链接仅阅读', 'Workspace members can view'),
      desc: l('组织成员默认只读，仅作者及授权协作者可编辑', 'Read-only for org members unless granted edit'),
      icon: Eye,
      tone: 'text-sky-400',
    },
    {
      id: 'restricted',
      title: l('仅指定协作者可访问', 'Restricted to collaborators'),
      desc: l('隐藏于未授权成员，仅作者、管理员与下方协作者可见', 'Only owner, admins, and invited collaborators'),
      icon: Lock,
      tone: 'text-amber-400',
    },
    {
      id: 'public_view',
      title: l('互联网公开只读链接', 'Public read-only link'),
      desc: l('持链接者无需登录即可阅读，链接可被转发', 'Anyone with the secret link can view without login'),
      icon: Globe,
      tone: 'text-emerald-400',
    },
  ];

  const memberIdsSet = new Set((settings?.members ?? []).map((m) => m.principalId));
  const addableColleagues = colleagues.filter((u) => !memberIdsSet.has(u.id));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="keep-white w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white shrink-0 shadow">
              <Share2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-white truncate">
                {l('分享文档', 'Share Document')} · {docTitle}
              </div>
              <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                <span className="font-mono">v{docVersion}</span>
                <span>·</span>
                <span>
                  {settings?.shareScope === 'public_view'
                    ? l('公开只读已开启', 'Public link active')
                    : settings?.shareScope === 'restricted'
                      ? l('仅指定协作者可见', 'Restricted access')
                      : settings?.shareScope === 'org_view'
                        ? l('组织内只读', 'Org read-only')
                        : l('组织内协同编辑', 'Org collaborative')}
                </span>
              </div>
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

        {/* Mode Switcher Tabs */}
        <div className="px-4 sm:px-5 pt-3 pb-2 border-b border-slate-800/80 bg-slate-950/40 flex items-center justify-between gap-2 shrink-0 flex-wrap">
          <div className="inline-flex rounded-xl bg-slate-950 border border-slate-800 p-1 text-xs">
            <button
              type="button"
              onClick={() => setTab('send')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${
                tab === 'send' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Send className="w-3.5 h-3.5" />
              {l('发送给同事 / 群聊', 'Send to People / Groups')}
              {totalSelected > 0 && (
                <span className="px-1.5 rounded-full bg-white/20 text-[10px] font-bold">
                  {totalSelected}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab('access')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${
                tab === 'access' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              {l('链接与访问权限', 'Link & Permissions')}
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              void copyLink(
                'quick-link',
                publicUrl ?? internalUrl,
                publicUrl ? l('公开只读链接', 'public link') : l('文档协同链接', 'document link')
              )
            }
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
          >
            {copiedKey === 'quick-link' ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-indigo-400" />
            )}
            {publicUrl ? l('复制公开链接', 'Copy Public Link') : l('复制文档链接', 'Copy Link')}
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {loading && !settings ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              {l('正在加载分享选项与协作者目录...', 'Loading share options...')}
            </div>
          ) : tab === 'send' ? (
            <>
              {/* Search Box */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={l('搜索同事姓名、@账号或群聊名称...', 'Search colleagues or group chats...')}
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              {/* Selected Recipient Chips */}
              {totalSelected > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/30">
                  <span className="text-[11px] text-indigo-300 font-medium mr-1">
                    {l('已选发送对象：', 'Selected:')}
                  </span>
                  {selectedUserIds.map((uid) => {
                    const u = colleagues.find((c) => c.id === uid);
                    return (
                      <span
                        key={`u:${uid}`}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[11px]"
                      >
                        <Users className="w-3 h-3" />
                        <span>{u?.displayName ?? uid}</span>
                        <button
                          type="button"
                          onClick={() => toggleUser(uid)}
                          className="hover:text-white cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    );
                  })}
                  {selectedChannelIds.map((cid) => {
                    const ch = groupChannels.find((c) => c.id === cid);
                    return (
                      <span
                        key={`c:${cid}`}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-500/20 border border-indigo-500/40 text-indigo-200 text-[11px]"
                      >
                        <Hash className="w-3 h-3" />
                        <span>{ch?.name ?? cid}</span>
                        <button
                          type="button"
                          onClick={() => toggleChannel(cid)}
                          className="hover:text-white cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              ) : (
                <div className="text-[11px] text-slate-400 px-1">
                  {l(
                    '请从下方手动勾选一位或多位同事（单聊）或群聊，系统不会自动发送到全员群。',
                    'Manually select one or more colleagues (1-on-1 DM) or group chats below. Nothing is sent automatically.'
                  )}
                </div>
              )}

              {/* Two-Column Picker: Colleagues (DM) & Group Chats */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {/* Colleagues (1-on-1 DM) */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 flex flex-col overflow-hidden">
                  <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/60 text-[11px] font-semibold text-slate-300 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-emerald-400" />
                      {l('发送给同事（单聊）', 'Colleagues (Direct Message)')}
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">{filteredColleagues.length}</span>
                  </div>
                  <div className="p-2 space-y-1 max-h-48 overflow-y-auto">
                    {filteredColleagues.map((u) => {
                      const checked = selectedUserIds.includes(u.id);
                      return (
                        <label
                          key={u.id}
                          className={`flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition border ${
                            checked
                              ? 'bg-emerald-600/15 border-emerald-500/40 text-white'
                              : 'border-transparent hover:bg-slate-800/70 text-slate-200'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleUser(u.id)}
                            className="accent-emerald-500 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium truncate">{u.displayName}</div>
                            <div className="text-[10px] font-mono text-slate-500 truncate">@{u.username}</div>
                          </div>
                        </label>
                      );
                    })}
                    {filteredColleagues.length === 0 && (
                      <div className="py-6 text-center text-[11px] text-slate-500">
                        {l('暂无可选同事账号', 'No matching colleagues')}
                      </div>
                    )}
                  </div>
                </div>

                {/* Group Chats */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 flex flex-col overflow-hidden">
                  <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/60 text-[11px] font-semibold text-slate-300 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5">
                      <Hash className="w-3.5 h-3.5 text-indigo-400" />
                      {l('发送到群聊', 'Group Chats')}
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">{filteredGroups.length}</span>
                  </div>
                  <div className="p-2 space-y-1 max-h-48 overflow-y-auto">
                    {filteredGroups.map((ch) => {
                      const checked = selectedChannelIds.includes(ch.id);
                      return (
                        <label
                          key={ch.id}
                          className={`flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition border ${
                            checked
                              ? 'bg-indigo-600/15 border-indigo-500/40 text-white'
                              : 'border-transparent hover:bg-slate-800/70 text-slate-200'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleChannel(ch.id)}
                            className="accent-indigo-500 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium truncate">{ch.name}</div>
                            <div className="text-[10px] text-slate-500">
                              {ch.memberIds.includes('*')
                                ? l('全员群', 'All workspace members')
                                : `${ch.memberIds.length} ${l('位成员', 'members')}`}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                    {filteredGroups.length === 0 && (
                      <div className="py-6 text-center text-[11px] text-slate-500">
                        {l('暂无可选群聊', 'No matching group chats')}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Optional Permission Grant when sending to colleagues */}
              {selectedUserIds.length > 0 && settings?.canManageShare && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-300 inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-indigo-400" />
                    {l('同时为选中的同事授予文档权限：', 'Also grant selected colleagues:')}
                  </span>
                  <select
                    value={grantAccess}
                    onChange={(e) => setGrantAccess(e.target.value as 'none' | 'view' | 'edit')}
                    className="rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1 text-xs text-slate-200"
                  >
                    <option value="none">{l('保持现有文档权限', 'Keep current access')}</option>
                    <option value="view">{l('授予「仅阅读」权限', 'Grant View access')}</option>
                    <option value="edit">{l('授予「可编辑」权限', 'Grant Edit access')}</option>
                  </select>
                </div>
              )}

              {/* Share Note (附言) */}
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-400">
                  {l('附言（可选，将随文档卡片一并发送）', 'Add a message (optional)')}
                </label>
                <textarea
                  rows={2}
                  value={shareNote}
                  onChange={(e) => setShareNote(e.target.value)}
                  placeholder={l('例如：请各位帮忙评审第 2 节架构方案并留下批注...', 'e.g. Please review section 2 and leave comments...')}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white resize-none focus:outline-none focus:border-indigo-500"
                />
              </div>
            </>
          ) : (
            /* ==================== TAB 2: LINK SHARING & COLLABORATOR ACL ==================== */
            <div className="space-y-5">
              {/* 1. Share Scope Selector */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-white">
                    {l('文档访问范围（链接权限）', 'Link Access Scope')}
                  </div>
                  {!settings?.canManageShare && (
                    <span className="text-[10px] text-slate-500">
                      {l('仅作者或管理员可修改', 'Owner or admin only')}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {settings?.canManageShare && <div className="sm:col-span-2 text-xs text-slate-400 space-y-1">
                    {supportsExpiry ? duration(guestHours,setGuestHours,l('新访客链接有效期','New guest link lifetime')) : l('旧服务器不支持限时授权，需手动撤销。','This server requires manual revocation.')}
                    {settings.publicExpiresAt && <p>{l('访客链接截止：','Guest link expires: ')}{new Date(settings.publicExpiresAt).toLocaleString()}</p>}
                    {publicUrl && <p>{l('修改时长后请重置链接，旧链接会失效。','Regenerate to apply a new lifetime. The old link stops working.')}</p>}
                  </div>}
                  {scopeOptions.map((opt) => {
                    const active = settings?.shareScope === opt.id;
                    const Icon = opt.icon;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={!settings?.canManageShare || savingScope || (active && !!publicUrl && opt.id === 'public_view')}
                        onClick={() => void handleChangeScope(opt.id)}
                        className={`text-left p-3 rounded-xl border transition cursor-pointer disabled:cursor-not-allowed ${
                          active
                            ? 'bg-indigo-600/15 border-indigo-500/60 ring-1 ring-indigo-500/30'
                            : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 disabled:opacity-60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                            <Icon className={`w-3.5 h-3.5 ${opt.tone} shrink-0`} />
                            {opt.title}
                          </span>
                          {active && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">{opt.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Copyable Links (Internal + Public Read-Only) */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-slate-300">
                    {l('组织内协同直达链接', 'Internal Organization Link')}
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[11px] font-mono text-indigo-300 truncate">
                      {internalUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyLink('internal', internalUrl, l('组织内链接', 'internal link'))}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {copiedKey === 'internal' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {l('复制', 'Copy')}
                    </button>
                  </div>
                </div>

                {publicUrl && (
                  <div className="pt-2.5 border-t border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-emerald-300 inline-flex items-center gap-1">
                        <Globe className="w-3 h-3" />
                        {l('互联网公开只读链接（免登录访问）', 'Public Read-Only Share Link')}
                      </span>
                      <a
                        href={publicUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] text-indigo-400 hover:underline inline-flex items-center gap-1"
                      >
                        {l('新标签预览', 'Preview')} <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                      <code className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-emerald-500/30 text-[11px] font-mono text-emerald-300 truncate">
                        {publicUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => void copyLink('public', publicUrl, l('公开只读链接', 'public link'))}
                        className="keep-white inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        {copiedKey === 'public' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {l('复制', 'Copy')}
                      </button>
                      {settings?.canManageShare && (
                        <button
                          type="button"
                          disabled={savingScope}
                          onClick={() =>
                            void handleChangeScope('public_view', { regeneratePublicToken: true })
                          }
                          title={l('重置公开链接（旧链接立即作废）', 'Regenerate link (revokes previous link)')}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer shrink-0"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 3. Explicit Collaborator ACL Management */}
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <UserPlus className="w-3.5 h-3.5 text-indigo-400" />
                  {l('指定协作者权限名单', 'Specific Collaborators')} ({settings?.members.length ?? 0})
                </div>

                {settings?.canManageShare && addableColleagues.length > 0 && (
                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                    <select
                      value={addMemberUserId}
                      onChange={(e) => setAddMemberUserId(e.target.value)}
                      className="flex-1 min-w-[160px] rounded-xl bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
                    >
                      <option value="">{l('选择组织成员添加协作权限...', 'Select a colleague...')}</option>
                      {addableColleagues.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.displayName} (@{u.username})
                        </option>
                      ))}
                    </select>
                    <select
                      value={addMemberLevel}
                      onChange={(e) => setAddMemberLevel(e.target.value as DocAccessLevel)}
                      className="rounded-xl bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-200 shrink-0"
                    >
                      <option value="view">{l('仅阅读', 'Can View')}</option>
                      <option value="edit">{l('可编辑', 'Can Edit')}</option>
                      <option value="manage">{l('可管理', 'Can Manage')}</option>
                    </select>
                    <button
                      type="button"
                      disabled={!addMemberUserId || updatingAcl}
                      onClick={() => void handleAddCollaborator()}
                      className="keep-white px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-medium text-white cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {l('添加', 'Add')}
                    </button>
                  </div>
                )}

                <div className="space-y-1.5">
                  {(settings?.members ?? []).map((m) => (
                    <div
                      key={m.principalId}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-white">{m.displayName}</span>
                        {m.username && (
                          <span className="ml-1.5 text-[10px] font-mono text-slate-500">@{m.username}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {settings?.canManageShare ? (
                          <>
                            <select
                              disabled={updatingAcl}
                              value={m.accessLevel}
                              onChange={(e) =>
                                void handleChangeMemberLevel(
                                  m.principalId,
                                  e.target.value as DocAccessLevel
                                )
                              }
                              className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-[11px] text-slate-200"
                            >
                              <option value="view">{l('仅阅读', 'Can View')}</option>
                              <option value="edit">{l('可编辑', 'Can Edit')}</option>
                              <option value="manage">{l('可管理', 'Can Manage')}</option>
                            </select>
                            <button
                              type="button"
                              disabled={updatingAcl}
                              onClick={() => void handleRemoveCollaborator(m.principalId)}
                              title={l('移除协作者', 'Remove')}
                              className="p-1 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-950/40 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] text-slate-300">
                            {m.accessLevel === 'manage'
                              ? l('可管理', 'Manage')
                              : m.accessLevel === 'edit'
                                ? l('可编辑', 'Edit')
                                : l('仅阅读', 'View')}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                  {(settings?.members ?? []).length === 0 && (
                    <div className="text-[11px] text-slate-500 py-3 text-center rounded-xl border border-dashed border-slate-800">
                      {l('尚未添加单独授权的协作者（当前遵循上方链接访问范围）', 'No individual collaborator overrides yet')}
                    </div>
                  )}
                </div>
              </div>

              {settings?.canManageProjects && projectDocs && <ProjectAccess key={docId} docId={docId}
                documents={[{id:docId,title:docTitle},...projectDocs.filter(d=>d.id!==docId)]} contacts={extContacts}/>}
              {/* 4. Cross-Organization Controlled External Share */}
              {settings?.canManageShare && (
                <div className="space-y-2.5 pt-2 border-t border-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
                      <Globe className="w-3.5 h-3.5 text-amber-400" />
                      {l('跨组织受控外部共享', 'Cross-Org Controlled Share')} ({externalGrants.length})
                    </div>
                    <span className="text-[10px] text-slate-500">
                      {l('数据留在归属组织，随时可一键撤销', 'Stays in your org · 1-click revoke')}
                    </span>
                  </div>

                  {supportsExpiry && duration(projectHours,setProjectHours,l('新项目协作者授权有效期','New project access lifetime'))}
                  <div className="flex flex-wrap items-center gap-2">
                    {extContacts.length > 0 ? (
                      <select
                        value={extHandleInput}
                        onChange={(e) => setExtHandleInput(e.target.value)}
                        className="flex-1 min-w-[160px] rounded-xl bg-slate-950 border border-amber-500/35 px-3 py-1.5 text-xs text-white"
                      >
                        <option value="">
                          {l('选择已通过的外部好友...', 'Select an accepted external contact...')}
                        </option>
                        {extContacts.map((c) => (
                          <option key={c.id} value={c.peerHandle}>
                            {c.peerDisplayName} ({c.peerHandle})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={extHandleInput}
                        onChange={(e) => setExtHandleInput(e.target.value)}
                        placeholder={l('输入外部好友账号（如 @bob@partner.com）', 'Enter external handle (@bob@partner.com)')}
                        className="flex-1 min-w-[160px] rounded-xl bg-slate-950 border border-amber-500/35 px-3 py-1.5 text-xs text-white"
                      />
                    )}
                    <select
                      value={extAccessLevel}
                      onChange={(e) => setExtAccessLevel(e.target.value as 'view' | 'edit')}
                      className="rounded-xl bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-200 shrink-0"
                    >
                      <option value="view">{l('仅阅读', 'Can View')}</option>
                      <option value="edit">{l('可编辑', 'Can Edit')}</option>
                    </select>
                    <button
                      type="button"
                      disabled={!extHandleInput.trim() || updatingExtGrant}
                      onClick={() => void handleGrantExternal()}
                      className="keep-white px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-xs font-medium text-white cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {l('授权外部访问', 'Grant')}
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {externalGrants.map((g) => (
                      <div
                        key={g.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/5 border border-amber-500/25 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[9px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 font-semibold shrink-0">
                              {l('外部', 'Ext')}
                            </span>
                            <span className="font-medium text-white truncate">{g.granteeDisplayName}</span>
                            <span className="text-[10px] font-mono text-amber-300/80 truncate">{g.granteeHandle}</span>
                          </div>
                          <p className="text-[11px] text-slate-400">{g.expiresAt ? l('截止：','Until: ') + new Date(g.expiresAt).toLocaleString() : l('直到撤销','Until revoked')}</p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] text-slate-300">
                            {g.accessLevel === 'edit' ? l('可编辑', 'Edit') : l('仅阅读', 'View')}
                          </span>
                          <button
                            type="button"
                            disabled={updatingExtGrant}
                            onClick={() => void handleRevokeExternal(g.id, g.granteeHandle)}
                            className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] font-medium cursor-pointer"
                          >
                            {l('撤销', 'Revoke')}
                          </button>
                        </div>
                      </div>
                    ))}
                    {externalGrants.length === 0 && (
                      <div className="text-[11px] text-slate-500 py-2.5 text-center rounded-xl border border-dashed border-slate-800">
                        {l('暂未授权任何跨组织外部协作者（可先在「消息 → 外部」中添加跨组织好友）', 'No cross-org external collaborators yet (add external contacts in Chat → Ext first)')}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-4 sm:px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-slate-400 truncate">
            {tab === 'send'
              ? totalSelected > 0
                ? l(`将向 ${totalSelected} 个选定目标发送可交互文档卡片`, `Sending interactive card to ${totalSelected} recipient(s)`)
                : l('未选择发送对象，可先勾选同事/群聊或直接复制链接', 'Select recipients or copy the document link')
              : l('权限修改实时生效并自动写入安全审计链', 'Access changes take effect immediately and are audited')}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              {tab === 'send' ? l('取消', 'Cancel') : l('完成', 'Done')}
            </button>
            {tab === 'send' && (
              <button
                type="button"
                disabled={sending || totalSelected === 0}
                onClick={() => void handleSendShare()}
                className="keep-white inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer shadow"
              >
                {sending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                {sending
                  ? l('发送中...', 'Sending...')
                  : l(`确认发送 (${totalSelected})`, `Send (${totalSelected})`)}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
