import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bot,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Database,
  Filter,
  FlaskConical,
  Globe,
  Layers,
  Play,
  Plus,
  Power,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  Webhook,
  Workflow,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData } from '../api';
import {
  AutomationTaskHub,
  type HubAutomationFlow,
  type HubRecommendedTask,
} from '../components/AutomationTaskHub';
import { getActiveServerUrl } from '../lib/server-connection';
import { useI18n } from '../i18n';

type TriggerType = 'manual' | 'schedule' | 'domain_event' | 'webhook';
type StepKind =
  | 'condition'
  | 'script'
  | 'ai_process'
  | 'plugin_action'
  | 'http_request'
  | 'approval_gate'
  | 'emit_event';

interface AutomationStep {
  id: string;
  name: string;
  kind: StepKind;
  config: Record<string, unknown>;
}

interface AutomationFlow {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  enabled: boolean;
  triggerType: TriggerType;
  triggerConfig: {
    cronExpr?: string;
    scheduleLabel?: string;
    intervalMs?: number;
    eventPattern?: string;
    requireHmac?: boolean;
    samplePayload?: Record<string, unknown>;
  };
  steps: AutomationStep[];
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

interface AutomationStepLog {
  stepId: string;
  stepName: string;
  kind: StepKind;
  status: 'ok' | 'skipped' | 'waiting_approval' | 'failed';
  durationMs: number;
  output?: unknown;
  logs?: string[];
  error?: string;
}

interface AutomationRunRecord {
  id: string;
  flowId: string;
  flowName: string;
  triggerSource: string;
  status: 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'skipped' | 'rejected';
  triggerPayload: Record<string, unknown>;
  stepLogs: AutomationStepLog[];
  finalOutput?: unknown;
  errorMessage?: string | null;
  durationMs: number;
  actorName: string;
  startedAt: string;
  finishedAt: string | null;
}

interface AutomationTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  triggerType: TriggerType;
  triggerConfig: AutomationFlow['triggerConfig'];
  steps: AutomationStep[];
}

const STEP_META: Record<
  StepKind,
  {
    labelZh: string;
    labelEn: string;
    color: string;
    defaultConfig: (l: (zh: string, en: string) => string) => Record<string, unknown>;
  }
> = {
  script: {
    labelZh: 'JS 沙箱脚本',
    labelEn: 'JS Script',
    color: 'border-amber-500/40 bg-amber-950/20 text-amber-300',
    defaultConfig: (l) => ({
      code: l(
        `function run({ trigger, prev, state, utils }) {\n  const n = Number(state.get('runs') || 0) + 1;\n  state.set('runs', n);\n  console.log('Custom business logic run #' + n);\n  return {\n    runNumber: n,\n    date: utils.formatDate(),\n    summary: '已处理输入数据：' + JSON.stringify(prev || trigger).slice(0, 180),\n  };\n}`,
        `function run({ trigger, prev, state, utils }) {\n  const n = Number(state.get('runs') || 0) + 1;\n  state.set('runs', n);\n  console.log('Custom business logic run #' + n);\n  return {\n    runNumber: n,\n    date: utils.formatDate(),\n    summary: 'Processed input data: ' + JSON.stringify(prev || trigger).slice(0, 180),\n  };\n}`
      ),
    }),
  },
  plugin_action: {
    labelZh: '跨插件动作',
    labelEn: 'Plugin Action',
    color: 'border-indigo-500/40 bg-indigo-950/25 text-indigo-300',
    defaultConfig: (l) => ({
      preset: 'im.send_card',
      channelId: 'chn_general',
      title: l('自动化流执行播报', 'Automation Flow Digest'),
      summary: '{{prev.summary}}',
      badge: l('自动化', 'Automation'),
      tone: 'info',
    }),
  },
  ai_process: {
    labelZh: 'AI 智能处理',
    labelEn: 'AI Process',
    color: 'border-violet-500/40 bg-violet-950/25 text-violet-300',
    defaultConfig: (l) => ({
      systemPrompt: l(
        '你是企业效率助手，请用简洁中文输出要点总结。',
        'You are an enterprise productivity assistant. Output a concise summary of key takeaways in English.'
      ),
      prompt: l(
        '请总结以下数据并给出 3 条行动建议：\n{{prev}}',
        'Summarize the following data and provide 3 actionable recommendations:\n{{prev}}'
      ),
      containsSensitiveData: false,
    }),
  },
  condition: {
    labelZh: '条件过滤',
    labelEn: 'Condition',
    color: 'border-sky-500/40 bg-sky-950/20 text-sky-300',
    defaultConfig: () => ({
      path: 'prev.total',
      operator: 'gt',
      value: 0,
    }),
  },
  http_request: {
    labelZh: '安全 HTTP',
    labelEn: 'HTTP Request',
    color: 'border-emerald-500/40 bg-emerald-950/20 text-emerald-300',
    defaultConfig: () => ({
      method: 'POST',
      url: 'https://httpbin.org/post',
      body: '{{prev}}',
    }),
  },
  approval_gate: {
    labelZh: '人工审批门禁',
    labelEn: 'Approval Gate',
    color: 'border-rose-500/40 bg-rose-950/20 text-rose-300',
    defaultConfig: (l) => ({
      channelId: 'chn_general',
      title: l('请确认是否继续执行自动化任务', 'Confirm to continue automation task'),
      summary: '{{prev.summary}}',
    }),
  },
  emit_event: {
    labelZh: '发布领域事件',
    labelEn: 'Emit Event',
    color: 'border-teal-500/40 bg-teal-950/20 text-teal-300',
    defaultConfig: () => ({
      eventType: 'automation.custom.completed',
      data: '{{prev}}',
    }),
  },
};

const DEFAULT_AI_PROMPT_ZH =
  '每天早上9点拉取团队未完成待办，用自定义脚本按优先级汇总并统计增量变化，再用AI提炼3条重点建议，发到全员群并归档到知识库。';
const DEFAULT_AI_PROMPT_EN =
  'Every morning at 9 AM, fetch open team tasks, aggregate by priority and compute deltas with a custom script, use AI to distill 3 key recommendations, post to the team lobby, and archive to the Knowledge Base.';

function triggerLabel(t: TriggerType, l: (zh: string, en: string) => string): string {
  switch (t) {
    case 'schedule':
      return l('定时 Cron', 'Schedule');
    case 'domain_event':
      return l('插件事件', 'Event');
    case 'webhook':
      return 'Webhook';
    default:
      return l('手动/AI', 'Manual/AI');
  }
}

