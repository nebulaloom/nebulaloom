import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  Code2,
  Copy,
  Cpu,
  Eye,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';
import {
  apiRequest,
  buildAuthHeaders,
  resolveApiUrl,
  type AiApprovalTicket,
  type BootstrapData,
} from '../api';
import { useI18n } from '../i18n';

interface StudioAgentStep {
  id: string;
  phase: string;
  label: string;
  status: 'running' | 'ok' | 'warn' | 'error';
  detail?: string;
  timestamp: string;
}

interface StudioConversationMsg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  timestamp: string;
}

interface StudioRevisionSnapshot {
  version: number;
  sourceCode: string;
  summary: string;
  timestamp: string;
}

interface DryRunReport {
  ok: boolean;
  setupOk: boolean;
  renderPageOk: boolean;
  registeredActions: string[];
  registeredTools: string[];
  tablesCreated: string[];
  renderPagePreview?: {
    title?: string;
    subtitle?: string;
    badge?: string;
    stats?: Array<{ label: string; value: string | number; tone?: string }>;
    tabs?: Array<{ id: string; label: string; count?: number }>;
    searchable?: boolean;
    searchPlaceholder?: string;
    createForm?: {
      title?: string;
      submitLabel?: string;
      fields?: Array<{ name: string; label: string; type: string; required?: boolean }>;
    };
    emptyText?: string;
  };
  warnings: string[];
  errors: string[];
}

interface Draft {
  draftId: string;
  prompt: string;
  pluginId: string;
  name: string;
  sourceCode: string;
  sandboxCompileOk: boolean;
  sandboxError?: string;
  status: string;
  generationMode?: 'ai' | 'ai-repaired' | 'template-fallback' | 'manual';
  modelUsed?: string;
  repairAttempts?: number;
  lastReasoning?: string;
  agentSteps?: StudioAgentStep[];
  conversation?: StudioConversationMsg[];
  revisions?: StudioRevisionSnapshot[];
  dryRunReport?: DryRunReport | null;
  scanReport?: {
    passed: boolean;
    score: number;
    findings: Array<{ severity: string; ruleId: string; message: string }>;
  };
  permissionDiff?: {
    addedPermissions: string[];
    addedHosts: string[];
    requiresReconsent: boolean;
  };
}

interface ChatLog {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  streaming?: boolean;
  modelName?: string;
  toolSteps?: Array<{
    toolName: string;
    status: 'running' | 'executed' | 'pending_approval' | 'denied';
  }>;
}

const DEFAULT_STUDIO_PROMPT_ZH =
  '帮我做一个 IT 故障报修工单插件，支持填写标题和详细故障说明，并在群聊输入框挂载快捷创建按钮';
const DEFAULT_STUDIO_PROMPT_EN =
  'Build an IT incident & helpdesk ticket plugin with title and detailed issue description fields, plus a quick-create composer slot button in team chat';

