import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Bot,
  Briefcase,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  KeyRound,
  Loader2,
  LogOut,
  MessageSquare,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  addProjectMemberApi,
  archiveProjectApi,
  askProjectAiApi,
  createProjectApi,
  createProjectTaskApi,
  getProjectDetailApi,
  invokePluginAction,
  leaveProjectApi,
  leaveRemoteProjectApi,
  linkProjectResourceApi,
  listProjectsApi,
  openRemoteProjectSeamless,
  previewProjectInviteApi,
  acceptProjectInviteApi,
  removeProjectMemberApi,
  restoreProjectApi,
  revokeProjectResourceApi,
  sendProjectChatApi,
  startProjectMeetingApi,
  updateProjectApi,
  updateProjectMemberRoleApi,
  updateProjectTaskStatusApi,
  type BootstrapData,
  type JoinedRemoteProject,
  type ProjectAiPolicy,
  type ProjectAiResourceScope,
  type ProjectDetailData,
  type ProjectExternalPolicy,
  type ProjectInvitePreview,
  type ProjectRole,
  type ProjectSummary,
} from '../api';
import { ScanQr } from '../components/ScanQr';
import { ProjectAiPmPanel } from '../components/ProjectAiPmPanel';
import { projectQrValue } from '../lib/scan';
import { useI18n } from '../i18n';

type DetailTab = 'chat' | 'docs' | 'tasks' | 'members' | 'ai';

const ROLE_LABELS: Record<ProjectRole, { zh: string; en: string }> = {
  owner: { zh: '负责人', en: 'Owner' },
  manager: { zh: '管理员', en: 'Manager' },
  collaborator: { zh: '协作者', en: 'Collaborator' },
  viewer: { zh: '只读访客', en: 'Viewer' },
};

const SCOPE_LABELS: Record<ProjectAiResourceScope, { zh: string; en: string }> = {
  chat: { zh: '项目群聊', en: 'Project Chat' },
  docs: { zh: '项目资料', en: 'Project Docs' },
  tasks: { zh: '项目待办', en: 'Project Tasks' },
  meetings: { zh: '项目会议', en: 'Project Meetings' },
};

