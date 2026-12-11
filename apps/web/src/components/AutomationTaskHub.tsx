import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Blocks,
  BookOpen,
  Bot,
  Cable,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cpu,
  Database,
  FileText,
  FolderKanban,
  Globe,
  Layers,
  Loader2,
  MessageSquare,
  PanelLeft,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Trash2,
  Webhook,
  Workflow,
  XCircle,
  Zap,
} from 'lucide-react';
import { apiRequest, invokePluginAction } from '../api';
import { useI18n } from '../i18n';

export type HubTriggerType = 'manual' | 'schedule' | 'domain_event' | 'webhook';

export interface HubAutomationStep {
  id: string;
  name: string;
  kind: string;
  config: Record<string, unknown>;
}

export interface HubAutomationFlow {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  enabled: boolean;
  triggerType: HubTriggerType;
  triggerConfig: {
    cronExpr?: string;
    scheduleLabel?: string;
    intervalMs?: number;
    eventPattern?: string;
    requireHmac?: boolean;
    samplePayload?: Record<string, unknown>;
  };
  steps: HubAutomationStep[];
  webhookTokenPreview?: string | null;
  requireHmac: boolean;
  createdById: string;
  createdByName: string;
  runCount: number;
  lastRunAt: string | null;
  lastStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HubAutomationStepLog {
  stepId: string;
  stepName: string;
  kind: string;
  status: 'ok' | 'skipped' | 'waiting_approval' | 'failed';
  durationMs: number;
  output?: unknown;
  logs?: string[];
  error?: string;
}

export interface HubAutomationRunRecord {
  id: string;
  flowId: string;
  flowName: string;
  triggerSource: string;
  status: string;
  triggerPayload: Record<string, unknown>;
  stepLogs: HubAutomationStepLog[];
  finalOutput?: unknown;
  errorMessage?: string | null;
  durationMs: number;
  actorName: string;
  pendingStepIndex?: number | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface HubRecommendedTask {
  id: string;
  title: string;
  titleEn: string;
  subtitle: string;
  subtitleEn: string;
  category: 'schedule' | 'monitor' | 'collab' | 'webhook';
  scheduleLabel: string;
  scheduleLabelEn: string;
  suggestedPrompt: string;
  suggestedPromptEn: string;
  defaultSkills: string[];
  templateId?: string;
}

export interface HubConnectorInfo {
  id: string;
  name: string;
  nameEn: string;
  kind: 'runtime' | 'plugin' | 'connector';
  active: boolean;
  description: string;
  descriptionEn: string;
}

interface ModelItem {
  id: string;
  name: string;
  provider: string;
  model: string;
  isDefault?: boolean;
}

type HubSection = 'new' | 'scheduled' | 'library' | 'connectors';

const DOW_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DOW_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Client-side live preview of human schedule from a UTC 5-field cron expression */
export function formatFlowScheduleLabel(
  flow: HubAutomationFlow,
  isEn: boolean
): string {
  if (flow.triggerType === 'domain_event') {
    return `${isEn ? 'Event' : '事件'} · ${flow.triggerConfig?.eventPattern || '*'}`;
  }
  if (flow.triggerType === 'webhook') {
    return flow.requireHmac ? 'Webhook (HMAC)' : 'Webhook';
  }
  if (flow.triggerType === 'manual') {
    return isEn ? 'Manual / AI' : '手动 / AI 触发';
  }
  if (flow.triggerConfig?.scheduleLabel && !isEn) {
    return flow.triggerConfig.scheduleLabel;
  }
  const cron = flow.triggerConfig?.cronExpr;
  if (!cron) {
    if (flow.triggerConfig?.intervalMs) {
      const sec = Math.round(flow.triggerConfig.intervalMs / 1000);
      return isEn ? `Every ${sec}s` : `每 ${sec} 秒`;
    }
    return isEn ? 'Scheduled' : '定时触发';
  }
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [minP, hrP, domP, monP, dowP] = parts as [string, string, string, string, string];
  if (minP.startsWith('*/') && hrP === '*') {
    return isEn ? `Every ${minP.slice(2)}m` : `每 ${minP.slice(2)} 分钟`;
  }
  if (hrP === '*' && /^\d+$/.test(minP)) {
    return isEn ? `Hourly :${pad2(Number(minP))}` : `每小时 :${pad2(Number(minP))}`;
  }
  if (hrP.startsWith('*/')) {
    return isEn ? `Every ${hrP.slice(2)}h` : `每 ${hrP.slice(2)} 小时`;
  }
  if (/^\d+$/.test(minP) && /^\d+$/.test(hrP) && monP === '*') {
    const tzOffset = -new Date().getTimezoneOffset(); // e.g. +480 in CST
    let total = Number(hrP) * 60 + Number(minP) + tzOffset;
    let delta = 0;
    while (total < 0) {
      total += 1440;
      delta -= 1;
    }
    while (total >= 1440) {
      total -= 1440;
      delta += 1;
    }
    const tStr = `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
    if (domP !== '*' && dowP === '*') {
      return isEn ? `Monthly Day ${domP} ${tStr}` : `每月 ${domP} 日 ${tStr}`;
    }
    if (dowP === '*') return isEn ? `Daily ${tStr}` : `每天 ${tStr}`;
    if (dowP === '1-5' && delta === 0) return isEn ? `Weekdays ${tStr}` : `工作日 ${tStr}`;
    if (/^\d$/.test(dowP)) {
      const d = (Number(dowP) + delta + 7) % 7;
      return isEn ? `Every ${DOW_EN[d]} ${tStr}` : `每${DOW_ZH[d]} ${tStr}`;
    }
  }
  return cron;
}

/** Lightweight client-side detector to show live parsed time chip as user types */
function detectPromptScheduleHint(prompt: string, isEn: boolean): string | null {
  const p = prompt.trim();
  if (!p) return null;
  const minM = p.match(/(?:每隔?\s*|every\s+)(\d{1,2})\s*(?:分钟|分|mins?|minutes?)/i);
  if (minM) return isEn ? `Every ${minM[1]} min` : `每 ${minM[1]} 分钟`;
  const hrM = p.match(/(?:每隔?\s*|every\s+)(\d{1,2})?\s*(?:个小时|小时|hours?|hrs?)/i);
  if (hrM) {
    const h = hrM[1] || '1';
    return h === '1'
      ? isEn
        ? 'Every hour'
        : '每小时'
      : isEn
        ? `Every ${h} hours`
        : `每 ${h} 小时`;
  }
  const timeMatch =
    p.match(/(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|晚间)?\s*(\d{1,2})\s*(?:点|时)(?:\s*(半|(\d{1,2})\s*分?))?/) ||
    p.match(/([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)/) ||
    p.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  let timeLabel = '';
  if (timeMatch) {
    if (p.includes(':') || p.includes('：')) {
      const m2 = p.match(/([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)/);
      if (m2) timeLabel = `${pad2(Number(m2[1]))}:${m2[2]}`;
    }
    if (!timeLabel && /am|pm/i.test(timeMatch[0])) {
      let h = Number(timeMatch[1]);
      const mm = timeMatch[2] ? Number(timeMatch[2]) : 0;
      const ap = String(timeMatch[3] || '').toLowerCase();
      if (ap === 'pm' && h < 12) h += 12;
      if (ap === 'am' && h === 12) h = 0;
      timeLabel = `${pad2(h)}:${pad2(mm)}`;
    }
    if (!timeLabel) {
      const period = timeMatch[1] || '';
      let h = Number(timeMatch[2]);
      if ((period === '下午' || period === '傍晚' || period === '晚上' || period === '晚间') && h < 12) h += 12;
      if (period === '中午' && h < 11) h += 12;
      const mm = timeMatch[3] === '半' ? 30 : timeMatch[4] ? Number(timeMatch[4]) : 0;
      if (!Number.isNaN(h)) timeLabel = `${pad2(Math.min(23, h))}:${pad2(Math.min(59, mm))}`;
    }
  }
  const zhWeekly = p.match(/每(?:个)?(?:周|星期)([一二三四五六日天])/);
  if (zhWeekly) {
    const zhDayEn: Record<string, string> = {
      '一': 'Mon',
      '二': 'Tue',
      '三': 'Wed',
      '四': 'Thu',
      '五': 'Fri',
      '六': 'Sat',
      '日': 'Sun',
      '天': 'Sun',
    };
    return isEn
      ? `Every ${zhDayEn[zhWeekly[1]!] ?? zhWeekly[1]} ${timeLabel || '09:00'}`
      : `每周${zhWeekly[1]} ${timeLabel || '09:00'}`;
  }
  if (/工作日|weekday/i.test(p)) return isEn ? `Weekdays ${timeLabel || '09:00'}` : `工作日 ${timeLabel || '09:00'}`;
  const monthly = p.match(/每月\s*(\d{1,2})\s*[号日]/);
  if (monthly) return isEn ? `Monthly Day ${monthly[1]} ${timeLabel || '09:00'}` : `每月 ${monthly[1]} 日 ${timeLabel || '09:00'}`;
  if (/每天|每日|daily|every\s*day/i.test(p)) return isEn ? `Daily ${timeLabel || '09:00'}` : `每天 ${timeLabel || '09:00'}`;
  const enWeekly = p.match(/every\s+(mon|tue|wed|thu|fri|sat|sun)\w*/i);
  if (enWeekly) {
    const enDayKey = enWeekly[1]!.toLowerCase();
    const enDayZh: Record<string, string> = {
      sun: '周日',
      mon: '周一',
      tue: '周二',
      wed: '周三',
      thu: '周四',
      fri: '周五',
      sat: '周六',
    };
    const enDayCap = enDayKey.charAt(0).toUpperCase() + enDayKey.slice(1);
    return isEn
      ? `Every ${enDayCap} ${timeLabel || '09:00'}`
      : `每${enDayZh[enDayKey] ?? enDayCap} ${timeLabel || '09:00'}`;
  }
  if (/定时|周报|早报|晚报|日报/i.test(p)) return isEn ? `Scheduled ${timeLabel || '09:00'}` : `定时 ${timeLabel || '09:00'}`;
  return null;
}

function extractReadableOutput(run: HubAutomationRunRecord): string {
  // Prefer AI text or script markdown/summary from step logs
  for (let i = run.stepLogs.length - 1; i >= 0; i--) {
    const out = run.stepLogs[i]?.output;
    if (out && typeof out === 'object') {
      const o = out as Record<string, unknown>;
      if (typeof o.text === 'string' && o.text.trim()) return o.text.trim();
      if (typeof o.markdown === 'string' && o.markdown.trim()) return o.markdown.trim();
      if (typeof o.summary === 'string' && o.summary.trim()) return o.summary.trim();
    }
  }
  if (run.finalOutput && typeof run.finalOutput === 'object') {
    const o = run.finalOutput as Record<string, unknown>;
    if (typeof o.text === 'string' && o.text.trim()) return o.text.trim();
    if (typeof o.markdown === 'string' && o.markdown.trim()) return o.markdown.trim();
    if (typeof o.summary === 'string' && o.summary.trim()) return o.summary.trim();
  }
  if (run.errorMessage) return run.errorMessage;
  return JSON.stringify(run.finalOutput ?? {}, null, 2);
}

const SCHEDULE_QUICK_CHIPS = [
  { zh: '【每个工作日早上 9 点】', en: '[every weekday at 9am] ', labelZh: '工作日 09:00', labelEn: 'Weekdays 09:00' },
  { zh: '【每天早上 8 点半】', en: '[every day at 8:30am] ', labelZh: '每天 08:30', labelEn: 'Daily 08:30' },
  { zh: '【每周五下午 6 点】', en: '[every Friday at 6pm] ', labelZh: '每周五 18:00', labelEn: 'Fri 18:00' },
  { zh: '【每周五晚上 8 点】', en: '[every Friday at 8pm] ', labelZh: '每周五 20:00', labelEn: 'Fri 20:00' },
  { zh: '【每小时】', en: '[every hour] ', labelZh: '每小时', labelEn: 'Hourly' },
];

const SKILL_OPTIONS = [
  { id: 'tasks', zh: '协同待办', en: 'Tasks', icon: FolderKanban },
  { id: 'docs', zh: '知识库归档', en: 'Docs Archive', icon: FileText },
  { id: 'im', zh: '群聊播报', en: 'Chat Card', icon: MessageSquare },
  { id: 'http', zh: '联网请求', en: 'HTTP Fetch', icon: Globe },
  { id: 'approval', zh: '人工确认', en: 'HITL Gate', icon: ShieldCheck },
];

export function AutomationTaskHub({
  flows,
  recommendedTasks,
  channels,
  canManage,
  loading,
  selectedFlowId,
  runs,
  flowKvState,
  onSelectFlow,
  onRefresh,
  onToggleFlow,
  onRunFlow,
  onDeleteFlow,
  onRespondApproval,
  onOpenStudio,
  onCreateFromTemplateId,
  onCreateBlankInStudio,
  onFlowCreated,
  onToast,
}: {
  flows: HubAutomationFlow[];
  recommendedTasks: HubRecommendedTask[];
  channels: Array<{ id: string; name: string }>;
  canManage: boolean;
  loading: boolean;
  selectedFlowId: string | null;
  runs: HubAutomationRunRecord[];
  flowKvState: Record<string, unknown>;
  onSelectFlow: (flowId: string) => Promise<void>;
  onRefresh: (keepId?: string | null) => Promise<void>;
  onToggleFlow: (flow: HubAutomationFlow) => Promise<void>;
  onRunFlow: (flowId: string, dryRun: boolean) => Promise<void>;
  onDeleteFlow: (flow: HubAutomationFlow) => Promise<void>;
  onRespondApproval: (runId: string, decision: 'approve' | 'reject') => Promise<void>;
  onOpenStudio: (flowId?: string | null) => void;
  onCreateFromTemplateId: (templateId: string) => Promise<void>;
  onCreateBlankInStudio: () => Promise<void>;
  onFlowCreated: (flow: HubAutomationFlow) => Promise<void>;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, isEn, localizeText } = useI18n();
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 768
  );
  const closeSidebarOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  };
  const [section, setSection] = useState<HubSection>('scheduled');
  const [viewingFlowId, setViewingFlowId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Live models & connectors
  const [models, setModels] = useState<ModelItem[]>([]);
  const [connectors, setConnectors] = useState<HubConnectorInfo[]>([]);
  const [allRuns, setAllRuns] = useState<HubAutomationRunRecord[]>([]);
  const [libraryFilter, setLibraryFilter] = useState<'runs' | 'kv'>('runs');

  // Floating bottom conversational composer state
  const [prompt, setPrompt] = useState('');
  const [useSandbox, setUseSandbox] = useState(true);
  const [useKnowledgeBase, setUseKnowledgeBase] = useState(false);
  const [selectedSkills, setSelectedSkills] = useState<string[]>(['tasks', 'im']);
  const [selectedChannelId, setSelectedChannelId] = useState<string>('chn_general');
  const [triggerOverride, setTriggerOverride] = useState<HubTriggerType | 'auto'>('auto');
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [runningFlowId, setRunningFlowId] = useState<string | null>(null);
  const [openPopover, setOpenPopover] = useState<'plus' | 'skills' | 'connectors' | 'model' | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [mRes, cRes, rRes] = await Promise.all([
          apiRequest<{ models: ModelItem[] }>('/api/harness/models').catch(() => null),
          invokePluginAction<{ connectors: HubConnectorInfo[]; models?: ModelItem[] }>(
            'official.automation',
            'list_connectors'
          ).catch(() => null),
          invokePluginAction<{ runs: HubAutomationRunRecord[] }>('official.automation', 'list_runs', {
            limit: 30,
          }).catch(() => null),
        ]);
        if (cancelled) return;
        const list = mRes?.models ?? cRes?.result?.models ?? [];
        setModels(list);
        const def = list.find((m) => m.isDefault) ?? list[0];
        if (def) setSelectedModelId((cur) => cur || def.id);
        if (cRes?.result?.connectors) setConnectors(cRes.result.connectors);
        if (rRes?.result?.runs) setAllRuns(rRes.result.runs);
      } catch {
        // ignore optional metadata load errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [flows.length, runs.length]);

  useEffect(() => {
    if (channels.length > 0 && !channels.some((c) => c.id === selectedChannelId)) {
      setSelectedChannelId(channels[0]!.id);
    }
  }, [channels, selectedChannelId]);

  const activeViewingFlow = useMemo(
    () => (viewingFlowId ? flows.find((f) => f.id === viewingFlowId) ?? null : null),
    [flows, viewingFlowId]
  );

  const scheduledFlows = useMemo(
    () => flows.filter((f) => f.triggerType === 'schedule'),
    [flows]
  );

  const otherFlows = useMemo(
    () => flows.filter((f) => f.triggerType !== 'schedule'),
    [flows]
  );

  const filteredRecommended = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return recommendedTasks;
    return recommendedTasks.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.titleEn.toLowerCase().includes(q) ||
        r.subtitle.toLowerCase().includes(q) ||
        r.subtitleEn.toLowerCase().includes(q)
    );
  }, [recommendedTasks, searchQuery]);

  const filteredFlows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return flows;
    return flows.filter(
      (f) => f.name.toLowerCase().includes(q) || f.description.toLowerCase().includes(q)
    );
  }, [flows, searchQuery]);

  const liveScheduleHint = useMemo(
    () => detectPromptScheduleHint(prompt, isEn),
    [prompt, isEn]
  );

  const currentModel = useMemo(
    () => models.find((m) => m.id === selectedModelId) ?? models[0] ?? null,
    [models, selectedModelId]
  );

  const toggleSkill = (id: string) => {
    setSelectedSkills((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handlePickRecommended = (rec: HubRecommendedTask) => {
    const text = isEn ? rec.suggestedPromptEn : rec.suggestedPrompt;
    setPrompt(text);
    setUseSandbox(rec.defaultSkills.includes('sandbox'));
    setUseKnowledgeBase(rec.defaultSkills.includes('docs'));
    setSelectedSkills(rec.defaultSkills.filter((s) => s !== 'sandbox'));
    setTriggerOverride(
      rec.category === 'schedule' || rec.category === 'monitor'
        ? 'schedule'
        : rec.category === 'webhook'
          ? 'webhook'
          : 'auto'
    );
    setViewingFlowId(null);
    setSection('scheduled');
    setOpenPopover(null);
    setTimeout(() => {
      textareaRef.current?.focus();
    }, 30);
  };

  const handleOpenFlowDetail = async (flowId: string) => {
    setViewingFlowId(flowId);
    setSection('scheduled');
    await onSelectFlow(flowId);
  };

  const handleSubmitPrompt = async () => {
    const text = prompt.trim();
    if (!text) {
      textareaRef.current?.focus();
      onToast(l('请先输入你想创建的定时任务或自动化描述', 'Describe your scheduled task first'), 'error');
      return;
    }
    if (!canManage) {
      onToast(l('当前账号无创建自动化任务的权限', 'Permission required to create tasks'), 'error');
      return;
    }
    setSubmitting(true);
    setOpenPopover(null);
    try {
      const tzOffset = -new Date().getTimezoneOffset();
      const res = await invokePluginAction<{
        flow?: HubAutomationFlow;
        generatedBy: string;
        parsedSchedule?: { cronExpr: string; zh?: string; en?: string };
      }>('official.automation', 'generate_flow_from_prompt', {
        prompt: text,
        modelId: selectedModelId || undefined,
        useSandbox,
        useKnowledgeBase,
        skills: selectedSkills,
        channelId: selectedChannelId || undefined,
        triggerOverride: triggerOverride === 'auto' ? undefined : triggerOverride,
        timezoneOffsetMinutes: tzOffset,
        autoCreate: true,
      });

      if (res.result.flow) {
        const created = res.result.flow;
        setPrompt('');
        await onFlowCreated(created);
        setViewingFlowId(created.id);
        setSection('scheduled');
        const schedText = res.result.parsedSchedule
          ? isEn
            ? ` (${res.result.parsedSchedule.en || res.result.parsedSchedule.zh || ''})`
            : `（${res.result.parsedSchedule.zh || res.result.parsedSchedule.en || ''}）`
          : '';
        onToast(
          l(
            `已创建并启用任务「${created.name}」${schedText}`,
            `Created & enabled "${created.name}"${schedText}`
          )
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickRun = async (flowId: string, dryRun: boolean) => {
    setRunningFlowId(flowId);
    try {
      await onRunFlow(flowId, dryRun);
      const rRes = await invokePluginAction<{ runs: HubAutomationRunRecord[] }>(
        'official.automation',
        'list_runs',
        { limit: 30 }
      ).catch(() => null);
      if (rRes?.result?.runs) setAllRuns(rRes.result.runs);
    } finally {
      setRunningFlowId(null);
    }
  };

  const renderStatusBadge = (status: string | null | undefined) => {
    if (status === 'succeeded') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
          <CheckCircle2 className="w-3 h-3" /> {l('执行成功', 'Succeeded')}
        </span>
      );
    }
    if (status === 'failed') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-rose-500/15 text-rose-300 border border-rose-500/30">
          <XCircle className="w-3 h-3" /> {l('执行失败', 'Failed')}
        </span>
      );
    }
    if (status === 'waiting_approval') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">
          <ShieldCheck className="w-3 h-3" /> {l('待确认', 'Pending')}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-800 text-slate-400 border border-slate-700/80">
        {l('待触发', 'Ready')}
      </span>
    );
  };

  const activeFlowRuns = useMemo(() => {
    if (!activeViewingFlow) return [];
    if (selectedFlowId === activeViewingFlow.id && runs.length > 0) return runs;
    return allRuns.filter((r) => r.flowId === activeViewingFlow.id);
  }, [activeViewingFlow, selectedFlowId, runs, allRuns]);

  return (
    <div className="h-full flex overflow-hidden bg-slate-950/30 relative">
      {/* Mobile Slide-Over Backdrop */}
      {sidebarOpen && (
        <div
          className="md:hidden fixed inset-0 z-30 bg-black/60 backdrop-blur-xs"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      {/* Left Navigation Sidebar (drawer on < md, docked rail on md+) */}
      {sidebarOpen && (
        <aside className="absolute md:static inset-y-0 left-0 z-40 w-64 max-w-[82vw] xl:w-72 border-r border-slate-800/80 bg-slate-950/98 md:bg-slate-950/70 shadow-2xl md:shadow-none flex flex-col shrink-0">
          {/* Sidebar Header */}
          <div className="px-4 pt-4 pb-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-6 h-6 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shrink-0 shadow-sm">
                <Sparkles className="w-3.5 h-3.5 text-white keep-white" />
              </div>
              <h2 className="text-sm font-bold text-white truncate">
                {l('AI 工作任务', 'Work Tasks')}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => !v);
                if (searchOpen) setSearchQuery('');
              }}
              className={`p-1.5 rounded-lg transition cursor-pointer ${
                searchOpen
                  ? 'bg-indigo-500/20 text-indigo-300'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/80'
              }`}
              title={l('搜索任务或推荐模板', 'Search tasks')}
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          </div>

          {searchOpen && (
            <div className="px-3 pb-2">
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={l('搜索任务或模板...', 'Filter tasks...')}
                className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                autoFocus
              />
            </div>
          )}

          {/* 4 Primary Nav Items */}
          <nav className="px-2.5 py-1 space-y-0.5">
            <button
              type="button"
              onClick={() => {
                setSection('new');
                setViewingFlowId(null);
                closeSidebarOnMobile();
                setTimeout(() => textareaRef.current?.focus(), 40);
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                section === 'new' && !viewingFlowId
                  ? 'bg-slate-800/90 text-white'
                  : 'text-slate-300 hover:bg-slate-900/80 hover:text-white'
              }`}
            >
              <SquarePen className="w-4 h-4 text-indigo-400 shrink-0" />
              <span className="truncate">{l('新工作任务', 'New Work Task')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('scheduled');
                setViewingFlowId(null);
                closeSidebarOnMobile();
              }}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                section === 'scheduled' && !viewingFlowId
                  ? 'bg-slate-800/90 text-white'
                  : 'text-slate-300 hover:bg-slate-900/80 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Clock className="w-4 h-4 text-sky-400 shrink-0" />
                <span className="truncate">{l('定时任务', 'Scheduled Tasks')}</span>
              </span>
              {scheduledFlows.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-sky-500/15 text-sky-300 font-mono">
                  {scheduledFlows.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('library');
                setViewingFlowId(null);
                closeSidebarOnMobile();
              }}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                section === 'library'
                  ? 'bg-slate-800/90 text-white'
                  : 'text-slate-300 hover:bg-slate-900/80 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <BookOpen className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="truncate">{l('资料与执行库', 'Run Library')}</span>
              </span>
              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-sky-500/20 text-sky-300">
                {l('新', 'NEW')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('connectors');
                setViewingFlowId(null);
                closeSidebarOnMobile();
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                section === 'connectors'
                  ? 'bg-slate-800/90 text-white'
                  : 'text-slate-300 hover:bg-slate-900/80 hover:text-white'
              }`}
            >
              <Blocks className="w-4 h-4 text-violet-400 shrink-0" />
              <span className="truncate">{l('技能 · 连接器', 'Skills & Connectors')}</span>
            </button>
          </nav>

          {/* Divider + User Task Lists */}
          <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4 border-t border-slate-800/60 mt-2">
            {/* Active Scheduled Tasks */}
            <div>
              <div className="px-2.5 mb-1.5 text-[11px] font-medium text-slate-500 flex items-center justify-between">
                <span>{l('我的定时任务', 'Scheduled')}</span>
                <span>{scheduledFlows.length}</span>
              </div>
              {scheduledFlows.length === 0 ? (
                <div className="px-2.5 py-2 text-[11px] text-slate-500">
                  {l('点击右侧推荐卡片或直接对话创建', 'Pick a card or type below')}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {filteredFlows
                    .filter((f) => f.triggerType === 'schedule')
                    .map((f) => {
                      const active = viewingFlowId === f.id;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => void handleOpenFlowDetail(f.id)}
                          className={`w-full text-left px-2.5 py-2 rounded-xl transition flex items-center gap-2 cursor-pointer ${
                            active
                              ? 'bg-indigo-500/15 text-white border border-indigo-500/30'
                              : 'text-slate-300 hover:bg-slate-900/80 border border-transparent'
                          }`}
                        >
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              f.enabled ? 'bg-emerald-400' : 'bg-slate-600'
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium truncate">{f.name}</div>
                            <div className="text-[10px] text-slate-500 truncate">
                              {formatFlowScheduleLabel(f, isEn)}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                </div>
              )}
            </div>

            {/* Event / Webhook / Manual Automation Flows */}
            {otherFlows.length > 0 && (
              <div>
                <div className="px-2.5 mb-1.5 text-[11px] font-medium text-slate-500 flex items-center justify-between">
                  <span>{l('事件与自定义流', 'Events & Custom')}</span>
                  <span>{otherFlows.length}</span>
                </div>
                <div className="space-y-0.5">
                  {filteredFlows
                    .filter((f) => f.triggerType !== 'schedule')
                    .map((f) => {
                      const active = viewingFlowId === f.id;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => void handleOpenFlowDetail(f.id)}
                          className={`w-full text-left px-2.5 py-2 rounded-xl transition flex items-center gap-2 cursor-pointer ${
                            active
                              ? 'bg-indigo-500/15 text-white border border-indigo-500/30'
                              : 'text-slate-300 hover:bg-slate-900/80 border border-transparent'
                          }`}
                        >
                          {f.triggerType === 'webhook' ? (
                            <Webhook className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          ) : (
                            <Zap className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium truncate">{f.name}</div>
                            <div className="text-[10px] text-slate-500 truncate">
                              {formatFlowScheduleLabel(f, isEn)}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Sidebar Action: Pipeline Studio */}
          <div className="p-2.5 border-t border-slate-800/80">
            <button
              type="button"
              onClick={() => onOpenStudio(viewingFlowId ?? selectedFlowId)}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800/80 transition cursor-pointer"
            >
              <SlidersHorizontal className="w-4 h-4 text-slate-400" />
              <span>{l('高级可视化编排器', 'Pipeline Studio')}</span>
            </button>
          </div>
        </aside>
      )}

      {/* Main Content Workspace */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-slate-950/20">
        {/* Top Slim Header Bar */}
        <header className="h-13 px-4 md:px-6 border-b border-slate-800/70 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/80 transition cursor-pointer"
              title={l('切换侧边栏', 'Toggle sidebar')}
            >
              <PanelLeft className="w-4 h-4" />
            </button>
            <div className="text-sm font-semibold text-white truncate">
              {activeViewingFlow
                ? activeViewingFlow.name
                : section === 'scheduled'
                  ? l('定时任务', 'Scheduled Tasks')
                  : section === 'new'
                    ? l('新工作任务', 'New Work Task')
                    : section === 'library'
                      ? l('资料与执行库', 'Run Library & Memory')
                      : l('技能 · 连接器', 'Skills & Connectors')}
            </div>
            {activeViewingFlow && (
              <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-sky-500/15 text-sky-300 border border-sky-500/30">
                <Clock className="w-3 h-3" />
                {formatFlowScheduleLabel(activeViewingFlow, isEn)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void onRefresh(viewingFlowId)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/80 transition cursor-pointer"
              title={l('刷新', 'Refresh')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => onOpenStudio(viewingFlowId ?? selectedFlowId)}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700/80 bg-slate-900/70 hover:bg-slate-800 text-xs font-medium text-slate-200 transition cursor-pointer"
            >
              <Workflow className="w-3.5 h-3.5 text-indigo-400" />
              {l('高级编排', 'Studio')}
            </button>
            {canManage && (
              <button
                type="button"
                onClick={() => {
                  if (viewingFlowId || section !== 'scheduled') {
                    setViewingFlowId(null);
                    setSection('scheduled');
                    setTimeout(() => textareaRef.current?.focus(), 40);
                  } else {
                    void onCreateBlankInStudio();
                  }
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-700/80 bg-slate-900/90 hover:bg-slate-800 text-xs font-semibold text-white transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {l('新建', 'New')}
              </button>
            )}
          </div>
        </header>

        {/* Scrollable Middle Area */}
        <div className="flex-1 overflow-y-auto px-4 md:px-8 py-6">
          <div className="max-w-4xl mx-auto space-y-7 pb-6">
            {/* VIEW A: Specific Task Detail & Run Output Feed */}
            {activeViewingFlow ? (
              <div className="space-y-5">
                {/* Task Overview Card */}
                <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-base font-bold text-white">{activeViewingFlow.name}</h3>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                            activeViewingFlow.enabled
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              activeViewingFlow.enabled ? 'bg-emerald-400' : 'bg-slate-500'
                            }`}
                          />
                          {activeViewingFlow.enabled ? l('已启用', 'Active') : l('已暂停', 'Paused')}
                        </span>
                        {renderStatusBadge(activeViewingFlow.lastStatus)}
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        {activeViewingFlow.description || l('由自动化任务引擎驱动执行', 'Automated workflow task')}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {canManage && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleQuickRun(activeViewingFlow.id, true)}
                            disabled={runningFlowId === activeViewingFlow.id}
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {runningFlowId === activeViewingFlow.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Play className="w-3.5 h-3.5 text-sky-400" />
                            )}
                            {l('试跑演练', 'Dry Run')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleQuickRun(activeViewingFlow.id, false)}
                            disabled={runningFlowId === activeViewingFlow.id}
                            className="keep-white px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Zap className="w-3.5 h-3.5" />
                            {l('立即执行', 'Run Now')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void onToggleFlow(activeViewingFlow)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                          >
                            {activeViewingFlow.enabled ? (
                              <>
                                <Pause className="w-3.5 h-3.5" /> {l('暂停', 'Pause')}
                              </>
                            ) : (
                              <>
                                <Play className="w-3.5 h-3.5" /> {l('启用', 'Enable')}
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenStudio(activeViewingFlow.id)}
                            className="px-2.5 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-xs text-indigo-300 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5" />
                            {l('编辑步骤', 'Edit Steps')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void onDeleteFlow(activeViewingFlow).then(() => setViewingFlowId(null));
                            }}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                            title={l('删除任务', 'Delete task')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Step Flow Preview Breadcrumbs */}
                  <div className="pt-2 border-t border-slate-800/80 flex items-center gap-1.5 flex-wrap text-[11px]">
                    <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/30 font-medium">
                      {formatFlowScheduleLabel(activeViewingFlow, isEn)}
                    </span>
                    {activeViewingFlow.steps.map((s) => (
                      <span key={s.id} className="inline-flex items-center gap-1.5 text-slate-400">
                        <span className="text-slate-600">→</span>
                        <span className="px-2 py-0.5 rounded-md bg-slate-800/90 text-slate-200 border border-slate-700/70">
                          {s.name}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Execution History Output Feed */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-slate-400">
                      {l('执行结果记录', 'Execution Output Feed')} ({activeFlowRuns.length})
                    </h4>
                    {Object.keys(flowKvState).length > 0 && (
                      <span className="text-[11px] text-emerald-400 inline-flex items-center gap-1">
                        <Database className="w-3 h-3" />
                        {l(
                          `已记忆 ${Object.keys(flowKvState).length} 项持久状态`,
                          `${Object.keys(flowKvState).length} KV states saved`
                        )}
                      </span>
                    )}
                  </div>

                  {activeFlowRuns.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-8 text-center space-y-2">
                      <Clock className="w-7 h-7 mx-auto text-slate-600" />
                      <div className="text-xs text-slate-400">
                        {l(
                          '尚未产生执行记录。点击上方「试跑演练」或「立即执行」即可查看实时结果。',
                          'No runs yet. Click Dry Run or Run Now above to see output.'
                        )}
                      </div>
                    </div>
                  ) : (
                    activeFlowRuns.map((r) => (
                      <div
                        key={r.id}
                        className="rounded-2xl border border-slate-800/80 bg-slate-900/60 p-4 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2">
                            {renderStatusBadge(r.status)}
                            <span className="text-[11px] text-slate-400">
                              {new Date(r.startedAt).toLocaleString()}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-mono">
                              {r.triggerSource} · {r.durationMs}ms
                            </span>
                          </div>
                          {r.status === 'waiting_approval' && canManage && (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void onRespondApproval(r.id, 'approve')}
                                className="keep-white px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-[11px] font-semibold text-white cursor-pointer"
                              >
                                {l('批准继续', 'Approve')}
                              </button>
                              <button
                                type="button"
                                onClick={() => void onRespondApproval(r.id, 'reject')}
                                className="px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-[11px] text-rose-300 cursor-pointer"
                              >
                                {l('拒绝', 'Reject')}
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="rounded-xl bg-slate-950/70 border border-slate-800/80 p-3.5 text-xs text-slate-200 whitespace-pre-wrap leading-relaxed select-text">
                          {extractReadableOutput(r)}
                        </div>

                        <div className="flex items-center gap-1.5 flex-wrap">
                          {r.stepLogs.map((sl) => (
                            <span
                              key={sl.stepId}
                              className={`text-[10px] px-2 py-0.5 rounded-full border ${
                                sl.status === 'ok'
                                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                                  : sl.status === 'failed'
                                    ? 'bg-rose-500/10 text-rose-300 border-rose-500/25'
                                    : sl.status === 'waiting_approval'
                                      ? 'bg-amber-500/10 text-amber-300 border-amber-500/25'
                                      : 'bg-slate-800 text-slate-400 border-slate-700'
                              }`}
                            >
                              {sl.stepName} · {sl.durationMs}ms
                            </span>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : section === 'library' ? (
              /* VIEW B: Run Output Library & Persistent KV Memory */
              <div className="space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      {l('任务产出资料库与状态记忆', 'Execution Library & KV State')}
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {l(
                        '集中查看各定时任务自动生成的报告、巡检结果与沙箱持久状态。',
                        'Review reports, digests, and saved KV state generated by your tasks.'
                      )}
                    </p>
                  </div>
                  <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setLibraryFilter('runs')}
                      className={`px-3 py-1 rounded-md cursor-pointer ${
                        libraryFilter === 'runs'
                          ? 'bg-indigo-600 text-white keep-white font-semibold'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {l('最近执行产出', 'Recent Outputs')} ({allRuns.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setLibraryFilter('kv')}
                      className={`px-3 py-1 rounded-md cursor-pointer ${
                        libraryFilter === 'kv'
                          ? 'bg-indigo-600 text-white keep-white font-semibold'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {l('活跃任务总览', 'Active Tasks')} ({flows.length})
                    </button>
                  </div>
                </div>

                {libraryFilter === 'runs' ? (
                  allRuns.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-800 p-10 text-center text-xs text-slate-500">
                      {l('还没有任务执行产出，先创建一个定时任务并试跑吧。', 'No task outputs yet.')}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {allRuns.map((r) => (
                        <div
                          key={r.id}
                          onClick={() => void handleOpenFlowDetail(r.flowId)}
                          className="rounded-2xl border border-slate-800/80 bg-slate-900/50 hover:border-indigo-500/40 p-4 space-y-2.5 cursor-pointer transition"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs font-bold text-white truncate">
                                {r.flowName}
                              </span>
                              {renderStatusBadge(r.status)}
                            </div>
                            <span className="text-[11px] text-slate-500 shrink-0">
                              {new Date(r.startedAt).toLocaleString()}
                            </span>
                          </div>
                          <div className="text-xs text-slate-300 line-clamp-3 whitespace-pre-wrap">
                            {extractReadableOutput(r)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {flows.map((f) => (
                      <div
                        key={f.id}
                        onClick={() => void handleOpenFlowDetail(f.id)}
                        className="rounded-2xl border border-slate-800/80 bg-slate-900/50 hover:border-indigo-500/40 p-4 space-y-2 cursor-pointer transition"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-white truncate">{f.name}</span>
                          <span className="text-[11px] text-sky-300 shrink-0">
                            {formatFlowScheduleLabel(f, isEn)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 line-clamp-2">{f.description}</p>
                        <div className="flex items-center justify-between pt-1 text-[11px] text-slate-500">
                          <span>
                            {f.steps.length} {l('步', 'steps')} · {l('已运行', 'Runs')} {f.runCount}
                          </span>
                          {renderStatusBadge(f.lastStatus)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : section === 'connectors' ? (
              /* VIEW C: Live Skills & Connectors Grid */
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-white">
                    {l('可用技能与组织连接器', 'Skills & Organization Connectors')}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {l(
                      '所有已启用的 NebulaLoom 插件与沙箱能力均可直接在定时任务中自由组合调用。',
                      'Every enabled NebulaLoom plugin and sandbox tool can be composed into your tasks.'
                    )}
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {connectors.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-2xl border border-slate-800/80 bg-slate-900/50 p-4 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-500/25 flex items-center justify-center shrink-0">
                              {c.id === 'sandbox' ? (
                                <Cpu className="w-3.5 h-3.5 text-indigo-300" />
                              ) : c.id === 'im' ? (
                                <MessageSquare className="w-3.5 h-3.5 text-sky-300" />
                              ) : c.id === 'docs' ? (
                                <FileText className="w-3.5 h-3.5 text-emerald-300" />
                              ) : c.id === 'tasks' ? (
                                <FolderKanban className="w-3.5 h-3.5 text-amber-300" />
                              ) : c.id === 'openclaw' ? (
                                <Bot className="w-3.5 h-3.5 text-violet-300" />
                              ) : c.id === 'webhook' ? (
                                <Webhook className="w-3.5 h-3.5 text-rose-300" />
                              ) : (
                                <Cable className="w-3.5 h-3.5 text-cyan-300" />
                              )}
                            </span>
                            <span className="text-xs font-bold text-white truncate">
                              {isEn ? c.nameEn : c.name}
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 border ${
                              c.active
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-slate-800 text-slate-400 border-slate-700'
                            }`}
                          >
                            {c.active ? l('已接入', 'Connected') : l('未启用', 'Disabled')}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 leading-relaxed">
                          {isEn ? c.descriptionEn : c.description}
                        </p>
                      </div>

                      {c.active && (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              if (c.id === 'sandbox') setUseSandbox(true);
                              else if (c.id === 'docs') {
                                setUseKnowledgeBase(true);
                                if (!selectedSkills.includes('docs')) setSelectedSkills((s) => [...s, 'docs']);
                              } else if (['tasks', 'im', 'http'].includes(c.id)) {
                                if (!selectedSkills.includes(c.id)) setSelectedSkills((s) => [...s, c.id]);
                              } else if (c.id === 'webhook') {
                                setTriggerOverride('webhook');
                              }
                              setSection('scheduled');
                              setTimeout(() => textareaRef.current?.focus(), 40);
                              onToast(
                                l(
                                  `已在下方任务输入框启用「${c.name}」`,
                                  `Enabled "${c.nameEn}" in task composer`
                                )
                              );
                            }}
                            className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            {l('在任务中使用', 'Use in Task')}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              /* VIEW D (DEFAULT): Scheduled Tasks + "为你推荐" 2-Column Minimal Card Grid */
              <div className="space-y-7">
                {/* Active Scheduled Tasks Strip (if any exist) */}
                {scheduledFlows.length > 0 && section === 'scheduled' && (
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-medium text-slate-400">
                        {l('运行中的定时任务', 'Active Scheduled Tasks')} ({scheduledFlows.length})
                      </h3>
                      <button
                        type="button"
                        onClick={() => setSection('library')}
                        className="text-xs text-indigo-400 hover:text-indigo-300 cursor-pointer"
                      >
                        {l('查看全部执行记录 →', 'View all outputs →')}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {scheduledFlows.map((f) => (
                        <div
                          key={f.id}
                          onClick={() => void handleOpenFlowDetail(f.id)}
                          className="group rounded-2xl border border-slate-800/90 bg-slate-900/55 hover:border-indigo-500/45 p-4 flex flex-col justify-between gap-3 cursor-pointer transition"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    f.enabled ? 'bg-emerald-400 animate-pulse' : 'bg-slate-600'
                                  }`}
                                />
                                <span className="text-sm font-semibold text-white truncate">
                                  {f.name}
                                </span>
                              </div>
                              <p className="text-xs text-slate-400 line-clamp-1">
                                {f.description || `${f.steps.length} ${l('个处理步骤', 'steps')}`}
                              </p>
                            </div>
                            {canManage && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleQuickRun(f.id, false);
                                }}
                                disabled={runningFlowId === f.id}
                                title={l('立即运行', 'Run now')}
                                className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-indigo-600 text-slate-300 hover:text-white transition shrink-0 cursor-pointer"
                              >
                                {runningFlowId === f.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Play className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-slate-400">
                            <span className="inline-flex items-center gap-1 text-sky-300 font-medium">
                              <Clock className="w-3 h-3" />
                              {formatFlowScheduleLabel(f, isEn)}
                            </span>
                            <div className="flex items-center gap-2">
                              {renderStatusBadge(f.lastStatus)}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenStudio(f.id);
                                }}
                                className="text-slate-500 hover:text-indigo-300 cursor-pointer"
                              >
                                {l('编排', 'Edit')}
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Recommended 2-Column Card Grid */}
                <section className="space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-medium text-slate-400">
                      {l('为你推荐', 'Recommended for You')}
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      {l('点击卡片填充到下方输入框，自由改时间后一键创建', 'Click any card to prefill & customize below')}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {filteredRecommended.map((rec) => (
                      <div
                        key={rec.id}
                        onClick={() => handlePickRecommended(rec)}
                        className="group rounded-2xl border border-slate-800/85 bg-slate-900/50 hover:bg-slate-900/85 hover:border-indigo-500/45 px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer transition"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-white group-hover:text-indigo-200 transition">
                              {isEn ? rec.titleEn : rec.title}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-slate-800/90 text-slate-400 border border-slate-700/70">
                              {isEn ? rec.scheduleLabelEn : rec.scheduleLabel}
                            </span>
                          </div>
                          <p className="text-xs text-slate-400 line-clamp-1">
                            {isEn ? rec.subtitleEn : rec.subtitle}
                          </p>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {rec.templateId && canManage && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void onCreateFromTemplateId(rec.templateId!);
                              }}
                              title={l('直接一键创建', '1-click create')}
                              className="opacity-0 group-hover:opacity-100 px-2 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/30 text-[10px] font-semibold text-indigo-300 transition cursor-pointer"
                            >
                              {l('一键建', 'Clone')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePickRecommended(rec);
                            }}
                            title={l('填入下方对话创建', 'Customize in composer')}
                            className="w-8 h-8 rounded-xl flex items-center justify-center text-slate-400 group-hover:text-white group-hover:bg-slate-800 transition cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Floating Conversational Task Composer */}
        <div className="px-4 md:px-8 pb-4 pt-2 shrink-0 bg-gradient-to-t from-slate-950/90 via-slate-950/60 to-transparent">
          <div className="max-w-4xl mx-auto relative">
            {/* Popovers anchored above composer */}
            {openPopover === 'plus' && (
              <div className="absolute bottom-full left-0 mb-2 w-80 rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl p-3 space-y-2.5 z-30">
                <div className="text-[11px] font-semibold text-slate-400 px-1">
                  {l('快捷插入定时时间', 'Insert Schedule Frequency')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {SCHEDULE_QUICK_CHIPS.map((chip) => (
                    <button
                      key={chip.labelZh}
                      type="button"
                      onClick={() => {
                        const snippet = isEn ? chip.en : chip.zh;
                        setPrompt((prev) =>
                          prev.trim() ? `${snippet} ${prev}` : `${l('我要创建一个定时任务，', 'Create a scheduled task ')}${snippet}`
                        );
                        setOpenPopover(null);
                        textareaRef.current?.focus();
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600/30 border border-slate-700 hover:border-indigo-500/50 text-[11px] text-slate-200 cursor-pointer"
                    >
                      {isEn ? chip.labelEn : chip.labelZh}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {openPopover === 'skills' && (
              <div className="absolute bottom-full left-2 right-2 sm:left-24 sm:right-auto mb-2 sm:w-72 rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl p-3 space-y-3 z-30">
                <div className="text-[11px] font-semibold text-slate-400">
                  {l('勾选任务可调用的插件技能', 'Enable Skills for This Task')}
                </div>
                <div className="space-y-1">
                  {SKILL_OPTIONS.map((sk) => {
                    const Icon = sk.icon;
                    const checked = selectedSkills.includes(sk.id);
                    return (
                      <button
                        key={sk.id}
                        type="button"
                        onClick={() => toggleSkill(sk.id)}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition ${
                          checked
                            ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/40'
                            : 'hover:bg-slate-800 text-slate-300 border border-transparent'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <Icon className="w-3.5 h-3.5" />
                          {isEn ? sk.en : sk.zh}
                        </span>
                        <span className="text-[10px]">{checked ? '✓' : ''}</span>
                      </button>
                    );
                  })}
                </div>
                {channels.length > 0 && (
                  <div className="pt-2 border-t border-slate-800 space-y-1">
                    <div className="text-[10px] text-slate-400">
                      {l('结果推送目标群聊', 'Target Notification Channel')}
                    </div>
                    <select
                      value={selectedChannelId}
                      onChange={(e) => setSelectedChannelId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                    >
                      {channels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          #{localizeText(ch.name)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            {openPopover === 'connectors' && (
              <div className="absolute bottom-full left-2 right-2 sm:left-48 sm:right-auto mb-2 sm:w-64 rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl p-3 space-y-2 z-30">
                <div className="text-[11px] font-semibold text-slate-400">
                  {l('触发方式覆盖', 'Trigger Mode')}
                </div>
                {(
                  [
                    ['auto', l('智能识别（推荐）', 'Auto Detect')],
                    ['schedule', l('定时任务（Cron）', 'Scheduled (Cron)')],
                    ['domain_event', l('跨插件领域事件', 'Domain Event')],
                    ['webhook', l('外部 Webhook 触发', 'Inbound Webhook')],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setTriggerOverride(key);
                      setOpenPopover(null);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                      triggerOverride === key
                        ? 'bg-indigo-500/20 text-indigo-200 font-semibold'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {openPopover === 'model' && models.length > 0 && (
              <div className="absolute bottom-full right-0 mb-2 w-64 rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl p-2 space-y-1 z-30">
                <div className="text-[11px] font-semibold text-slate-400 px-2 py-1">
                  {l('选择驱动该任务的 AI 模型', 'Select AI Model')}
                </div>
                {models.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setSelectedModelId(m.id);
                      setOpenPopover(null);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer flex items-center justify-between gap-2 ${
                      selectedModelId === m.id
                        ? 'bg-indigo-500/20 text-indigo-200 font-semibold'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <span className="truncate">{m.name}</span>
                    <span className="text-[10px] text-slate-500 font-mono shrink-0">
                      {m.provider}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* Main Composer Box */}
            <div className="rounded-2xl border-2 border-indigo-500/40 focus-within:border-indigo-400 bg-slate-900/95 shadow-xl transition-all p-3.5 space-y-2.5">
              {liveScheduleHint && (
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 font-medium">
                    <Clock className="w-3 h-3" />
                    {l('已识别定时：', 'Schedule: ')}
                    {liveScheduleHint}
                  </span>
                </div>
              )}

              <textarea
                ref={textareaRef}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void handleSubmitPrompt();
                  }
                }}
                rows={3}
                placeholder={l(
                  '我要创建一个定时任务，【每周五晚上 8 点】帮我汇总本周待办进展与知识库产出，对比上周变化后生成周报并推送到团队群...',
                  'Create a scheduled task [every Friday at 8pm] to summarize weekly task progress and knowledge docs, compare deltas, and post a report to team chat...'
                )}
                className="w-full resize-none bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none leading-relaxed"
              />

              {/* Bottom Controls Row inside Composer */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  <button
                    type="button"
                    onClick={() => setOpenPopover((p) => (p === 'plus' ? null : 'plus'))}
                    className="w-7 h-7 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer transition shrink-0"
                    title={l('快捷插入定时频次', 'Quick schedule')}
                  >
                    <Plus className="w-4 h-4" />
                  </button>

                  <span className="h-4 w-px bg-slate-800 mx-0.5 shrink-0" />

                  <button
                    type="button"
                    onClick={() => setUseSandbox((v) => !v)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                      useSandbox
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800 border border-transparent'
                    }`}
                  >
                    <Cpu className="w-3.5 h-3.5 shrink-0" />
                    {l('JS 沙箱', 'JS Sandbox')}
                  </button>

                  <button
                    type="button"
                    onClick={() => setUseKnowledgeBase((v) => !v)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                      useKnowledgeBase
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800 border border-transparent'
                    }`}
                  >
                    <BookOpen className="w-3.5 h-3.5 shrink-0" />
                    {l('企业知识', 'Org Docs')}
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenPopover((p) => (p === 'skills' ? null : 'skills'))}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                      openPopover === 'skills'
                        ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/40'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800 border border-transparent'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5 shrink-0" />
                    {l('更多技能', 'Skills')}
                    {selectedSkills.length > 0 && (
                      <span className="text-[10px] px-1 rounded bg-slate-800 text-indigo-300">
                        {selectedSkills.length}
                      </span>
                    )}
                    <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenPopover((p) => (p === 'connectors' ? null : 'connectors'))}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                      triggerOverride !== 'auto' || openPopover === 'connectors'
                        ? 'bg-violet-500/20 text-violet-300 border border-violet-500/40'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800 border border-transparent'
                    }`}
                  >
                    <Cable className="w-3.5 h-3.5 shrink-0" />
                    {triggerOverride === 'auto'
                      ? l('连接器', 'Connectors')
                      : triggerOverride === 'schedule'
                        ? l('定时模式', 'Schedule')
                        : triggerOverride === 'webhook'
                          ? 'Webhook'
                          : l('事件触发', 'Event')}
                    <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
                  </button>
                </div>

                {/* Right Side: Model Picker + Circular Submit Button */}
                <div className="flex items-center justify-end gap-2 shrink-0 min-w-0">
                  {currentModel && (
                    <button
                      type="button"
                      onClick={() => setOpenPopover((p) => (p === 'model' ? null : 'model'))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-slate-800 transition cursor-pointer max-w-[160px] sm:max-w-[180px] min-w-0"
                      title={l('切换模型', 'Switch AI model')}
                    >
                      <span className="truncate">{currentModel.name}</span>
                      <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleSubmitPrompt()}
                    disabled={submitting || !prompt.trim() || !canManage}
                    title={l('创建定时/自动化任务 (⌘+Enter)', 'Create task (Cmd+Enter)')}
                    className="keep-white w-8 h-8 rounded-full bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 disabled:text-slate-400 text-white flex items-center justify-center transition cursor-pointer shadow-sm"
                  >
                    {submitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ArrowUp className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
