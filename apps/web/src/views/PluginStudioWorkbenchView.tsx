import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  FlaskConical,
  FolderOpen,
  History,
  Laptop,
  Loader2,
  MessageSquare,
  Palette,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  apiRequest,
  buildAuthHeaders,
  notifySessionExpired,
  resolveApiUrl,
  type BootstrapData,
} from '../api';
import {
  A2UiPageRenderer,
  type A2UiPageDocument,
} from '../components/A2UiPageRenderer';
import {
  StudioDeveloperDrawer,
  type StudioCapturedCard,
  type StudioSandboxStateDto,
} from '../components/StudioDeveloperDrawer';
import { useI18n } from '../i18n';

interface StudioBlueprint {
  id: string;
  name: string;
  nameEn: string;
  tagline: string;
  taglineEn: string;
  category: string;
  icon: string;
  accent: string;
  highlights: string[];
  highlightsEn?: string[];
  usesRealWorkspaceData?: boolean;
}

interface StudioQuickEnhancement {
  id: string;
  label: string;
  labelEn: string;
  prompt: string;
}

interface StudioTestCheck {
  id: string;
  name: string;
  category: string;
  status: 'pass' | 'warn' | 'fail' | 'skip';
  durationMs: number;
  summary: string;
  detail?: string;
}

interface StudioTestReport {
  ok: boolean;
  passedCount: number;
  warnCount: number;
  failedCount: number;
  totalCount: number;
  durationMs: number;
  checks: StudioTestCheck[];
  failedDiagnosticSummary: string;
  ranAt: string;
}

interface StudioDraftDto {
  draftId: string;
  prompt: string;
  pluginId: string;
  name: string;
  sourceCode: string;
  manifest: {
    id: string;
    name: string;
    version: string;
    description: string;
    permissions: { request: string[]; declare: Array<{ key: string; name: string }> };
    network: { allowedHosts: string[]; allowPrivateNetwork: boolean };
    ui: { navItems: Array<{ label: string; icon: string; route: string }> };
    ai: { tools: Array<{ name: string; description: string }> };
  } | null;
  scanReport: {
    passed: boolean;
    score: number;
    findings: Array<{ severity: string; ruleId: string; message: string }>;
  } | null;
  dryRunReport: {
    ok: boolean;
    setupOk: boolean;
    renderPageOk: boolean;
    registeredActions: string[];
    registeredTools: string[];
    tablesCreated: string[];
    warnings: string[];
    errors: string[];
  } | null;
  lastTestReport?: StudioTestReport | null;
  permissionDiff: {
    addedPermissions: string[];
    addedHosts: string[];
    requiresReconsent: boolean;
  } | null;
  sandboxCompileOk: boolean;
  sandboxError?: string;
  status: 'draft' | 'validated' | 'published';
  generationMode: string;
  modelUsed?: string;
  repairAttempts: number;
  agentSteps: Array<{ id: string; phase: string; label: string; status: string; detail?: string }>;
  conversation: Array<{ id: string; role: 'user' | 'assistant'; content: string; timestamp: string }>;
  revisions: Array<{ version: number; sourceCode: string; summary: string; timestamp: string }>;
  createdAt: string;
}

interface CatalogDto {
  blueprints: StudioBlueprint[];
  quickEnhancements: StudioQuickEnhancement[];
  enabledWorkspacePlugins: Array<{
    id: string;
    name: string;
    origin: string;
    installScope: 'workspace' | 'personal';
    editable: boolean;
  }>;
  canInstallWorkspace: boolean;
  canInstallPersonal: boolean;
}

const ICON_OPTIONS = [
  { value: 'sparkles', label: '✨ 通用' },
  { value: 'users', label: '👥 客户/团队' },
  { value: 'check-square', label: '☑️ 工单/任务' },
  { value: 'stamp', label: '🧾 审批/财务' },
  { value: 'table-2', label: '📊 台账/资产' },
  { value: 'book-open', label: '📘 文档/知识' },
  { value: 'calendar', label: '📅 日程/计划' },
  { value: 'message-square', label: '💬 消息/通知' },
];

const PERM_FRIENDLY_ZH: Record<string, string> = {
  'tasks.read': '读取本机待办任务',
  'tasks.write': '创建或更新本机待办任务',
  'docs.read': '读取本机知识库文档',
  'docs.write': '创建或编辑知识库文档',
  'im.chat.read': '读取群聊与会话列表',
  'im.message.send': '向所选群聊发送消息或互动卡片',
  'org.directory.read': '读取团队通讯录成员',
};