export function HarnessAndStudioView({
  bootstrap,
  onRefresh,
  onNavigate,
  onToast,
}: {
  bootstrap: BootstrapData;
  onRefresh: () => void;
  onNavigate: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, locale } = useI18n();
  const isServerAdmin = bootstrap.principal?.isServerAdmin !== false;
  const isWorkspaceAdmin = Boolean(
    isServerAdmin ||
      bootstrap.principal?.roles?.includes('owner') ||
      bootstrap.principal?.roles?.includes('admin') ||
      bootstrap.principal?.permissions?.includes('*')
  );
  const [tab, setTab] = useState<'agent' | 'studio' | 'models'>('agent');

  // Agent state
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [selectedModelId, setSelectedModelId] = useState<string>(
    bootstrap.models.find((m) => m.isDefault)?.id ?? 'builtin-demo'
  );
  const [chatLogs, setChatLogs] = useState<ChatLog[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [approvals, setApprovals] = useState<AiApprovalTicket[]>(bootstrap.pendingApprovals);
  const [chatBusy, setChatBusy] = useState(false);
  const streamAbortRef = useRef<AbortController | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  // Plugin Studio Coding-Agent state
  const [studioPrompt, setStudioPrompt] = useState(() =>
    l(DEFAULT_STUDIO_PROMPT_ZH, DEFAULT_STUDIO_PROMPT_EN)
  );
  const [studioRefineInput, setStudioRefineInput] = useState('');
  const [pendingStudioUserMsg, setPendingStudioUserMsg] = useState<string | null>(null);
  const [studioDrafts, setStudioDrafts] = useState<Draft[]>([]);
  const [activeDraft, setActiveDraft] = useState<Draft | null>(null);
  const [studioBusy, setStudioBusy] = useState(false);
  const [studioPaneTab, setStudioPaneTab] = useState<'code' | 'preview' | 'audit'>('code');
  const [liveStudioSteps, setLiveStudioSteps] = useState<StudioAgentStep[]>([]);
  const [liveStudioReasoning, setLiveStudioReasoning] = useState('');
  const [liveStudioText, setLiveStudioText] = useState('');
  const studioAbortRef = useRef<AbortController | null>(null);
  const studioLogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setStudioPrompt((cur) =>
      cur === DEFAULT_STUDIO_PROMPT_ZH || cur === DEFAULT_STUDIO_PROMPT_EN
        ? l(DEFAULT_STUDIO_PROMPT_ZH, DEFAULT_STUDIO_PROMPT_EN)
        : cur
    );
  }, [locale]);

  // Model Gateway state
  const [modelForm, setModelForm] = useState({
    id: 'deepseek-v4-pro',
    name: 'DeepSeek V4 Pro',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-v4-pro',
    apiKey: '',
    isDefault: true,
    allowSensitiveData: false,
  });
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [discoverBusy, setDiscoverBusy] = useState(false);

  useEffect(() => {
    setApprovals(bootstrap.pendingApprovals);
  }, [bootstrap.pendingApprovals]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      studioAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (tab !== 'studio') return;
    void apiRequest<{ drafts: Draft[] }>('/api/studio/drafts')
      .then((res) => {
        setStudioDrafts(res.drafts ?? []);
      })
      .catch(() => {});
  }, [tab]);

  useEffect(() => {
    const el = studioLogRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [liveStudioSteps, liveStudioText, liveStudioReasoning, activeDraft?.conversation?.length]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [chatLogs, approvals]);

  const stopStreaming = () => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setChatLogs((prev) =>
      prev.map((item) => (item.streaming ? { ...item, streaming: false } : item))
    );
    setChatBusy(false);
  };

  const chatComposingRef = useRef(false);
  const chatLastCompEndRef = useRef(0);
  const chatSendingRef = useRef(false);
  const studioComposingRef = useRef(false);
  const studioLastCompEndRef = useRef(0);

  const sendChat = async (textOverride?: string) => {
    const msg = (textOverride ?? chatInput).trim();
    if (!msg || chatBusy || chatSendingRef.current) return;
    chatSendingRef.current = true;

    const userId = `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const assistantId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const selectedModel = bootstrap.models.find((m) => m.id === selectedModelId);

    setChatLogs((prev) => [
      ...prev,
      { id: userId, role: 'user', content: msg },
      {
        id: assistantId,
        role: 'assistant',
        content: '',
        reasoning: '',
        streaming: true,
        modelName: selectedModel?.name,
        toolSteps: [],
      },
    ]);
    setChatInput('');
    setChatBusy(true);

    const ac = new AbortController();
    streamAbortRef.current = ac;

    const patchAssistant = (updater: (cur: ChatLog) => ChatLog) => {
      setChatLogs((prev) => prev.map((item) => (item.id === assistantId ? updater(item) : item)));
    };

    try {
      const res = await fetch(resolveApiUrl('/api/harness/chat/stream'), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders({
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        }),
        body: JSON.stringify({ message: msg, sessionId, modelId: selectedModelId }),
        signal: ac.signal,
      });

      if (!res.ok || !res.body) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || l(`请求失败 (${res.status})`, `Request failed (${res.status})`));
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamFinished = false;

      const handleSseLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line || line.startsWith(':') || !line.startsWith('data:')) return;
        const payloadStr = line.slice(5).trim();
        if (!payloadStr) return;

        let ev: {
          type: string;
          sessionId?: string;
          modelName?: string;
          delta?: string;
          toolName?: string;
          status?: 'executed' | 'pending_approval' | 'denied';
          ticket?: AiApprovalTicket;
          error?: string;
          result?: {
            session: { id: string };
            assistantMessage: string;
            reasoningMessage?: string;
            pendingApprovals: AiApprovalTicket[];
          };
        };
        try {
          ev = JSON.parse(payloadStr) as typeof ev;
        } catch {
          return;
        }

        if (ev.type === 'session') {
          if (ev.sessionId) setSessionId(ev.sessionId);
          if (ev.modelName) {
            patchAssistant((cur) => ({ ...cur, modelName: ev.modelName }));
          }
        } else if (ev.type === 'reasoning_delta' && ev.delta) {
          patchAssistant((cur) => ({
            ...cur,
            reasoning: `${cur.reasoning ?? ''}${ev.delta}`,
          }));
        } else if (ev.type === 'text_delta' && ev.delta) {
          patchAssistant((cur) => ({
            ...cur,
            content: `${cur.content}${ev.delta}`,
          }));
        } else if (ev.type === 'tool_start' && ev.toolName) {
          patchAssistant((cur) => ({
            ...cur,
            toolSteps: [...(cur.toolSteps ?? []), { toolName: ev.toolName!, status: 'running' }],
          }));
        } else if (ev.type === 'tool_result' && ev.toolName && ev.status) {
          patchAssistant((cur) => {
            const steps = [...(cur.toolSteps ?? [])];
            const idx = steps.findIndex((s) => s.toolName === ev.toolName && s.status === 'running');
            if (idx >= 0) {
              steps[idx] = { toolName: ev.toolName!, status: ev.status! };
            } else {
              steps.push({ toolName: ev.toolName!, status: ev.status! });
            }
            return { ...cur, toolSteps: steps };
          });
          if (ev.ticket) {
            setApprovals((prev) =>
              prev.some((a) => a.ticketId === ev.ticket!.ticketId) ? prev : [ev.ticket!, ...prev]
            );
          }
        } else if (ev.type === 'done' && ev.result) {
          streamFinished = true;
          setSessionId(ev.result.session.id);
          patchAssistant((cur) => ({
            ...cur,
            content: cur.content || ev.result!.assistantMessage,
            reasoning: cur.reasoning || ev.result!.reasoningMessage,
            streaming: false,
          }));
          if (ev.result.pendingApprovals.length > 0) {
            setApprovals((prev) => {
              const seen = new Set(prev.map((a) => a.ticketId));
              const incoming = ev.result!.pendingApprovals.filter((a) => !seen.has(a.ticketId));
              return [...incoming, ...prev];
            });
          }
          onRefresh();
        } else if (ev.type === 'error' && ev.error) {
          streamFinished = true;
          patchAssistant((cur) => ({
            ...cur,
            content: cur.content ? `${cur.content}\n\n❌ ${ev.error}` : `❌ ${ev.error}`,
            streaming: false,
          }));
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            handleSseLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          for (const line of buffer.split(/\r?\n/)) {
            handleSseLine(line);
          }
        }
      } finally {
        reader.releaseLock();
      }

      if (!streamFinished) {
        patchAssistant((cur) => ({ ...cur, streaming: false }));
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        patchAssistant((cur) => ({
          ...cur,
          content: cur.content || l('（已停止生成）', '(Generation stopped)'),
          streaming: false,
        }));
      } else {
        const errMsg = err instanceof Error ? err.message : String(err);
        patchAssistant((cur) => ({
          ...cur,
          content: cur.content ? `${cur.content}\n\n❌ ${errMsg}` : `❌ ${errMsg}`,
          streaming: false,
        }));
      }
    } finally {
      if (streamAbortRef.current === ac) {
        streamAbortRef.current = null;
      }
      chatSendingRef.current = false;
      setChatBusy(false);
    }
  };

  const resolveTicket = async (ticketId: string, decision: 'approve' | 'reject', expectedArgsHash?: string) => {
    try {
      const res = await apiRequest<{ result?: unknown; ticket?: { verificationStatus?: string } }>(
        `/api/harness/approvals/${encodeURIComponent(ticketId)}/resolve`,
        { method: 'POST', body: { decision, ...(expectedArgsHash ? { expectedArgsHash } : {}) } }
      );
      setApprovals((prev) => prev.filter((a) => a.ticketId !== ticketId));
      setChatLogs((prev) => [
        ...prev,
        {
          id: `res_${Date.now()}`,
          role: 'assistant',
          content:
            decision === 'approve'
              ? l(
                  `✅ 已通过人类安全确认，高危工具执行结果：\n\`\`\`json\n${JSON.stringify(res.result, null, 2)}\n\`\`\``,
                  `✅ Approved by human confirmation. Critical tool result:\n\`\`\`json\n${JSON.stringify(res.result, null, 2)}\n\`\`\``
                )
              : l(
                  '⛔ 你已拒绝该高危 AI 操作（已记录至审计链）。',
                  '⛔ You rejected this critical AI action (logged to the audit chain).'
                ),
        },
      ]);
      onRefresh();
      onToast(
        decision === 'approve'
          ? l('高危 AI 动作已放行执行', 'Critical AI action approved & executed')
          : l('已拒绝该 AI 操作', 'AI action rejected')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const stopStudioStream = () => {
    studioAbortRef.current?.abort();
    studioAbortRef.current = null;
    setStudioBusy(false);
  };

  const upsertDraftInList = (d: Draft) => {
    setStudioDrafts((prev) => [d, ...prev.filter((x) => x.draftId !== d.draftId)]);
  };

  const consumeStudioSse = async (
    url: string,
    body: Record<string, unknown>,
    onFinalDraft: (d: Draft) => void
  ) => {
    setStudioBusy(true);
    setLiveStudioSteps([]);
    setLiveStudioReasoning('');
    setLiveStudioText('');
    const ac = new AbortController();
    studioAbortRef.current = ac;

    try {
      const res = await fetch(resolveApiUrl(url), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders({
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        }),
        body: JSON.stringify(body),
        signal: ac.signal,
      });

      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => '');
        let msg = `HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(text) as { error?: string };
          if (parsed.error) msg = parsed.error;
        } catch {
          if (text) msg = text.slice(0, 240);
        }
        throw new Error(msg);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalDraft: Draft | null = null;

      const handleEvent = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line || line.startsWith(':') || !line.startsWith('data:')) return;
        const jsonText = line.slice(5).trim();
        if (!jsonText) return;
        let ev: {
          type?: string;
          step?: StudioAgentStep;
          delta?: string;
          draft?: Draft;
          error?: string;
        };
        try {
          ev = JSON.parse(jsonText) as typeof ev;
        } catch {
          return;
        }

        if (ev.type === 'step' && ev.step) {
          setLiveStudioSteps((prev) => [...prev, ev.step!]);
        } else if (ev.type === 'reasoning_delta' && ev.delta) {
          setLiveStudioReasoning((prev) => prev + ev.delta);
        } else if (ev.type === 'text_delta' && ev.delta) {
          setLiveStudioText((prev) => prev + ev.delta);
        } else if ((ev.type === 'draft' || ev.type === 'done') && ev.draft) {
          finalDraft = ev.draft;
          setActiveDraft(ev.draft);
          upsertDraftInList(ev.draft);
        } else if (ev.type === 'error' && ev.error) {
          throw new Error(ev.error);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          handleEvent(line);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          handleEvent(line);
        }
      }

      if (finalDraft) {
        onFinalDraft(finalDraft);
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    } finally {
      if (studioAbortRef.current === ac) {
        studioAbortRef.current = null;
      }
      setStudioBusy(false);
    }
  };

  const handleGeneratePlugin = async (e?: React.FormEvent, promptOverride?: string) => {
    e?.preventDefault();
    const prompt = (promptOverride ?? studioPrompt).trim();
    if (!prompt || studioBusy) return;
    setStudioPrompt('');
    setPendingStudioUserMsg(prompt);
    let generatedOk = false;
    try {
      await consumeStudioSse(
        '/api/studio/generate/stream',
        { prompt, attachToImSlot: true, modelId: selectedModelId },
        (draft) => {
          generatedOk = true;
          setPendingStudioUserMsg(null);
          setLiveStudioText('');
          setLiveStudioReasoning('');
          setStudioPaneTab(draft.sandboxCompileOk && draft.dryRunReport?.renderPageOk ? 'preview' : 'code');
          onToast(
            draft.status === 'validated'
              ? l(
                  `✅ 「${draft.name}」已通过 VM 编译、Dry-Run 与安全扫描（${draft.scanReport?.score ?? 100} 分）`,
                  `✅ "${draft.name}" passed VM compile, Dry-Run & security scan (${draft.scanReport?.score ?? 100}/100)`
                )
              : l(
                  '草稿已生成，请检查沙箱诊断报告或点击「AI 自动修复」',
                  'Draft generated. Inspect sandbox diagnostics or click "AI Auto-Fix".'
                ),
            draft.status === 'validated' ? 'info' : 'error'
          );
        }
      );
    } finally {
      setPendingStudioUserMsg(null);
      if (!generatedOk) {
        setStudioPrompt((cur) => cur || prompt);
      }
    }
  };

  const handleRefineDraft = async (instructionOverride?: string) => {
    if (!activeDraft || studioBusy) return;
    const instruction = (instructionOverride ?? studioRefineInput).trim();
    if (!instruction) return;
    setStudioRefineInput('');
    setPendingStudioUserMsg(instruction);
    try {
      await consumeStudioSse(
        `/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/refine/stream`,
        {
          instruction,
          sourceCode: activeDraft.sourceCode,
          modelId: selectedModelId,
        },
        (draft) => {
          setPendingStudioUserMsg(null);
          setLiveStudioText('');
          setLiveStudioReasoning('');
          onToast(
            draft.status === 'validated'
              ? l(
                  `✅ 迭代修改已通过全链路沙箱校验（v${draft.revisions?.length ?? 1}）`,
                  `✅ Refinement passed full sandbox verification (v${draft.revisions?.length ?? 1})`
                )
              : l(
                  '迭代已写入源码，但仍有待修复的校验错误',
                  'Changes written to source code, but validation errors remain'
                ),
            draft.status === 'validated' ? 'info' : 'error'
          );
        }
      );
    } finally {
      setPendingStudioUserMsg(null);
    }
  };

  const handleRevertRevision = async (version: number) => {
    if (!activeDraft || studioBusy) return;
    setStudioBusy(true);
    try {
      const res = await apiRequest<{ draft: Draft }>(
        `/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/revert`,
        { method: 'POST', body: { version } }
      );
      setActiveDraft(res.draft);
      upsertDraftInList(res.draft);
      onToast(
        l(
          `已回退至版本 v${version} 并重新完成沙箱校验`,
          `Reverted to v${version} and re-verified in sandbox`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setStudioBusy(false);
    }
  };

  const handleRevalidateDraft = async () => {
    if (!activeDraft) return;
    setStudioBusy(true);
    try {
      const res = await apiRequest<{ draft: Draft }>(
        `/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/validate`,
        { method: 'POST', body: { sourceCode: activeDraft.sourceCode } }
      );
      setActiveDraft(res.draft);
      upsertDraftInList(res.draft);
      onToast(
        res.draft.status === 'validated'
          ? l(
              '✅ VM 编译、运行时 Dry-Run 与安全扫描全部通过',
              '✅ VM compile, runtime Dry-Run & security scan all passed'
            )
          : l(
              '发现语法、运行时或安全问题，可点击「AI 自动修复」',
              'Found syntax, runtime, or security issues — try "AI Auto-Fix"'
            ),
        res.draft.status === 'validated' ? 'info' : 'error'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setStudioBusy(false);
    }
  };

  const handlePublishDraft = async () => {
    if (!activeDraft) return;
    setStudioBusy(true);
    try {
      const res = await apiRequest<{
        draft: Draft;
        record: { manifest: { id: string; name: string; ui: { navItems: Array<{ route: string }> } } };
      }>(`/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/publish`, {
        method: 'POST',
        body: {},
      });
      setActiveDraft(res.draft);
      onRefresh();
      onToast(
        l(
          `新插件「${res.record.manifest.name}」已热安装上线！正在跳转...`,
          `Plugin "${res.record.manifest.name}" hot-installed! Redirecting...`
        )
      );
      const route = res.record.manifest.ui.navItems[0]?.route;
      if (route) {
        setTimeout(() => onNavigate(route), 350);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setStudioBusy(false);
    }
  };

  const handlePublishToHub = async () => {
    if (!activeDraft) return;
    setStudioBusy(true);
    try {
      await apiRequest(`/api/studio/drafts/${encodeURIComponent(activeDraft.draftId)}/publish-hub`, {
        method: 'POST',
        body: { visibility: 'public-free' },
      });
      onToast(
        l(
          '🎉 插件已通过 Hub 安全扫描并完成 Ed25519 签名公开发布！',
          '🎉 Plugin passed Hub security scan and published with Ed25519 signature!'
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setStudioBusy(false);
    }
  };

  const [testingModelId, setTestingModelId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; latencyMs: number; endpoint: string; reply?: string; error?: string }>
  >({});

  const handleTestModel = async (modelId: string) => {
    setTestingModelId(modelId);
    try {
      const res = await apiRequest<{
        ok: boolean;
        latencyMs: number;
        endpoint: string;
        reply?: string;
        error?: string;
      }>(`/api/harness/models/${encodeURIComponent(modelId)}/test`, { method: 'POST' });
      setTestResults((prev) => ({ ...prev, [modelId]: res }));
      onToast(
        res.ok
          ? l(
              `✅ 连通测试成功（${res.latencyMs}ms）：${res.reply ?? 'OK'}`,
              `✅ Connection test passed (${res.latencyMs}ms): ${res.reply ?? 'OK'}`
            )
          : l(
              `❌ 连通失败：${res.error ?? '未知错误'}`,
              `❌ Connection failed: ${res.error ?? 'Unknown error'}`
            ),
        res.ok ? 'info' : 'error'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setTestingModelId(null);
    }
  };

  const handleDeleteModel = async (modelId: string) => {
    try {
      await apiRequest(`/api/harness/models/${encodeURIComponent(modelId)}`, { method: 'DELETE' });
      onRefresh();
      onToast(l(`已删除模型配置 ${modelId}`, `Deleted model config ${modelId}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDiscoverModels = async () => {
    setDiscoverBusy(true);
    try {
      const res = await apiRequest<{ endpoint: string; models: string[] }>(
        '/api/harness/models/discover',
        {
          method: 'POST',
          body: {
            provider: modelForm.provider,
            baseUrl: modelForm.baseUrl,
            apiKey: modelForm.apiKey || undefined,
            existingModelId: modelForm.id,
          },
        }
      );
      setDiscoveredModels(res.models);
      onToast(
        l(
          `已从 ${res.endpoint} 拉取到 ${res.models.length} 个可用模型`,
          `Discovered ${res.models.length} model(s) from ${res.endpoint}`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setDiscoverBusy(false);
    }
  };

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/harness/models', { method: 'POST', body: modelForm });
      setSelectedModelId(modelForm.id);
      onRefresh();
      onToast(
        l(
          '模型配置已保存（API Key 已通过 AES-256-GCM 加密存入内核 Secret Vault）',
          'Model configuration saved (API key encrypted with AES-256-GCM in Secret Vault)'
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Top Tabs */}
      <div className="px-4 md:px-6 py-3 border-b border-slate-800 bg-slate-900/40 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Bot className="w-5 h-5 text-indigo-400 shrink-0" />
          <h2 className="text-base font-bold text-white truncate">
            {l('内置 AI 助手 & 插件工坊', 'Built-In AI Studio & Plugin Builder')}
          </h2>
        </div>
        <div className="flex flex-wrap rounded-lg bg-slate-900 border border-slate-800 p-1 max-w-full">
          {[
            { id: 'agent', label: l('Workspace AI 助手', 'Workspace Agent'), icon: Bot },
            { id: 'studio', label: l('Plugin Studio（AI 写插件）', 'Plugin Studio'), icon: Code2 },
            { id: 'models', label: l('模型网关与 DLP 策略', 'Models & DLP'), icon: Cpu },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id as 'agent' | 'studio' | 'models')}
              className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                tab === t.id ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <t.icon className="w-3.5 h-3.5 shrink-0" /> {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: WORKSPACE AGENT */}
      {tab === 'agent' && (
        <div className="flex-1 flex overflow-hidden">
          <div className="flex-1 flex flex-col min-w-0">
            <div ref={chatScrollRef} className="flex-1 overflow-y-auto p-5 space-y-4">
              {chatLogs.length === 0 && (
                <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
                  <div className="text-sm font-semibold text-white">
                    {l(
                      '模型中立的插件化 Agent Harness（自动发现全部已授权业务插件工具）',
                      'Model-Agnostic Plugin Agent Harness (auto-discovers all authorized plugin tools)'
                    )}
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    {l(
                      'AI 严格继承当前登录用户权限；遇到 critical 高危动作（如批准报销/删数据）时，内核强制拦截并要求人类点击确认。点下面快捷指令立即体验：',
                      'AI strictly inherits the signed-in user permissions. Critical actions (e.g. approving expenses or deleting records) are intercepted by the kernel for human-in-the-loop confirmation:'
                    )}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {[
                      l(
                        '帮我发起一笔 4800 元的研发测试服务器采购报销审批',
                        'Submit a $4,800 expense approval for R&D test server procurement'
                      ),
                      l('查一下当前待审批列表', 'List my current pending approvals'),
                      l('批准审批单 latest', 'Approve approval ticket latest'),
                      l(
                        '在群里发消息提醒大家今天下午 3 点架构评审',
                        'Post a reminder in team chat about the 3 PM architecture review today'
                      ),
                    ].map((prompt) => (
                      <button
                        key={prompt}
                        onClick={() => void sendChat(prompt)}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {chatLogs.map((log) => (
                <div
                  key={log.id}
                  className={`group flex ${log.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-2xl rounded-xl px-4 py-3 text-xs leading-relaxed space-y-2 ${
                      log.role === 'user'
                        ? 'bg-indigo-600 text-white whitespace-pre-wrap'
                        : 'bg-slate-900 border border-slate-800 text-slate-200'
                    }`}
                  >
                    {log.role === 'assistant' && (log.modelName || !log.streaming) && (
                      <div className="flex items-center justify-between gap-3 text-[10px] text-slate-500">
                        <span className="inline-flex items-center gap-1.5 font-mono truncate">
                          <Bot className="w-3 h-3 text-indigo-400 shrink-0" />
                          <span className="truncate">{log.modelName || 'AI Harness'}</span>
                          {log.streaming && (
                            <span className="inline-flex items-center gap-1 text-indigo-400">
                              <Loader2 className="w-2.5 h-2.5 animate-spin" />
                              {l('流式输出中', 'Streaming')}
                            </span>
                          )}
                        </span>
                        {!log.streaming && log.content && (
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(log.content);
                              onToast(l('已复制回复内容', 'Copied response'));
                            }}
                            title={l('复制回复', 'Copy')}
                            className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    )}

                    {/* Collapsible Live Reasoning / Thinking Block */}
                    {log.role === 'assistant' && log.reasoning && (
                      <details
                        open={Boolean(log.streaming && !log.content)}
                        className="rounded-lg bg-slate-950/70 border border-slate-800/90 px-3 py-2 text-[11px] text-slate-400"
                      >
                        <summary className="cursor-pointer select-none inline-flex items-center gap-1.5 font-medium text-indigo-300">
                          <Brain className="w-3 h-3" />
                          {log.streaming && !log.content
                            ? l('模型深度思考中...', 'Thinking...')
                            : l('查看模型思考过程', 'Reasoning Process')}
                        </summary>
                        <div className="mt-1.5 whitespace-pre-wrap leading-relaxed text-slate-400 border-t border-slate-800/80 pt-1.5">
                          {log.reasoning}
                          {log.streaming && !log.content && (
                            <span className="inline-block w-1.5 h-3.5 ml-0.5 bg-indigo-400 align-middle animate-pulse" />
                          )}
                        </div>
                      </details>
                    )}

                    {/* Live Tool Execution Badges */}
                    {log.role === 'assistant' && log.toolSteps && log.toolSteps.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {log.toolSteps.map((step, idx) => (
                          <span
                            key={`${step.toolName}-${idx}`}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                              step.status === 'running'
                                ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-300'
                                : step.status === 'executed'
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : step.status === 'pending_approval'
                                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                    : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                            }`}
                          >
                            {step.status === 'running' ? (
                              <Loader2 className="w-2.5 h-2.5 animate-spin" />
                            ) : (
                              <Wrench className="w-2.5 h-2.5" />
                            )}
                            <span>{step.toolName}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Main Message Body with Live Streaming Cursor */}
                    <div className="whitespace-pre-wrap break-words select-text">
                      {log.content ? (
                        <>
                          {log.content}
                          {log.streaming && (
                            <span className="inline-block w-1.5 h-3.5 ml-0.5 bg-indigo-400 align-middle animate-pulse" />
                          )}
                        </>
                      ) : log.streaming && !log.reasoning ? (
                        <span className="inline-flex items-center gap-1.5 text-slate-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                          {l('正在连接模型并实时生成回复...', 'Connecting to model & streaming...')}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}

              {/* Human-in-the-Loop Critical Approval Cards */}
              {approvals.map((tk) => (
                <div
                  key={tk.ticketId}
                  className="max-w-2xl rounded-xl border-2 border-amber-500/60 bg-amber-950/30 p-4 space-y-3 shadow-lg"
                >
                  <div className="flex items-center justify-between gap-2 text-amber-300 font-semibold text-xs flex-wrap">
                    <span className="inline-flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4" />
                      {l(
                        '安全护栏：AI 变更操作等待你的人工确认（执行前自动重验权限）',
                        'Safety Guardrail: AI Action Awaits Your Approval (Re-verifies Permissions Before Execution)'
                      )}
                    </span>
                    {tk.correlationId && (
                      <span className="font-mono text-[10px] text-amber-200/80">
                        {tk.correlationId}
                        {tk.argsHash ? ` · #${tk.argsHash.slice(0, 8)}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-200">{tk.impactPreview?.summary || tk.summary}</div>
                  {tk.impactPreview?.permissionIntersection && tk.impactPreview.permissionIntersection.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {tk.impactPreview.permissionIntersection.map((tag) => (
                        <span
                          key={tag}
                          className="px-1.5 py-0.5 rounded bg-slate-900/90 border border-slate-700 text-[10px] font-mono text-slate-300"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  <pre className="text-[11px] bg-slate-950/80 rounded-lg p-2.5 text-slate-300 overflow-x-auto">
                    {JSON.stringify(tk.args, null, 2)}
                  </pre>
                  <div className="flex gap-2">
                    <button
                      onClick={() => void resolveTicket(tk.ticketId, 'approve', tk.argsHash)}
                      className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                    >
                      {l('确认放行执行（一次性票据）', 'Approve & Execute (One-Time Ticket)')}
                    </button>
                    <button
                      onClick={() => void resolveTicket(tk.ticketId, 'reject', tk.argsHash)}
                      className="px-3.5 py-1.5 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
                    >
                      {l('拒绝拦截', 'Reject & Block')}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendChat();
              }}
              className="p-3 sm:p-4 border-t border-slate-800 bg-slate-900/40 flex flex-wrap sm:flex-nowrap gap-2"
            >
              <select
                value={selectedModelId}
                onChange={(e) => setSelectedModelId(e.target.value)}
                className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-200 max-w-full sm:max-w-[190px] min-w-0 shrink-0"
              >
                {bootstrap.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <input
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onCompositionStart={() => {
                  chatComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  chatComposingRef.current = false;
                  chatLastCompEndRef.current = performance.now();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const justFinishedIme = performance.now() - chatLastCompEndRef.current < 80;
                    if (
                      e.repeat ||
                      chatComposingRef.current ||
                      e.nativeEvent.isComposing ||
                      e.nativeEvent.keyCode === 229 ||
                      justFinishedIme
                    ) {
                      e.preventDefault();
                    }
                  }
                }}
                disabled={chatBusy}
                placeholder={l('向 AI 助手下达跨插件业务指令...', 'Give the AI assistant a cross-plugin instruction...')}
                className="flex-1 min-w-[160px] rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2 text-xs text-white"
              />
              {chatBusy ? (
                <button
                  type="button"
                  onClick={stopStreaming}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <Square className="w-3 h-3 fill-current" /> {l('停止', 'Stop')}
                </button>
              ) : (
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" /> {l('发送', 'Send')}
                </button>
              )}
            </form>
          </div>

          {/* Discovered Tools Panel */}
          <div className="w-68 border-l border-slate-800 bg-slate-900/40 p-4 overflow-y-auto space-y-3 hidden xl:block shrink-0">
            <div className="text-xs font-semibold text-slate-300">
              {l('当前角色已发现的插件工具', 'Discovered Plugin Tools')} ({bootstrap.tools.length})
            </div>
            {bootstrap.tools.map((t) => (
              <div
                key={t.fullName}
                className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-indigo-300 truncate">{t.name}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                      t.riskLevel === 'critical'
                        ? 'bg-rose-500/20 text-rose-300'
                        : t.riskLevel === 'write'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {t.riskLevel}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400">{t.description}</div>
                <div className="text-[10px] text-slate-600 font-mono">{t.pluginId}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: PLUGIN STUDIO (Coding-Agent Split-Pane IDE) */}
      {tab === 'studio' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* Studio Top Control Bar */}
          <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-900/50 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                Coding-Agent Plugin Studio
              </span>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('/studio')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-[11px] font-semibold text-white cursor-pointer"
                >
                  ✨ {l('打开全新零代码插件工坊（真预览 · 本机数据联调）→', 'Open New Zero-Code Plugin Studio →')}
                </button>
              )}
              <select
                value={selectedModelId}
                onChange={(e) => setSelectedModelId(e.target.value)}
                disabled={studioBusy}
                title={l('选择用于编写与自动修复插件代码的模型', 'Select model for plugin authoring and auto-repair')}
                className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 max-w-[200px]"
              >
                {bootstrap.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              {studioDrafts.length > 0 && (
                <select
                  value={activeDraft?.draftId ?? ''}
                  onChange={(e) => {
                    const found = studioDrafts.find((d) => d.draftId === e.target.value);
                    if (found) {
                      setActiveDraft(found);
                      setLiveStudioSteps([]);
                    }
                  }}
                  disabled={studioBusy}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 max-w-[180px]"
                >
                  <option value="">
                    {l('切换已有草稿', 'Switch Existing Draft')} ({studioDrafts.length})
                  </option>
                  {studioDrafts.map((d) => (
                    <option key={d.draftId} value={d.draftId}>
                      {d.name} (
                      {d.status === 'published'
                        ? l('已上线', 'Published')
                        : d.status === 'validated'
                          ? l('通过', 'Validated')
                          : l('草稿', 'Draft')}
                      )
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={studioBusy}
                onClick={() => {
                  setActiveDraft(null);
                  setLiveStudioSteps([]);
                  setLiveStudioReasoning('');
                  setLiveStudioText('');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer disabled:opacity-40"
              >
                <Plus className="w-3 h-3" /> {l('新建插件', 'New Plugin')}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {studioBusy && (
                <button
                  type="button"
                  onClick={stopStudioStream}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-[11px] font-medium text-white cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" /> {l('停止生成', 'Stop')}
                </button>
              )}
              {activeDraft && (
                <>
                  <button
                    type="button"
                    disabled={
                      studioBusy ||
                      !activeDraft.sandboxCompileOk ||
                      !activeDraft.scanReport?.passed
                    }
                    onClick={() => void handlePublishDraft()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-40"
                  >
                    <Rocket className="w-3.5 h-3.5" />
                    {l('审核并热安装', 'Review & Hot-Install')}
                  </button>
                  <button
                    type="button"
                    disabled={
                      studioBusy ||
                      !activeDraft.sandboxCompileOk ||
                      !activeDraft.scanReport?.passed
                    }
                    onClick={() => void handlePublishToHub()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-[11px] font-medium text-indigo-300 cursor-pointer disabled:opacity-40"
                  >
                    {l('推送 Hub', 'Publish to Hub')}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Main Coding-Agent Split-Pane Workspace */}
          <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
            {/* LEFT PANE: Coding Agent Conversation, Steps Timeline & Iterative Composer */}
            <div className="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col min-h-0 bg-slate-950/35">
              <div
                ref={studioLogRef}
                className="flex-1 overflow-y-auto p-4 space-y-3.5 min-h-[220px]"
              >
                {!activeDraft && liveStudioSteps.length === 0 && !studioBusy && (
                  <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-4 space-y-3">
                    <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                      <Terminal className="w-4 h-4 text-indigo-400" />
                      {l(
                        '像 Coding Agent 一样对话式研发 NebulaLoom 插件',
                        'Build NebulaLoom Plugins Conversationally with a Coding Agent'
                      )}
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      {l(
                        '描述业务需求后，Agent 将自动完成：架构拆解 → 编写隔离沙箱 JS → VM 编译与 Manifest 校验 → 运行时 Dry-Run 冒烟测试 → 静态安全扫描 → 若出错自动多轮自愈修复，并支持持续对话迭代改写。',
                        'Describe your workflow and the Agent will automatically plan architecture → write isolated sandbox JS → compile & verify manifest → run in-memory Dry-Run smoke test → run static security scan → auto-repair errors across turns, with iterative refinement.'
                      )}
                    </p>
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-medium text-slate-400">
                        {l('快速试一试：', 'Try an example:')}
                      </div>
                      {[
                        l(
                          '写一个插件用于归档本机微信推送来的新消息（文字、图片、视频、文件），支持按类型与发送人检索、生成 AI 摘要汇总并设置业务提醒',
                          'Build a plugin to archive incoming local messages (text, images, videos, files), supporting filtering by type and sender, AI summary digests, and follow-up reminders'
                        ),
                        l(
                          '帮我做一个会议室预订与群聊卡片提醒插件，支持按日期、人数筛选和审批状态流转',
                          'Create a meeting room booking plugin with chat card reminders, date/capacity filtering, and approval status workflow'
                        ),
                        l(
                          '帮我做一个固定资产设备领用与归还管理插件，含资产编号、责任人、状态看板和 AI 查询工具',
                          'Create a fixed asset checkout & return tracker plugin with asset tags, assignees, status board, and AI query tools'
                        ),
                      ].map((ex) => (
                        <button
                          key={ex}
                          type="button"
                          onClick={() => setStudioPrompt(ex)}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-300 transition cursor-pointer"
                        >
                          ✨ {ex}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Conversation History */}
                {(activeDraft?.conversation ?? []).map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[92%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed space-y-2 ${
                        msg.role === 'user'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-900 border border-slate-800 text-slate-200'
                      }`}
                    >
                      {msg.reasoning && (
                        <details className="rounded-lg border border-slate-700/80 bg-slate-950/60 px-2.5 py-1.5 text-[11px]">
                          <summary className="cursor-pointer select-none text-indigo-300 font-medium inline-flex items-center gap-1">
                            <Brain className="w-3 h-3" />{' '}
                            {l('查看模型思考过程（已与源码隔离）', 'View Model Reasoning (Isolated from Source Code)')}
                          </summary>
                          <div className="mt-1.5 pt-1.5 border-t border-slate-800 text-slate-400 whitespace-pre-wrap max-h-40 overflow-y-auto font-mono text-[10px]">
                            {msg.reasoning}
                          </div>
                        </details>
                      )}
                      <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                    </div>
                  </div>
                ))}

                {/* Optimistic User Prompt Bubble while Streaming (immediately reflects submitted message!) */}
                {pendingStudioUserMsg && (
                  <div className="flex justify-end">
                    <div className="max-w-[92%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed bg-indigo-600 text-white shadow-sm">
                      <div className="whitespace-pre-wrap break-words">{pendingStudioUserMsg}</div>
                    </div>
                  </div>
                )}

                {/* Live / Recorded Agent Execution Pipeline Steps */}
                {(studioBusy ? liveStudioSteps : activeDraft?.agentSteps ?? []).length > 0 && (
                  <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 space-y-2">
                    <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5">
                        <Terminal className="w-3.5 h-3.5 text-indigo-400" />
                        {l(
                          'Agent 执行轨迹（编译 · Dry-Run · 安全 · 自愈）',
                          'Agent Execution Trace (Compile · Dry-Run · Security · Auto-Heal)'
                        )}
                      </span>
                      {studioBusy && <Loader2 className="w-3 h-3 animate-spin text-indigo-400" />}
                    </div>
                    <div className="space-y-1.5">
                      {(studioBusy ? liveStudioSteps : activeDraft?.agentSteps ?? []).map((st) => (
                        <div
                          key={st.id}
                          className="flex items-start gap-2 text-[11px] leading-snug"
                        >
                          <span className="mt-0.5 shrink-0">
                            {st.status === 'running' ? (
                              <Loader2 className="w-3 h-3 animate-spin text-indigo-400" />
                            ) : st.status === 'ok' ? (
                              <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                            ) : st.status === 'warn' ? (
                              <AlertTriangle className="w-3 h-3 text-amber-400" />
                            ) : (
                              <ShieldAlert className="w-3 h-3 text-rose-400" />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-slate-200">{st.label}</div>
                            {st.detail && (
                              <div className="text-[10px] text-slate-400 font-mono break-all mt-0.5">
                                {st.detail}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Live Streaming Reasoning & Output Box */}
                {studioBusy && (liveStudioReasoning || liveStudioText) && (
                  <div className="rounded-xl border border-indigo-500/30 bg-slate-900/90 p-3 space-y-2 text-[11px]">
                    {liveStudioReasoning && (
                      <details open={!liveStudioText} className="rounded-lg bg-slate-950/70 p-2 border border-slate-800">
                        <summary className="cursor-pointer text-indigo-300 font-medium inline-flex items-center gap-1">
                          <Brain className="w-3 h-3" />{' '}
                          {l('模型实时思考链（不会混入源码）', 'Live Reasoning Chain (Isolated from Source Code)')}
                        </summary>
                        <div className="mt-1.5 text-[10px] font-mono text-slate-400 whitespace-pre-wrap max-h-36 overflow-y-auto">
                          {liveStudioReasoning.slice(-1600)}
                        </div>
                      </details>
                    )}
                    {liveStudioText && (
                      <div className="text-slate-300 font-mono text-[10px] whitespace-pre-wrap max-h-40 overflow-y-auto">
                        {liveStudioText.slice(-1200)}
                        <span className="inline-block w-1.5 h-3 ml-0.5 bg-indigo-400 align-middle animate-pulse" />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Left Pane Bottom Composer (New Plugin OR Iterative Refinement) */}
              <div className="p-3 border-t border-slate-800 bg-slate-900/60 space-y-2 shrink-0">
                {activeDraft && (
                  <div className="flex flex-wrap gap-1.5">
                    {(!activeDraft.sandboxCompileOk || !activeDraft.scanReport?.passed) && (
                      <button
                        type="button"
                        disabled={studioBusy}
                        onClick={() =>
                          void handleRefineDraft(
                            l(
                              '请根据当前 VM 编译 / Dry-Run / 安全扫描报错自动修复所有问题，并确保 render_page 与所有 AI 工具均可正常运行。',
                              'Automatically fix all VM compilation, Dry-Run, and security scan errors, ensuring render_page and all AI tools run cleanly.'
                            )
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-40"
                      >
                        {l('🔧 AI 一键修复报错', '🔧 AI Auto-Fix Errors')}
                      </button>
                    )}
                    {[
                      {
                        label: l('✨ 丰富字段与筛选标签', '✨ Enrich Fields & Filter Tabs'),
                        prompt: l(
                          '请为当前插件增加更贴合实际业务的结构化字段、按状态/类型分类的 tabs 筛选和统计卡片。',
                          'Add richer domain-specific structured fields, status/category filter tabs, and KPI stat cards to this plugin.'
                        ),
                      },
                      {
                        label: l('🤖 增强 AI 分析与汇总工具', '🤖 Enhance AI Analytics & Summary Tool'),
                        prompt: l(
                          '请新增或增强一个 AI 统计汇总与业务提醒工具（在 manifest.ai.tools 与 ctx.tools 中同步注册），并支持一键推送汇总卡片到群聊。',
                          'Add or enhance an AI analytics summary and reminder tool (registered in both manifest.ai.tools and ctx.tools) with 1-click chat summary card publishing.'
                        ),
                      },
                    ].map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        disabled={studioBusy}
                        onClick={() => void handleRefineDraft(chip.prompt)}
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 cursor-pointer disabled:opacity-40"
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                )}

                {!activeDraft ? (
                  <form onSubmit={(e) => void handleGeneratePlugin(e)} className="space-y-2">
                    <textarea
                      rows={3}
                      value={studioPrompt}
                      onChange={(e) => setStudioPrompt(e.target.value)}
                      onCompositionStart={() => {
                        studioComposingRef.current = true;
                      }}
                      onCompositionEnd={() => {
                        studioComposingRef.current = false;
                        studioLastCompEndRef.current = performance.now();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          const justFinishedIme = performance.now() - studioLastCompEndRef.current < 80;
                          if (
                            e.repeat ||
                            studioComposingRef.current ||
                            e.nativeEvent.isComposing ||
                            e.nativeEvent.keyCode === 229 ||
                            justFinishedIme
                          ) {
                            return;
                          }
                          e.preventDefault();
                          void handleGeneratePlugin();
                        }
                      }}
                      disabled={studioBusy}
                      placeholder={l(
                        '详细描述你要构建的插件业务场景、字段、筛选维度和 AI 分析/提醒能力（Enter 发送，Shift+Enter 换行）...',
                        'Describe the plugin use case, fields, filter tabs, and AI analytics (Enter to send, Shift+Enter for newline)...'
                      )}
                      className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white resize-none focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="submit"
                      disabled={studioBusy || !studioPrompt.trim()}
                      className="w-full py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {studioBusy ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          {l('Coding Agent 正在生成并验证...', 'Coding Agent generating & verifying...')}
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-3.5 h-3.5" />
                          {l('生成插件并自动沙箱验证', 'Generate Plugin & Verify in Sandbox')}
                        </>
                      )}
                    </button>
                  </form>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleRefineDraft();
                    }}
                    className="flex items-end gap-2"
                  >
                    <textarea
                      rows={2}
                      value={studioRefineInput}
                      onChange={(e) => setStudioRefineInput(e.target.value)}
                      onCompositionStart={() => {
                        studioComposingRef.current = true;
                      }}
                      onCompositionEnd={() => {
                        studioComposingRef.current = false;
                        studioLastCompEndRef.current = performance.now();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          const justFinishedIme = performance.now() - studioLastCompEndRef.current < 80;
                          if (
                            e.repeat ||
                            studioComposingRef.current ||
                            e.nativeEvent.isComposing ||
                            e.nativeEvent.keyCode === 229 ||
                            justFinishedIme
                          ) {
                            return;
                          }
                          e.preventDefault();
                          void handleRefineDraft();
                        }
                      }}
                      disabled={studioBusy}
                      placeholder={l(
                        '继续告诉 Coding Agent 要怎么改（Enter 发送，Shift+Enter 换行）...',
                        'Tell the Coding Agent how to refine it (Enter to send, Shift+Enter for newline)...'
                      )}
                      className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white resize-none focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="submit"
                      disabled={studioBusy || !studioRefineInput.trim()}
                      className="px-3.5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" /> {l('迭代', 'Refine')}
                    </button>
                  </form>
                )}
              </div>
            </div>

            {/* RIGHT PANE: Code Editor / Live A2UI Page Preview / Security & Dry-Run Audit */}
            <div className="lg:col-span-7 flex flex-col min-h-0 overflow-hidden bg-slate-950/20">
              {!activeDraft ? (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-slate-500 space-y-3">
                  <Code2 className="w-10 h-10 text-indigo-500/50" />
                  <div className="text-sm font-medium text-slate-300">
                    {l('在左侧输入需求，启动 Coding Agent 编写插件', 'Enter requirements on the left to launch the Coding Agent')}
                  </div>
                  <p className="text-xs max-w-md text-slate-400">
                    {l(
                      '生成的插件将自动经过 3 道门禁：① VM 沙箱编译与 Manifest 校验 ② 实时内存 Dry-Run 冒烟测试 ③ 静态安全扫描与权限 Diff 审计；出错时自动多轮自愈修复。',
                      'Generated plugins pass 3 automated gates: (1) VM sandbox compile & manifest check, (2) in-memory Dry-Run smoke test, and (3) static security scan & permission diff audit — with multi-turn auto-repair on failure.'
                    )}
                  </p>
                </div>
              ) : (
                <>
                  {/* Right Pane Tabs & Badges */}
                  <div className="px-4 py-2 border-b border-slate-800 bg-slate-900/40 flex flex-wrap items-center justify-between gap-2 shrink-0">
                    <div className="flex items-center gap-1">
                      {[
                        { id: 'code' as const, label: l('源码编辑器', 'Source Code'), icon: Code2 },
                        { id: 'preview' as const, label: l('页面实时预览', 'Live Preview'), icon: Eye },
                        { id: 'audit' as const, label: l('安全与 Dry-Run 报告', 'Security & Dry-Run'), icon: ShieldCheck },
                      ].map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setStudioPaneTab(t.id)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                            studioPaneTab === t.id
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                          }`}
                        >
                          <t.icon className="w-3.5 h-3.5" />
                          {t.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span
                        className={`px-2 py-0.5 rounded-full font-medium border ${
                          activeDraft.status === 'validated' || activeDraft.status === 'published'
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                            : 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                        }`}
                      >
                        {activeDraft.status === 'published'
                          ? l('已热安装上线', 'Hot-Installed')
                          : activeDraft.status === 'validated'
                            ? l(
                                `3 项门禁全部通过 · ${activeDraft.scanReport?.score ?? 100}分`,
                                `All 3 Gates Passed · ${activeDraft.scanReport?.score ?? 100}/100`
                              )
                            : l('校验未通过', 'Validation Failed')}
                      </span>
                      {activeDraft.generationMode && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 font-mono">
                          {activeDraft.generationMode === 'ai'
                            ? l('AI 原生编写', 'AI Authored')
                            : activeDraft.generationMode === 'ai-repaired'
                              ? l(
                                  `AI 自愈修复 (${activeDraft.repairAttempts ?? 1}次)`,
                                  `AI Auto-Repaired (${activeDraft.repairAttempts ?? 1}x)`
                                )
                              : activeDraft.generationMode === 'template-fallback'
                                ? l('领域模板兜底', 'Template Fallback')
                                : l('手动编辑', 'Manual Edit')}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right Pane Tab 1: Code Editor */}
                  {studioPaneTab === 'code' && (
                    <div className="flex-1 flex flex-col min-h-0 p-3.5 space-y-2.5 overflow-hidden">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0">
                        <div className="flex flex-wrap items-center gap-2 text-slate-400 font-mono">
                          <span>{activeDraft.pluginId}.js</span>
                          <span>
                            · {activeDraft.sourceCode.split('\n').length} {l('行', 'lines')}
                          </span>
                          {(activeDraft.revisions?.length ?? 0) > 1 && (
                            <span className="inline-flex items-center gap-1">
                              <History className="w-3 h-3 text-indigo-400" />
                              <select
                                value={activeDraft.revisions?.[activeDraft.revisions.length - 1]?.version ?? 1}
                                onChange={(e) => void handleRevertRevision(Number(e.target.value))}
                                disabled={studioBusy}
                                className="rounded bg-slate-900 border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-200"
                              >
                                {activeDraft.revisions?.map((rev) => (
                                  <option key={rev.version} value={rev.version}>
                                    v{rev.version}: {rev.summary}
                                  </option>
                                ))}
                              </select>
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(activeDraft.sourceCode);
                              onToast(l('已复制插件源码', 'Copied plugin source code'));
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" /> {l('复制', 'Copy')}
                          </button>
                          <button
                            type="button"
                            disabled={studioBusy}
                            onClick={() => void handleRevalidateDraft()}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer disabled:opacity-40"
                          >
                            <RefreshCw className="w-3 h-3" /> {l('重新编译 & Dry-Run', 'Recompile & Dry-Run')}
                          </button>
                          {(!activeDraft.sandboxCompileOk || !activeDraft.scanReport?.passed) && (
                            <button
                              type="button"
                              disabled={studioBusy}
                              onClick={() =>
                                void handleRefineDraft(
                                  l(
                                    '请精确修复当前源码中的 VM 编译、Dry-Run 运行时或安全扫描错误，输出修复后的完整代码。',
                                    'Precisely fix the VM compilation, Dry-Run runtime, or security scan errors in the current source code and output the complete fixed code.'
                                  )
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer disabled:opacity-40"
                            >
                              <RotateCcw className="w-3 h-3" /> {l('AI 自动修复', 'AI Auto-Fix')}
                            </button>
                          )}
                        </div>
                      </div>

                      <textarea
                        value={activeDraft.sourceCode}
                        onChange={(e) =>
                          setActiveDraft({ ...activeDraft, sourceCode: e.target.value })
                        }
                        spellCheck={false}
                        className="flex-1 min-h-[280px] w-full rounded-xl bg-slate-950 border border-slate-800 p-3 font-mono text-[11px] text-emerald-300 leading-relaxed resize-none focus:outline-none focus:border-indigo-500"
                      />

                      {activeDraft.sandboxError && (
                        <div className="rounded-lg bg-rose-950/70 border border-rose-500/40 px-3 py-2 text-[11px] text-rose-300 font-mono whitespace-pre-wrap max-h-28 overflow-y-auto shrink-0">
                          {activeDraft.sandboxError}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Right Pane Tab 2: Live A2UI Dry-Run Page Preview */}
                  {studioPaneTab === 'preview' && (
                    <div className="flex-1 overflow-y-auto p-4 space-y-4">
                      {activeDraft.dryRunReport?.renderPagePreview ? (
                        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-4">
                          <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-800">
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-bold text-white">
                                  {activeDraft.dryRunReport.renderPagePreview.title || activeDraft.name}
                                </span>
                                {activeDraft.dryRunReport.renderPagePreview.badge && (
                                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                                    {activeDraft.dryRunReport.renderPagePreview.badge}
                                  </span>
                                )}
                              </div>
                              {activeDraft.dryRunReport.renderPagePreview.subtitle && (
                                <p className="text-xs text-slate-400 mt-1">
                                  {activeDraft.dryRunReport.renderPagePreview.subtitle}
                                </p>
                              )}
                            </div>
                            <span className="text-[10px] px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono">
                              {l('Dry-Run 实时渲染预览', 'Dry-Run Live Preview')}
                            </span>
                          </div>

                          {/* Preview Stats */}
                          {(activeDraft.dryRunReport.renderPagePreview.stats?.length ?? 0) > 0 && (
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                              {activeDraft.dryRunReport.renderPagePreview.stats!.map((st, idx) => (
                                <div
                                  key={idx}
                                  className="rounded-xl bg-slate-950/70 border border-slate-800 p-3"
                                >
                                  <div className="text-[11px] text-slate-400">{st.label}</div>
                                  <div className="text-lg font-bold text-white mt-0.5">
                                    {st.value}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Preview Tabs & Search */}
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap gap-1.5">
                              {(activeDraft.dryRunReport.renderPagePreview.tabs ?? []).map((tb) => (
                                <span
                                  key={tb.id}
                                  className={`px-2.5 py-1 rounded-lg text-[11px] border ${
                                    tb.id === 'all'
                                      ? 'bg-indigo-600 text-white border-indigo-500'
                                      : 'bg-slate-950/70 text-slate-300 border-slate-800'
                                  }`}
                                >
                                  {tb.label} ({tb.count ?? 0})
                                </span>
                              ))}
                            </div>
                            {activeDraft.dryRunReport.renderPagePreview.searchable && (
                              <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-400">
                                🔍 {activeDraft.dryRunReport.renderPagePreview.searchPlaceholder || l('全文搜索...', 'Search...')}
                              </span>
                            )}
                          </div>

                          {/* Preview Create Form Fields */}
                          {activeDraft.dryRunReport.renderPagePreview.createForm && (
                            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-2.5">
                              <div className="text-xs font-semibold text-white">
                                {l('📝 内置新建表单：', '📝 Built-In Create Form: ')}
                                {activeDraft.dryRunReport.renderPagePreview.createForm.title}
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {(activeDraft.dryRunReport.renderPagePreview.createForm.fields ?? []).map(
                                  (f) => (
                                    <div
                                      key={f.name}
                                      className="rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-[11px]"
                                    >
                                      <span className="text-slate-200 font-medium">{f.label}</span>
                                      {f.required && <span className="text-rose-400 ml-0.5">*</span>}
                                      <span className="ml-2 text-[10px] font-mono text-indigo-300">
                                        {f.type}
                                      </span>
                                    </div>
                                  )
                                )}
                              </div>
                            </div>
                          )}

                          {/* Registered Capabilities Summary */}
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px]">
                            <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3 space-y-1">
                              <div className="text-slate-400 font-medium">{l('隔离数据库表', 'Isolated DB Tables')}</div>
                              <div className="font-mono text-emerald-300 break-all">
                                {activeDraft.dryRunReport.tablesCreated.length > 0
                                  ? activeDraft.dryRunReport.tablesCreated.join(', ')
                                  : l('无建表 DDL', 'No DDL tables')}
                              </div>
                            </div>
                            <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3 space-y-1">
                              <div className="text-slate-400 font-medium">
                                {l('已注册 Actions', 'Registered Actions')} ({activeDraft.dryRunReport.registeredActions.length})
                              </div>
                              <div className="font-mono text-indigo-300 break-all">
                                {activeDraft.dryRunReport.registeredActions.join(', ') || '—'}
                              </div>
                            </div>
                            <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3 space-y-1">
                              <div className="text-slate-400 font-medium">
                                {l('已注册 AI 工具', 'Registered AI Tools')} ({activeDraft.dryRunReport.registeredTools.length})
                              </div>
                              <div className="font-mono text-amber-300 break-all">
                                {activeDraft.dryRunReport.registeredTools.join(', ') || '—'}
                              </div>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-6 text-center space-y-2">
                          <div className="text-xs font-semibold text-slate-300">
                            {l(
                              '当前插件尚未通过 render_page Dry-Run 预览',
                              'This plugin has not passed render_page Dry-Run preview yet'
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400">
                            {l(
                              '请先在「源码编辑器」中点击「重新编译 & Dry-Run」或让 Coding Agent 自动修复。',
                              'Open "Source Code" and click "Recompile & Dry-Run", or let the Coding Agent auto-fix it.'
                            )}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Right Pane Tab 3: Security Scan, Dry-Run Report & Publish */}
                  {studioPaneTab === 'audit' && (
                    <div className="flex-1 overflow-y-auto p-4 space-y-4">
                      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
                        <div className="text-xs font-semibold text-white">
                          {l('三道安全与运行时门禁报告', '3-Gate Security & Runtime Report')}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                          <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3">
                            <div className="text-[11px] text-slate-400">
                              {l('1. VM 沙箱编译', '1. VM Sandbox Compile')}
                            </div>
                            <div
                              className={`font-semibold mt-1 ${
                                activeDraft.sandboxCompileOk ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {activeDraft.sandboxCompileOk ? l('✅ 通过', '✅ Passed') : l('❌ 失败', '❌ Failed')}
                            </div>
                          </div>
                          <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3">
                            <div className="text-[11px] text-slate-400">
                              {l('2. 运行时 Dry-Run', '2. Runtime Dry-Run')}
                            </div>
                            <div
                              className={`font-semibold mt-1 ${
                                activeDraft.dryRunReport?.ok ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {activeDraft.dryRunReport?.ok
                                ? `✅ ${activeDraft.dryRunReport.registeredActions.length} Actions`
                                : l('❌ 未通过', '❌ Failed')}
                            </div>
                          </div>
                          <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3">
                            <div className="text-[11px] text-slate-400">
                              {l('3. 静态安全评分', '3. Static Security Score')}
                            </div>
                            <div
                              className={`font-bold mt-1 ${
                                activeDraft.scanReport?.passed ? 'text-emerald-300' : 'text-rose-400'
                              }`}
                            >
                              {activeDraft.scanReport ? `${activeDraft.scanReport.score} / 100` : '—'}
                            </div>
                          </div>
                        </div>

                        {activeDraft.sandboxError && (
                          <div className="rounded-lg bg-rose-950/60 border border-rose-500/40 p-2.5 text-[11px] text-rose-300 font-mono whitespace-pre-wrap">
                            {activeDraft.sandboxError}
                          </div>
                        )}

                        {(activeDraft.dryRunReport?.warnings?.length ?? 0) > 0 && (
                          <div className="space-y-1">
                            {activeDraft.dryRunReport!.warnings.map((w, idx) => (
                              <div
                                key={idx}
                                className="text-[11px] rounded bg-amber-950/40 border border-amber-500/30 p-2 text-amber-200"
                              >
                                ⚠️ {w}
                              </div>
                            ))}
                          </div>
                        )}

                        {activeDraft.scanReport &&
                          (activeDraft.scanReport.findings.length === 0 ? (
                            <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                              <ShieldCheck className="w-4 h-4" />{' '}
                              {l(
                                '未发现高危越权或危险代码模式',
                                'No high-risk privilege escalation or unsafe code patterns detected'
                              )}
                            </div>
                          ) : (
                            <div className="space-y-1">
                              {activeDraft.scanReport.findings.map((f, idx) => (
                                <div
                                  key={idx}
                                  className="text-[11px] rounded bg-rose-950/50 border border-rose-500/30 p-2 text-rose-200"
                                >
                                  [{f.ruleId}] {f.message}
                                </div>
                              ))}
                            </div>
                          ))}

                        {activeDraft.permissionDiff && (
                          <div className="pt-2 border-t border-slate-800 space-y-1 text-[11px]">
                            <div className="text-slate-400 font-semibold">
                              {l('权限变更 Diff（需管理员审批）：', 'Permission Diff (Admin Approval Required):')}
                            </div>
                            <div className="text-slate-300">
                              {l('申请权限：', 'Requested Permissions: ')}
                              {activeDraft.permissionDiff.addedPermissions.length > 0
                                ? activeDraft.permissionDiff.addedPermissions.join(', ')
                                : l('无额外敏感权限', 'No extra sensitive permissions')}
                            </div>
                            <div className="text-slate-300">
                              {l('外网域名：', 'Outbound Hosts: ')}
                              {activeDraft.permissionDiff.addedHosts.length > 0
                                ? activeDraft.permissionDiff.addedHosts.join(', ')
                                : l('完全断网（零出站域名）', 'Air-gapped (zero outbound hosts)')}
                            </div>
                          </div>
                        )}

                        {!isServerAdmin && (
                          <div className="rounded-xl bg-indigo-950/60 border border-indigo-500/35 px-3.5 py-2.5 text-xs text-indigo-200">
                            {activeDraft.sandboxCompileOk && activeDraft.scanReport?.passed
                              ? l(
                                  '🎉 沙箱三关校验已全部通过！公开体验服为保护共享实例，禁止将个人草稿热安装到全服；私有部署后可在此一键热上线给全员使用。',
                                  'All 3 sandbox gates passed! Global hot-install is protected on the shared demo instance; self-host NebulaLoom to hot-install for your whole org.'
                                )
                              : l(
                                  '公开体验模式：你可以完整体验 AI 生成插件、多轮迭代、静态安全扫描与沙箱 Dry-Run 试跑（草稿仅自己可见）；全服热安装与推送 Hub 仅限私有部署超管操作。',
                                  'Public sandbox mode: full AI authoring, iterative refinement, security scanning & dry-run are open (drafts are private to you); global hot-install is self-hosted admin only.'
                                )}
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
                          <button
                            type="button"
                            disabled={
                              !isServerAdmin ||
                              studioBusy ||
                              !activeDraft.sandboxCompileOk ||
                              !activeDraft.scanReport?.passed
                            }
                            title={
                              isServerAdmin
                                ? undefined
                                : l('公开体验服保护共享实例，私有部署后可一键热上线', 'Protected in public demo; available on self-hosted instances')
                            }
                            onClick={() => void handlePublishDraft()}
                            className="py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Rocket className="w-4 h-4" />
                            {isServerAdmin
                              ? l('审核通过并热安装到当前工作台', 'Approve & Hot-Install to Workspace')
                              : l('热安装到工作台（私有部署可用）', 'Hot-Install (Self-Hosted Only)')}
                          </button>
                          <button
                            type="button"
                            disabled={
                              !isServerAdmin ||
                              studioBusy ||
                              !activeDraft.sandboxCompileOk ||
                              !activeDraft.scanReport?.passed
                            }
                            onClick={() => void handlePublishToHub()}
                            className="py-2.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-xs font-semibold text-indigo-300 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            {isServerAdmin
                              ? l('一键推送发布到中心插件市场 (Hub)', 'Publish to Central Plugin Hub')
                              : l('推送至中心市场（私有部署可用）', 'Publish to Hub (Self-Hosted Only)')}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: MODEL GATEWAY */}
      {tab === 'models' && (
        <div className="flex-1 overflow-y-auto p-6 max-w-4xl mx-auto w-full space-y-5">
          {!isServerAdmin && (
            <div className="rounded-xl border border-indigo-500/35 bg-indigo-950/50 px-4 py-3 text-xs text-indigo-200 leading-relaxed">
              {isWorkspaceAdmin
                ? l(
                    '组织专属模型网关（BYOK）：你可以为当前组织独立接入 DeepSeek / OpenAI / Anthropic / 本地 Ollama，API Key 经 AES-256-GCM 按组织隔离加密托管，其他组织不可见、不可调用；全服共享模型保持只读兜底。',
                    'Workspace BYOK Model Gateway: connect your own DeepSeek / OpenAI / Anthropic / Ollama API keys exclusively for this workspace (AES-256-GCM isolated from all other workspaces). Global fallback models remain read-only.'
                  )
                : l(
                    '已预配共享模型网关供使用；如需接入组织专属 DeepSeek / OpenAI / Anthropic 密钥，请联系组织管理员配置。',
                    'Shared fallback models are ready to use; ask your workspace admin to connect custom workspace BYOK keys.'
                  )}
            </div>
          )}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <div className="text-sm font-semibold text-white">
              {l('已配置的模型列表（模型中立网关）', 'Configured Models (Model-Agnostic Gateway)')}
            </div>
            <div className="space-y-2">
              {bootstrap.models.map((m) => {
                const tr = testResults[m.id];
                const isWorkspaceOwned = m.scope === 'workspace' || (Boolean(m.workspaceId) && m.workspaceId !== '__global__');
                const canManageThisModel = isServerAdmin || (isWorkspaceAdmin && isWorkspaceOwned);
                return (
                  <div
                    key={m.id}
                    className="rounded-lg bg-slate-950/70 border border-slate-800 px-3 py-2.5 text-xs space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-white flex flex-wrap items-center gap-1.5">
                          <span>{m.name}</span>
                          {isWorkspaceOwned ? (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px]">
                              {l('本组织 BYOK', 'Workspace BYOK')}
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 text-[10px]">
                              {l('全服共享', 'Global')}
                            </span>
                          )}
                          {m.isDefault && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 text-[10px]">
                              {l('默认', 'Default')}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          id={m.id} · provider={m.provider} · model={m.model}
                          {m.baseUrl ? ` · url=${m.baseUrl}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-emerald-400 inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {m.hasApiKey ? l('密钥已加密', 'Key Encrypted') : l('无需密钥', 'No Key Needed')}
                        </span>
                        {canManageThisModel && (
                          <button
                            type="button"
                            disabled={testingModelId !== null}
                            onClick={() => void handleTestModel(m.id)}
                            className="px-2.5 py-1 rounded bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-indigo-200 text-[11px] cursor-pointer disabled:opacity-50"
                          >
                            {testingModelId === m.id ? l('测试中...', 'Testing...') : l('测试连接', 'Test')}
                          </button>
                        )}
                        {canManageThisModel && m.id !== 'builtin-demo' && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                setModelForm({
                                  id: m.id,
                                  name: m.name,
                                  provider: m.provider,
                                  baseUrl: m.baseUrl ?? '',
                                  model: m.model,
                                  apiKey: '',
                                  isDefault: Boolean(m.isDefault),
                                  allowSensitiveData: Boolean(m.allowSensitiveData),
                                })
                              }
                              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] cursor-pointer"
                            >
                              {l('编辑', 'Edit')}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteModel(m.id)}
                              className="px-2 py-1 rounded bg-rose-950/70 hover:bg-rose-900/70 text-rose-300 text-[11px] cursor-pointer"
                            >
                              {l('删除', 'Delete')}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    {tr && (
                      <div
                        className={`rounded px-2.5 py-1.5 text-[11px] font-mono ${
                          tr.ok
                            ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-500/30'
                            : 'bg-rose-950/60 text-rose-300 border border-rose-500/30'
                        }`}
                      >
                        {tr.ok
                          ? l(
                              `✅ 连通成功 (${tr.latencyMs}ms) · ${tr.endpoint} · 响应：${tr.reply}`,
                              `✅ Connected (${tr.latencyMs}ms) · ${tr.endpoint} · Reply: ${tr.reply}`
                            )
                          : l(
                              `❌ 连接失败 (${tr.latencyMs}ms) · ${tr.error}`,
                              `❌ Failed (${tr.latencyMs}ms) · ${tr.error}`
                            )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <form
            onSubmit={handleSaveModel}
            className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-white">
                {l('接入 DeepSeek / OpenAI / Anthropic / 本地 Ollama', 'Connect DeepSeek / OpenAI / Anthropic / Local Ollama')}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setModelForm((prev) => ({
                      ...prev,
                      id: 'deepseek-v4-pro',
                      name: 'DeepSeek V4 Pro',
                      provider: 'deepseek',
                      baseUrl: 'https://api.deepseek.com/v1',
                      model: 'deepseek-v4-pro',
                    }))
                  }
                  className="px-2 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/40 text-[11px] text-indigo-200 cursor-pointer"
                >
                  {l('预设：DeepSeek V4 Pro', 'Preset: DeepSeek V4 Pro')}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setModelForm((prev) => ({
                      ...prev,
                      id: 'deepseek-flash',
                      name: 'DeepSeek Flash',
                      provider: 'deepseek',
                      baseUrl: 'https://api.deepseek.com/v1',
                      model: 'deepseek-flash',
                    }))
                  }
                  className="px-2 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/40 text-[11px] text-indigo-200 cursor-pointer"
                >
                  {l('预设：DeepSeek Flash', 'Preset: DeepSeek Flash')}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                required
                value={modelForm.id}
                onChange={(e) => setModelForm({ ...modelForm, id: e.target.value })}
                placeholder={l('配置 ID (如 deepseek-v4-pro / deepseek-flash)', 'Config ID (e.g. deepseek-v4-pro / deepseek-flash)')}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
              <input
                required
                value={modelForm.name}
                onChange={(e) => setModelForm({ ...modelForm, name: e.target.value })}
                placeholder={l('展示名称', 'Display Name')}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
              <select
                value={modelForm.provider}
                onChange={(e) => {
                  const p = e.target.value;
                  const presets: Record<string, { id: string; name: string; baseUrl: string; model: string }> = {
                    deepseek: {
                      id: 'deepseek-v4-pro',
                      name: 'DeepSeek V4 Pro',
                      baseUrl: 'https://api.deepseek.com/v1',
                      model: 'deepseek-v4-pro',
                    },
                    'openai-compatible': {
                      id: 'openai-compat',
                      name: 'OpenAI Compatible',
                      baseUrl: 'https://api.openai.com/v1',
                      model: 'gpt-4o-mini',
                    },
                    anthropic: {
                      id: 'anthropic-claude',
                      name: 'Anthropic Claude',
                      baseUrl: 'https://api.anthropic.com',
                      model: 'claude-sonnet-4-5',
                    },
                    ollama: {
                      id: 'ollama-local',
                      name: l('本地 Ollama', 'Local Ollama'),
                      baseUrl: 'http://127.0.0.1:11434/v1',
                      model: 'qwen2.5-coder',
                    },
                  };
                  setModelForm({
                    ...modelForm,
                    provider: p,
                    ...(presets[p] ?? {}),
                  });
                }}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              >
                <option value="deepseek">{l('DeepSeek (OpenAI 兼容)', 'DeepSeek (OpenAI-Compatible)')}</option>
                <option value="openai-compatible">
                  {l('OpenAI / vLLM / 通用兼容接口', 'OpenAI / vLLM / Generic Compatible API')}
                </option>
                <option value="anthropic">Anthropic Claude</option>
                <option value="ollama">{l('本地 Ollama（隐私零出网）', 'Local Ollama (Zero Cloud Egress)')}</option>
              </select>
              <input
                required
                value={modelForm.model}
                onChange={(e) => setModelForm({ ...modelForm, model: e.target.value })}
                placeholder={l('模型名 (如 deepseek-v4-pro / deepseek-flash)', 'Model ID (e.g. deepseek-v4-pro / deepseek-flash)')}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
              <input
                value={modelForm.baseUrl}
                onChange={(e) => setModelForm({ ...modelForm, baseUrl: e.target.value })}
                placeholder={l('Base URL (如 https://api.deepseek.com/v1)', 'Base URL (e.g. https://api.deepseek.com/v1)')}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
              <input
                type="password"
                value={modelForm.apiKey}
                onChange={(e) => setModelForm({ ...modelForm, apiKey: e.target.value })}
                placeholder={l(
                  'API Key（留空则保留原已加密密钥，前端永不明文回显）',
                  'API Key (leave blank to keep encrypted key; never shown in plaintext)'
                )}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
            </div>
            {discoveredModels.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] text-slate-400">
                  {l('从接口实时拉取到的可用模型（点击直接填入）：', 'Available models discovered from endpoint (click to fill):')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {discoveredModels.map((mid) => (
                    <button
                      key={mid}
                      type="button"
                      onClick={() => setModelForm((prev) => ({ ...prev, id: mid, name: mid, model: mid }))}
                      className="px-2 py-1 rounded bg-emerald-950/60 hover:bg-emerald-900/60 border border-emerald-500/30 text-[11px] font-mono text-emerald-300 cursor-pointer"
                    >
                      {mid}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={modelForm.allowSensitiveData}
                onChange={(e) => setModelForm({ ...modelForm, allowSensitiveData: e.target.checked })}
              />
              {l(
                '允许该模型接收标记为涉密的企业数据（建议仅对私有/本地 Ollama 模型开启）',
                'Allow this model to receive sensitive enterprise data (recommended only for private / local Ollama models)'
              )}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={!isWorkspaceAdmin}
                title={
                  isWorkspaceAdmin
                    ? undefined
                    : l('仅组织管理员或服务器管理员可接入 AI 模型', 'Workspace or server admin required')
                }
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isServerAdmin
                  ? l('保存并加密存储密钥', 'Save & Encrypt Key')
                  : isWorkspaceAdmin
                    ? l('保存为本组织专属模型 (BYOK)', 'Save Workspace Model (BYOK)')
                    : l('保存配置（需管理员权限）', 'Save Config (Admin Only)')}
              </button>
              <button
                type="button"
                disabled={discoverBusy}
                onClick={() => void handleDiscoverModels()}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer disabled:opacity-50"
              >
                {discoverBusy ? l('拉取中...', 'Discovering...') : l('拉取远程可用模型 (/v1/models)', 'Discover Remote Models (/v1/models)')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