export function ProjectsView({
  bootstrap,
  initialProjectId,
  initialTab,
  autoOpenCreate,
  initialProjectInvite,
  onClearProjectInvite,
  onNavigate,
  onToast,
}: {
  bootstrap: BootstrapData;
  initialProjectId?: string;
  initialTab?: DetailTab;
  autoOpenCreate?: boolean;
  initialProjectInvite?: string | null;
  onClearProjectInvite?: () => void;
  onNavigate: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const [loadingList, setLoadingList] = useState(true);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [remoteProjects, setRemoteProjects] = useState<JoinedRemoteProject[]>([]);
  const [localDomain, setLocalDomain] = useState(bootstrap.localDomain || '');
  const [statusFilter, setStatusFilter] = useState<'active' | 'archived'>('active');

  const [selectedId, setSelectedId] = useState<string>(initialProjectId || '');
  const [detail, setDetail] = useState<ProjectDetailData | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [activeTab, setActiveTab] = useState<DetailTab>(
    initialTab && ['chat', 'docs', 'tasks', 'members', 'ai'].includes(initialTab) ? initialTab : 'chat'
  );

  // Create modal
  const [createOpen, setCreateOpen] = useState(Boolean(autoOpenCreate));
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newExtPolicy, setNewExtPolicy] = useState<ProjectExternalPolicy>('open');
  const [creating, setCreating] = useState(false);

  // Unified Invite Preview -> Confirm modal
  const [joinOpen, setJoinOpen] = useState(Boolean(initialProjectInvite));
  const [inviteInput, setInviteInput] = useState(initialProjectInvite || '');
  const [invitePreview, setInvitePreview] = useState<ProjectInvitePreview | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState('');

  // Project share / QR / settings modal
  const [shareOpen, setShareOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Settings edit state
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editExtPolicy, setEditExtPolicy] = useState<ProjectExternalPolicy>('open');
  const [editAllowlist, setEditAllowlist] = useState('');
  const [editAiPolicy, setEditAiPolicy] = useState<ProjectAiPolicy>({
    enabled: true,
    allowExternalMembers: true,
    allowedResourceTypes: ['chat', 'docs', 'tasks', 'meetings'],
  });
  const [savingSettings, setSavingSettings] = useState(false);

  // Inline actions
  const [chatText, setChatText] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskPriority, setTaskPriority] = useState<'low' | 'medium' | 'high' | 'urgent'>('medium');
  const [taskAssigneeId, setTaskAssigneeId] = useState('');
  const [creatingTask, setCreatingTask] = useState(false);
  const [startingMeeting, setStartingMeeting] = useState(false);

  // Pickers for linking docs & adding local colleagues
  const [docPickerOpen, setDocPickerOpen] = useState(false);
  const [wsDocs, setWsDocs] = useState<Array<{ id: string; title: string }>>([]);
  const [docAccessLevel, setDocAccessLevel] = useState<'read' | 'edit'>('edit');
  const [memberPickerOpen, setMemberPickerOpen] = useState(false);
  const [wsColleagues, setWsColleagues] = useState<Array<{ id: string; displayName: string; username: string }>>([]);
  const [addMemberRole, setAddMemberRole] = useState<ProjectRole>('collaborator');

  // Project AI assistant
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiHistory, setAiHistory] = useState<
    Array<{
      id: string;
      prompt: string;
      reply: string;
      modelUsed: string;
      scopes: ProjectAiResourceScope[];
    }>
  >([]);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await listProjectsApi();
      setProjects(res.projects);
      setRemoteProjects(res.remoteProjects);
      setLocalDomain(res.localDomain || bootstrap.localDomain || '');
      setSelectedId((prev) => {
        if (initialProjectId && res.projects.some((p) => p.id === initialProjectId)) return initialProjectId;
        if (prev && res.projects.some((p) => p.id === prev)) return prev;
        const firstActive = res.projects.find((p) => p.status === 'active') ?? res.projects[0];
        return firstActive?.id ?? '';
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoadingList(false);
    }
  }, [bootstrap.localDomain, initialProjectId, onToast]);

  const loadDetail = useCallback(
    async (id: string) => {
      if (!id) {
        setDetail(null);
        return;
      }
      setLoadingDetail(true);
      try {
        const res = await getProjectDetailApi(id);
        setDetail(res);
        setEditName(res.project.name);
        setEditDesc(res.project.description);
        setEditExtPolicy(res.project.externalJoinPolicy);
        setEditAllowlist(res.project.allowlistDomains.join(', '));
        setEditAiPolicy(res.project.aiPolicy);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err), 'error');
        setDetail(null);
      } finally {
        setLoadingDetail(false);
      }
    },
    [onToast]
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (autoOpenCreate) setCreateOpen(true);
  }, [autoOpenCreate]);

  useEffect(() => {
    if (initialProjectId) setSelectedId(initialProjectId);
  }, [initialProjectId]);

  useEffect(() => {
    if (initialTab && ['chat', 'docs', 'tasks', 'members', 'ai'].includes(initialTab)) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (selectedId) {
      setAiHistory([]);
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  // Auto-preview when opened from a scanned QR code or ?projectInvite= URL
  useEffect(() => {
    if (!initialProjectInvite) return;
    setJoinOpen(true);
    setInviteInput(initialProjectInvite);
    setInvitePreview(null);
    setInviteError('');
    setInviteBusy(true);
    void previewProjectInviteApi(initialProjectInvite)
      .then((res) => setInvitePreview(res))
      .catch((err) => setInviteError(err instanceof Error ? err.message : String(err)))
      .finally(() => setInviteBusy(false));
  }, [initialProjectInvite]);

  const filteredProjects = useMemo(
    () => projects.filter((p) => p.status === statusFilter),
    [projects, statusFilter]
  );

  const copyWithFeedback = (key: string, value: string, label: string) => {
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    onToast(l(`已复制${label}`, `Copied ${label}`));
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const res = await createProjectApi({
        name: newName.trim(),
        description: newDesc.trim() || undefined,
        externalJoinPolicy: newExtPolicy,
      });
      setNewName('');
      setNewDesc('');
      setCreateOpen(false);
      setStatusFilter('active');
      await loadList();
      setSelectedId(res.project.id);
      if (autoOpenCreate) {
        setActiveTab('ai');
      }
      onToast(l(`项目空间「${res.project.name}」已创建`, `Created project "${res.project.name}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCreating(false);
    }
  };

  const handlePreviewInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteInput.trim()) return;
    setInviteBusy(true);
    setInviteError('');
    setInvitePreview(null);
    try {
      const res = await previewProjectInviteApi(inviteInput.trim());
      setInvitePreview(res);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : String(err));
    } finally {
      setInviteBusy(false);
    }
  };

  const handleConfirmJoinProject = async () => {
    if (!inviteInput.trim()) return;
    setInviteBusy(true);
    setInviteError('');
    try {
      const res = await acceptProjectInviteApi(inviteInput.trim());
      setJoinOpen(false);
      setInviteInput('');
      setInvitePreview(null);
      onClearProjectInvite?.();
      await loadList();
      if (res.kind === 'local' && res.projectId) {
        setStatusFilter('active');
        setSelectedId(res.projectId);
        onToast(l(`已加入项目「${res.name}」`, `Joined project "${res.name}"`));
      } else if (res.kind === 'federated' && res.remoteProject) {
        onToast(
          l(
            `已加入外部项目「${res.remoteProject.remoteProjectName}」，正在进入...`,
            `Joined external project "${res.remoteProject.remoteProjectName}", opening...`
          )
        );
        const launched = await openRemoteProjectSeamless(res.remoteProject.id);
        if (launched.mode === 'in_app') {
          window.location.reload();
        }
      }
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : String(err));
    } finally {
      setInviteBusy(false);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !chatText.trim()) return;
    setSendingChat(true);
    try {
      await sendProjectChatApi(detail.project.id, chatText.trim());
      setChatText('');
      await loadDetail(detail.project.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSendingChat(false);
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !taskTitle.trim()) return;
    setCreatingTask(true);
    try {
      await createProjectTaskApi(detail.project.id, {
        title: taskTitle.trim(),
        priority: taskPriority,
        assigneeId: taskAssigneeId || undefined,
      });
      setTaskTitle('');
      setTaskAssigneeId('');
      await loadDetail(detail.project.id);
      await loadList();
      onToast(l('已创建并关联项目待办', 'Project task created'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCreatingTask(false);
    }
  };

  const handleOpenDocPicker = async () => {
    setDocPickerOpen(true);
    try {
      const res = await invokePluginAction<{ docs?: Array<{ id: string; title: string }> }>(
        'official.docs',
        'list_docs',
        {}
      );
      setWsDocs((res.result?.docs ?? []).map((d) => ({ id: d.id, title: d.title })));
    } catch {
      setWsDocs([]);
    }
  };

  const handleOpenMemberPicker = async () => {
    setMemberPickerOpen(true);
    try {
      const res = await invokePluginAction<{
        users?: Array<{ id: string; displayName: string; username: string }>;
      }>('official.auth-org', 'list_users', {});
      const existing = new Set((detail?.members ?? []).map((m) => m.userId));
      setWsColleagues((res.result?.users ?? []).filter((u) => !existing.has(u.id)));
    } catch {
      setWsColleagues([]);
    }
  };

  const handleAskAi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !aiPrompt.trim()) return;
    const q = aiPrompt.trim();
    setAiBusy(true);
    try {
      const res = await askProjectAiApi(detail.project.id, q);
      setAiPrompt('');
      setAiHistory((prev) => [
        ...prev,
        {
          id: `${Date.now()}`,
          prompt: q,
          reply: res.reply,
          modelUsed: res.modelUsed,
          scopes: res.boundary.allowedResourceTypes,
        },
      ]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setAiBusy(false);
    }
  };

  const handleSaveSettings = async (rotateInviteCode = false) => {
    if (!detail) return;
    setSavingSettings(true);
    try {
      await updateProjectApi(detail.project.id, {
        name: editName.trim() || detail.project.name,
        description: editDesc.trim(),
        externalJoinPolicy: editExtPolicy,
        allowlistDomains: editAllowlist
          .split(/[,\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        aiPolicy: editAiPolicy,
        rotateInviteCode,
      });
      await loadDetail(detail.project.id);
      await loadList();
      onToast(
        rotateInviteCode
          ? l('项目邀请码已重置，旧链接已失效', 'Invite code rotated; old link invalidated')
          : l('项目空间设置与 AI 权限边界已保存', 'Project settings & AI boundary saved')
      );
      if (!rotateInviteCode) setSettingsOpen(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const projectDocs = (detail?.resources ?? []).filter((r) => r.resourceType === 'doc');
  const projectTasks = (detail?.resources ?? []).filter((r) => r.resourceType === 'task');
  const projectMeetings = (detail?.resources ?? []).filter((r) => r.resourceType === 'meeting');

  return (
    <div className="flex-1 min-h-0 flex flex-col md:flex-row bg-slate-950 text-slate-100 overflow-hidden">
      {/* Left Rail: My Projects + External Cross-Site Projects */}
      <aside className="w-full md:w-72 lg:w-80 border-b md:border-b-0 md:border-r border-slate-800 bg-slate-900/50 flex flex-col shrink-0 max-h-[38vh] md:max-h-none">
        <div className="p-3.5 border-b border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Briefcase className="w-4 h-4 text-indigo-400 shrink-0" />
              <h2 className="text-sm font-bold text-white truncate">
                {l('项目空间', 'Project Spaces')}
              </h2>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setJoinOpen(true);
                  setInvitePreview(null);
                  setInviteError('');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 cursor-pointer"
              >
                <KeyRound className="w-3 h-3 text-emerald-400" />
                {l('加入项目', 'Join')}
              </button>
              {!bootstrap.principal?.isExternal && (
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="keep-white inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-[11px] font-semibold text-white cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {l('新建', 'New')}
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 bg-slate-950/70 p-1 rounded-lg border border-slate-800/80 text-[11px]">
            <button
              type="button"
              onClick={() => setStatusFilter('active')}
              className={`flex-1 py-1 rounded-md font-medium cursor-pointer transition ${
                statusFilter === 'active'
                  ? 'bg-indigo-600 text-white keep-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {l(`进行中 (${projects.filter((p) => p.status === 'active').length})`, `Active (${projects.filter((p) => p.status === 'active').length})`)}
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('archived')}
              className={`flex-1 py-1 rounded-md font-medium cursor-pointer transition ${
                statusFilter === 'archived'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {l(`已归档 (${projects.filter((p) => p.status === 'archived').length})`, `Archived (${projects.filter((p) => p.status === 'archived').length})`)}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
          {loadingList ? (
            <div className="py-8 flex items-center justify-center text-xs text-slate-500 gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              {l('加载项目空间...', 'Loading projects...')}
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                {filteredProjects.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500 space-y-2">
                    <p>
                      {statusFilter === 'active'
                        ? l('还没有参与中的项目空间', 'No active projects yet')
                        : l('暂无已归档项目', 'No archived projects')}
                    </p>
                    {statusFilter === 'active' && !bootstrap.principal?.isExternal && (
                      <button
                        type="button"
                        onClick={() => setCreateOpen(true)}
                        className="text-indigo-400 hover:underline font-medium cursor-pointer"
                      >
                        {l('+ 创建第一个跨团队协作项目', '+ Create your first project')}
                      </button>
                    )}
                  </div>
                ) : (
                  filteredProjects.map((p) => {
                    const active = p.id === selectedId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedId(p.id)}
                        className={`w-full text-left rounded-xl border p-3 transition cursor-pointer ${
                          active
                            ? 'bg-indigo-600/15 border-indigo-500/60 ring-1 ring-indigo-500/30'
                            : 'bg-slate-950/60 border-slate-800/90 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-white truncate">{p.name}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0">
                            {l(ROLE_LABELS[p.myRole].zh, ROLE_LABELS[p.myRole].en)}
                          </span>
                        </div>
                        {p.description && (
                          <p className="text-[11px] text-slate-400 truncate mt-0.5">{p.description}</p>
                        )}
                        <div className="flex items-center gap-2.5 mt-2 text-[10px] text-slate-500">
                          <span className="inline-flex items-center gap-1">
                            <Users className="w-3 h-3" />
                            {p.counts.memberCount}
                            {p.counts.externalCount > 0 && (
                              <span className="text-cyan-400">
                                ({l(`外 ${p.counts.externalCount}`, `ext ${p.counts.externalCount}`)})
                              </span>
                            )}
                          </span>
                          <span>· {l(`${p.counts.docCount} 资料`, `${p.counts.docCount} docs`)}</span>
                          <span>· {l(`${p.counts.taskCount} 待办`, `${p.counts.taskCount} tasks`)}</span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Joined External Cross-Site Projects */}
              {remoteProjects.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
                  <div className="px-1 text-[11px] font-semibold text-cyan-300 flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5" />
                    {l(`外部站点项目 (${remoteProjects.length})`, `External Projects (${remoteProjects.length})`)}
                  </div>
                  {remoteProjects.map((rp) => (
                    <div
                      key={rp.id}
                      className="rounded-xl border border-cyan-500/25 bg-cyan-950/20 p-2.5 space-y-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">
                          {rp.remoteProjectName}
                        </div>
                        <div className="text-[10px] font-mono text-cyan-300/80 truncate">
                          {rp.remoteDomain} · {l(ROLE_LABELS[rp.role].zh, ROLE_LABELS[rp.role].en)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const launched = await openRemoteProjectSeamless(rp.id);
                              if (launched.mode === 'in_app') window.location.reload();
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : String(err), 'error');
                            }
                          }}
                          className="keep-white flex-1 inline-flex items-center justify-center gap-1 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-[11px] font-semibold text-white cursor-pointer"
                        >
                          <ExternalLink className="w-3 h-3" />
                          {l('进入项目', 'Open')}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (
                              !window.confirm(
                                l(
                                  `确定退出外部项目「${rp.remoteProjectName}」？退出后对方站点将收回你的项目资料与群聊权限。`,
                                  `Leave external project "${rp.remoteProjectName}"? Your project access will be revoked.`
                                )
                              )
                            ) {
                              return;
                            }
                            try {
                              await leaveRemoteProjectApi(rp.id);
                              await loadList();
                              onToast(l('已退出外部项目并通知主办站点撤权', 'Left external project'));
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : String(err), 'error');
                            }
                          }}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-950/60 hover:text-rose-300 text-[11px] text-slate-300 cursor-pointer"
                        >
                          {l('退出', 'Leave')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <section className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {loadingDetail && !detail ? (
          <div className="flex-1 flex items-center justify-center text-xs text-slate-400 gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            {l('加载项目详情...', 'Loading project...')}
          </div>
        ) : !detail ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <Briefcase className="w-7 h-7" />
            </div>
            <h3 className="text-base font-bold text-white">
              {l('跨组织、跨站点项目协作空间', 'Cross-Site Project Spaces')}
            </h3>
            <p className="text-xs text-slate-400 max-w-md leading-relaxed">
              {l(
                '让不同团队与不同独立站点的伙伴，在同一个项目空间里共享项目群聊、指定文档、待办与会议。外部成员仅能访问本项目明确授权的资源，退出或移除后权限立即自动收回。',
                'Collaborate across organizations and independent servers in one dedicated project space — chat, scoped docs, tasks, meetings, and boundary-enforced Project AI — without exposing internal company data.'
              )}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {!bootstrap.principal?.isExternal && (
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="keep-white inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  {l('新建项目空间', 'New Project Space')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setJoinOpen(true);
                  setInvitePreview(null);
                  setInviteError('');
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 cursor-pointer"
              >
                <KeyRound className="w-4 h-4 text-emerald-400" />
                {l('通过邀请链接 / 邀请码加入', 'Join via Invite Link / Code')}
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Project Header */}
            <header className="px-4 sm:px-6 py-3.5 border-b border-slate-800 bg-slate-900/40 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base font-bold text-white truncate">{detail.project.name}</h2>
                  {detail.project.status === 'archived' ? (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-300">
                      {l('已归档', 'Archived')}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-semibold text-emerald-300">
                      {l('进行中', 'Active')}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] text-slate-300">
                    {l(ROLE_LABELS[detail.project.myRole].zh, ROLE_LABELS[detail.project.myRole].en)}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded-full bg-slate-800/80 border border-slate-700/80 text-[10px] font-mono text-slate-300"
                    title={
                      detail.project.originSiteId
                        ? l(`主办站点指纹 ${detail.project.originSiteId}`, `Origin Site ${detail.project.originSiteId}`)
                        : undefined
                    }
                  >
                    {l(`策略 v${detail.project.policyRevision ?? 1}`, `Policy v${detail.project.policyRevision ?? 1}`)}
                    {detail.project.originSiteId ? ` · ${detail.project.originSiteId.slice(0, 8)}` : ''}
                  </span>
                  {detail.project.expired && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-[10px] font-semibold text-rose-300">
                      {l('协作已到期', 'Expired')}
                    </span>
                  )}
                </div>
                {detail.project.description && (
                  <p className="text-xs text-slate-400 truncate max-w-2xl">{detail.project.description}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {detail.project.canManage && detail.project.status === 'active' && (
                  <button
                    type="button"
                    onClick={() => setShareOpen(true)}
                    className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    {l('邀请成员 / 二维码', 'Invite / QR')}
                  </button>
                )}
                {detail.project.canEditResources && (
                  <button
                    type="button"
                    disabled={startingMeeting}
                    onClick={async () => {
                      setStartingMeeting(true);
                      try {
                        await startProjectMeetingApi(detail.project.id, { provider: 'tytalk' });
                        await loadDetail(detail.project.id);
                        onToast(l('项目会议已发起，可在会议页或群聊卡片直接加入', 'Project meeting started'));
                        onNavigate('/tytalk');
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err), 'error');
                      } finally {
                        setStartingMeeting(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    <Video className="w-3.5 h-3.5 text-cyan-400" />
                    {l('项目开会', 'Meet')}
                  </button>
                )}
                {detail.project.canManage && (
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    {l('设置', 'Settings')}
                  </button>
                )}
                {detail.project.myRole !== 'owner' && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        !window.confirm(
                          l(
                            `确定退出项目「${detail.project.name}」？退出后将自动收回你对本项目文档与群聊的访问权限。`,
                            `Leave project "${detail.project.name}"? Project docs & chat access will be revoked immediately.`
                          )
                        )
                      ) {
                        return;
                      }
                      try {
                        await leaveProjectApi(detail.project.id);
                        onToast(l('已退出项目，相关项目权限已安全收回', 'Left project safely'));
                        setSelectedId('');
                        await loadList();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err), 'error');
                      }
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-rose-500/35 bg-rose-950/30 hover:bg-rose-950/60 text-xs text-rose-300 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    {l('退出项目', 'Leave')}
                  </button>
                )}
              </div>
            </header>

            {/* Sub-Tabs */}
            <div className="px-3 sm:px-6 py-2 border-b border-slate-800 flex flex-wrap sm:flex-nowrap items-center gap-1.5 sm:overflow-x-auto max-w-full shrink-0">
              {(
                [
                  ['chat', MessageSquare, l('项目群聊', 'Chat'), detail.recentMessages.length],
                  ['docs', FileText, l('项目资料', 'Docs'), projectDocs.length],
                  ['tasks', CheckCircle2, l('项目待办', 'Tasks'), projectTasks.length],
                  ['members', Users, l('成员与权限', 'Members'), detail.members.length],
                  ['ai', Bot, l('项目 AI 助手', 'Project AI'), null],
                ] as const
              ).map(([key, Icon, label, count]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium shrink-0 cursor-pointer transition ${
                    activeTab === key
                      ? 'bg-indigo-600 text-white keep-white'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800/80'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                  {count !== null && (
                    <span className="px-1.5 py-0.2 rounded-full bg-black/25 text-[10px]">{count}</span>
                  )}
                </button>
              ))}
            </div>

            {/* Tab Body */}
            <div className="flex-1 min-h-0 overflow-y-auto p-4 pb-24 md:p-6">
              {/* TAB 1: Project Chat */}
              {activeTab === 'chat' && (
                <div className="max-w-3xl space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs text-slate-400">
                      {l(
                        '项目专属群聊仅对当前项目活跃成员可见，与公司内部其他频道彻底隔离。',
                        'Dedicated project channel visible strictly to active project members.'
                      )}
                    </div>
                    {detail.project.channelId && (
                      <button
                        type="button"
                        onClick={() => onNavigate(`/im?channel=${encodeURIComponent(detail.project.channelId!)}`)}
                        className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:underline shrink-0 cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {l('在消息页打开完整群聊', 'Open Full Chat')}
                      </button>
                    )}
                  </div>

                  <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3 min-h-[260px]">
                    {detail.recentMessages.length === 0 ? (
                      <div className="py-12 text-center text-xs text-slate-500">
                        {l('暂无项目讨论，发第一条消息开启协作吧', 'No messages yet — say hello!')}
                      </div>
                    ) : (
                      detail.recentMessages.map((m) => (
                        <div key={m.id} className="rounded-xl bg-slate-950/70 border border-slate-800/80 px-3.5 py-2.5">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-semibold text-indigo-300">{m.senderName}</span>
                            <span className="text-slate-500">{new Date(m.createdAt).toLocaleString()}</span>
                          </div>
                          {m.cardTitle ? (
                            <div className="mt-1.5 rounded-lg border border-indigo-500/25 bg-indigo-950/25 px-2.5 py-1.5 space-y-0.5">
                              <div className="flex items-center gap-1.5 text-xs font-medium text-indigo-200">
                                <span>{m.cardTitle}</span>
                                {m.cardBadge && (
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-[10px] text-indigo-300">
                                    {m.cardBadge}
                                  </span>
                                )}
                              </div>
                              {m.text && <p className="text-[11px] text-slate-300 break-words">{m.text}</p>}
                            </div>
                          ) : (
                            <p className="text-xs text-slate-200 mt-1 whitespace-pre-wrap break-words">
                              {m.text || l('[系统通知 / 卡片消息]', '[System / Card message]')}
                            </p>
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  {detail.project.canEditResources && detail.project.channelId && (
                    <form onSubmit={(e) => void handleSendChat(e)} className="flex items-center gap-2">
                      <input
                        value={chatText}
                        onChange={(e) => setChatText(e.target.value)}
                        placeholder={l('在项目群发送消息...', 'Message the project group...')}
                        className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={sendingChat || !chatText.trim()}
                        className="keep-white inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {l('发送', 'Send')}
                      </button>
                    </form>
                  )}

                  {projectMeetings.length > 0 && (
                    <div className="pt-3 border-t border-slate-800 space-y-2">
                      <div className="text-xs font-semibold text-slate-300">
                        {l(`项目近期会议 (${projectMeetings.length})`, `Project Meetings (${projectMeetings.length})`)}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {projectMeetings.map((m) => (
                          <div
                            key={m.id}
                            className="rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-2.5 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-white truncate">{m.title}</div>
                              <div className="text-[10px] text-slate-500">
                                {m.linkedByName} · {new Date(m.linkedAt).toLocaleDateString()}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => onNavigate('/tytalk')}
                              className="text-[11px] text-cyan-400 hover:underline shrink-0 cursor-pointer"
                            >
                              {l('查看', 'Open')}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: Project Docs */}
              {activeTab === 'docs' && (
                <div className="max-w-3xl space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-slate-400">
                      {l(
                        '只有下方明确关联的文档才会对本项目外部成员开放；撤回文档或移除成员时在线协同访问授权立即收回，且不影响独立文档授权（成员此前已下载到本地的离线副本无法远程销毁）。',
                        'Only docs explicitly linked below are shared with external project members. Unlinking or leaving revokes live collaborative access immediately (note: previously downloaded local copies cannot be remotely destroyed).'
                      )}
                    </p>
                    {detail.project.canEditResources && !bootstrap.principal?.isExternal && (
                      <button
                        type="button"
                        onClick={() => void handleOpenDocPicker()}
                        className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {l('授权团队文档', 'Link Team Doc')}
                      </button>
                    )}
                  </div>

                  {projectDocs.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
                      {l('暂未向本项目关联资料文档', 'No documents linked to this project yet')}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {projectDocs.map((d) => (
                        <div
                          key={d.id}
                          className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="w-4 h-4 text-indigo-400 shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate">{d.title}</div>
                              <div className="text-[10px] text-slate-500">
                                {d.accessLevel === 'edit' ? l('可编辑', 'Can Edit') : l('仅查看', 'Read Only')} ·{' '}
                                {l(`由 ${d.linkedByName} 授权`, `Linked by ${d.linkedByName}`)}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => onNavigate(`/docs?doc=${encodeURIComponent(d.resourceId)}`)}
                              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-indigo-300 cursor-pointer"
                            >
                              {l('打开文档', 'Open')}
                            </button>
                            {detail.project.canManage && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await revokeProjectResourceApi(detail.project.id, d.id);
                                    await loadDetail(detail.project.id);
                                    await loadList();
                                    onToast(l('已撤回该文档的项目授权', 'Document authorization revoked'));
                                  } catch (err) {
                                    onToast(err instanceof Error ? err.message : String(err), 'error');
                                  }
                                }}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-950/40 cursor-pointer"
                                title={l('撤回授权', 'Revoke Access')}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: Project Tasks */}
              {activeTab === 'tasks' && (
                <div className="max-w-3xl space-y-4">
                  {detail.project.canEditResources && (
                    <form
                      onSubmit={(e) => void handleCreateTask(e)}
                      className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 flex flex-wrap items-center gap-2"
                    >
                      <input
                        value={taskTitle}
                        onChange={(e) => setTaskTitle(e.target.value)}
                        placeholder={l('新增项目待办事项...', 'Add a project task...')}
                        className="flex-1 min-w-[200px] rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                      />
                      <select
                        value={taskAssigneeId}
                        onChange={(e) => setTaskAssigneeId(e.target.value)}
                        className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
                      >
                        <option value="">{l('未指派负责人', 'Unassigned')}</option>
                        {detail.members.map((m) => (
                          <option key={m.userId} value={m.userId}>
                            {m.displayName}
                          </option>
                        ))}
                      </select>
                      <select
                        value={taskPriority}
                        onChange={(e) => setTaskPriority(e.target.value as 'low' | 'medium' | 'high' | 'urgent')}
                        className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
                      >
                        <option value="low">{l('低优', 'Low')}</option>
                        <option value="medium">{l('普通', 'Medium')}</option>
                        <option value="high">{l('高优', 'High')}</option>
                        <option value="urgent">{l('紧急', 'Urgent')}</option>
                      </select>
                      <button
                        type="submit"
                        disabled={creatingTask || !taskTitle.trim()}
                        className="keep-white inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {l('添加待办', 'Add Task')}
                      </button>
                    </form>
                  )}

                  {projectTasks.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
                      {l('暂无项目待办', 'No project tasks yet')}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {projectTasks.map((t) => {
                        const status = String(t.meta.status || 'todo') as 'todo' | 'in_progress' | 'done';
                        const nextStatus: 'todo' | 'in_progress' | 'done' =
                          status === 'todo' ? 'in_progress' : status === 'in_progress' ? 'done' : 'todo';
                        return (
                          <div
                            key={t.id}
                            className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`text-xs font-medium ${
                                    status === 'done' ? 'line-through text-slate-500' : 'text-white'
                                  }`}
                                >
                                  {t.title}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                    status === 'done'
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : status === 'in_progress'
                                        ? 'bg-indigo-500/15 text-indigo-300'
                                        : 'bg-slate-800 text-slate-400'
                                  }`}
                                >
                                  {status === 'done'
                                    ? l('已完成', 'Done')
                                    : status === 'in_progress'
                                      ? l('进行中', 'In Progress')
                                      : l('待处理', 'To Do')}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-500 mt-0.5">
                                {t.meta.assigneeName
                                  ? l(`负责人：${String(t.meta.assigneeName)}`, `Owner: ${String(t.meta.assigneeName)}`)
                                  : l('未指派负责人', 'Unassigned')}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {detail.project.canEditResources && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await updateProjectTaskStatusApi(detail.project.id, t.resourceId, nextStatus);
                                      await loadDetail(detail.project.id);
                                    } catch (err) {
                                      onToast(err instanceof Error ? err.message : String(err), 'error');
                                    }
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                                >
                                  {status === 'todo'
                                    ? l('开始', 'Start')
                                    : status === 'in_progress'
                                      ? l('完成', 'Finish')
                                      : l('重开', 'Reopen')}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onNavigate(`/tasks?task=${encodeURIComponent(t.resourceId)}`)}
                                className="text-[11px] text-indigo-400 hover:underline cursor-pointer"
                              >
                                {l('详情', 'Details')}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 4: Project Members & Roles */}
              {activeTab === 'members' && (
                <div className="max-w-3xl space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-slate-400">
                      {l(
                        '内部成员与跨站外部伙伴统一在此管理。移除外部成员后，其项目群聊与项目文档访问权限将立即自动收回。',
                        'Manage internal and cross-site external project members. Removing a member immediately revokes chat, doc & session access.'
                      )}
                    </p>
                    {detail.project.canManage && detail.project.status === 'active' && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleOpenMemberPicker()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          {l('添加本团队同事', 'Add Teammate')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShareOpen(true)}
                          className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          {l('邀请外部伙伴', 'Invite Partner')}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    {detail.members.map((m) => (
                      <div
                        key={m.userId}
                        className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-white">{m.displayName}</span>
                            {m.memberKind === 'external_federated' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-[10px] font-medium text-cyan-300">
                                <Globe className="w-2.5 h-2.5" />
                                {l(`外部 · ${m.homeServer}`, `External · ${m.homeServer}`)}
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] text-slate-400">
                                {l('本团队成员', 'Internal')}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 mt-0.5">{m.handle}</div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {detail.project.canManage && m.role !== 'owner' ? (
                            <>
                              <select
                                value={m.role}
                                onChange={async (e) => {
                                  try {
                                    await updateProjectMemberRoleApi(
                                      detail.project.id,
                                      m.userId,
                                      e.target.value as ProjectRole
                                    );
                                    await loadDetail(detail.project.id);
                                    onToast(l('成员角色已更新', 'Member role updated'));
                                  } catch (err) {
                                    onToast(err instanceof Error ? err.message : String(err), 'error');
                                  }
                                }}
                                className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
                              >
                                {detail.project.myRole === 'owner' && (
                                  <option value="manager">{l('项目管理员', 'Manager')}</option>
                                )}
                                <option value="collaborator">{l('协作者', 'Collaborator')}</option>
                                <option value="viewer">{l('只读访客', 'Viewer')}</option>
                              </select>
                              <button
                                type="button"
                                onClick={async () => {
                                  if (
                                    !window.confirm(
                                      l(
                                        `确定将「${m.displayName}」移出本项目？其项目群聊与文档授权将立即撤销。`,
                                        `Remove "${m.displayName}" from this project? Access will be revoked immediately.`
                                      )
                                    )
                                  ) {
                                    return;
                                  }
                                  try {
                                    await removeProjectMemberApi(detail.project.id, m.userId);
                                    await loadDetail(detail.project.id);
                                    await loadList();
                                    onToast(l(`已移出「${m.displayName}」并立即收回全部项目权限`, 'Member removed & access revoked'));
                                  } catch (err) {
                                    onToast(err instanceof Error ? err.message : String(err), 'error');
                                  }
                                }}
                                className="px-2.5 py-1 rounded-lg border border-rose-500/35 bg-rose-950/30 hover:bg-rose-950/60 text-[11px] text-rose-300 cursor-pointer"
                              >
                                {l('移出并撤权', 'Remove')}
                              </button>
                            </>
                          ) : (
                            <span className="px-2.5 py-1 rounded-lg bg-slate-800 text-xs text-slate-300">
                              {l(ROLE_LABELS[m.role].zh, ROLE_LABELS[m.role].en)}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* TAB 5: Project AI Assistant with Explicit Permission Boundary */}
              {activeTab === 'ai' && (
                <div className="max-w-3xl space-y-4">
                  {/* Permission Boundary Card */}
                  <div className="rounded-2xl border border-indigo-500/35 bg-indigo-950/20 p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-indigo-200">
                        <ShieldCheck className="w-4 h-4 text-emerald-400" />
                        <span>{l('项目 AI 严格权限边界（绝不读取主办方其他内部数据）', 'Strict Project AI Permission Boundary')}</span>
                      </div>
                      {detail.project.canManage && (
                        <button
                          type="button"
                          onClick={() => setSettingsOpen(true)}
                          className="text-[11px] text-indigo-300 hover:underline cursor-pointer"
                        >
                          {l('调整 AI 权限策略', 'Edit AI Policy')}
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className={`px-2 py-0.5 rounded-full border ${
                          detail.project.aiPolicy.enabled
                            ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                            : 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                        }`}
                      >
                        {detail.project.aiPolicy.enabled ? l('AI 助手已开启', 'AI Enabled') : l('AI 助手已关闭', 'AI Disabled')}
                      </span>
                      <span className="px-2 py-0.5 rounded-full border border-slate-700 bg-slate-900 text-slate-300">
                        {detail.project.aiPolicy.allowExternalMembers
                          ? l('外部伙伴可调用', 'External Partners Allowed')
                          : l('仅主办团队内部可调用', 'Host Team Only')}
                      </span>
                      {detail.project.aiPolicy.allowedResourceTypes.map((scope) => (
                        <span
                          key={scope}
                          className="px-2 py-0.5 rounded-full border border-indigo-500/35 bg-indigo-500/15 text-indigo-200"
                        >
                          ✓ {l(SCOPE_LABELS[scope].zh, SCOPE_LABELS[scope].en)}
                        </span>
                      ))}
                    </div>
                    <div className="pt-2 border-t border-indigo-500/20 flex items-start gap-2 text-[11px] text-emerald-200/90 leading-relaxed">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      <span>
                        {l(
                          '无需配置 API Key，即可使用内置规则引擎完成任务提取、审批执行与进度检查。在「AI Studio」连接自定义大模型后，可解锁开放式问答与深度语义分析。',
                          'No API key is required for built-in rule-based task extraction, approvals, and progress checks. Connect an LLM in AI Studio for open-ended Q&A.'
                        )}
                      </span>
                    </div>
                  </div>

                  {/* AI Conversation History */}
                  <div className="space-y-3">
                    {aiHistory.length === 0 ? (
                      <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5 text-xs text-slate-400 space-y-2">
                        <p className="font-medium text-slate-200">
                          {l('试试直接向项目 AI 提问：', 'Try asking your Project AI:')}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {[
                            l('汇总当前项目进度、未完成待办与风险', 'Summarize project status, open tasks & risks'),
                            l('梳理项目群最近讨论的决议要点', 'Summarize key decisions from project chat'),
                            l('列出所有已授权资料及下一步建议', 'List linked docs & recommended next steps'),
                          ].map((sample) => (
                            <button
                              key={sample}
                              type="button"
                              onClick={() => setAiPrompt(sample)}
                              className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:border-indigo-500 text-slate-300 cursor-pointer text-left"
                            >
                              {sample}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      aiHistory.map((item) => (
                        <div key={item.id} className="space-y-2">
                          <div className="rounded-xl bg-indigo-600/20 border border-indigo-500/30 px-3.5 py-2 text-xs text-indigo-100">
                            {item.prompt}
                          </div>
                          <div className="rounded-xl bg-slate-900/80 border border-slate-800 px-4 py-3 text-xs text-slate-200 whitespace-pre-wrap leading-relaxed space-y-2">
                            <div>{item.reply}</div>
                            <div className="text-[10px] text-slate-500 pt-1 border-t border-slate-800/80">
                              {l('模型', 'Model')}: {item.modelUsed} · {l('上下文范围', 'Scoped to')}:{' '}
                              {item.scopes.map((s) => l(SCOPE_LABELS[s].zh, SCOPE_LABELS[s].en)).join(' / ')}
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  <ProjectAiPmPanel
                    projectId={detail.project.id}
                    aiEnabled={detail.project.aiPolicy.enabled}
                    onMutated={() => {
                      void loadDetail(detail.project.id);
                      void loadList();
                    }}
                    onToast={onToast}
                  />

                  <form onSubmit={(e) => void handleAskAi(e)} className="flex items-center gap-2">
                    <input
                      value={aiPrompt}
                      onChange={(e) => setAiPrompt(e.target.value)}
                      disabled={!detail.project.aiPolicy.enabled || aiBusy}
                      placeholder={l('向项目 AI 助手提问（仅基于本项目授权数据）...', 'Ask Project AI (strictly scoped to this project)...')}
                      className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none disabled:opacity-50"
                    />
                    <button
                      type="submit"
                      disabled={!detail.project.aiPolicy.enabled || aiBusy || !aiPrompt.trim()}
                      className="keep-white inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                    >
                      {aiBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bot className="w-3.5 h-3.5" />}
                      {l('提问', 'Ask')}
                    </button>
                  </form>
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {/* Modal 1: Create Project */}
      {createOpen && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
          <form
            onSubmit={(e) => void handleCreateProject(e)}
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">{l('新建跨站项目空间', 'New Project Space')}</h3>
              <button type="button" onClick={() => setCreateOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 mb-1">{l('项目名称 *', 'Project Name *')}</label>
                <input
                  required
                  maxLength={80}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={l('例如：Q4 联合交付项目 / 客户合作专区', 'e.g. Q4 Client Delivery / Partner Launch')}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">{l('项目简介（选填）', 'Description (optional)')}</label>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder={l('简述合作目标与交付范围', 'Goals & collaboration scope')}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-indigo-500 focus:outline-none resize-none"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">{l('外部站点伙伴加入策略', 'External Partner Join Policy')}</label>
                <select
                  value={newExtPolicy}
                  onChange={(e) => setNewExtPolicy(e.target.value as ProjectExternalPolicy)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                >
                  <option value="open">{l('凭邀请链接/二维码开放（推荐）', 'Open via invite link or QR (Recommended)')}</option>
                  <option value="allowlist">{l('仅允许指定白名单站点加入', 'Allowlisted partner domains only')}</option>
                  <option value="closed">{l('仅限本团队内部成员', 'Internal team members only')}</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 text-xs text-slate-200 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={creating || !newName.trim()}
                className="keep-white px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {creating ? l('创建中...', 'Creating...') : l('创建项目空间', 'Create Project')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Unified Project Invite Preview -> Confirm -> Join */}
      {joinOpen && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-400" />
                {l('加入项目空间', 'Join Project Space')}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setJoinOpen(false);
                  setInvitePreview(null);
                  setInviteError('');
                  onClearProjectInvite?.();
                }}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!invitePreview ? (
              <form onSubmit={(e) => void handlePreviewInvite(e)} className="space-y-3 text-xs">
                <div>
                  <label className="block text-slate-300 mb-1">
                    {l('粘贴项目邀请链接或项目邀请码', 'Paste project invite link or code')}
                  </label>
                  <input
                    required
                    value={inviteInput}
                    onChange={(e) => setInviteInput(e.target.value)}
                    placeholder="PRJ-XXXX-XXXX 或 https://app.nebulaloom.com/?projectInvite=PRJ-XXXX-XXXX"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-white focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  {l(
                    '点击「预览项目」先核实目标项目名称、主办站点与权限范围，确认前不会加入也不会共享你的账号信息。',
                    'Preview the target project, host site, and role first — nothing is shared or joined until you confirm.'
                  )}
                </p>
                {inviteError && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-300">
                    {inviteError}
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setJoinOpen(false);
                      onClearProjectInvite?.();
                    }}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 text-slate-200 cursor-pointer"
                  >
                    {l('取消', 'Cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={inviteBusy || !inviteInput.trim()}
                    className="keep-white px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {inviteBusy ? l('核实中...', 'Verifying...') : l('查看项目邀请', 'Preview Project')}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3.5 text-xs">
                <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-white">{invitePreview.name}</span>
                    <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 text-[10px] font-mono">
                      {invitePreview.domain}
                    </span>
                  </div>
                  {invitePreview.description && (
                    <p className="text-slate-300 leading-relaxed">{invitePreview.description}</p>
                  )}
                  <div className="pt-2 border-t border-slate-800/80 space-y-1 text-[11px] text-slate-300">
                    <div>
                      {l('使用身份：', 'Joining as: ')}
                      <span className="font-semibold text-white">
                        {bootstrap.principal?.displayName} (@{bootstrap.principal?.username}
                        {localDomain ? `@${localDomain}` : ''})
                      </span>
                    </div>
                    <div>
                      {l('项目角色：', 'Role: ')}
                      <span className="text-emerald-300 font-medium">
                        {l(ROLE_LABELS[invitePreview.role].zh, ROLE_LABELS[invitePreview.role].en)}
                      </span>
                      {' · '}
                      {l(
                        `${invitePreview.resourceSummary.docs} 份资料 / ${invitePreview.resourceSummary.tasks} 项待办`,
                        `${invitePreview.resourceSummary.docs} docs / ${invitePreview.resourceSummary.tasks} tasks`
                      )}
                    </div>
                    <div className="text-slate-400">
                      {l(
                        '仅共享你的昵称与来源身份，不共享你所在公司的任何内部数据，随时可自主退出。',
                        'Only your display name and verified account identity are shared; your own company data stays private.'
                      )}
                    </div>
                  </div>
                </div>
                {inviteError && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-300">
                    {inviteError}
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={inviteBusy}
                    onClick={() => {
                      setInvitePreview(null);
                      setInviteError('');
                    }}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 text-slate-200 cursor-pointer"
                  >
                    {l('返回', 'Back')}
                  </button>
                  <button
                    type="button"
                    disabled={inviteBusy}
                    onClick={() => void handleConfirmJoinProject()}
                    className="keep-white px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {inviteBusy ? l('加入中...', 'Joining...') : l('确认加入并进入项目', 'Confirm & Enter Project')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal 3: Project Share Link & QR Code */}
      {shareOpen && detail?.project.inviteCode && (() => {
        const browserOrigin =
          typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)
            ? window.location.origin
            : '';
        const browserHost =
          typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)
            ? window.location.host
            : '';
        const effectiveInviteLink =
          detail.project.inviteLink && /^https?:\/\//i.test(detail.project.inviteLink)
            ? detail.project.inviteLink
            : browserOrigin
              ? `${browserOrigin}/?projectInvite=${encodeURIComponent(detail.project.inviteCode)}`
              : detail.project.inviteCode;
        const effectiveQrHost = detail.project.hostDomain || localDomain || browserHost;
        const federationPluginEnabled = bootstrap.plugins.some(
          (p) => p.manifest.id === 'official.federation' && p.status === 'enabled'
        );
        return (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <QrCode className="w-4 h-4 text-emerald-400" />
                {l(`邀请加入「${detail.project.name}」`, `Invite to "${detail.project.name}"`)}
              </h3>
              <button type="button" onClick={() => setShareOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex flex-col items-center gap-3 py-1">
              <ScanQr
                value={projectQrValue(detail.project.inviteCode, effectiveQrHost)}
                label={detail.project.name}
              />
            </div>
            {!federationPluginEnabled && (
              <div className="rounded-xl border border-amber-500/35 bg-amber-950/25 px-3 py-2.5 text-[11px] text-amber-200 flex items-start justify-between gap-2">
                <span className="leading-relaxed">
                  {l(
                    '跨站点联邦插件（official.federation）尚未启用：下方链接当前适用于本站点同事/新注册协作者；如需邀请其他自建站或官方站伙伴跨站加入，请先启用跨站联邦。',
                    'Cross-site federation plugin is disabled: the link works for local teammates/signups, but inviting partners on other servers requires enabling official.federation.'
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setShareOpen(false);
                    onNavigate('/plugins');
                  }}
                  className="text-amber-300 font-semibold hover:underline shrink-0 cursor-pointer"
                >
                  {l('去启用 →', 'Enable →')}
                </button>
              </div>
            )}
            <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3 space-y-2 text-[11px] text-slate-300">
              <div className="flex items-start justify-between gap-2">
                <span>
                  <strong className="text-white">{l('1. 本组织同事：', '1. Same-Org Teammates: ')}</strong>
                  {detail.project.canManage
                    ? l('直接在「成员」页添加已有同事，无需发链接。', 'Add existing colleagues directly in the Members tab.')
                    : l('请联系项目管理员在「成员」页直接添加已有同事。', 'Ask a project manager to add existing colleagues in the Members tab.')}
                </span>
                {detail.project.canManage && (
                  <button
                    type="button"
                    onClick={() => {
                      setShareOpen(false);
                      setActiveTab('members');
                    }}
                    className="text-indigo-300 hover:text-indigo-200 hover:underline shrink-0 cursor-pointer"
                  >
                    {l('去添加 →', 'Open →')}
                  </button>
                )}
              </div>
              <div>
                <strong className="text-cyan-300">{l('2. 其他组织 / 自建站伙伴：', '2. External / Self-Hosted Partners: ')}</strong>
                {l('扫上方二维码或粘贴下方链接，使用自己的星织账号免注册直接加入（跨站协作需双方启用 HTTPS 联邦）。', 'Scan the QR code or paste the link below to join with their own account (cross-site federation requires HTTPS).')}
              </div>
              <div>
                <strong className="text-emerald-300">{l('3. 对方还没有星织账号：', '3. New Collaborators: ')}</strong>
                {l('发送下方链接即可，对方打开后会自动记住本项目并按站点注册策略引导注册直达项目空间。', 'Send the link below — opening it remembers this project and guides registration (when open on the host site) straight in.')}
              </div>
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2">
                <code className="flex-1 text-[11px] font-mono text-emerald-300 truncate">
                  {effectiveInviteLink}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    copyWithFeedback(
                      'link',
                      effectiveInviteLink,
                      l('项目邀请链接', 'project invite link')
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white keep-white cursor-pointer shrink-0"
                >
                  {copiedKey === 'link' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {l('复制链接', 'Copy Link')}
                </button>
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                <span>
                  {l('项目码：', 'Code: ')}
                  <code className="text-slate-200 font-mono">{detail.project.inviteCode}</code>
                </span>
                <button
                  type="button"
                  onClick={() => void handleSaveSettings(true)}
                  className="inline-flex items-center gap-1 text-amber-300 hover:underline cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  {l('重置邀请码', 'Rotate Code')}
                </button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Modal 4: Project Settings, AI Boundary & Archive */}
      {settingsOpen && detail && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 shadow-2xl max-h-[88vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Shield className="w-4 h-4 text-indigo-400" />
                {l('项目空间设置、AI 权限与归档', 'Project Settings, AI Boundary & Archive')}
              </h3>
              <button type="button" onClick={() => setSettingsOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 mb-1">{l('项目名称', 'Project Name')}</label>
                <input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">{l('项目简介', 'Description')}</label>
                <textarea
                  rows={2}
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white resize-none"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">{l('外部站点加入策略', 'External Join Policy')}</label>
                <select
                  value={editExtPolicy}
                  onChange={(e) => setEditExtPolicy(e.target.value as ProjectExternalPolicy)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                >
                  <option value="open">{l('开放（任何验证站点凭链接可加入）', 'Open via invite')}</option>
                  <option value="allowlist">{l('仅白名单站点域名', 'Allowlist domains only')}</option>
                  <option value="closed">{l('关闭外部站点加入', 'Closed to external sites')}</option>
                </select>
              </div>
              {editExtPolicy === 'allowlist' && (
                <div>
                  <label className="block text-slate-300 mb-1">{l('白名单域名（逗号分隔）', 'Allowlist Domains')}</label>
                  <input
                    value={editAllowlist}
                    onChange={(e) => setEditAllowlist(e.target.value)}
                    placeholder="openloom.tytalk.cn, partner.example.com"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-white"
                  />
                </div>
              )}

              {/* Project AI Boundary */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-2.5">
                <div className="font-semibold text-indigo-300">{l('项目 AI 助手权限边界', 'Project AI Boundary')}</div>
                <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={editAiPolicy.enabled}
                    onChange={(e) => setEditAiPolicy((p) => ({ ...p, enabled: e.target.checked }))}
                  />
                  <span>{l('启用项目专属 AI 助手', 'Enable Project AI Assistant')}</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={editAiPolicy.allowExternalMembers}
                    onChange={(e) => setEditAiPolicy((p) => ({ ...p, allowExternalMembers: e.target.checked }))}
                  />
                  <span>{l('允许外部跨站成员调用项目 AI（仍严格受限于本项目数据）', 'Allow external partners to query Project AI')}</span>
                </label>
                <div className="space-y-1">
                  <div className="text-[11px] text-slate-400">{l('AI 可读取的项目资源范围：', 'Allowed AI resource scopes:')}</div>
                  <div className="flex flex-wrap gap-2">
                    {(['chat', 'docs', 'tasks', 'meetings'] as const).map((scope) => {
                      const checked = editAiPolicy.allowedResourceTypes.includes(scope);
                      return (
                        <label
                          key={scope}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-900 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setEditAiPolicy((p) => ({
                                ...p,
                                allowedResourceTypes: checked
                                  ? p.allowedResourceTypes.filter((x) => x !== scope)
                                  : [...p.allowedResourceTypes, scope],
                              }))
                            }
                          />
                          <span>{l(SCOPE_LABELS[scope].zh, SCOPE_LABELS[scope].en)}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Archive / Restore */}
              {detail.project.myRole === 'owner' && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3.5 flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="font-semibold text-amber-200">
                      {detail.project.status === 'active'
                        ? l('归档项目并收回外部权限', 'Archive Project & Revoke External Access')
                        : l('恢复已归档项目', 'Restore Archived Project')}
                    </div>
                    <div className="text-[11px] text-amber-200/75">
                      {detail.project.status === 'active'
                        ? l('归档后立即失效邀请码并收回全部外部协作者访问权限，项目历史仍保留在主办团队。', 'Invalidates invite code & revokes external member access immediately while preserving history.')
                        : l('恢复后可重新生成邀请链接并继续协作。', 'Restore project to active collaboration.')}
                    </div>
                  </div>
                  {detail.project.status === 'active' ? (
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm(l('确认归档该项目并立即收回所有外部协作者权限？', 'Archive project and revoke external access?'))) {
                          return;
                        }
                        try {
                          const r = await archiveProjectApi(detail.project.id, true);
                          setSettingsOpen(false);
                          await loadList();
                          await loadDetail(detail.project.id);
                          onToast(
                            l(
                              `项目已归档，已自动收回 ${r.revokedExternalMembers} 位外部伙伴权限`,
                              `Project archived (${r.revokedExternalMembers} external members revoked)`
                            )
                          );
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : String(err), 'error');
                        }
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white keep-white font-semibold shrink-0 cursor-pointer"
                    >
                      <Archive className="w-3.5 h-3.5" />
                      {l('归档项目', 'Archive')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await restoreProjectApi(detail.project.id);
                          setSettingsOpen(false);
                          setStatusFilter('active');
                          await loadList();
                          await loadDetail(detail.project.id);
                          onToast(l('项目已恢复为进行中', 'Project restored'));
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : String(err), 'error');
                        }
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white keep-white font-semibold shrink-0 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {l('恢复', 'Restore')}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 text-xs text-slate-200 cursor-pointer"
              >
                {l('关闭', 'Close')}
              </button>
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaveSettings(false)}
                className="keep-white px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {savingSettings ? l('保存中...', 'Saving...') : l('保存设置', 'Save Changes')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 5: Link Workspace Doc Picker */}
      {docPickerOpen && detail && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">{l('选择要授权给本项目的文档', 'Link Document to Project')}</h3>
              <button type="button" onClick={() => setDocPickerOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-400">{l('项目成员权限：', 'Access level:')}</span>
              <select
                value={docAccessLevel}
                onChange={(e) => setDocAccessLevel(e.target.value as 'read' | 'edit')}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-white"
              >
                <option value="edit">{l('可编辑（访客仍为只读）', 'Can Edit (Viewers remain read-only)')}</option>
                <option value="read">{l('仅查看', 'Read Only')}</option>
              </select>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-1.5">
              {wsDocs.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">{l('当前团队暂无可关联文档', 'No workspace documents found')}</div>
              ) : (
                wsDocs.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={async () => {
                      try {
                        await linkProjectResourceApi(detail.project.id, {
                          resourceType: 'doc',
                          resourceId: d.id,
                          title: d.title,
                          accessLevel: docAccessLevel,
                        });
                        setDocPickerOpen(false);
                        await loadDetail(detail.project.id);
                        await loadList();
                        onToast(l(`已将《${d.title}》授权给本项目成员`, `Linked "${d.title}" to project`));
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err), 'error');
                      }
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl border border-slate-800 bg-slate-950 hover:border-indigo-500 text-xs text-white flex items-center gap-2 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                    <span className="truncate">{d.title}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal 6: Add Local Colleague Picker */}
      {memberPickerOpen && detail && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">{l('添加本团队成员到项目', 'Add Team Member')}</h3>
              <button type="button" onClick={() => setMemberPickerOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-400">{l('初始角色：', 'Role:')}</span>
              <select
                value={addMemberRole}
                onChange={(e) => setAddMemberRole(e.target.value as ProjectRole)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-white"
              >
                <option value="collaborator">{l('协作者', 'Collaborator')}</option>
                <option value="manager">{l('项目管理员', 'Manager')}</option>
                <option value="viewer">{l('只读访客', 'Viewer')}</option>
              </select>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-1.5">
              {wsColleagues.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">{l('暂无可添加的新同事', 'All teammates are already in this project')}</div>
              ) : (
                wsColleagues.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={async () => {
                      try {
                        await addProjectMemberApi(detail.project.id, u.id, addMemberRole);
                        setMemberPickerOpen(false);
                        await loadDetail(detail.project.id);
                        await loadList();
                        onToast(l(`已添加「${u.displayName}」到项目`, `Added ${u.displayName}`));
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err), 'error');
                      }
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl border border-slate-800 bg-slate-950 hover:border-indigo-500 text-xs text-white flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="truncate font-medium">{u.displayName}</span>
                    <span className="text-[11px] font-mono text-slate-500">@{u.username}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