function statusPill(status: string | null | undefined, l: (zh: string, en: string) => string) {
  switch (status) {
    case 'succeeded':
      return { text: l('成功', 'Success'), cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' };
    case 'failed':
      return { text: l('失败', 'Failed'), cls: 'bg-rose-500/20 text-rose-300 border-rose-500/30' };
    case 'waiting_approval':
      return { text: l('待人工确认', 'Waiting'), cls: 'bg-amber-500/20 text-amber-300 border-amber-500/30' };
    case 'skipped':
      return { text: l('条件跳过', 'Skipped'), cls: 'bg-slate-700/60 text-slate-300 border-slate-600' };
    case 'rejected':
      return { text: l('已拒绝', 'Rejected'), cls: 'bg-rose-950 text-rose-300 border-rose-500/40' };
    default:
      return { text: l('未运行', 'Idle'), cls: 'bg-slate-800 text-slate-400 border-slate-700' };
  }
}

export function AutomationView({
  bootstrap,
  realtimeTick,
  onToast,
}: {
  bootstrap: BootstrapData;
  realtimeTick: number;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, locale, localizeText } = useI18n();
  const canManage = Boolean(
    (bootstrap.principal?.permissions ?? []).includes('*') ||
      (bootstrap.principal?.permissions ?? []).includes('automation.flow.manage')
  );

  const [viewMode, setViewMode] = useState<'hub' | 'studio'>('hub');
  const [flows, setFlows] = useState<AutomationFlow[]>([]);
  const [templates, setTemplates] = useState<AutomationTemplate[]>([]);
  const [recommendedTasks, setRecommendedTasks] = useState<HubRecommendedTask[]>([]);
  const [runs, setRuns] = useState<AutomationRunRecord[]>([]);
  const [channels, setChannels] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);

  const [selectedFlowId, setSelectedFlowId] = useState<string | null>(null);
  const [editorFlow, setEditorFlow] = useState<AutomationFlow | null>(null);
  const [samplePayloadText, setSamplePayloadText] = useState('{}');
  const [flowKvState, setFlowKvState] = useState<Record<string, unknown>>({});
  const [freshWebhookUrl, setFreshWebhookUrl] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<'dry' | 'live' | null>(null);
  const [rightTab, setRightTab] = useState<'runs' | 'state'>('runs');
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [scriptTestResult, setScriptTestResult] = useState<
    Record<string, { ok: boolean; output?: unknown; logs?: string[]; error?: string }>
  >({});

  // Modals: Templates & AI Flow Generator
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState(() => l(DEFAULT_AI_PROMPT_ZH, DEFAULT_AI_PROMPT_EN));
  const [aiGenerating, setAiGenerating] = useState(false);

  useEffect(() => {
    setAiPrompt((cur) =>
      cur === DEFAULT_AI_PROMPT_ZH || cur === DEFAULT_AI_PROMPT_EN
        ? l(DEFAULT_AI_PROMPT_ZH, DEFAULT_AI_PROMPT_EN)
        : cur
    );
  }, [locale]);

  const serverOrigin =
    getActiveServerUrl() || (typeof window !== 'undefined' ? window.location.origin : '');

  const loadFlowsAndTemplates = async (keepSelectionId?: string | null) => {
    setLoading(true);
    try {
      const [fRes, tRes, chRes] = await Promise.all([
        invokePluginAction<{ flows: AutomationFlow[] }>('official.automation', 'list_flows'),
        invokePluginAction<{
          templates: AutomationTemplate[];
          recommendedTasks?: HubRecommendedTask[];
        }>(
          'official.automation',
          'list_templates'
        ),
        invokePluginAction<{ channels: Array<{ id: string; name: string }> }>(
          'official.im',
          'list_channels'
        ).catch(() => null),
      ]);
      const list = fRes.result.flows ?? [];
      setFlows(list);
      setTemplates(tRes.result.templates ?? []);
      setRecommendedTasks(tRes.result.recommendedTasks ?? []);
      if (chRes?.result?.channels) setChannels(chRes.result.channels);

      const targetId = keepSelectionId ?? selectedFlowId ?? list[0]?.id ?? null;
      if (targetId && list.some((x) => x.id === targetId)) {
        await selectFlow(targetId);
      } else if (list[0]) {
        await selectFlow(list[0].id);
      } else {
        setSelectedFlowId(null);
        setEditorFlow(null);
        setRuns([]);
        setFlowKvState({});
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const selectFlow = async (flowId: string) => {
    setSelectedFlowId(flowId);
    setFreshWebhookUrl(null);
    setScriptTestResult({});
    try {
      const [detailRes, runsRes] = await Promise.all([
        invokePluginAction<{ flow: AutomationFlow; state: Record<string, unknown> }>(
          'official.automation',
          'get_flow',
          { flowId }
        ),
        invokePluginAction<{ runs: AutomationRunRecord[] }>('official.automation', 'list_runs', {
          flowId,
          limit: 20,
        }),
      ]);
      const fl = detailRes.result.flow;
      setEditorFlow(fl);
      setFlowKvState(detailRes.result.state ?? {});
      setSamplePayloadText(JSON.stringify(fl.triggerConfig?.samplePayload ?? {}, null, 2));
      setRuns(runsRes.result.runs ?? []);
      if (runsRes.result.runs?.[0]) {
        setExpandedRunId(runsRes.result.runs[0].id);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  useEffect(() => {
    void loadFlowsAndTemplates();
  }, [realtimeTick]);

  const handleCreateBlank = async () => {
    try {
      const res = await invokePluginAction<{
        flow: AutomationFlow;
        webhookPath?: string;
      }>('official.automation', 'create_flow', {
        name: l('新自定义业务处理流', 'New Automation Flow'),
        description: l('自定义数据处理脚本 + 跨插件自动化流', 'Custom data transform & workflow'),
        triggerType: 'manual',
        triggerConfig: { samplePayload: { title: l('示例业务记录', 'Sample Business Record'), amount: 1200 } },
        steps: [
          {
            id: 'transform_1',
            name: l('沙箱脚本：处理业务数据', 'JS Transform'),
            kind: 'script',
            config: STEP_META.script.defaultConfig(l),
          },
        ],
      });
      await loadFlowsAndTemplates(res.result.flow.id);
      if (res.result.webhookPath) setFreshWebhookUrl(`${serverOrigin}${res.result.webhookPath}`);
      onToast(l('已创建新自动化流', 'Automation flow created'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleCloneTemplate = async (tpl: AutomationTemplate) => {
    setTemplatesOpen(false);
    try {
      const res = await invokePluginAction<{
        flow: AutomationFlow;
        webhookPath?: string;
      }>('official.automation', 'create_flow', {
        name: tpl.name,
        description: tpl.description,
        triggerType: tpl.triggerType,
        triggerConfig: tpl.triggerConfig,
        steps: tpl.steps,
      });
      await loadFlowsAndTemplates(res.result.flow.id);
      if (res.result.webhookPath) {
        setFreshWebhookUrl(`${serverOrigin}${res.result.webhookPath}`);
      }
      onToast(l(`已从模板创建「${tpl.name}」`, `Created "${tpl.name}" from template`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleAiGenerate = async () => {
    if (!aiPrompt.trim()) return;
    setAiGenerating(true);
    try {
      const genRes = await invokePluginAction<{
        draft: {
          name: string;
          description: string;
          triggerType: TriggerType;
          triggerConfig: AutomationFlow['triggerConfig'];
          steps: AutomationStep[];
        };
        generatedBy: string;
      }>('official.automation', 'generate_flow_from_prompt', { prompt: aiPrompt.trim() });

      const created = await invokePluginAction<{ flow: AutomationFlow; webhookPath?: string }>(
        'official.automation',
        'create_flow',
        genRes.result.draft
      );
      setAiModalOpen(false);
      await loadFlowsAndTemplates(created.result.flow.id);
      if (created.result.webhookPath) {
        setFreshWebhookUrl(`${serverOrigin}${created.result.webhookPath}`);
      }
      onToast(
        l(
          `AI 已生成自动化流「${created.result.flow.name}」（引擎：${genRes.result.generatedBy}）`,
          `Generated "${created.result.flow.name}" via ${genRes.result.generatedBy}`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setAiGenerating(false);
    }
  };

  const handleSave = async () => {
    if (!editorFlow) return;
    let parsedSample: Record<string, unknown> = {};
    try {
      parsedSample = samplePayloadText.trim() ? JSON.parse(samplePayloadText) : {};
    } catch {
      onToast(l('测试输入 JSON 格式无效，请检查语法', 'Invalid sample payload JSON'), 'error');
      return;
    }

    setSaving(true);
    try {
      const res = await invokePluginAction<{ flow: AutomationFlow; webhookPath?: string }>(
        'official.automation',
        'update_flow',
        {
          flowId: editorFlow.id,
          name: editorFlow.name,
          description: editorFlow.description,
          enabled: editorFlow.enabled,
          triggerType: editorFlow.triggerType,
          triggerConfig: { ...editorFlow.triggerConfig, samplePayload: parsedSample },
          requireHmac: editorFlow.requireHmac,
          steps: editorFlow.steps,
        }
      );
      setEditorFlow(res.result.flow);
      if (res.result.webhookPath) {
        setFreshWebhookUrl(`${serverOrigin}${res.result.webhookPath}`);
      }
      setFlows((prev) => prev.map((f) => (f.id === res.result.flow.id ? res.result.flow : f)));
      onToast(l('自动化流配置已保存并生效', 'Automation flow saved'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRun = async (dryRun: boolean) => {
    if (!editorFlow) return;
    let parsedSample: Record<string, unknown> = {};
    try {
      parsedSample = samplePayloadText.trim() ? JSON.parse(samplePayloadText) : {};
    } catch {
      onToast(l('测试输入 JSON 格式无效', 'Invalid sample payload JSON'), 'error');
      return;
    }
    setRunning(dryRun ? 'dry' : 'live');
    try {
      // Save latest edits before executing so user always runs what they see
      await invokePluginAction('official.automation', 'update_flow', {
        flowId: editorFlow.id,
        name: editorFlow.name,
        description: editorFlow.description,
        enabled: editorFlow.enabled,
        triggerType: editorFlow.triggerType,
        triggerConfig: { ...editorFlow.triggerConfig, samplePayload: parsedSample },
        requireHmac: editorFlow.requireHmac,
        steps: editorFlow.steps,
      });

      const res = await invokePluginAction<{ run: AutomationRunRecord }>(
        'official.automation',
        'run_flow',
        {
          flowId: editorFlow.id,
          dryRun,
          payload: parsedSample,
        }
      );
      const run = res.result.run;
      setRightTab('runs');
      setExpandedRunId(run.id);
      await selectFlow(editorFlow.id);
      if (run.status === 'failed') {
        onToast(`${l('运行失败', 'Run failed')}: ${run.errorMessage ?? ''}`, 'error');
      } else if (run.status === 'waiting_approval') {
        onToast(
          l('已发送人工确认卡片至群聊，等待批准后自动继续执行', 'Paused for human approval in chat')
        );
      } else {
        onToast(
          dryRun
            ? l(`Dry-Run 试跑完成 (${run.durationMs}ms，未产生外部写入)`, `Dry-Run ok (${run.durationMs}ms)`)
            : l(`运行完成 (${run.durationMs}ms)`, `Completed (${run.durationMs}ms)`)
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRunning(null);
    }
  };

  const handleRespondApproval = async (runId: string, decision: 'approve' | 'reject') => {
    try {
      await invokePluginAction('official.automation', 'respond_approval', { runId, decision });
      if (editorFlow) await selectFlow(editorFlow.id);
      onToast(
        decision === 'approve'
          ? l('已批准并继续执行完毕', 'Approved & resumed')
          : l('已拒绝并终止流程', 'Rejected')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleToggleFlow = async (flow: AutomationFlow) => {
    try {
      const res = await invokePluginAction<{ flow: AutomationFlow }>(
        'official.automation',
        'toggle_flow',
        { flowId: flow.id, enabled: !flow.enabled }
      );
      setFlows((prev) => prev.map((f) => (f.id === flow.id ? res.result.flow : f)));
      if (editorFlow?.id === flow.id) setEditorFlow(res.result.flow);
      onToast(
        res.result.flow.enabled
          ? l(`已启用「${flow.name}」`, `Enabled "${flow.name}"`)
          : l(`已暂停「${flow.name}」`, `Paused "${flow.name}"`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRunFlowById = async (flowId: string, dryRun: boolean) => {
    const target = flows.find((f) => f.id === flowId);
    try {
      const res = await invokePluginAction<{ run: AutomationRunRecord }>(
        'official.automation',
        'run_flow',
        {
          flowId,
          dryRun,
          payload: target?.triggerConfig?.samplePayload ?? {},
        }
      );
      const run = res.result.run;
      setExpandedRunId(run.id);
      await loadFlowsAndTemplates(flowId);
      if (run.status === 'failed') {
        onToast(`${l('运行失败', 'Run failed')}: ${run.errorMessage ?? ''}`, 'error');
      } else if (run.status === 'waiting_approval') {
        onToast(
          l('已发送人工确认卡片至群聊，等待批准后自动继续执行', 'Paused for human approval in chat')
        );
      } else {
        onToast(
          dryRun
            ? l(`试跑完成 (${run.durationMs}ms，未产生外部写入)`, `Dry-Run ok (${run.durationMs}ms)`)
            : l(`执行完成 (${run.durationMs}ms)`, `Completed (${run.durationMs}ms)`)
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteFlowByRecord = async (flow: HubAutomationFlow) => {
    try {
      await invokePluginAction('official.automation', 'delete_flow', { flowId: flow.id });
      onToast(l(`已删除「${flow.name}」`, `Deleted "${flow.name}"`));
      await loadFlowsAndTemplates(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleCreateFromTemplateId = async (templateId: string) => {
    const tpl = templates.find((t) => t.id === templateId);
    if (!tpl) {
      onToast(l('未找到对应模板', 'Template not found'), 'error');
      return;
    }
    await handleCloneTemplate(tpl);
  };

  const handleDeleteFlow = async () => {
    if (!editorFlow) return;
    try {
      await invokePluginAction('official.automation', 'delete_flow', { flowId: editorFlow.id });
      onToast(l(`已删除「${editorFlow.name}」`, `Deleted "${editorFlow.name}"`));
      await loadFlowsAndTemplates(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRotateWebhook = async () => {
    if (!editorFlow) return;
    try {
      const res = await invokePluginAction<{ flow: AutomationFlow; webhookPath: string }>(
        'official.automation',
        'rotate_webhook_token',
        { flowId: editorFlow.id }
      );
      setEditorFlow(res.result.flow);
      setFreshWebhookUrl(`${serverOrigin}${res.result.webhookPath}`);
      onToast(l('已生成新的 Webhook 触发地址（请及时复制保存）', 'Webhook token rotated'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleTestScriptStep = async (step: AutomationStep) => {
    let parsedSample: Record<string, unknown> = {};
    try {
      parsedSample = samplePayloadText.trim() ? JSON.parse(samplePayloadText) : {};
    } catch {
      parsedSample = {};
    }
    try {
      const res = await invokePluginAction<{ ok: boolean; output: unknown; logs: string[] }>(
        'official.automation',
        'test_script',
        { code: String(step.config.code ?? ''), sampleInput: parsedSample }
      );
      setScriptTestResult((prev) => ({
        ...prev,
        [step.id]: { ok: true, output: res.result.output, logs: res.result.logs },
      }));
    } catch (err) {
      setScriptTestResult((prev) => ({
        ...prev,
        [step.id]: { ok: false, error: err instanceof Error ? err.message : String(err) },
      }));
    }
  };

  const updateStep = (idx: number, patch: Partial<AutomationStep>) => {
    if (!editorFlow) return;
    const nextSteps = editorFlow.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    setEditorFlow({ ...editorFlow, steps: nextSteps });
  };

  const updateStepConfig = (idx: number, key: string, value: unknown) => {
    if (!editorFlow) return;
    const nextSteps = editorFlow.steps.map((s, i) =>
      i === idx ? { ...s, config: { ...s.config, [key]: value } } : s
    );
    setEditorFlow({ ...editorFlow, steps: nextSteps });
  };

  const addStep = (kind: StepKind) => {
    if (!editorFlow) return;
    const meta = STEP_META[kind];
    const nextIdx = editorFlow.steps.length + 1;
    const newStep: AutomationStep = {
      id: `${kind}_${nextIdx}`,
      name: l(meta.labelZh, meta.labelEn),
      kind,
      config: meta.defaultConfig(l),
    };
    setEditorFlow({ ...editorFlow, steps: [...editorFlow.steps, newStep] });
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    if (!editorFlow) return;
    const target = idx + dir;
    if (target < 0 || target >= editorFlow.steps.length) return;
    const copy = [...editorFlow.steps];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item!);
    setEditorFlow({ ...editorFlow, steps: copy });
  };

  const removeStep = (idx: number) => {
    if (!editorFlow) return;
    setEditorFlow({ ...editorFlow, steps: editorFlow.steps.filter((_, i) => i !== idx) });
  };

  if (viewMode === 'hub') {
    return (
      <AutomationTaskHub
        flows={flows}
        recommendedTasks={recommendedTasks}
        channels={channels}
        canManage={canManage}
        loading={loading}
        selectedFlowId={selectedFlowId}
        runs={runs}
        flowKvState={flowKvState}
        onSelectFlow={selectFlow}
        onRefresh={loadFlowsAndTemplates}
        onToggleFlow={(flow) => handleToggleFlow(flow as AutomationFlow)}
        onRunFlow={handleRunFlowById}
        onDeleteFlow={handleDeleteFlowByRecord}
        onRespondApproval={handleRespondApproval}
        onOpenStudio={(flowId) => {
          if (flowId) void selectFlow(flowId);
          setViewMode('studio');
        }}
        onCreateFromTemplateId={handleCreateFromTemplateId}
        onCreateBlankInStudio={async () => {
          await handleCreateBlank();
          setViewMode('studio');
        }}
        onFlowCreated={async (created) => {
          await loadFlowsAndTemplates(created.id);
        }}
        onToast={onToast}
      />
    );
  }

  return (
    <div className="h-full flex flex-col lg:flex-row overflow-hidden bg-slate-950/30">
      {/* Left Rail: Flow List */}
      <aside className="w-full lg:w-72 xl:w-80 border-b lg:border-b-0 lg:border-r border-slate-800/80 bg-slate-950/60 flex flex-col shrink-0 max-h-[34vh] lg:max-h-none">
        <div className="p-3.5 border-b border-slate-800/80 space-y-2.5">
          <button
            type="button"
            onClick={() => setViewMode('hub')}
            className="w-full py-1.5 px-2.5 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-[11px] font-medium text-indigo-300 flex items-center gap-1.5 cursor-pointer transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {l('返回 AI 定时任务视图', 'Back to Work Tasks Hub')}
          </button>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Workflow className="w-4 h-4 text-indigo-400 shrink-0" />
              <h2 className="text-sm font-bold text-white truncate">
                {l('自动化与业务流', 'Automation Flows')}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => void loadFlowsAndTemplates()}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              title={l('刷新', 'Refresh')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {canManage && (
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => setAiModalOpen(true)}
                className="keep-white col-span-3 py-2 px-3 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-xs font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {l('AI 一句话生成自动化流', 'Generate Flow with AI')}
              </button>
              <button
                type="button"
                onClick={() => void handleCreateBlank()}
                className="col-span-2 py-1.5 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {l('新建空白流', 'New Flow')}
              </button>
              <button
                type="button"
                onClick={() => setTemplatesOpen(true)}
                className="py-1.5 px-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-xs text-indigo-300 flex items-center justify-center gap-1 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                {l('模板', 'Templates')}
              </button>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {flows.length === 0 ? (
            <div className="p-5 text-center space-y-2 text-xs text-slate-500">
              <Zap className="w-7 h-7 mx-auto text-indigo-500/50" />
              <p>
                {l(
                  '暂无自动化流。点击上方「AI 一句话生成」或「模板」10 秒搭好你的第一条自定义业务流！',
                  'No flows yet. Click Generate with AI or Templates to build your first workflow!'
                )}
              </p>
            </div>
          ) : (
            flows.map((f) => {
              const active = f.id === selectedFlowId;
              const pill = statusPill(f.lastStatus, l);
              return (
                <div
                  key={f.id}
                  onClick={() => void selectFlow(f.id)}
                  className={`rounded-xl p-3 border cursor-pointer transition space-y-1.5 ${
                    active
                      ? 'bg-indigo-600/15 border-indigo-500/50'
                      : 'bg-slate-900/50 border-slate-800/80 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">{f.name}</div>
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">
                        {f.description || `${f.steps.length} ${l('个处理节点', 'steps')}`}
                      </div>
                    </div>
                    {canManage && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggleFlow(f);
                        }}
                        title={f.enabled ? l('点击暂停', 'Pause') : l('点击启用', 'Enable')}
                        className={`p-1 rounded-md shrink-0 cursor-pointer ${
                          f.enabled
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-slate-800 text-slate-500'
                        }`}
                      >
                        <Power className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-1.5 text-[10px]">
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                      {triggerLabel(f.triggerType, l)} · {f.steps.length} {l('步', 'steps')}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded border ${pill.cls}`}>
                      {pill.text} ({f.runCount})
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Canvas + Right Run Inspector */}
      {!editorFlow ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center">
            <Workflow className="w-8 h-8 text-indigo-400" />
          </div>
          <div className="max-w-md space-y-1.5">
            <h3 className="text-base font-bold text-white">
              {l('可编程组织自动化与自定义业务引擎', 'Programmable Organization Automation Hub')}
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              {l(
                '像 OpenClaw + n8n 一样，用定时 Cron、跨插件事件或 Webhook 触发，自由编排 JS 沙箱数据清洗脚本、AI 摘要、知识库归档、待办派单、安全 HTTP 请求与人工确认门禁。',
                'Trigger via Cron, cross-plugin domain events, or HMAC Webhooks; chain sandboxed JS transforms with persistent KV state, AI steps, IM/Docs/Tasks actions, SSRF-safe HTTP, and Human-in-the-Loop approvals.'
              )}
            </p>
          </div>
          {canManage && (
            <div className="flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setAiModalOpen(true)}
                className="keep-white px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                {l('AI 一句话生成工作流', 'Generate with AI')}
              </button>
              <button
                type="button"
                onClick={() => setTemplatesOpen(true)}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer"
              >
                <Layers className="w-4 h-4 text-indigo-400" />
                {l('从官方模板库快速开始 (6)', 'Browse Templates (6)')}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 min-w-0 flex flex-col xl:flex-row overflow-hidden">
          {/* Center Pipeline Editor */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            {/* Flow Header Bar */}
            <div className="px-4 py-3 border-b border-slate-800/80 bg-slate-950/50 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
              <div className="flex-1 min-w-[200px] space-y-1">
                <input
                  value={editorFlow.name}
                  disabled={!canManage}
                  onChange={(e) => setEditorFlow({ ...editorFlow, name: e.target.value })}
                  className="w-full bg-transparent text-sm font-bold text-white focus:outline-none border-b border-transparent focus:border-indigo-500 pb-0.5"
                />
                <input
                  value={editorFlow.description}
                  disabled={!canManage}
                  placeholder={l('添加流程描述...', 'Flow description...')}
                  onChange={(e) => setEditorFlow({ ...editorFlow, description: e.target.value })}
                  className="w-full bg-transparent text-xs text-slate-400 focus:outline-none"
                />
              </div>

              {canManage && (
                <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                  <button
                    type="button"
                    disabled={running !== null}
                    onClick={() => void handleRun(true)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-amber-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    {running === 'dry' ? l('试跑中…', 'Dry-Run...') : l('试跑 Dry-Run', 'Dry-Run')}
                  </button>
                  <button
                    type="button"
                    disabled={running !== null}
                    onClick={() => void handleRun(false)}
                    className="keep-white px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {running === 'live' ? l('执行中…', 'Running...') : l('立即运行', 'Run Now')}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave()}
                    className="keep-white px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {saving ? l('保存中…', 'Saving...') : l('保存', 'Save')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteFlow()}
                    className="p-1.5 rounded-lg bg-slate-900 hover:bg-rose-950 border border-slate-800 hover:border-rose-500/40 text-slate-400 hover:text-rose-300 cursor-pointer"
                    title={l('删除流程', 'Delete flow')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {/* Visual Trigger + Steps Pipeline Canvas */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              {/* Trigger Block */}
              <div className="rounded-2xl border border-indigo-500/35 bg-slate-900/75 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-indigo-300">
                    <Zap className="w-4 h-4" />
                    {l('触发器 (Trigger)', 'Trigger')}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {(['manual', 'schedule', 'domain_event', 'webhook'] as TriggerType[]).map((t) => (
                      <button
                        key={t}
                        type="button"
                        disabled={!canManage}
                        onClick={() => setEditorFlow({ ...editorFlow, triggerType: t })}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer transition ${
                          editorFlow.triggerType === t
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        {triggerLabel(t, l)}
                      </button>
                    ))}
                  </div>
                </div>

                {editorFlow.triggerType === 'schedule' && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      <input
                        disabled={!canManage}
                        value={editorFlow.triggerConfig.cronExpr ?? ''}
                        placeholder={l(
                          '5 字段 UTC Cron，如 0 1 * * 1-5 (北京时间 09:00)',
                          '5-field UTC Cron, e.g. 0 1 * * 1-5 (09:00 UTC+8)'
                        )}
                        onChange={(e) =>
                          setEditorFlow({
                            ...editorFlow,
                            triggerConfig: { ...editorFlow.triggerConfig, cronExpr: e.target.value },
                          })
                        }
                        className="flex-1 min-w-[200px] rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-white"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      {[
                        { label: l('每 15 分钟', 'Every 15m'), cron: '*/15 * * * *' },
                        { label: l('工作日早 9:00 (北京)', 'Weekdays 09:00 CST'), cron: '0 1 * * 1-5' },
                        { label: l('每周五 17:00 (北京)', 'Fri 17:00 CST'), cron: '0 9 * * 5' },
                      ].map((p) => (
                        <button
                          key={p.cron}
                          type="button"
                          onClick={() =>
                            setEditorFlow({
                              ...editorFlow,
                              triggerConfig: { ...editorFlow.triggerConfig, cronExpr: p.cron },
                            })
                          }
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {editorFlow.triggerType === 'domain_event' && (
                  <div className="space-y-2">
                    <input
                      disabled={!canManage}
                      value={editorFlow.triggerConfig.eventPattern ?? ''}
                      placeholder={l(
                        '领域事件通配符，例如 oa.approval.* / tasks.task.created / rtc.*.ended',
                        'Domain event pattern, e.g. oa.approval.* / tasks.task.created / rtc.*.ended'
                      )}
                      onChange={(e) =>
                        setEditorFlow({
                          ...editorFlow,
                          triggerConfig: { ...editorFlow.triggerConfig, eventPattern: e.target.value },
                        })
                      }
                      className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-white"
                    />
                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      {[
                        'oa.approval.*',
                        'tasks.task.created',
                        'docs.document.created',
                        'rtc.*.ended',
                      ].map((ev) => (
                        <button
                          key={ev}
                          type="button"
                          onClick={() =>
                            setEditorFlow({
                              ...editorFlow,
                              triggerConfig: { ...editorFlow.triggerConfig, eventPattern: ev },
                            })
                          }
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-indigo-300 font-mono cursor-pointer"
                        >
                          {ev}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {editorFlow.triggerType === 'webhook' && (
                  <div className="space-y-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Webhook className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <code className="flex-1 min-w-0 truncate px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-emerald-300 text-[11px]">
                        {freshWebhookUrl ||
                          (editorFlow.webhookTokenPreview
                            ? `${serverOrigin}/api/automation/hooks/${editorFlow.webhookTokenPreview}`
                            : l('保存后自动生成专属 Webhook 入口地址', 'Save to generate Webhook URL'))}
                      </code>
                      {freshWebhookUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(freshWebhookUrl);
                            onToast(l('已复制 Webhook URL', 'Copied Webhook URL'));
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" /> {l('复制', 'Copy')}
                        </button>
                      )}
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => void handleRotateWebhook()}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 cursor-pointer"
                        >
                          {l('轮换 Token', 'Rotate Token')}
                        </button>
                      )}
                    </div>
                    <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editorFlow.requireHmac}
                        onChange={(e) =>
                          setEditorFlow({ ...editorFlow, requireHmac: e.target.checked })
                        }
                      />
                      {l(
                        '强制校验 X-NebulaLoom-Signature-256 (HMAC-SHA256) 请求签名',
                        'Require HMAC-SHA256 signature header'
                      )}
                    </label>
                  </div>
                )}

                <details className="text-xs">
                  <summary className="text-[11px] text-slate-400 cursor-pointer hover:text-slate-200">
                    {l('测试输入数据 (Sample JSON Payload，手动运行/Dry-Run 时传入 trigger)', 'Sample JSON Payload for manual / dry-run')}
                  </summary>
                  <textarea
                    rows={3}
                    value={samplePayloadText}
                    onChange={(e) => setSamplePayloadText(e.target.value)}
                    className="mt-2 w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-[11px] font-mono text-emerald-200 focus:outline-none focus:border-indigo-500"
                  />
                </details>
              </div>

              {/* Pipeline Steps */}
              <div className="space-y-3">
                {editorFlow.steps.map((step, idx) => {
                  const meta = STEP_META[step.kind];
                  const testOut = scriptTestResult[step.id];
                  return (
                    <div key={`${step.id}-${idx}`} className="space-y-2">
                      <div className="flex justify-center">
                        <div className="w-0.5 h-3 bg-slate-700" />
                      </div>
                      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <span className="w-6 h-6 rounded-lg bg-slate-800 text-[11px] font-bold text-slate-300 flex items-center justify-center shrink-0">
                              {idx + 1}
                            </span>
                            <span className={`px-2 py-0.5 rounded-md border text-[11px] font-medium shrink-0 ${meta.color}`}>
                              {l(meta.labelZh, meta.labelEn)}
                            </span>
                            <input
                              disabled={!canManage}
                              value={step.name}
                              onChange={(e) => updateStep(idx, { name: e.target.value })}
                              className="flex-1 min-w-[120px] bg-transparent text-xs font-semibold text-white focus:outline-none border-b border-transparent focus:border-indigo-500"
                            />
                            <span className="hidden sm:inline text-[10px] font-mono text-slate-500">
                              id: {step.id}
                            </span>
                          </div>
                          {canManage && (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveStep(idx, -1)}
                                className="p-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 cursor-pointer"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === editorFlow.steps.length - 1}
                                onClick={() => moveStep(idx, 1)}
                                className="p-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 cursor-pointer"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeStep(idx)}
                                className="p-1 rounded bg-slate-800 hover:bg-rose-900/70 text-slate-400 hover:text-rose-300 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Step Kind Specific Form */}
                        {step.kind === 'script' && (
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                              <span className="flex items-center gap-1">
                                <Code2 className="w-3.5 h-3.5 text-amber-400" />
                                {l(
                                  '安全 VM 沙箱：可用 trigger, steps, prev, state.get/set, utils, console.log',
                                  'Locked VM sandbox: trigger, steps, prev, state.get/set, utils, console.log'
                                )}
                              </span>
                              {canManage && (
                                <button
                                  type="button"
                                  onClick={() => void handleTestScriptStep(step)}
                                  className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 font-medium cursor-pointer"
                                >
                                  {l('▶ 单步试跑脚本', '▶ Test Script')}
                                </button>
                              )}
                            </div>
                            <textarea
                              rows={8}
                              disabled={!canManage}
                              value={String(step.config.code ?? '')}
                              onChange={(e) => updateStepConfig(idx, 'code', e.target.value)}
                              spellCheck={false}
                              className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2.5 text-xs font-mono text-amber-100 leading-relaxed focus:outline-none focus:border-amber-500/60"
                            />
                            {testOut && (
                              <div
                                className={`rounded-lg p-2.5 text-[11px] font-mono border ${
                                  testOut.ok
                                    ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-200'
                                    : 'bg-rose-950/50 border-rose-500/35 text-rose-200'
                                }`}
                              >
                                {testOut.ok ? (
                                  <div className="space-y-1">
                                    <div className="font-semibold">{l('✅ 沙箱输出：', '✅ Sandbox Output:')}</div>
                                    <pre className="whitespace-pre-wrap break-all">
                                      {JSON.stringify(testOut.output, null, 2)}
                                    </pre>
                                    {(testOut.logs?.length ?? 0) > 0 && (
                                      <div className="text-slate-400">
                                        console: {testOut.logs!.join(' | ')}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <div>❌ {testOut.error}</div>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {step.kind === 'plugin_action' && (
                          <div className="space-y-2.5 text-xs">
                            <select
                              disabled={!canManage}
                              value={String(step.config.preset ?? 'im.send_card')}
                              onChange={(e) => updateStepConfig(idx, 'preset', e.target.value)}
                              className="w-full sm:w-72 rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
                            >
                              <option value="im.send_card">
                                {l('💬 IM：发送交互卡片到群聊', '💬 IM: Send Interactive Card to Channel')}
                              </option>
                              <option value="im.send_message">
                                {l('💬 IM：发送文本消息到群聊', '💬 IM: Send Text Message to Channel')}
                              </option>
                              <option value="docs.create_document">
                                {l('📄 知识库：自动创建 Markdown 文档', '📄 Docs: Create Markdown Document')}
                              </option>
                              <option value="docs.search_documents">
                                {l('🔍 知识库：检索文档作为数据输入', '🔍 Docs: Search Documents as Input')}
                              </option>
                              <option value="tasks.list_tasks">
                                {l('📋 待办：拉取任务列表作为数据输入', '📋 Tasks: Fetch Task List as Input')}
                              </option>
                              <option value="tasks.create_task">
                                {l('✅ 待办：自动创建新任务', '✅ Tasks: Create New Task')}
                              </option>
                              <option value="plugin.invoke">
                                {l('🧩 通用：调用任意已装插件 Action', '🧩 Generic: Invoke Any Plugin Action')}
                              </option>
                            </select>

                            {(step.config.preset === 'im.send_card' ||
                              step.config.preset === 'im.send_message') && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <select
                                  disabled={!canManage}
                                  value={String(step.config.channelId ?? 'chn_general')}
                                  onChange={(e) => updateStepConfig(idx, 'channelId', e.target.value)}
                                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                                >
                                  <option value="chn_general">
                                    {l('全员协同群 (chn_general)', 'Team Lobby (chn_general)')}
                                  </option>
                                  {channels
                                    .filter((c) => c.id !== 'chn_general')
                                    .map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {localizeText(c.name)}
                                      </option>
                                    ))}
                                </select>
                                {step.config.preset === 'im.send_card' && (
                                  <input
                                    disabled={!canManage}
                                    value={String(step.config.title ?? '')}
                                    placeholder={l(
                                      '卡片标题（支持 {{steps.xxx.output.xxx}}）',
                                      'Card title (supports {{steps.xxx.output.xxx}})'
                                    )}
                                    onChange={(e) => updateStepConfig(idx, 'title', e.target.value)}
                                    className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                                  />
                                )}
                                <textarea
                                  rows={2}
                                  disabled={!canManage}
                                  value={String(
                                    step.config.preset === 'im.send_card'
                                      ? step.config.summary ?? ''
                                      : step.config.text ?? ''
                                  )}
                                  placeholder={l(
                                    '消息 / 卡片正文（支持 {{prev.summary}} 插值）',
                                    'Message / card body (supports {{prev.summary}})'
                                  )}
                                  onChange={(e) =>
                                    updateStepConfig(
                                      idx,
                                      step.config.preset === 'im.send_card' ? 'summary' : 'text',
                                      e.target.value
                                    )
                                  }
                                  className="sm:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                                />
                              </div>
                            )}

                            {step.config.preset === 'docs.create_document' && (
                              <div className="space-y-2">
                                <input
                                  disabled={!canManage}
                                  value={String(step.config.title ?? '')}
                                  placeholder={l(
                                    '文档标题（支持 {{steps.xxx.output.date}}）',
                                    'Document title (supports {{steps.xxx.output.date}})'
                                  )}
                                  onChange={(e) => updateStepConfig(idx, 'title', e.target.value)}
                                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                                />
                                <textarea
                                  rows={3}
                                  disabled={!canManage}
                                  value={String(step.config.contentMarkdown ?? '')}
                                  placeholder={l(
                                    '文档 Markdown 正文（支持 {{steps.xxx.output.markdown}}）',
                                    'Document Markdown body (supports {{steps.xxx.output.markdown}})'
                                  )}
                                  onChange={(e) =>
                                    updateStepConfig(idx, 'contentMarkdown', e.target.value)
                                  }
                                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                                />
                              </div>
                            )}

                            {step.config.preset === 'tasks.create_task' && (
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                <input
                                  disabled={!canManage}
                                  value={String(step.config.title ?? '')}
                                  placeholder={l('任务标题', 'Task title')}
                                  onChange={(e) => updateStepConfig(idx, 'title', e.target.value)}
                                  className="sm:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                                />
                                <select
                                  disabled={!canManage}
                                  value={String(step.config.priority ?? 'medium')}
                                  onChange={(e) => updateStepConfig(idx, 'priority', e.target.value)}
                                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                                >
                                  <option value="low">{l('低优先级', 'Low Priority')}</option>
                                  <option value="medium">{l('中优先级', 'Medium Priority')}</option>
                                  <option value="high">{l('高优先级', 'High Priority')}</option>
                                  <option value="urgent">{l('紧急', 'Urgent')}</option>
                                </select>
                                <textarea
                                  rows={2}
                                  disabled={!canManage}
                                  value={String(step.config.description ?? '')}
                                  placeholder={l(
                                    '任务详情描述（支持模板插值）',
                                    'Task description (supports template interpolation)'
                                  )}
                                  onChange={(e) =>
                                    updateStepConfig(idx, 'description', e.target.value)
                                  }
                                  className="sm:col-span-3 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                                />
                              </div>
                            )}

                            {step.config.preset === 'tasks.list_tasks' && (
                              <div className="flex flex-wrap gap-2">
                                <select
                                  disabled={!canManage}
                                  value={String(step.config.status ?? '')}
                                  onChange={(e) => updateStepConfig(idx, 'status', e.target.value)}
                                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                                >
                                  <option value="">{l('全部状态', 'All Statuses')}</option>
                                  <option value="todo">{l('待处理 (todo)', 'To Do (todo)')}</option>
                                  <option value="in_progress">{l('进行中 (in_progress)', 'In Progress (in_progress)')}</option>
                                  <option value="done">{l('已完成 (done)', 'Done (done)')}</option>
                                </select>
                                <input
                                  type="number"
                                  min={1}
                                  max={100}
                                  disabled={!canManage}
                                  value={Number(step.config.limit ?? 50)}
                                  onChange={(e) =>
                                    updateStepConfig(idx, 'limit', Number(e.target.value) || 50)
                                  }
                                  className="w-24 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                                />
                              </div>
                            )}

                            {step.config.preset === 'docs.search_documents' && (
                              <input
                                disabled={!canManage}
                                value={String(step.config.query ?? '')}
                                placeholder={l('检索关键词（支持 {{trigger.query}}）', 'Search keywords (supports {{trigger.query}})')}
                                onChange={(e) => updateStepConfig(idx, 'query', e.target.value)}
                                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                              />
                            )}

                            {step.config.preset === 'plugin.invoke' && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <input
                                  disabled={!canManage}
                                  value={String(step.config.targetPluginId ?? '')}
                                  placeholder={l(
                                    '目标插件 ID（如 official.oa-approval 或自研插件 ID）',
                                    'Target Plugin ID (e.g. official.oa-approval or custom plugin ID)'
                                  )}
                                  onChange={(e) =>
                                    updateStepConfig(idx, 'targetPluginId', e.target.value)
                                  }
                                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                                />
                                <input
                                  disabled={!canManage}
                                  value={String(step.config.targetAction ?? '')}
                                  placeholder={l('目标 Action 名称（如 list_approvals）', 'Target Action name (e.g. list_approvals)')}
                                  onChange={(e) =>
                                    updateStepConfig(idx, 'targetAction', e.target.value)
                                  }
                                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                                />
                              </div>
                            )}
                          </div>
                        )}

                        {step.kind === 'ai_process' && (
                          <div className="space-y-2 text-xs">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                disabled={!canManage}
                                value={String(step.config.systemPrompt ?? '')}
                                placeholder={l('系统角色提示词 (System Prompt)', 'System Prompt')}
                                onChange={(e) =>
                                  updateStepConfig(idx, 'systemPrompt', e.target.value)
                                }
                                className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                              />
                              <select
                                disabled={!canManage}
                                value={String(step.config.modelId ?? '')}
                                onChange={(e) => updateStepConfig(idx, 'modelId', e.target.value)}
                                className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                              >
                                <option value="">{l('使用工作区默认模型', 'Use Workspace Default Model')}</option>
                                {bootstrap.models.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.name} ({m.model})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <textarea
                              rows={3}
                              disabled={!canManage}
                              value={String(step.config.prompt ?? '')}
                              placeholder={l(
                                'AI 提示词（可用 {{prev}} / {{steps.xxx.output.xxx}} 引用前置数据）',
                                'AI Prompt (reference prior data via {{prev}} / {{steps.xxx.output.xxx}})'
                              )}
                              onChange={(e) => updateStepConfig(idx, 'prompt', e.target.value)}
                              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                            />
                            <label className="flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(step.config.containsSensitiveData)}
                                onChange={(e) =>
                                  updateStepConfig(idx, 'containsSensitiveData', e.target.checked)
                                }
                              />
                              {l(
                                '标记为涉密数据（触发 Layer 5 AI DLP 策略，禁止外发至非授权公有云模型）',
                                'Contains sensitive enterprise data (enforces AI DLP policy)'
                              )}
                            </label>
                          </div>
                        )}

                        {step.kind === 'condition' && (
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                            <input
                              disabled={!canManage}
                              value={String(step.config.path ?? '')}
                              placeholder={l('字段路径，如 steps.calc.output.isCritical', 'Field path, e.g. steps.calc.output.isCritical')}
                              onChange={(e) => updateStepConfig(idx, 'path', e.target.value)}
                              className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                            />
                            <select
                              disabled={!canManage}
                              value={String(step.config.operator ?? 'eq')}
                              onChange={(e) => updateStepConfig(idx, 'operator', e.target.value)}
                              className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                            >
                              <option value="eq">{l('等于 (==)', 'Equals (==)')}</option>
                              <option value="neq">{l('不等于 (!=)', 'Not Equals (!=)')}</option>
                              <option value="gt">{l('大于 (>)', 'Greater Than (>)')}</option>
                              <option value="gte">{l('大于等于 (>=)', 'Greater or Equal (>=)')}</option>
                              <option value="lt">{l('小于 (<)', 'Less Than (<)')}</option>
                              <option value="lte">{l('小于等于 (<=)', 'Less or Equal (<=)')}</option>
                              <option value="contains">{l('包含 (contains)', 'Contains')}</option>
                              <option value="not_empty">{l('非空 (not_empty)', 'Not Empty')}</option>
                              <option value="exists">{l('存在 (exists)', 'Exists')}</option>
                            </select>
                            <input
                              disabled={!canManage}
                              value={String(step.config.value ?? '')}
                              placeholder={l('期望值，如 true / 5000 / critical', 'Expected value, e.g. true / 5000 / critical')}
                              onChange={(e) => updateStepConfig(idx, 'value', e.target.value)}
                              className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                        )}

                        {step.kind === 'http_request' && (
                          <div className="space-y-2 text-xs">
                            <div className="flex gap-2">
                              <select
                                disabled={!canManage}
                                value={String(step.config.method ?? 'POST')}
                                onChange={(e) => updateStepConfig(idx, 'method', e.target.value)}
                                className="w-24 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs font-mono text-white"
                              >
                                <option value="GET">GET</option>
                                <option value="POST">POST</option>
                                <option value="PUT">PUT</option>
                                <option value="PATCH">PATCH</option>
                              </select>
                              <input
                                disabled={!canManage}
                                value={String(step.config.url ?? '')}
                                placeholder={l(
                                  'https://api.example.com/webhook（内置 Layer 2 SSRF 防火墙）',
                                  'https://api.example.com/webhook (Protected by Layer 2 SSRF Firewall)'
                                )}
                                onChange={(e) => updateStepConfig(idx, 'url', e.target.value)}
                                className="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                              />
                            </div>
                            <textarea
                              rows={2}
                              disabled={!canManage}
                              value={
                                typeof step.config.body === 'string'
                                  ? step.config.body
                                  : JSON.stringify(step.config.body ?? '')
                              }
                              placeholder={l('请求体 JSON 或模板，如 {{prev}}', 'Request body JSON or template, e.g. {{prev}}')}
                              onChange={(e) => updateStepConfig(idx, 'body', e.target.value)}
                              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                        )}

                        {step.kind === 'approval_gate' && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            <select
                              disabled={!canManage}
                              value={String(step.config.channelId ?? 'chn_general')}
                              onChange={(e) => updateStepConfig(idx, 'channelId', e.target.value)}
                              className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                            >
                              <option value="chn_general">
                                {l('全员协同群 (chn_general)', 'Team Lobby (chn_general)')}
                              </option>
                              {channels
                                .filter((c) => c.id !== 'chn_general')
                                .map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {localizeText(c.name)}
                                  </option>
                                ))}
                            </select>
                            <input
                              disabled={!canManage}
                              value={String(step.config.title ?? '')}
                              placeholder={l('人工确认卡片标题', 'Human approval card title')}
                              onChange={(e) => updateStepConfig(idx, 'title', e.target.value)}
                              className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                            />
                            <textarea
                              rows={2}
                              disabled={!canManage}
                              value={String(step.config.summary ?? '')}
                              placeholder={l(
                                '确认摘要说明（支持 {{steps.xxx.output.xxx}}）',
                                'Approval summary (supports {{steps.xxx.output.xxx}})'
                              )}
                              onChange={(e) => updateStepConfig(idx, 'summary', e.target.value)}
                              className="sm:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                            />
                          </div>
                        )}

                        {step.kind === 'emit_event' && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            <input
                              disabled={!canManage}
                              value={String(step.config.eventType ?? '')}
                              placeholder={l(
                                '自定义领域事件名，如 automation.order.ready',
                                'Custom domain event name, e.g. automation.order.ready'
                              )}
                              onChange={(e) => updateStepConfig(idx, 'eventType', e.target.value)}
                              className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                            />
                            <input
                              disabled={!canManage}
                              value={String(step.config.data ?? '{{prev}}')}
                              placeholder={l('事件载荷，如 {{prev}}', 'Event payload, e.g. {{prev}}')}
                              onChange={(e) => updateStepConfig(idx, 'data', e.target.value)}
                              className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Add Step Palette */}
              {canManage && (
                <div className="rounded-2xl border border-dashed border-slate-700/80 p-3.5 space-y-2">
                  <div className="text-[11px] text-slate-400 font-medium">
                    {l('+ 追加下一个处理节点：', '+ Append Step:')}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { kind: 'script' as StepKind, icon: Code2 },
                        { kind: 'plugin_action' as StepKind, icon: Zap },
                        { kind: 'ai_process' as StepKind, icon: Bot },
                        { kind: 'condition' as StepKind, icon: Filter },
                        { kind: 'http_request' as StepKind, icon: Globe },
                        { kind: 'approval_gate' as StepKind, icon: ShieldAlert },
                        { kind: 'emit_event' as StepKind, icon: Workflow },
                      ] as const
                    ).map(({ kind, icon: Icon }) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => addStep(kind)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-xs text-slate-200 cursor-pointer transition"
                      >
                        <Icon className="w-3.5 h-3.5 text-indigo-400" />
                        {l(STEP_META[kind].labelZh, STEP_META[kind].labelEn)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Panel: Execution Runs & Persistent State KV */}
          <div className="w-full xl:w-96 border-t xl:border-t-0 xl:border-l border-slate-800/80 bg-slate-950/50 flex flex-col shrink-0 max-h-[38vh] xl:max-h-none">
            <div className="px-3.5 py-2.5 border-b border-slate-800/80 flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setRightTab('runs')}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  rightTab === 'runs'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {l('运行日志', 'Run Logs')} ({runs.length})
              </button>
              <button
                type="button"
                onClick={() => setRightTab('state')}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1 ${
                  rightTab === 'state'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Database className="w-3 h-3" />
                {l('状态记忆 KV', 'State KV')} ({Object.keys(flowKvState).length})
              </button>
            </div>

            {rightTab === 'runs' ? (
              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {runs.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    {l(
                      '暂无执行记录。点击上方「试跑 Dry-Run」或「立即运行」查看逐节点输入输出日志。',
                      'No runs yet. Click Dry-Run or Run Now to inspect step outputs.'
                    )}
                  </div>
                ) : (
                  runs.map((r) => {
                    const pill = statusPill(r.status, l);
                    const open = expandedRunId === r.id;
                    return (
                      <div
                        key={r.id}
                        className="rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedRunId(open ? null : r.id)}
                          className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-800/50 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className={`px-1.5 py-0.5 rounded border text-[10px] ${pill.cls}`}>
                                {pill.text}
                              </span>
                              <span className="text-[11px] font-mono text-slate-300">
                                {r.triggerSource}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 mt-1">
                              {new Date(r.startedAt).toLocaleString()} · {r.durationMs}ms
                            </div>
                          </div>
                        </button>

                        {open && (
                          <div className="px-3 pb-3 pt-1 border-t border-slate-800/80 space-y-2 text-[11px]">
                            {r.status === 'waiting_approval' && canManage && (
                              <div className="flex gap-2 pb-1">
                                <button
                                  type="button"
                                  onClick={() => void handleRespondApproval(r.id, 'approve')}
                                  className="flex-1 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                                >
                                  {l('批准继续执行', 'Approve & Resume')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRespondApproval(r.id, 'reject')}
                                  className="px-3 py-1.5 rounded-lg bg-rose-900/80 hover:bg-rose-800 text-rose-200 cursor-pointer"
                                >
                                  {l('拒绝', 'Reject')}
                                </button>
                              </div>
                            )}

                            {r.errorMessage && (
                              <div className="p-2 rounded bg-rose-950/60 border border-rose-500/35 text-rose-200 font-mono">
                                {r.errorMessage}
                              </div>
                            )}

                            {r.stepLogs.map((sl, si) => (
                              <div
                                key={`${sl.stepId}-${si}`}
                                className="rounded-lg bg-slate-950/80 border border-slate-800/90 p-2 space-y-1"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-slate-200 flex items-center gap-1">
                                    {sl.status === 'ok' ? (
                                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                    ) : sl.status === 'failed' ? (
                                      <XCircle className="w-3 h-3 text-rose-400" />
                                    ) : (
                                      <Clock className="w-3 h-3 text-amber-400" />
                                    )}
                                    {sl.stepName}
                                  </span>
                                  <span className="text-[10px] text-slate-500">{sl.durationMs}ms</span>
                                </div>
                                {sl.logs && sl.logs.length > 0 && (
                                  <div className="text-[10px] font-mono text-amber-300/90">
                                    log: {sl.logs.join(' | ')}
                                  </div>
                                )}
                                {sl.error && (
                                  <div className="text-[10px] font-mono text-rose-300">
                                    {sl.error}
                                  </div>
                                )}
                                {sl.output !== undefined && (
                                  <pre className="text-[10px] font-mono text-slate-400 whitespace-pre-wrap break-all max-h-36 overflow-y-auto">
                                    {JSON.stringify(sl.output, null, 2)}
                                  </pre>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 text-[11px]">
                    {l(
                      '由沙箱脚本 state.set(k, v) 跨次运行持久化保存',
                      'Persisted across runs via state.set(k, v)'
                    )}
                  </span>
                  {canManage && Object.keys(flowKvState).length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        void invokePluginAction('official.automation', 'clear_flow_state', {
                          flowId: editorFlow.id,
                        }).then(() => {
                          setFlowKvState({});
                          onToast(l('已清空该流程的状态记忆', 'Flow KV state cleared'));
                        });
                      }}
                      className="text-[11px] text-rose-400 hover:underline cursor-pointer"
                    >
                      {l('清空', 'Clear')}
                    </button>
                  )}
                </div>
                {Object.keys(flowKvState).length === 0 ? (
                  <div className="p-6 text-center text-slate-500 text-xs">
                    {l('暂无持久化状态数据', 'No saved state keys yet')}
                  </div>
                ) : (
                  <pre className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-[11px] font-mono text-emerald-200 whitespace-pre-wrap break-all">
                    {JSON.stringify(flowKvState, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal: AI Natural Language Flow Generator */}
      {aiModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg rounded-2xl border border-indigo-500/40 bg-slate-950 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <Sparkles className="w-4 h-4 text-indigo-400" />
                {l('AI 一句话生成自动化业务流', 'Generate Automation Flow with AI')}
              </div>
              <button
                type="button"
                onClick={() => setAiModalOpen(false)}
                className="p-1 rounded hover:bg-slate-800 text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              {l(
                '用自然语言描述触发条件、自定义数据清洗/统计规则与动作，系统将自动编排触发器、安全 JS 沙箱脚本与跨插件动作节点。',
                'Describe your trigger, custom data logic, and target plugin actions — NebulaLoom will generate a ready-to-run pipeline with sandboxed JS scripts.'
              )}
            </p>
            <textarea
              rows={4}
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {[
                l(
                  '每天早 9 点统计高优待办并归档到知识库发群通知',
                  'Every day at 9 AM, summarize high-priority tasks, archive to Knowledge Base, and notify team chat'
                ),
                l(
                  '接收外部 Webhook 订单告警，脚本过滤大额异常后建紧急待办',
                  'Receive external Webhook order alerts, filter high-value anomalies via script, and create urgent tasks'
                ),
                l(
                  '会议结束后自动在知识库生成结构化会议纪要草稿',
                  'Automatically generate a structured meeting minutes draft in the Knowledge Base after meetings end'
                ),
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setAiPrompt(sample)}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAiModalOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={aiGenerating || !aiPrompt.trim()}
                onClick={() => void handleAiGenerate()}
                className="keep-white px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {aiGenerating ? l('AI 编排生成中…', 'Generating...') : l('生成并载入画布', 'Generate Flow')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Official Templates Library */}
      {templatesOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-3xl rounded-2xl border border-slate-800 bg-slate-950 p-5 space-y-4 max-h-[85vh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <Layers className="w-4 h-4 text-indigo-400" />
                {l('官方高频自动化模板库', 'Official Automation Templates')}
              </div>
              <button
                type="button"
                onClick={() => setTemplatesOpen(false)}
                className="p-1 rounded hover:bg-slate-800 text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 overflow-y-auto pr-1">
              {templates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-white">{tpl.name}</span>
                      <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 text-[10px] shrink-0">
                        {tpl.category}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">{tpl.description}</p>
                    <div className="text-[10px] text-slate-500">
                      {triggerLabel(tpl.triggerType, l)} · {tpl.steps.length} {l('个节点', 'steps')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCloneTemplate(tpl)}
                    className="keep-white w-full py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    {l('一键使用该模板', 'Use Template')}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