function CapturedImCardPreview({
  item,
  onCardAction,
}: {
  item: StudioCapturedCard;
  onCardAction: (action: string, payload: Record<string, unknown>) => Promise<void>;
}) {
  const { l } = useI18n();
  const card = item.card as
    | {
        title?: string;
        subtitle?: string;
        tone?: string;
        body?: string;
        fields?: Array<{ label: string; value: string }>;
        actions?: Array<{ id?: string; label: string; action: string; payload?: Record<string, unknown>; style?: string }>;
        header?: { title: string; subtitle?: string };
      }
    | undefined;
  const title = card?.title || card?.header?.title || l('群聊消息预览', 'IM Message Preview');
  const subtitle = card?.subtitle || card?.header?.subtitle;

  return (
    <div className="rounded-xl border border-indigo-500/35 bg-slate-900/90 overflow-hidden shadow-md">
      <div className="px-3.5 py-2 bg-indigo-950/50 border-b border-indigo-500/20 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-white truncate">{title}</div>
          {subtitle && <div className="text-[10px] text-slate-400 truncate">{subtitle}</div>}
        </div>
        <span
          className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-medium ${
            item.deliveredLive
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
              : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
          }`}
        >
          {item.deliveredLive ? l('已真实发往群聊', 'Sent Live to IM') : l('模拟捕获预览', 'Captured Preview')}
        </span>
      </div>
      <div className="p-3 space-y-2 text-xs">
        {card?.fields && card.fields.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
            {card.fields.map((f, idx) => (
              <div key={idx} className="rounded-lg bg-slate-950/70 border border-slate-800 px-2.5 py-1.5">
                <div className="text-[10px] text-slate-400">{f.label}</div>
                <div className="text-xs font-medium text-slate-100 truncate">{f.value}</div>
              </div>
            ))}
          </div>
        )}
        {(card?.body || item.text) && (
          <div className="text-xs text-slate-300 whitespace-pre-line leading-relaxed">
            {card?.body || item.text}
          </div>
        )}
        {card?.actions && card.actions.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {card.actions.map((act, idx) => (
              <button
                key={act.id || idx}
                type="button"
                onClick={() => void onCardAction(act.action, act.payload ?? {})}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition ${
                  act.style === 'primary'
                    ? 'bg-indigo-600 hover:bg-indigo-500 text-white'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                }`}
              >
                {act.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function PluginStudioWorkbenchView({
  bootstrap,
  onToast,
  onNavigate,
  onRefreshBootstrap,
}: {
  bootstrap: BootstrapData;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
  onNavigate: (route: string) => void;
  onRefreshBootstrap: () => Promise<void>;
}) {
  const { isZh, l, localizeText } = useI18n();

  // Catalog & Drafts
  const [catalog, setCatalog] = useState<CatalogDto | null>(null);
  const [drafts, setDrafts] = useState<StudioDraftDto[]>([]);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [showCreateLanding, setShowCreateLanding] = useState<boolean>(false);

  // Prompt & Streaming Agent
  const [prompt, setPrompt] = useState('');
  const [refineInput, setRefineInput] = useState('');
  const [pendingUserPrompt, setPendingUserPrompt] = useState<string | null>(null);
  const [selectedModelId, setSelectedModelId] = useState<string>(
    bootstrap.models.find((m) => m.isDefault)?.id ?? bootstrap.models[0]?.id ?? ''
  );
  const [attachToImSlot, setAttachToImSlot] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const [liveSteps, setLiveSteps] = useState<Array<{ id: string; label: string; status: string; detail?: string }>>([]);
  const [showStepsDetail, setShowStepsDetail] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // Interactive Sandbox & Real Local Environment Testing State
  const [envMode, setEnvMode] = useState<'sandbox' | 'live'>('sandbox');
  const [allowLiveWrites, setAllowLiveWrites] = useState(false);
  const [allowLiveNetwork, setAllowLiveNetwork] = useState(false);
  const [simRole, setSimRole] = useState<'owner' | 'manager' | 'member' | 'intern'>('owner');
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [rightTab, setRightTab] = useState<'preview' | 'tests'>('preview');

  const [sandboxState, setSandboxState] = useState<StudioSandboxStateDto | null>(null);
  const [previewDoc, setPreviewDoc] = useState<A2UiPageDocument | null>(null);
  const [previewTab, setPreviewTab] = useState('all');
  const [previewSearch, setPreviewSearch] = useState('');
  const [bootingPreview, setBootingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Testing & Developer Drawer
  const [runningTests, setRunningTests] = useState(false);
  const [showDevDrawer, setShowDevDrawer] = useState(false);
  const [editorSource, setEditorSource] = useState('');
  const [savingCode, setSavingCode] = useState(false);

  // Visual Metadata Modal & Install Modal
  const [showMetaPopover, setShowMetaPopover] = useState(false);
  const [metaName, setMetaName] = useState('');
  const [metaDesc, setMetaDesc] = useState('');
  const [metaNavLabel, setMetaNavLabel] = useState('');
  const [metaIcon, setMetaIcon] = useState('sparkles');
  const [savingMeta, setSavingMeta] = useState(false);

  const [showInstallModal, setShowInstallModal] = useState(false);
  const [installScope, setInstallScope] = useState<'workspace' | 'personal'>('workspace');
  const [installing, setInstalling] = useState(false);
  const [installedPluginRoute, setInstalledPluginRoute] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeDraft = drafts.find((d) => d.draftId === activeDraftId) ?? null;

  const upsertDraft = (next: StudioDraftDto) => {
    setDrafts((prev) => [next, ...prev.filter((d) => d.draftId !== next.draftId)]);
    setActiveDraftId(next.draftId);
    setEditorSource(next.sourceCode);
    setShowCreateLanding(false);
    setInstalledPluginRoute(null);
  };

  // Boot / Refresh Live Interactive Preview
  const bootPreview = async (
    draftId: string,
    opts?: {
      mode?: 'sandbox' | 'live';
      allowLiveWrites?: boolean;
      allowLiveNetwork?: boolean;
      role?: 'owner' | 'manager' | 'member' | 'intern';
      reset?: boolean;
      tab?: string;
      search?: string;
    }
  ) => {
    setBootingPreview(true);
    setPreviewError(null);
    const targetMode = opts?.mode ?? envMode;
    const targetWrites = opts?.allowLiveWrites ?? allowLiveWrites;
    const targetNet = opts?.allowLiveNetwork ?? allowLiveNetwork;
    const targetRole = opts?.role ?? simRole;
    const targetTab = opts?.tab ?? previewTab;
    const targetSearch = opts?.search ?? previewSearch;
    try {
      const res = await apiRequest<{
        state: StudioSandboxStateDto;
        page: A2UiPageDocument | null;
        pageError?: string;
      }>(`/api/studio/drafts/${encodeURIComponent(draftId)}/sandbox/boot`, {
        method: 'POST',
        body: {
          mode: targetMode,
          allowLiveWrites: targetWrites,
          allowLiveNetwork: targetNet,
          role: targetRole,
          reset: opts?.reset ?? false,
          tab: targetTab,
          search: targetSearch,
        },
      });
      setSandboxState(res.state);
      if (res.page && res.page.schemaVersion === 'a2ui/page-v1') {
        setPreviewDoc(res.page);
      } else {
        setPreviewDoc(null);
        setPreviewError(res.pageError || res.state.setupError || l('该插件未提供可视化预览页面', 'No A2UI page returned'));
      }
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setBootingPreview(false);
    }
  };

  // Initial load + handle ?edit=<pluginId> / ?fork=<pluginId> query param
  useEffect(() => {
    let cancelled = false;
    const loadInitial = async () => {
      try {
        const [catRes, draftsRes] = await Promise.all([
          apiRequest<CatalogDto>('/api/studio/catalog'),
          apiRequest<{ drafts: StudioDraftDto[] }>('/api/studio/drafts'),
        ]);
        if (cancelled) return;
        setCatalog(catRes);
        setInstallScope(catRes.canInstallWorkspace ? 'workspace' : 'personal');
        setDrafts(draftsRes.drafts);

        const params = new URLSearchParams(window.location.search);
        const editPid = params.get('edit') || params.get('fork');
        if (editPid) {
          const mode = params.get('fork') ? 'fork' : 'edit';
          try {
            const forked = await apiRequest<{ draft: StudioDraftDto }>('/api/studio/drafts/fork', {
              method: 'POST',
              body: { pluginId: editPid, mode },
            });
            if (!cancelled) {
              upsertDraft(forked.draft);
              window.history.replaceState({}, '', '/studio');
              return;
            }
          } catch (err) {
            onToast(err instanceof Error ? err.message : String(err), 'error');
          }
        }

        if (draftsRes.drafts[0]) {
          setActiveDraftId(draftsRes.drafts[0].draftId);
          setEditorSource(draftsRes.drafts[0].sourceCode);
          setShowCreateLanding(false);
        } else {
          setShowCreateLanding(true);
        }
      } catch (err) {
        if (!cancelled) onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    };
    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-boot preview whenever activeDraft changes
  useEffect(() => {
    if (!activeDraft || showCreateLanding) return;
    setEditorSource(activeDraft.sourceCode);
    setMetaName(activeDraft.manifest?.name || activeDraft.name);
    setMetaDesc(activeDraft.manifest?.description || '');
    setMetaNavLabel(activeDraft.manifest?.ui?.navItems?.[0]?.label || activeDraft.name);
    setMetaIcon(activeDraft.manifest?.ui?.navItems?.[0]?.icon || 'sparkles');
    setPreviewTab('all');
    setPreviewSearch('');
    void bootPreview(activeDraft.draftId, { tab: 'all', search: '' });
  }, [activeDraft?.draftId, activeDraft?.sourceCode, showCreateLanding]);

  // SSE stream helper for Generate & Refine
  const runSseStudioTask = async (url: string, body: Record<string, unknown>) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setStreaming(true);
    setLiveSteps([]);

    try {
      const res = await fetch(resolveApiUrl(url), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (res.status === 401) {
        notifySessionExpired(
          l('登录已过期 (HTTP 401)，请重新登录或切换账号', 'Session expired (HTTP 401) — please sign in again')
        );
        return;
      }
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let finalDraft: StudioDraftDto | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const chunks = buf.split('\n\n');
        buf = chunks.pop() ?? '';
        for (const chunk of chunks) {
          const line = chunk
            .split('\n')
            .find((ln) => ln.startsWith('data:'));
          if (!line) continue;
          try {
            const ev = JSON.parse(line.slice(5).trim()) as {
              type: string;
              step?: { id: string; label: string; status: string; detail?: string };
              draft?: StudioDraftDto;
              error?: string;
            };
            if (ev.type === 'step' && ev.step) {
              setLiveSteps((prev) => [...prev, ev.step!]);
            } else if ((ev.type === 'draft' || ev.type === 'done') && ev.draft) {
              finalDraft = ev.draft;
            } else if (ev.type === 'error' && ev.error) {
              throw new Error(ev.error);
            }
          } catch (parseErr) {
            if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
              throw parseErr;
            }
          }
        }
      }

      if (finalDraft) {
        upsertDraft(finalDraft);
        onToast(
          finalDraft.status === 'validated'
            ? l('🎉 插件已生成并通过真实数据库验收，右侧可直接交互体验！', '🎉 Plugin generated & verified! Try it live on the right.')
            : l('草稿已生成，请查看验收提示或点「AI 一键修复」', 'Draft generated; review checks or click AI Auto-Fix')
        );
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const handleCreateFromPrompt = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const submitted = prompt.trim();
    if (!submitted || streaming) return;
    setPrompt('');
    setPendingUserPrompt(submitted);
    try {
      await runSseStudioTask('/api/studio/generate/stream', {
        prompt: submitted,
        attachToImSlot,
        modelId: selectedModelId || undefined,
      });
    } finally {
      setPendingUserPrompt(null);
    }
  };

  const handleCreateFromBlueprint = async (bp: StudioBlueprint) => {
    try {
      const res = await apiRequest<{ draft: StudioDraftDto }>('/api/studio/drafts/blueprint', {
        method: 'POST',
        body: { blueprintId: bp.id },
      });
      if (bp.usesRealWorkspaceData) {
        setEnvMode('live');
      }
      upsertDraft(res.draft);
      onToast(
        bp.usesRealWorkspaceData
          ? l('已自动开启「本机真实环境联调」，右侧可直接读取你的真实任务与文档！', 'Live Local Env enabled — reading your real Tasks & Docs!')
          : l(`已准备好「${bp.name}」，右侧可直接体验交互！`, `Ready: ${bp.nameEn}. Try it live on the right!`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleForkInstalled = async (pluginId: string, mode: 'edit' | 'fork') => {
    try {
      const res = await apiRequest<{ draft: StudioDraftDto }>('/api/studio/drafts/fork', {
        method: 'POST',
        body: { pluginId, mode },
      });
      upsertDraft(res.draft);
      onToast(l('已加载该插件到工坊，现在可直接对话改造并测试', 'Loaded plugin into Studio for live editing'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleImportJsFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const sourceCode = await file.text();
      const res = await apiRequest<{ draft: StudioDraftDto }>('/api/studio/drafts/import', {
        method: 'POST',
        body: { sourceCode, name: file.name.replace(/\.(js|mjs|cjs)$/i, '') },
      });
      upsertDraft(res.draft);
      onToast(l('已导入插件文件并完成真实沙箱验收', 'Imported plugin and verified in real sandbox'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleRefine = async (instructionText: string) => {
    const trimmed = instructionText.trim();
    if (!activeDraft || !trimmed || streaming) return;
    setRefineInput('');
    setPendingUserPrompt(trimmed);
    try {
      await runSseStudioTask(`/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/refine/stream`, {
        instruction: trimmed,
        sourceCode: editorSource,
        modelId: selectedModelId || undefined,
      });
    } finally {
      setPendingUserPrompt(null);
    }
  };

  const handleInvokePreviewAction = async (
    action: string,
    payload: Record<string, unknown>,
    label?: string
  ) => {
    if (!activeDraft) return;
    const res = await apiRequest<{
      result: unknown;
      durationMs: number;
      state: StudioSandboxStateDto;
      page?: A2UiPageDocument;
    }>(`/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/sandbox/action`, {
      method: 'POST',
      body: {
        action,
        payload,
        role: simRole,
        mode: envMode,
        allowLiveWrites,
        allowLiveNetwork,
        refreshPage: true,
        tab: previewTab,
        search: previewSearch,
      },
    });
    setSandboxState(res.state);
    if (res.page && res.page.schemaVersion === 'a2ui/page-v1') {
      setPreviewDoc(res.page);
    }
    onToast(
      label
        ? l(`「${label}」执行成功 (${res.durationMs}ms)`, `"${label}" succeeded (${res.durationMs}ms)`)
        : l(`执行完成 (${res.durationMs}ms)`, `Completed (${res.durationMs}ms)`)
    );
  };

  const handleRunTests = async () => {
    if (!activeDraft || runningTests) return;
    setRunningTests(true);
    setRightTab('tests');
    try {
      const res = await apiRequest<{ draft: StudioDraftDto; report: StudioTestReport }>(
        `/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/test`,
        {
          method: 'POST',
          body: { mode: envMode },
        }
      );
      setDrafts((prev) => prev.map((d) => (d.draftId === res.draft.draftId ? res.draft : d)));
      onToast(
        res.report.ok
          ? l(
              `✅ 全部 ${res.report.passedCount}/${res.report.totalCount} 项真实环境验收通过 (${res.report.durationMs}ms)`,
              `✅ All ${res.report.passedCount}/${res.report.totalCount} checks passed (${res.report.durationMs}ms)`
            )
          : l(
              `发现 ${res.report.failedCount} 项异常，可一键让 AI 自动修复`,
              `${res.report.failedCount} check(s) failed — click AI Auto-Fix`
            ),
        res.report.ok ? 'info' : 'error'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRunningTests(false);
    }
  };

  const handleSaveCodeAndReload = async () => {
    if (!activeDraft) return;
    setSavingCode(true);
    try {
      const res = await apiRequest<{ draft: StudioDraftDto }>(
        `/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/validate`,
        {
          method: 'POST',
          body: { sourceCode: editorSource },
        }
      );
      upsertDraft(res.draft);
      await bootPreview(res.draft.draftId, { reset: true });
      onToast(
        res.draft.status === 'validated'
          ? l('✅ 已保存并热重载预览', '✅ Saved & hot-reloaded preview')
          : l('代码已保存，但有校验告警，请检查验收报告', 'Saved with validation warnings'),
        res.draft.status === 'validated' ? 'info' : 'error'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingCode(false);
    }
  };

  const handleSaveVisualMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDraft) return;
    setSavingMeta(true);
    try {
      const res = await apiRequest<{ draft: StudioDraftDto }>(
        `/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/meta`,
        {
          method: 'PATCH',
          body: {
            name: metaName.trim(),
            description: metaDesc.trim(),
            navLabel: metaNavLabel.trim(),
            icon: metaIcon,
          },
        }
      );
      upsertDraft(res.draft);
      setShowMetaPopover(false);
      onToast(l('已更新插件名称与图标', 'Updated plugin appearance'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingMeta(false);
    }
  };

  const handleRevertRevision = async (version: number) => {
    if (!activeDraft) return;
    try {
      const res = await apiRequest<{ draft: StudioDraftDto }>(
        `/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/revert`,
        {
          method: 'POST',
          body: { version },
        }
      );
      upsertDraft(res.draft);
      onToast(l(`已恢复到 v${version}`, `Reverted to v${version}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteDraft = async (draftId: string) => {
    if (!window.confirm(l('确定删除这个插件草稿？', 'Delete this plugin draft?'))) return;
    try {
      await apiRequest(`/api/studio/drafts/${encodeURIComponent(draftId)}`, { method: 'DELETE' });
      const remaining = drafts.filter((d) => d.draftId !== draftId);
      setDrafts(remaining);
      if (remaining[0]) {
        setActiveDraftId(remaining[0].draftId);
      } else {
        setActiveDraftId(null);
        setShowCreateLanding(true);
      }
      onToast(l('已删除草稿', 'Draft deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleInstallNow = async () => {
    if (!activeDraft) return;
    setInstalling(true);
    try {
      const res = await apiRequest<{
        draft: StudioDraftDto;
        record: { manifest: { id: string; ui?: { navItems?: Array<{ route: string }> } } };
      }>(`/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/publish`, {
        method: 'POST',
        body: { installScope, autoEnable: true },
      });
      upsertDraft(res.draft);
      await onRefreshBootstrap();
      const targetRoute =
        res.record.manifest.ui?.navItems?.[0]?.route || `/custom/${res.record.manifest.id}`;
      setInstalledPluginRoute(targetRoute);
      setShowInstallModal(false);
      onToast(
        installScope === 'personal'
          ? l('🎉 已安装到你的个人工作台，立即打开即可使用！', '🎉 Installed to your personal workspace!')
          : l('🎉 已热安装到当前工作空间并立即启用！', '🎉 Installed & enabled in this workspace!')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setInstalling(false);
    }
  };

  const handlePublishHub = async () => {
    if (!activeDraft) return;
    try {
      await apiRequest(`/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/publish-hub`, {
        method: 'POST',
        body: { visibility: 'public-free' },
      });
      onToast(l('已推送至中心 Hub 插件市场', 'Published to Central Hub'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleExportJs = () => {
    if (!activeDraft) return;
    const blob = new Blob([editorSource], { type: 'application/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeDraft.pluginId}.js`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const editableInstalled = (catalog?.enabledWorkspacePlugins ?? []).filter((p) => p.editable);
  const testReport = activeDraft?.lastTestReport ?? null;

  return (
    <div className="h-full flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        accept=".js,.mjs,.cjs"
        className="hidden"
        onChange={(e) => void handleImportJsFile(e)}
      />

      {/* ==================== Top Workbench Header ==================== */}
      <div className="shrink-0 px-4 py-2.5 border-b border-slate-800/90 bg-slate-900/80 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow shrink-0">
            <Wand2 className="w-4 h-4 text-white" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold text-white truncate">
                {l('零代码插件工坊', 'Plugin Studio')}
              </h1>
              {!showCreateLanding && activeDraft && (
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-medium text-indigo-300">
                  {activeDraft.status === 'published'
                    ? l('已安装', 'Installed')
                    : activeDraft.status === 'validated'
                      ? l('验收通过', 'Verified')
                      : l('草稿', 'Draft')}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 truncate">
              {l('无需写代码 · 真实本机数据联调 · 一键安装即用', 'Zero-code AI builder · Live local data testing · 1-click install')}
            </p>
          </div>
        </div>

        {/* Center/Right Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {drafts.length > 0 && (
            <div className="flex items-center gap-1">
              <select
                value={showCreateLanding ? '' : activeDraftId ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) {
                    setShowCreateLanding(true);
                  } else {
                    setActiveDraftId(val);
                    setShowCreateLanding(false);
                  }
                }}
                className="max-w-[200px] truncate whitespace-nowrap rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
              >
                <option value="">{l('✨ 新建插件 / 选模板', '✨ New Plugin / Templates')}</option>
                {drafts.map((d) => (
                  <option key={d.draftId} value={d.draftId}>
                    {d.name} ({d.status === 'published' ? '✓' : '•'})
                  </option>
                ))}
              </select>
            </div>
          )}

          {!showCreateLanding && (
            <button
              type="button"
              onClick={() => setShowCreateLanding(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {l('新建', 'New')}
            </button>
          )}

          {!showCreateLanding && activeDraft && (
            <>
              <button
                type="button"
                onClick={() => setShowMetaPopover((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                title={l('无代码修改插件名称、简介和菜单图标', 'Edit name, description & icon')}
              >
                <Palette className="w-3.5 h-3.5 text-indigo-400" />
                <span className="hidden md:inline">{l('外观设置', 'Appearance')}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowDevDrawer((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs cursor-pointer border transition ${
                  showDevDrawer
                    ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-200'
                    : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-300'
                }`}
                title={l('展开底层源码、实时数据库表与 API 调试台（可选）', 'Toggle optional Code, Live DB & API Debugger')}
              >
                <Code2 className="w-3.5 h-3.5" />
                <span className="hidden md:inline">{l('开发者视图', 'Dev View')}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleDeleteDraft(activeDraft.draftId)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                title={l('删除当前草稿', 'Delete draft')}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                disabled={!activeDraft.sandboxCompileOk || !activeDraft.scanReport?.passed}
                onClick={() => setShowInstallModal(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-xs font-semibold text-white shadow cursor-pointer disabled:opacity-40"
              >
                <Rocket className="w-3.5 h-3.5" /> {l('一键安装并使用', 'Install & Use')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Installed Success Quick Launch Banner */}
      {installedPluginRoute && (
        <div className="shrink-0 px-4 py-2 bg-emerald-950/60 border-b border-emerald-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-emerald-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              {l('插件已在本机安装并立即生效！已自动添加到你的应用菜单中。', 'Plugin installed & enabled locally! Ready to use now.')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate(installedPluginRoute)}
              className="px-3 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
            >
              {l('立即打开使用 →', 'Open App Now →')}
            </button>
            <button
              type="button"
              onClick={() => setInstalledPluginRoute(null)}
              className="p-1 text-emerald-300/70 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* ==================== Zero-Code Landing / Create Page ==================== */}
      {showCreateLanding || !activeDraft ? (
        <div className="flex-1 overflow-y-auto p-5 md:p-8">
          <div className="max-w-5xl mx-auto space-y-7">
            {/* Hero Natural Language Prompt Card */}
            <div className="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-slate-900 via-slate-900 to-indigo-950/40 p-6 md:p-7 space-y-4 shadow-xl">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-300 mb-1">
                    <Sparkles className="w-3.5 h-3.5" />
                    {l('不用写一行代码，也不用打开外部 IDE', 'No external IDE or coding required')}
                  </div>
                  <h2 className="text-xl md:text-2xl font-bold text-white">
                    {l('说说你想在 NebulaLoom 里做什么插件？', 'Describe the workspace plugin you want to build')}
                  </h2>
                </div>
                {drafts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveDraftId(drafts[0]!.draftId);
                      setShowCreateLanding(false);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                  >
                    {l(`返回最近草稿 (${drafts.length})`, `Back to Drafts (${drafts.length})`)}
                  </button>
                )}
              </div>

              <form onSubmit={handleCreateFromPrompt} className="space-y-3">
                <textarea
                  rows={3}
                  value={prompt}
                  disabled={streaming}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder={l(
                    '例如：帮我做一个「客户报价与合同跟进」工具，能选团队同事当负责人、记录报价金额和签约阶段，成单后自动发一张喜报卡片到我选择的群聊，还能用 AI 汇总本月商机金额...',
                    'e.g. Build a Customer Quote Tracker with teammate assignment, deal stages, and automatic group chat summary cards...'
                  )}
                  className="w-full rounded-xl bg-slate-950/90 border border-slate-700 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 resize-none"
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <div className="flex items-center gap-1.5">
                      <Bot className="w-3.5 h-3.5 text-indigo-400" />
                      <select
                        value={selectedModelId}
                        onChange={(e) => setSelectedModelId(e.target.value)}
                        className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-200"
                      >
                        {bootstrap.models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {localizeText(m.name)} ({m.provider})
                          </option>
                        ))}
                      </select>
                    </div>
                    <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={attachToImSlot}
                        onChange={(e) => setAttachToImSlot(e.target.checked)}
                        className="rounded border-slate-600 accent-indigo-500"
                      />
                      <span>{l('支持在群聊快捷唤起', 'Attach quick launcher in IM')}</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" /> {l('导入 .js', 'Import .js')}
                    </button>
                    {streaming ? (
                      <button
                        type="button"
                        onClick={() => abortRef.current?.abort()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Square className="w-3.5 h-3.5" /> {l('停止生成', 'Stop')}
                      </button>
                    ) : (
                      <button
                        type="submit"
                        disabled={!prompt.trim()}
                        className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-xs font-semibold text-white shadow cursor-pointer disabled:opacity-40"
                      >
                        <Sparkles className="w-3.5 h-3.5" /> {l('AI 立即生成并自动测试', 'Generate & Auto-Verify')}
                      </button>
                    )}
                  </div>
                </div>
              </form>

              {streaming && (
                <div className="rounded-xl border border-indigo-500/30 bg-slate-950/80 p-3.5 space-y-2.5">
                  {pendingUserPrompt && (
                    <div className="rounded-xl px-3.5 py-2.5 text-xs leading-relaxed bg-indigo-600/20 border border-indigo-500/35 text-indigo-100">
                      <div className="text-[10px] text-indigo-300 mb-0.5">{l('你的需求', 'Your Request')}</div>
                      <div className="whitespace-pre-wrap">{pendingUserPrompt}</div>
                    </div>
                  )}
                  <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {l('内置 Agent 正在自动构建、真库试跑并自我修复，请稍候...', 'Built-in Agent is building, testing on real DB, and self-healing...')}
                  </div>
                  <div className="space-y-1">
                    {liveSteps.slice(-5).map((st) => (
                      <div key={st.id} className="text-[11px] text-slate-300 flex items-center gap-2">
                        <span className={st.status === 'ok' ? 'text-emerald-400' : st.status === 'warn' ? 'text-amber-400' : 'text-indigo-400'}>
                          {st.status === 'ok' ? '✓' : st.status === 'warn' ? '!' : '•'}
                        </span>
                        <span>{st.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 6 Instant Zero-Code Scenario Blueprints */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  {l('或者选一个现成场景蓝图，1 秒启动真实可点预览（可继续对话魔改）', 'Or launch an instant interactive blueprint (refine via chat anytime)')}
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {(catalog?.blueprints ?? []).map((bp) => (
                  <button
                    key={bp.id}
                    type="button"
                    disabled={streaming}
                    onClick={() => void handleCreateFromBlueprint(bp)}
                    className={`text-left rounded-xl border p-4 space-y-2.5 transition cursor-pointer hover:-translate-y-0.5 ${
                      bp.usesRealWorkspaceData
                        ? 'border-indigo-500/50 bg-indigo-950/25 hover:border-indigo-400'
                        : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-sm font-semibold text-white">
                        {isZh ? localizeText(bp.name) : bp.nameEn}
                      </div>
                      {bp.usesRealWorkspaceData && (
                        <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 text-[10px] font-semibold">
                          <Zap className="w-2.5 h-2.5" /> {l('连本机真数据', 'Live Data')}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {isZh ? localizeText(bp.tagline) : bp.taglineEn}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {(isZh ? bp.highlights : bp.highlightsEn ?? bp.highlights).map((h) => (
                        <span
                          key={h}
                          className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px] text-slate-300"
                        >
                          {isZh ? localizeText(h) : h}
                        </span>
                      ))}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Fork / Iterate Installed Custom Plugins */}
            {editableInstalled.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <FolderOpen className="w-4 h-4 text-indigo-400" />
                  {l('改造你本机已安装的自定义插件', 'Iterate on Your Installed Custom Plugins')}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {editableInstalled.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">{p.name}</div>
                        <div className="text-[10px] text-slate-500 font-mono truncate">
                          {p.id} · {p.installScope === 'personal' ? l('个人专属', 'Personal') : l('工作空间', 'Workspace')}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleForkInstalled(p.id, 'edit')}
                          className="px-2.5 py-1 rounded-md bg-indigo-600/20 hover:bg-indigo-600/35 text-indigo-300 text-[11px] font-medium cursor-pointer"
                        >
                          {l('迭代', 'Edit')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleForkInstalled(p.id, 'fork')}
                          className="p-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                          title={l('复制为新插件', 'Fork as copy')}
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ==================== Active Zero-Code Builder Workspace ==================== */
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* LEFT COLUMN: Conversational Zero-Code Builder */}
          <div className="w-full lg:w-[370px] xl:w-[400px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800 bg-slate-900/50 flex flex-col max-h-[42vh] lg:max-h-none">
            {/* Appearance Visual Settings Popover */}
            {showMetaPopover && (
              <form
                onSubmit={handleSaveVisualMeta}
                className="p-3.5 border-b border-indigo-500/30 bg-indigo-950/30 space-y-2.5 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-white">{l('无代码外观设置', 'Visual App Settings')}</span>
                  <button
                    type="button"
                    onClick={() => setShowMetaPopover(false)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-slate-400">{l('插件名称', 'Plugin Name')}</label>
                    <input
                      value={metaName}
                      onChange={(e) => setMetaName(e.target.value)}
                      className="w-full mt-0.5 rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400">{l('侧边栏短名', 'Sidebar Label')}</label>
                    <input
                      value={metaNavLabel}
                      onChange={(e) => setMetaNavLabel(e.target.value)}
                      className="w-full mt-0.5 rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-slate-400">{l('图标', 'Icon')}</label>
                    <select
                      value={metaIcon}
                      onChange={(e) => setMetaIcon(e.target.value)}
                      className="w-full mt-0.5 rounded-md bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white"
                    >
                      {ICON_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400">{l('一句话简介', 'Tagline')}</label>
                    <input
                      value={metaDesc}
                      onChange={(e) => setMetaDesc(e.target.value)}
                      className="w-full mt-0.5 rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="submit"
                    disabled={savingMeta}
                    className="px-3 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
                  >
                    {savingMeta ? l('保存中...', 'Saving...') : l('应用修改', 'Apply')}
                  </button>
                </div>
              </form>
            )}

            {/* Conversation History */}
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
              {/* Collapsible Agent Self-Verification Summary */}
              {activeDraft.agentSteps.length > 0 && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setShowStepsDetail((v) => !v)}
                    className="w-full flex items-center justify-between text-slate-300 cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      {l(
                        `AI 自动构建与真库校验（${activeDraft.agentSteps.length} 步）`,
                        `AI Build & Verification (${activeDraft.agentSteps.length} steps)`
                      )}
                    </span>
                    {showStepsDetail ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  </button>
                  {showStepsDetail && (
                    <div className="mt-2 pt-2 border-t border-slate-800 space-y-1 text-[10px] text-slate-400">
                      {activeDraft.agentSteps.map((s) => (
                        <div key={s.id} className="flex items-start gap-1.5">
                          <span className={s.status === 'ok' ? 'text-emerald-400' : s.status === 'warn' ? 'text-amber-400' : 'text-rose-400'}>
                            {s.status === 'ok' ? '✓' : s.status === 'warn' ? '!' : '×'}
                          </span>
                          <span>{s.label}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {activeDraft.conversation.map((m) => (
                <div
                  key={m.id}
                  className={`rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
                    m.role === 'user'
                      ? 'bg-indigo-600/20 border border-indigo-500/35 text-indigo-100 ml-6'
                      : 'bg-slate-950/80 border border-slate-800 text-slate-200 mr-2'
                  }`}
                >
                  <div className="text-[10px] text-slate-400 mb-1 flex items-center gap-1">
                    {m.role === 'user' ? l('你的需求', 'You') : l('插件工坊助手', 'Studio Assistant')}
                  </div>
                  <div className="whitespace-pre-wrap">{m.content}</div>
                </div>
              ))}

              {pendingUserPrompt && (
                <div className="rounded-xl px-3.5 py-2.5 text-xs leading-relaxed bg-indigo-600/20 border border-indigo-500/35 text-indigo-100 ml-6">
                  <div className="text-[10px] text-slate-400 mb-1 flex items-center gap-1">
                    {l('你的需求', 'You')}
                  </div>
                  <div className="whitespace-pre-wrap">{pendingUserPrompt}</div>
                </div>
              )}

              {streaming && (
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/25 p-3 space-y-1.5 text-xs">
                  <div className="flex items-center gap-2 text-indigo-300 font-medium">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {l('正在按你的要求修改并自动回归测试...', 'Updating & auto-testing on real DB...')}
                  </div>
                  {liveSteps.slice(-4).map((s) => (
                    <div key={s.id} className="text-[11px] text-slate-300">
                      • {s.label}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Revision Quick Rollback Strip */}
            {activeDraft.revisions.length > 1 && (
              <div className="px-3 py-1.5 border-t border-slate-800/80 bg-slate-950/50 flex items-center gap-1.5 overflow-x-auto">
                <History className="w-3 h-3 text-slate-500 shrink-0" />
                <span className="text-[10px] text-slate-500 shrink-0">{l('版本：', 'Versions:')}</span>
                {activeDraft.revisions.slice(-5).map((rev) => (
                  <button
                    key={rev.version}
                    type="button"
                    onClick={() => void handleRevertRevision(rev.version)}
                    title={rev.summary}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 whitespace-nowrap cursor-pointer"
                  >
                    v{rev.version}
                  </button>
                ))}
              </div>
            )}

            {/* One-Click No-Code Quick Enhancement Chips */}
            <div className="px-3 pt-2 pb-1 border-t border-slate-800/80 flex items-center gap-1.5 overflow-x-auto">
              {(catalog?.quickEnhancements ?? []).map((enh) => (
                <button
                  key={enh.id}
                  type="button"
                  disabled={streaming}
                  onClick={() => void handleRefine(enh.prompt)}
                  className="px-2.5 py-1 rounded-full bg-slate-800/90 hover:bg-indigo-600/30 border border-slate-700 hover:border-indigo-500/40 text-[11px] text-slate-200 whitespace-nowrap cursor-pointer transition disabled:opacity-40"
                >
                  {isZh ? enh.label : enh.labelEn}
                </button>
              ))}
            </div>

            {/* Conversational Refine Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleRefine(refineInput);
              }}
              className="p-3 space-y-2 border-t border-slate-800/60"
            >
              <div className="flex items-center gap-1.5">
                <input
                  value={refineInput}
                  disabled={streaming}
                  onChange={(e) => setRefineInput(e.target.value)}
                  placeholder={l('用自然语言提出修改，如“加一个预算字段并通知群聊”...', 'Ask AI to tweak fields, views, or automations...')}
                  className="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                />
                {streaming ? (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="p-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!refineInput.trim()}
                    className="p-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer disabled:opacity-40"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between text-[10px] text-slate-500">
                <select
                  value={selectedModelId}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                  className="bg-transparent text-slate-400 focus:outline-none cursor-pointer"
                >
                  {bootstrap.models.map((m) => (
                    <option key={m.id} value={m.id} className="bg-slate-900">
                      {l('模型：', 'Model: ')}
                      {m.name}
                    </option>
                  ))}
                </select>
                <span>{l('改完自动重新编译与验证', 'Auto-verifies every change')}</span>
              </div>
            </form>
          </div>

          {/* RIGHT MAIN STAGE: Real Interactive Preview + Live Local Environment Testing + Optional Dev Drawer */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            {/* Environment & Testing Control Bar */}
            <div className="shrink-0 px-3.5 py-2 border-b border-slate-800 bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {/* 2-Mode Switcher: Sandbox vs Live Local Real Environment */}
                <div className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-950 p-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEnvMode('sandbox');
                      void bootPreview(activeDraft.draftId, { mode: 'sandbox' });
                    }}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                      envMode === 'sandbox'
                        ? 'bg-slate-800 text-white shadow'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    {l('隔离沙箱试跑', 'Safe Sandbox')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEnvMode('live');
                      void bootPreview(activeDraft.draftId, { mode: 'live' });
                    }}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                      envMode === 'live'
                        ? 'bg-indigo-600 text-white shadow'
                        : 'text-slate-400 hover:text-white'
                    }`}
                    title={l('直接读取本机真实的待办任务、文档、通讯录、群聊与 AI 能力进行联调测试', 'Connect to your real local Tasks, Docs, Directory, IM & AI')}
                  >
                    <Zap className="w-3.5 h-3.5" />
                    {l('本机真实环境联调', 'Live Local Env')}
                  </button>
                </div>

                {/* Role selector (in Sandbox) OR Live Safety Toggles (in Live Mode) */}
                {envMode === 'sandbox' ? (
                  <select
                    value={simRole}
                    onChange={(e) => {
                      const next = e.target.value as 'owner' | 'manager' | 'member' | 'intern';
                      setSimRole(next);
                      void bootPreview(activeDraft.draftId, { role: next });
                    }}
                    className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-200"
                    title={l('切换模拟测试身份以验证权限控制', 'Switch simulated test role')}
                  >
                    <option value="owner">{l('身份：管理员', 'Role: Owner')}</option>
                    <option value="manager">{l('身份：主管', 'Role: Manager')}</option>
                    <option value="member">{l('身份：普通成员', 'Role: Member')}</option>
                    <option value="intern">{l('身份：实习生 (低权限)', 'Role: Intern')}</option>
                  </select>
                ) : (
                  <div className="flex flex-wrap items-center gap-2.5 text-[11px]">
                    <label className="inline-flex items-center gap-1 text-amber-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowLiveWrites}
                        onChange={(e) => {
                          const next = e.target.checked;
                          setAllowLiveWrites(next);
                          void bootPreview(activeDraft.draftId, { mode: 'live', allowLiveWrites: next });
                        }}
                        className="accent-amber-500"
                      />
                      <span>{l('允许真实发群/写本机', 'Allow Real Writes/IM')}</span>
                    </label>
                    <label className="inline-flex items-center gap-1 text-sky-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowLiveNetwork}
                        onChange={(e) => {
                          const next = e.target.checked;
                          setAllowLiveNetwork(next);
                          void bootPreview(activeDraft.draftId, { mode: 'live', allowLiveNetwork: next });
                        }}
                        className="accent-sky-500"
                      />
                      <span>{l('放行外部请求', 'Allow Live HTTP')}</span>
                    </label>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {/* Preview vs Verification Tab Switch */}
                <div className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5">
                  <button
                    type="button"
                    onClick={() => setRightTab('preview')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                      rightTab === 'preview' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {l('实时预览', 'Live Preview')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightTab('tests')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                      rightTab === 'tests' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <FlaskConical className="w-3 h-3" />
                    {l('验收测试', 'Tests')}
                    {testReport && (
                      <span
                        className={`px-1.5 rounded-full text-[10px] font-mono ${
                          testReport.ok
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {testReport.passedCount}/{testReport.totalCount}
                      </span>
                    )}
                  </button>
                </div>

                {/* Desktop / Mobile Viewport Toggle */}
                {rightTab === 'preview' && (
                  <div className="hidden sm:inline-flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5">
                    <button
                      type="button"
                      onClick={() => setViewport('desktop')}
                      title={l('桌面预览', 'Desktop')}
                      className={`p-1 rounded ${viewport === 'desktop' ? 'bg-slate-800 text-white' : 'text-slate-500 hover:text-white'} cursor-pointer`}
                    >
                      <Laptop className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewport('mobile')}
                      title={l('手机预览 (390px)', 'Mobile (390px)')}
                      className={`p-1 rounded ${viewport === 'mobile' ? 'bg-slate-800 text-white' : 'text-slate-500 hover:text-white'} cursor-pointer`}
                    >
                      <Smartphone className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void bootPreview(activeDraft.draftId, { reset: true })}
                  title={l('重置当前预览测试数据', 'Reset preview test data')}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  disabled={runningTests}
                  onClick={() => void handleRunTests()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-300 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {runningTests ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />}
                  <span className="hidden md:inline">{l('一键自动验收', 'Run Tests')}</span>
                </button>
              </div>
            </div>

            {/* Live Mode Environment Status Banner */}
            {envMode === 'live' && (
              <div className="shrink-0 px-4 py-1.5 bg-indigo-950/50 border-b border-indigo-500/30 flex flex-wrap items-center justify-between gap-2 text-[11px] text-indigo-200">
                <div className="flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>
                    {l(
                      '已直连本机真实工作空间数据（通讯录 / 群聊 / 待办 / 文档 / AI 模型）· 插件自身建表在安全隔离测试库中运行。',
                      'Connected to real local workspace data (Directory / IM / Tasks / Docs / AI). Plugin own tables remain isolated.'
                    )}
                  </span>
                </div>
                <span className="text-[10px] text-indigo-300/80">
                  {allowLiveWrites
                    ? l('⚠️ 已开启真实发群与写入', '⚠️ Live writes enabled')
                    : l('🛡️ 外部写入默认安全拦截并展示预览', '🛡️ External writes safely captured for preview')}
                </span>
              </div>
            )}

            {/* Main Right Content: Live Interactive Preview OR Verification Report */}
            <div className="flex-1 min-h-0 overflow-y-auto bg-slate-950">
              {rightTab === 'preview' ? (
                <div className="h-full flex flex-col">
                  {bootingPreview && !previewDoc ? (
                    <div className="flex-1 flex items-center justify-center text-xs text-slate-400 gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                      {l('正在启动真实数据库交互预览...', 'Booting real PostgreSQL live preview...')}
                    </div>
                  ) : previewError && !previewDoc ? (
                    <div className="p-6 max-w-xl mx-auto my-auto space-y-3 text-center">
                      <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
                      <div className="text-sm font-semibold text-white">
                        {l('预览启动遇到一点问题', 'Preview encountered an error')}
                      </div>
                      <div className="rounded-xl border border-rose-500/30 bg-rose-950/30 p-3 text-xs text-rose-200 font-mono text-left whitespace-pre-wrap">
                        {previewError}
                      </div>
                      <button
                        type="button"
                        disabled={streaming}
                        onClick={() =>
                          void handleRefine(
                            `预览启动时出现以下报错，请彻底修复并确保 render_page 与数据库建表完全正常：\n${previewError}`
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" /> {l('让 AI 自动修复这个问题', 'Ask AI to Auto-Fix')}
                      </button>
                    </div>
                  ) : previewDoc ? (
                    <div className="flex-1 overflow-y-auto p-3 md:p-4 space-y-4">
                      {/* Captured IM Cards Strip (appears instantly when plugin posts an IM card!) */}
                      {(sandboxState?.capturedCards?.length ?? 0) > 0 && (
                        <div className="max-w-5xl mx-auto space-y-2">
                          <div className="flex items-center justify-between text-[11px] text-indigo-300 font-medium">
                            <span className="inline-flex items-center gap-1.5">
                              <MessageSquare className="w-3.5 h-3.5" />
                              {l(
                                `实时群聊卡片预览（刚触发 ${sandboxState!.capturedCards.length} 条，可直接点按钮测试回调）`,
                                `Live IM Card Preview (${sandboxState!.capturedCards.length} captured — buttons are interactive!)`
                              )}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            {sandboxState!.capturedCards.slice(0, 4).map((c) => (
                              <CapturedImCardPreview
                                key={c.id}
                                item={c}
                                onCardAction={(action, payload) =>
                                  handleInvokePreviewAction(action, payload, action)
                                }
                              />
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Real WYSIWYG A2UI Page Renderer */}
                      <div
                        className={
                          viewport === 'mobile'
                            ? 'w-[390px] max-w-full mx-auto rounded-3xl border-4 border-slate-800 bg-slate-950 shadow-2xl overflow-hidden min-h-[640px]'
                            : 'rounded-2xl border border-slate-800/80 bg-slate-950/70'
                        }
                      >
                        <A2UiPageRenderer
                          pageDoc={previewDoc}
                          pluginId={activeDraft.pluginId}
                          activeTab={previewTab}
                          searchQuery={previewSearch}
                          directoryUsers={sandboxState?.referenceUsers ?? []}
                          imChannels={sandboxState?.referenceChannels ?? []}
                          compact={viewport === 'mobile'}
                          onTabChange={(tab) => {
                            setPreviewTab(tab);
                            void bootPreview(activeDraft.draftId, { tab, search: previewSearch });
                          }}
                          onSearchChange={(q) => {
                            setPreviewSearch(q);
                            void bootPreview(activeDraft.draftId, { tab: previewTab, search: q });
                          }}
                          onRefresh={() => void bootPreview(activeDraft.draftId)}
                          onInvokeAction={handleInvokePreviewAction}
                          onToast={onToast}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                /* Automated Verification Report Tab */
                <div className="p-5 max-w-3xl mx-auto space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold text-white">
                        {l('真实环境全链路自动验收报告', 'Real-Database Automated Verification Report')}
                      </h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        {l(
                          '系统会自动起一个真实 PostgreSQL 测试库，模拟填表单、查列表、调 AI 工具、测越权与导出。',
                          'Automatically spins up a real PostgreSQL DB to verify DDL, UI rendering, live CRUD roundtrip, AI tools, RBAC, and export.'
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {testReport && !testReport.ok && (
                        <button
                          type="button"
                          disabled={streaming}
                          onClick={() =>
                            void handleRefine(
                              `自动验收测试发现以下失败项，请立即修复并确保所有测试全部通过：\n${testReport.failedDiagnosticSummary}`
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5" /> {l('AI 一键修复失败项', 'AI Auto-Fix Failures')}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={runningTests}
                        onClick={() => void handleRunTests()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${runningTests ? 'animate-spin' : ''}`} />
                        {l('重新验收', 'Re-run Suite')}
                      </button>
                    </div>
                  </div>

                  {!testReport ? (
                    <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
                      {l('点击上方「重新验收」立即执行全链路真实数据库测试', 'Click Re-run Suite to execute automated checks')}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {testReport.checks.map((chk) => (
                        <div
                          key={chk.id}
                          className={`rounded-xl border p-3.5 flex items-start justify-between gap-3 ${
                            chk.status === 'pass'
                              ? 'border-emerald-500/25 bg-emerald-950/15'
                              : chk.status === 'warn'
                                ? 'border-amber-500/30 bg-amber-950/20'
                                : chk.status === 'fail'
                                  ? 'border-rose-500/40 bg-rose-950/25'
                                  : 'border-slate-800 bg-slate-900/40'
                          }`}
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span
                                className={`text-xs font-bold ${
                                  chk.status === 'pass'
                                    ? 'text-emerald-400'
                                    : chk.status === 'warn'
                                      ? 'text-amber-400'
                                      : chk.status === 'fail'
                                        ? 'text-rose-400'
                                        : 'text-slate-500'
                                }`}
                              >
                                {chk.status === 'pass' ? '✓' : chk.status === 'warn' ? '!' : chk.status === 'fail' ? '✕' : '–'}
                              </span>
                              <span className="text-xs font-semibold text-white">{chk.name}</span>
                            </div>
                            <div className="text-xs text-slate-300">{chk.summary}</div>
                            {chk.detail && (
                              <pre className="mt-1.5 rounded-lg bg-slate-950 border border-slate-800 p-2 text-[11px] font-mono text-rose-200 whitespace-pre-wrap break-all">
                                {chk.detail}
                              </pre>
                            )}
                          </div>
                          <span className="text-[10px] font-mono text-slate-500 shrink-0">{chk.durationMs}ms</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Optional Collapsible Developer View Drawer (Hidden by default for Zero-Code Users!) */}
            {showDevDrawer && (
              <StudioDeveloperDrawer
                sourceCode={editorSource}
                pluginId={activeDraft.pluginId}
                sandboxState={sandboxState}
                scanReport={activeDraft.scanReport}
                permissionDiff={activeDraft.permissionDiff}
                canPublishHub={Boolean(catalog?.canInstallWorkspace)}
                savingCode={savingCode}
                onSourceChange={setEditorSource}
                onSaveAndReload={handleSaveCodeAndReload}
                onInvokeAction={async (action, payload, role) => {
                  const res = await apiRequest<{ result: unknown; state: StudioSandboxStateDto; page?: A2UiPageDocument }>(
                    `/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/sandbox/action`,
                    {
                      method: 'POST',
                      body: {
                        action,
                        payload,
                        role,
                        mode: envMode,
                        allowLiveWrites,
                        allowLiveNetwork,
                        refreshPage: true,
                        tab: previewTab,
                        search: previewSearch,
                      },
                    }
                  );
                  setSandboxState(res.state);
                  if (res.page && res.page.schemaVersion === 'a2ui/page-v1') setPreviewDoc(res.page);
                  return res.result;
                }}
                onInvokeTool={async (tool, args, role) => {
                  const res = await apiRequest<{ result: unknown; state: StudioSandboxStateDto }>(
                    `/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/sandbox/tool`,
                    {
                      method: 'POST',
                      body: { tool, args, role, mode: envMode, allowLiveWrites, allowLiveNetwork },
                    }
                  );
                  setSandboxState(res.state);
                  return res.result;
                }}
                onPublishHub={handlePublishHub}
                onExportJs={handleExportJs}
              />
            )}
          </div>
        </div>
      )}

      {/* ==================== Plain-Language 1-Click Install Modal ==================== */}
      {showInstallModal && activeDraft && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Rocket className="w-4 h-4 text-indigo-400" />
                  {l(`安装「${activeDraft.name}」到本机立即使用`, `Install "${activeDraft.name}" Locally`)}
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  {activeDraft.manifest?.description || l('安装后将立即出现在你的应用菜单中，数据保存在独立隔离库里。', 'Appears in your sidebar immediately with isolated storage.')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Plain-Language Capability Summary */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2 text-xs">
              <div className="font-semibold text-slate-200 flex items-center justify-between">
                <span>{l('这个插件会用到哪些能力？', 'What this plugin accesses')}</span>
                <span className="text-emerald-400 font-mono text-[11px]">
                  {l('安全评分', 'Security')} {activeDraft.scanReport?.score ?? 100}/100
                </span>
              </div>
              <ul className="space-y-1 text-slate-300">
                <li>✓ {l('独立数据存储空间（不会触碰其他插件和私聊数据）', 'Isolated database schema (cannot access other plugins or private DMs)')}</li>
                {(activeDraft.manifest?.permissions.request ?? []).map((perm) => (
                  <li key={perm}>✓ {isZh ? PERM_FRIENDLY_ZH[perm] || perm : perm}</li>
                ))}
                {(activeDraft.manifest?.ai.tools ?? []).length > 0 && (
                  <li>
                    ✓ {l(`注册 ${activeDraft.manifest!.ai.tools.length} 个 AI 助手快捷工具`, `Registers ${activeDraft.manifest!.ai.tools.length} AI Assistant tool(s)`)}
                  </li>
                )}
              </ul>
            </div>

            {/* Install Scope Choice */}
            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-300">{l('选择安装范围', 'Choose install scope')}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!catalog?.canInstallWorkspace}
                  onClick={() => setInstallScope('workspace')}
                  className={`text-left rounded-xl border p-3 space-y-1 cursor-pointer transition disabled:opacity-40 disabled:cursor-not-allowed ${
                    installScope === 'workspace'
                      ? 'border-indigo-500 bg-indigo-500/15'
                      : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                  }`}
                >
                  <div className="text-xs font-semibold text-white">
                    {l('🏢 当前工作空间（全员可用）', '🏢 Whole Workspace')}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {catalog?.canInstallWorkspace
                      ? l('本机/团队所有成员均可打开协作使用', 'Available to everyone in this workspace')
                      : l('需要管理员权限（你可以选右侧“仅自己使用”）', 'Requires admin (choose Personal on the right)')}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setInstallScope('personal')}
                  className={`text-left rounded-xl border p-3 space-y-1 cursor-pointer transition ${
                    installScope === 'personal'
                      ? 'border-indigo-500 bg-indigo-500/15'
                      : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                  }`}
                >
                  <div className="text-xs font-semibold text-white">
                    {l('👤 仅自己使用（个人专属）', '👤 Personal Only')}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {l('无需审批，立即安装到你自己的侧边栏私密使用', 'No admin needed — private to your account')}
                  </div>
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('先再调一下', 'Keep Editing')}
              </button>
              <button
                type="button"
                disabled={installing}
                onClick={() => void handleInstallNow()}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {installing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Rocket className="w-3.5 h-3.5" />}
                {installing ? l('安装启用中...', 'Installing...') : l('确认安装并立即启用', 'Confirm & Enable Now')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
