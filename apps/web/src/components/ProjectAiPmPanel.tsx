import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Clock,
  ListChecks,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { apiRequest } from '../api';
import { useI18n } from '../i18n';

interface AiPmProposal {
  id: string;
  kind: 'create_tasks' | 'post_digest' | 'followup_reminder';
  title: string;
  summary: string;
  payload: {
    tasks?: Array<{ title: string; priority: string; assigneeId?: string; assigneeName?: string }>;
    messageText?: string;
  };
  status:
    | 'pending'
    | 'executing'
    | 'approved'
    | 'partial'
    | 'failed'
    | 'rejected'
    | 'invalidated'
    | 'compensating'
    | 'partially_compensated'
    | 'compensated';
  correlationId?: string;
  policyRevisionSnapshot?: number;
  argsHash?: string;
  impactPreview?: {
    summary?: string;
    compensable?: boolean;
    targetCount?: number;
  } | null;
  verificationStatus?: 'accepted' | 'executed' | 'verified' | 'failed' | 'unknown' | null;
  verificationDetail?: string | null;
  createdByName: string;
  reviewedByName?: string | null;
  createdAt: string;
}

interface AiPmOverview {
  ok: boolean;
  canManageSchedule: boolean;
  canApproveProposals: boolean;
  healthMetrics: {
    memberCount: number;
    externalMemberCount: number;
    totalTasks: number;
    todoTasks: number;
    inProgressTasks: number;
    doneTasks: number;
    unassignedOpenTasks: number;
  };
  schedule: {
    enabled: boolean;
    cadence: 'off' | 'every_6h' | 'daily' | 'weekly';
    mode: 'propose_only' | 'post_digest';
    lastRunAt: string | null;
    nextRunAt: string | null;
  };
  proposals: AiPmProposal[];
}

export function ProjectAiPmPanel({
  projectId,
  aiEnabled,
  onMutated,
  onToast,
}: {
  projectId: string;
  aiEnabled: boolean;
  onMutated: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const [data, setData] = useState<AiPmOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const [cadence, setCadence] = useState<'off' | 'every_6h' | 'daily' | 'weekly'>('off');
  const [mode, setMode] = useState<'propose_only' | 'post_digest'>('propose_only');

  const loadOverview = useCallback(async () => {
    try {
      const res = await apiRequest<AiPmOverview>(`/api/projects/${encodeURIComponent(projectId)}/ai-pm/overview`);
      setData(res);
      setCadence(res.schedule.cadence);
      setMode(res.schedule.mode);
    } catch {
      setData(null);
    }
  }, [projectId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handlePropose = async (proposeMode: 'extract_tasks' | 'standup_digest' | 'risk_followup') => {
    setBusy(true);
    try {
      await apiRequest(`/api/projects/${encodeURIComponent(projectId)}/ai-pm/propose`, {
        method: 'POST',
        body: { mode: proposeMode },
      });
      await loadOverview();
      onToast(l('已生成 AI 提案草案，请人工审核确认后再执行', 'AI proposal drafted — review & approve below'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async (propId: string, expectedArgsHash?: string) => {
    setBusy(true);
    try {
      const res = await apiRequest<{ verificationDetail?: string }>(
        `/api/projects/${encodeURIComponent(projectId)}/ai-pm/proposals/${encodeURIComponent(propId)}/approve`,
        { method: 'POST', body: expectedArgsHash ? { expectedArgsHash } : {} }
      );
      await loadOverview();
      onMutated();
      onToast(
        res.verificationDetail ||
          l('已批准并执行该 AI 提案（已回查结果并写入审计链）', 'Proposal approved, verified & logged')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async (propId: string) => {
    setBusy(true);
    try {
      const res = await apiRequest<{
        proposal?: { status?: string };
        verificationStatus?: string;
        verificationDetail?: string;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/ai-pm/proposals/${encodeURIComponent(propId)}/resume`,
        { method: 'POST', body: {} }
      );
      await loadOverview();
      onMutated();
      if (res.proposal?.status === 'approved' && res.verificationStatus === 'verified') {
        onToast(res.verificationDetail || l('已从断点幂等恢复执行并完成核验', 'Proposal resumed & verified'));
      } else {
        onToast(
          res.verificationDetail ||
            l(`恢复后当前状态为 ${res.proposal?.status || 'partial'}，仍需核对或重试`, 'Resume partially completed — check status'),
          'error'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCompensate = async (propId: string) => {
    setBusy(true);
    try {
      const res = await apiRequest<{ partial?: boolean; compensationResult?: { manualReviewTaskIds?: string[] } }>(
        `/api/projects/${encodeURIComponent(projectId)}/ai-pm/proposals/${encodeURIComponent(propId)}/compensate`,
        { method: 'POST', body: {} }
      );
      await loadOverview();
      onMutated();
      if (res.partial) {
        const manualCount = res.compensationResult?.manualReviewTaskIds?.length ?? 0;
        onToast(
          manualCount > 0
            ? l(`已部分补偿：${manualCount} 条任务已被人工编辑，已保护转人工核对`, `Partially undone (${manualCount} human-edited tasks preserved for manual review)`)
            : l('已部分补偿撤销，部分任务待重试或人工核对', 'Partially undone — retry remaining items'),
          'error'
        );
      } else {
        onToast(l('已执行安全补偿撤销并回查确认移除', 'Compensation undo verified'));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async (propId: string) => {
    setBusy(true);
    try {
      await apiRequest(
        `/api/projects/${encodeURIComponent(projectId)}/ai-pm/proposals/${encodeURIComponent(propId)}/reject`,
        { method: 'POST', body: {} }
      );
      await loadOverview();
      onToast(l('已拒绝该提案（零副作用）', 'Proposal rejected'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSchedule = async () => {
    setBusy(true);
    try {
      await apiRequest(`/api/projects/${encodeURIComponent(projectId)}/ai-pm/schedule`, {
        method: 'PUT',
        body: { cadence, mode },
      });
      await loadOverview();
      onToast(l('周期性 AI 跟进策略已保存', 'Follow-up schedule saved'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRunCheckNow = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ mode?: string }>(
        `/api/projects/${encodeURIComponent(projectId)}/ai-pm/run-check`,
        { method: 'POST' }
      );
      await loadOverview();
      onMutated();
      onToast(
        res.mode === 'post_digest'
          ? l('已完成巡检并将只读进度简报发至项目群', 'Check complete — digest posted to project chat')
          : l('已完成巡检并生成待审批风险提案', 'Check complete — pending proposal created')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!data) return null;
  const pending = data.proposals.filter((p) => p.status === 'pending');
  const recentExecuted = data.proposals.filter(
    (p) =>
      p.status === 'approved' ||
      p.status === 'partial' ||
      p.status === 'failed' ||
      p.status === 'executing' ||
      p.status === 'compensating' ||
      p.status === 'partially_compensated' ||
      p.status === 'compensated' ||
      p.status === 'invalidated'
  ).slice(0, 5);

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-bold text-white">
          <Sparkles className="w-4 h-4 text-amber-400" />
          <span>{l('AI 项目经理 · 授权执行、结果回查与补偿', 'AI Project Manager · Verified HITL & Undo')}</span>
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Health KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
          <div className="text-[10px] text-slate-500">{l('已完成待办', 'Done Tasks')}</div>
          <div className="text-sm font-bold text-emerald-300">
            {data.healthMetrics.doneTasks} / {data.healthMetrics.totalTasks}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
          <div className="text-[10px] text-slate-500">{l('进行中', 'In Progress')}</div>
          <div className="text-sm font-bold text-indigo-300">{data.healthMetrics.inProgressTasks}</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
          <div className="text-[10px] text-slate-500">{l('未认领待办', 'Unassigned Open')}</div>
          <div className={`text-sm font-bold ${data.healthMetrics.unassignedOpenTasks > 0 ? 'text-amber-300' : 'text-slate-300'}`}>
            {data.healthMetrics.unassignedOpenTasks}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
          <div className="text-[10px] text-slate-500">{l('待审批 AI 提案', 'Pending Proposals')}</div>
          <div className="text-sm font-bold text-cyan-300">{pending.length}</div>
        </div>
      </div>

      {/* Quick HITL Proposal Triggers */}
      <div className="flex flex-wrap gap-2 text-xs">
        <button
          type="button"
          disabled={!aiEnabled || busy}
          onClick={() => void handlePropose('extract_tasks')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600/20 border border-indigo-500/40 hover:bg-indigo-600/35 text-indigo-200 font-medium cursor-pointer disabled:opacity-50"
        >
          <ListChecks className="w-3.5 h-3.5" />
          {l('提炼待办草案（需审批）', 'Draft Tasks (HITL)')}
        </button>
        <button
          type="button"
          disabled={!aiEnabled || busy}
          onClick={() => void handlePropose('standup_digest')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600/15 border border-emerald-500/35 hover:bg-emerald-600/30 text-emerald-200 font-medium cursor-pointer disabled:opacity-50"
        >
          <Sparkles className="w-3.5 h-3.5" />
          {l('生成进度简报草案', 'Draft Progress Digest')}
        </button>
        <button
          type="button"
          disabled={!aiEnabled || busy}
          onClick={() => void handlePropose('risk_followup')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600/15 border border-amber-500/35 hover:bg-amber-600/30 text-amber-200 font-medium cursor-pointer disabled:opacity-50"
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          {l('风险与阻塞跟进草案', 'Draft Risk Follow-up')}
        </button>
      </div>

      {/* Pending HITL Proposals */}
      {pending.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-amber-300">
            {l(`待人工授权执行提案 (${pending.length})`, `Pending Human Approval (${pending.length})`)}
          </div>
          {pending.map((p) => (
            <div key={p.id} className="rounded-xl border border-amber-500/35 bg-slate-950/80 p-3 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-white">{p.title}</div>
                <span className="text-[10px] text-slate-500">{p.createdByName}</span>
              </div>
              <p className="text-[11px] text-slate-400">{p.summary}</p>
              {p.impactPreview?.summary && (
                <div className="rounded-lg border border-indigo-500/30 bg-indigo-950/30 px-2.5 py-1.5 text-[11px] text-indigo-200 flex flex-wrap items-center justify-between gap-1">
                  <span>{p.impactPreview.summary}</span>
                  {p.policyRevisionSnapshot && (
                    <span className="font-mono text-[10px] opacity-75">
                      v{p.policyRevisionSnapshot}
                      {p.argsHash ? ` · #${p.argsHash.slice(0, 8)}` : ''}
                    </span>
                  )}
                </div>
              )}
              {p.payload.tasks && p.payload.tasks.length > 0 && (
                <ul className="space-y-1 pl-3 list-disc text-[11px] text-slate-200">
                  {p.payload.tasks.map((t, idx) => (
                    <li key={idx}>
                      {t.title} <span className="text-slate-500">({t.priority})</span>
                    </li>
                  ))}
                </ul>
              )}
              {p.payload.messageText && (
                <div className="rounded-lg bg-slate-900 border border-slate-800 p-2 text-[11px] text-slate-200 whitespace-pre-wrap">
                  {p.payload.messageText}
                </div>
              )}
              {data.canApproveProposals && (
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleApprove(p.id, p.argsHash)}
                    className="keep-white inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {l('批准并执行', 'Approve & Execute')}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReject(p.id)}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer disabled:opacity-50"
                  >
                    <X className="w-3.5 h-3.5" />
                    {l('拒绝', 'Reject')}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Recent Executed / Verified / Compensated Proposals */}
      {recentExecuted.length > 0 && (
        <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
          <div className="text-[11px] font-semibold text-slate-400">
            {l('最近执行与结果核验记录', 'Recent Verified Executions')}
          </div>
          {recentExecuted.map((p) => (
            <div
              key={p.id}
              className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-medium text-slate-200 truncate">{p.title}</span>
                  {p.status === 'compensated' ? (
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                      {l('已补偿撤销', 'Undone')}
                    </span>
                  ) : p.status === 'partially_compensated' ? (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[10px]">
                      {l('部分补偿(含人工保护/待重试)', 'Partially Undone')}
                    </span>
                  ) : p.status === 'partial' ? (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[10px]">
                      {l('部分完成(可断点恢复)', 'Partial — Resumable')}
                    </span>
                  ) : p.status === 'failed' ? (
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-200 text-[10px]">
                      {l('执行失败', 'Failed')}
                    </span>
                  ) : p.status === 'invalidated' ? (
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 text-[10px]">
                      {l('策略漂移已作废', 'Invalidated')}
                    </span>
                  ) : p.verificationStatus === 'verified' ? (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">
                      {l('结果已回查确认', 'Verified')}
                    </span>
                  ) : p.verificationStatus === 'unknown' ? (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px]">
                      {l('状态未知(需人工核对)', 'Unknown')}
                    </span>
                  ) : null}
                </div>
                {p.verificationDetail && (
                  <div className="text-[10px] text-slate-500 truncate">{p.verificationDetail}</div>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {data.canApproveProposals &&
                  p.kind === 'create_tasks' &&
                  (p.status === 'partial' || p.status === 'failed') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResume(p.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className="w-3 h-3" />
                    {l('断点恢复', 'Resume')}
                  </button>
                )}
                {data.canManageSchedule &&
                  (p.status === 'approved' || p.status === 'partial' || p.status === 'partially_compensated') &&
                  p.kind === 'create_tasks' &&
                  p.verificationStatus !== 'unknown' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCompensate(p.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-900 hover:bg-rose-950/50 hover:border-rose-500/40 hover:text-rose-200 text-slate-300 cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {p.status === 'partially_compensated'
                        ? l('重试剩余补偿', 'Retry Undo')
                        : l('撤销补偿', 'Undo Tasks')}
                    </button>
                  )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Periodic Follow-up Cadence */}
      {data.canManageSchedule && (
        <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center gap-2 text-xs">
          <Clock className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span className="text-slate-300 font-medium">{l('周期跟进：', 'Cadence:')}</span>
          <select
            value={cadence}
            onChange={(e) => setCadence(e.target.value as 'off' | 'every_6h' | 'daily' | 'weekly')}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-white"
          >
            <option value="off">{l('关闭自动巡检', 'Off')}</option>
            <option value="every_6h">{l('每 6 小时', 'Every 6h')}</option>
            <option value="daily">{l('每日跟进', 'Daily')}</option>
            <option value="weekly">{l('每周汇总', 'Weekly')}</option>
          </select>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as 'propose_only' | 'post_digest')}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-white"
          >
            <option value="propose_only">{l('仅生成人工审批草案 (HITL)', 'Propose only (HITL)')}</option>
            <option value="post_digest">{l('发送只读进度简报至项目群', 'Post read-only digest')}</option>
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSaveSchedule()}
            className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white keep-white font-medium cursor-pointer disabled:opacity-50"
          >
            {l('保存策略', 'Save')}
          </button>
          <button
            type="button"
            disabled={!aiEnabled || busy}
            onClick={() => void handleRunCheckNow()}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3 h-3 text-emerald-400" />
            {l('立即巡检', 'Run Check')}
          </button>
        </div>
      )}
    </div>
  );
}
