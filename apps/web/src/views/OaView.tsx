import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Stamp,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest, invokePluginAction, type Principal } from '../api';
import { readHotCache, writeHotCache } from '../lib/client-cache';
import { useI18n } from '../i18n';
import { ConfirmDialog } from '../components/ConfirmDialog';

interface ApprovalAttachment {
  blobId?: string;
  name: string;
  url: string;
  size?: number;
  mimeType?: string;
}

interface ApprovalItem {
  id: string;
  type: string;
  title: string;
  amount: number;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  applicantId?: string;
  applicantName: string;
  channelId?: string | null;
  decidedBy?: string;
  decisionComment?: string;
  attachments?: ApprovalAttachment[];
  metadata?: Record<string, string | number>;
  createdAt: string;
  updatedAt?: string;
}

export function OaView({
  principal,
  realtimeTick,
  onToast,
}: {
  principal?: Principal | null;
  realtimeTick: number;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const cached = readHotCache<ApprovalItem[]>('oa:approvals', principal?.id);
  const [items, setItems] = useState<ApprovalItem[]>(() => cached ?? []);
  const [loading, setLoading] = useState(!cached);
  const [channels, setChannels] = useState<Array<{ id: string; name: string; type?: string }>>([]);

  // Inbox tabs & filters
  const [activeTab, setActiveTab] = useState<'pending_review' | 'mine' | 'processed' | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'expense' | 'leave' | 'general'>('all');
  const [search, setSearch] = useState('');

  // Create approval modal
  const [createOpen, setCreateOpen] = useState(false);
  const [type, setType] = useState<'expense' | 'leave' | 'general'>('expense');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [leaveType, setLeaveType] = useState('年假');
  const [leaveStart, setLeaveStart] = useState('');
  const [leaveEnd, setLeaveEnd] = useState('');
  const [leaveDays, setLeaveDays] = useState('1');
  const [reason, setReason] = useState('');
  const [notifyChannelId, setNotifyChannelId] = useState<string>('');
  const [attachments, setAttachments] = useState<ApprovalAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Decision modal (Approve / Reject with custom comment)
  const [decisionTarget, setDecisionTarget] = useState<{
    item: ApprovalItem;
    decision: 'approved' | 'rejected';
  } | null>(null);
  const [decisionComment, setDecisionComment] = useState('');
  const [deciding, setDeciding] = useState(false);

  // Withdraw confirm dialog
  const [withdrawTarget, setWithdrawTarget] = useState<ApprovalItem | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);

  const canApprove = Boolean(
    principal?.permissions?.includes('*') ||
      principal?.permissions?.includes('oa.approval.approve') ||
      principal?.roles?.includes('admin') ||
      principal?.roles?.includes('owner') ||
      principal?.roles?.includes('manager')
  );
  const isWorkspaceOwnerOrAdmin = Boolean(
    principal?.permissions?.includes('*') ||
      principal?.roles?.includes('admin') ||
      principal?.roles?.includes('owner')
  );

  const canDecideItem = (item: ApprovalItem) =>
    item.status === 'pending' &&
    canApprove &&
    (Boolean(item.applicantId && item.applicantId !== principal?.id) || isWorkspaceOwnerOrAdmin);

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await invokePluginAction<{ approvals: ApprovalItem[] }>(
        'official.oa-approval',
        'list_approvals'
      );
      const list = res.result.approvals ?? [];
      setItems(list);
      writeHotCache('oa:approvals', list, principal?.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(items.length > 0);
  }, [realtimeTick, principal?.workspaceId]);

  useEffect(() => {
    void invokePluginAction<{ channels: Array<{ id: string; name: string; type?: string }> }>(
      'official.im',
      'list_channels',
      {}
    )
      .then((res) => {
        const groupChannels = (res.result.channels ?? []).filter((ch) => ch.type !== 'direct');
        setChannels(groupChannels);
      })
      .catch(() => setChannels([]));
  }, [principal?.workspaceId]);

  useEffect(() => {
    if (!createOpen && !decisionTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (decisionTarget && !deciding) setDecisionTarget(null);
        else if (createOpen && !submitting) setCreateOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [createOpen, decisionTarget, deciding, submitting]);

  // Auto-calculate leave days when dates change
  useEffect(() => {
    if (type === 'leave' && leaveStart && leaveEnd) {
      const s = Date.parse(leaveStart);
      const e = Date.parse(leaveEnd);
      if (!Number.isNaN(s) && !Number.isNaN(e) && e >= s) {
        const days = Math.max(1, Math.round((e - s) / 86_400_000) + 1);
        setLeaveDays(String(days));
      }
    }
  }, [type, leaveStart, leaveEnd]);

  const pendingMyApprovalCount = useMemo(
    () => items.filter((it) => canDecideItem(it)).length,
    [items, canApprove, isWorkspaceOwnerOrAdmin, principal?.id]
  );

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (activeTab === 'pending_review' && !canDecideItem(item)) return false;
      if (activeTab === 'mine' && item.applicantId !== principal?.id) return false;
      if (activeTab === 'processed' && item.status === 'pending') return false;
      if (categoryFilter !== 'all' && item.type !== categoryFilter) return false;
      if (
        q &&
        !item.title.toLowerCase().includes(q) &&
        !item.id.toLowerCase().includes(q) &&
        !item.applicantName.toLowerCase().includes(q) &&
        !(item.reason || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [items, activeTab, categoryFilter, search, principal?.id, canApprove, isWorkspaceOwnerOrAdmin]);

  const handleUploadAttachment = async (file: File) => {
    if (attachments.length >= 5) {
      onToast(l('最多上传 5 个附件凭证', 'Maximum 5 attachments allowed'), 'error');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      onToast(l('单个附件不能超过 10MB', 'Attachment must be under 10MB'), 'error');
      return;
    }
    setUploading(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const dataBase64 = btoa(binary);
      const uploaded = await apiRequest<{
        file: { id: string; filename: string; mimeType: string; sizeBytes: number };
      }>('/api/storage/upload', {
        method: 'POST',
        body: {
          filename: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataBase64,
          accessScope: 'private',
        },
      });
      setAttachments((prev) => [
        ...prev,
        {
          blobId: uploaded.file.id,
          name: uploaded.file.filename,
          url: `/api/storage/files/${uploaded.file.id}`,
          size: uploaded.file.sizeBytes,
          mimeType: uploaded.file.mimeType,
        },
      ]);
      onToast(l(`已上传附件「${file.name}」`, `Uploaded "${file.name}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('上传附件失败', 'Upload failed'), 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || submitting) return;
    setSubmitting(true);
    try {
      const metadata =
        type === 'leave'
          ? {
              leaveType,
              ...(leaveStart ? { startDate: leaveStart } : {}),
              ...(leaveEnd ? { endDate: leaveEnd } : {}),
              days: Math.max(0.5, Number(leaveDays || 1)),
            }
          : {};
      const res = await invokePluginAction<{ cardSentToChannel: boolean }>(
        'official.oa-approval',
        'create_approval',
        {
          type,
          title: title.trim(),
          amount: type === 'leave' ? 0 : Number(amount || 0),
          reason: reason.trim(),
          channelId: notifyChannelId,
          attachments,
          metadata,
        }
      );
      setTitle('');
      setAmount('');
      setReason('');
      setLeaveStart('');
      setLeaveEnd('');
      setLeaveDays('1');
      setNotifyChannelId('');
      setAttachments([]);
      setCreateOpen(false);
      await load(true);
      onToast(
        res.result.cardSentToChannel
          ? l(
              '审批单已提交，并已向所选群聊推送交互审批卡片。',
              'Approval submitted and interactive card posted to the selected group chat.'
            )
          : l('审批单已提交，等待管理员审批。', 'Approval submitted and awaiting reviewer.')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!decisionTarget || deciding) return;
    setDeciding(true);
    try {
      const { item, decision } = decisionTarget;
      const finalComment =
        decisionComment.trim() ||
        (decision === 'approved'
          ? l('审批中心确认同意', 'Approved in Approval Center')
          : l('审批中心驳回', 'Rejected in Approval Center'));
      await invokePluginAction('official.oa-approval', 'decide_approval', {
        approvalId: item.id,
        decision,
        comment: finalComment,
      });
      setDecisionTarget(null);
      setDecisionComment('');
      await load(true);
      onToast(
        decision === 'approved'
          ? l(`审批单 ${item.id} 已同意（群聊卡片已实时同步）`, `Approval ${item.id} approved`)
          : l(`审批单 ${item.id} 已驳回（群聊卡片已实时同步）`, `Approval ${item.id} rejected`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setDeciding(false);
    }
  };

  const handleConfirmWithdraw = async () => {
    if (!withdrawTarget) return;
    setWithdrawing(true);
    try {
      await invokePluginAction('official.oa-approval', 'withdraw_approval', {
        approvalId: withdrawTarget.id,
        reason: l('申请人主动撤回', 'Withdrawn by applicant'),
      });
      setWithdrawTarget(null);
      await load(true);
      onToast(l('审批单已撤回', 'Approval withdrawn'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setWithdrawing(false);
    }
  };

  const categoryLabel = (cat: string) => {
    if (cat === 'expense' || cat === 'procurement') return l('报销/采购', 'Expense');
    if (cat === 'leave') return l('请假', 'Leave');
    return l('通用审批', 'General');
  };

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-4 overflow-y-auto h-full">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Stamp className="w-5 h-5 text-indigo-400" />
            {l('OA 行政审批', 'Approvals')}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {l(
              '报销、请假与行政事项集中审批，支持撤回、审批意见、凭证附件与群聊卡片联动。',
              'Centralized expense, leave, and procurement approvals with reviewer notes, receipts, withdrawal, and chat cards.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="keep-white inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white shadow-sm cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
          {l('发起新审批', 'New Request')}
        </button>
      </div>

      {/* Tabs + Search + Category Filter */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
        <div className="flex items-center gap-1 flex-wrap text-xs">
          {canApprove && (
            <button
              type="button"
              onClick={() => setActiveTab('pending_review')}
              className={`px-3 py-1.5 rounded-lg font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'pending_review'
                  ? 'bg-indigo-600 text-white keep-white'
                  : 'bg-slate-900 border border-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              {l('待我审批', 'Pending Review')}
              {pendingMyApprovalCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-amber-500/25 text-amber-200 text-[10px] font-bold">
                  {pendingMyApprovalCount}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('mine')}
            className={`px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
              activeTab === 'mine'
                ? 'bg-indigo-600 text-white keep-white'
                : 'bg-slate-900 border border-slate-800 text-slate-300 hover:text-white'
            }`}
          >
            {l('我发起的', 'My Requests')}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('processed')}
            className={`px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
              activeTab === 'processed'
                ? 'bg-indigo-600 text-white keep-white'
                : 'bg-slate-900 border border-slate-800 text-slate-300 hover:text-white'
            }`}
          >
            {l('已处理', 'Processed')}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('all')}
            className={`px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
              activeTab === 'all'
                ? 'bg-indigo-600 text-white keep-white'
                : 'bg-slate-900 border border-slate-800 text-slate-300 hover:text-white'
            }`}
          >
            {l('全部', 'All')} ({items.length})
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            aria-label={l('按审批类型筛选', 'Filter by category')}
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as typeof categoryFilter)}
            className="rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200"
          >
            <option value="all">{l('全部类型', 'All Types')}</option>
            <option value="expense">{l('报销 / 采购', 'Expense')}</option>
            <option value="leave">{l('员工请假', 'Leave')}</option>
            <option value="general">{l('通用行政', 'General')}</option>
          </select>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={l('搜索标题/申请人...', 'Search requests...')}
              className="pl-8 pr-2.5 py-1.5 w-44 rounded-lg bg-slate-900 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>
        </div>
      </div>

      {/* Approval List */}
      <div className="space-y-3">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-xs text-slate-400 gap-2">
            <RefreshCw className="w-4 h-4 animate-spin" />
            {l('正在加载审批单...', 'Loading approvals...')}
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-10 text-center space-y-2">
            <Stamp className="w-7 h-7 text-slate-600 mx-auto" />
            <div className="text-xs font-medium text-slate-300">
              {l('当前分类暂无审批记录', 'No approvals in this view')}
            </div>
            <div className="text-[11px] text-slate-500">
              {l('点击右上角「发起新审批」提交申请，或切换其他标签查看。', 'Click "New Request" above or switch tabs.')}
            </div>
          </div>
        ) : (
          visibleItems.map((item) => {
            const canDecide = canDecideItem(item);
            const canWithdraw = item.status === 'pending' && item.applicantId === principal?.id;
            const meta = item.metadata ?? {};
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-slate-800 bg-slate-900/60 hover:border-slate-700/80 transition p-4 space-y-2.5"
              >
                <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                        {categoryLabel(item.type)}
                      </span>
                      <span className="text-sm font-semibold text-white">{localizeText(item.title)}</span>
                      <span className="text-[11px] font-mono text-slate-500">{item.id}</span>
                      {item.amount > 0 && (
                        <span className="text-xs font-semibold text-amber-300">
                          ¥ {item.amount.toLocaleString()}
                        </span>
                      )}
                      {item.type === 'leave' && (meta.startDate || meta.days) && (
                        <span className="text-[11px] text-sky-300 bg-sky-500/10 border border-sky-500/25 px-2 py-0.5 rounded-md">
                          {[
                            meta.leaveType === 'annual'
                              ? l('年假', 'Annual')
                              : meta.leaveType === 'sick'
                                ? l('病假', 'Sick')
                                : meta.leaveType === 'personal'
                                  ? l('事假', 'Personal')
                                  : meta.leaveType === 'comp'
                                    ? l('调休', 'Comp')
                                    : meta.leaveType,
                            meta.startDate && meta.endDate ? `${meta.startDate} ~ ${meta.endDate}` : meta.startDate,
                            meta.days ? `${meta.days}${l('天', 'd')}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </div>

                    <div className="text-xs text-slate-400">
                      {l('申请人：', 'Applicant: ')}
                      <span className="text-slate-200">{localizeText(item.applicantName)}</span>
                      {' · '}
                      {new Date(item.createdAt).toLocaleString()}
                    </div>
                    {item.reason && (
                      <div className="text-xs text-slate-300 whitespace-pre-wrap">{item.reason}</div>
                    )}

                    {/* Attachments */}
                    {item.attachments && item.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {item.attachments.map((att, idx) => (
                          <a
                            key={`${att.url}-${idx}`}
                            href={att.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 hover:border-indigo-500/50 text-[11px] text-sky-300"
                          >
                            <Paperclip className="w-3 h-3" />
                            <span className="truncate max-w-[180px]">{att.name}</span>
                          </a>
                        ))}
                      </div>
                    )}

                    {/* Decision / Audit Timeline */}
                    {item.decidedBy && (
                      <div className="text-[11px] text-slate-400 bg-slate-950/60 border border-slate-800/70 rounded-lg px-2.5 py-1.5 flex flex-wrap items-center gap-2">
                        <span className="font-medium text-slate-300">
                          {item.status === 'withdrawn'
                            ? l('撤回人：', 'Withdrawn by: ')
                            : l('审批人：', 'Reviewed by: ')}
                          {localizeText(item.decidedBy)}
                        </span>
                        {item.decisionComment && (
                          <span className="text-slate-400">· {item.decisionComment}</span>
                        )}
                        {item.updatedAt && (
                          <span className="text-slate-500 ml-auto">
                            {new Date(item.updatedAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Actions / Status Pill */}
                  <div className="flex items-center gap-2 shrink-0">
                    {item.status === 'pending' ? (
                      <>
                        {canWithdraw && (
                          <button
                            type="button"
                            onClick={() => setWithdrawTarget(item)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800/70 hover:bg-slate-800 text-xs text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" /> {l('撤回', 'Withdraw')}
                          </button>
                        )}
                        {canDecide ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setDecisionComment('');
                                setDecisionTarget({ item, decision: 'approved' });
                              }}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white keep-white cursor-pointer"
                            >
                              {l('同意', 'Approve')}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDecisionComment('');
                                setDecisionTarget({ item, decision: 'rejected' });
                              }}
                              className="px-3 py-1.5 rounded-lg bg-rose-600/85 hover:bg-rose-500 text-xs font-medium text-white keep-white cursor-pointer"
                            >
                              {l('驳回', 'Reject')}
                            </button>
                          </>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-medium">
                            <Clock className="w-3.5 h-3.5" /> {l('待审批', 'Pending')}
                          </span>
                        )}
                      </>
                    ) : item.status === 'approved' ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" /> {l('已通过', 'Approved')}
                      </span>
                    ) : item.status === 'withdrawn' ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-700/60 text-slate-300 text-xs font-medium">
                        <RotateCcw className="w-3.5 h-3.5" /> {l('已撤回', 'Withdrawn')}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-500/20 text-rose-300 text-xs font-medium">
                        <XCircle className="w-3.5 h-3.5" /> {l('已驳回', 'Rejected')}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Create New Approval Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !submitting && setCreateOpen(false)}
        >
          <form
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Stamp className="w-4 h-4 text-indigo-400" />
                {l('发起新审批', 'New Approval Request')}
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3.5 text-xs">
              <div className="grid grid-cols-3 gap-2">
                {(['expense', 'leave', 'general'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setType(cat)}
                    className={`py-2 px-3 rounded-xl border font-medium cursor-pointer transition ${
                      type === cat
                        ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {cat === 'expense'
                      ? l('报销 / 采购', 'Expense')
                      : cat === 'leave'
                        ? l('员工请假', 'Time Off')
                        : l('通用审批', 'General')}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">{l('申请标题 *', 'Title *')}</label>
                <input
                  autoFocus
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={
                    type === 'leave'
                      ? l('例如：年假申请（周四至周五）', 'e.g. Annual Leave (Thu–Fri)')
                      : l('例如：采购开发测试服务器', 'e.g. Cloud Test Server Procurement')
                  }
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              {type === 'leave' ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">{l('假期类型', 'Leave Type')}</label>
                    <select
                      value={leaveType}
                      onChange={(e) => setLeaveType(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white"
                    >
                      <option value="年假">{l('年假', 'Annual')}</option>
                      <option value="事假">{l('事假', 'Personal')}</option>
                      <option value="病假">{l('病假', 'Sick')}</option>
                      <option value="调休">{l('调休', 'Comp-off')}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">{l('开始日期', 'Start')}</label>
                    <input
                      type="date"
                      value={leaveStart}
                      onChange={(e) => setLeaveStart(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">{l('结束日期', 'End')}</label>
                    <input
                      type="date"
                      value={leaveEnd}
                      onChange={(e) => setLeaveEnd(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">{l('天数', 'Days')}</label>
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      value={leaveDays}
                      onChange={(e) => setLeaveDays(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    {l('涉及金额 (¥，选填)', 'Amount (optional)')}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder={l('例如 580', 'e.g. 580')}
                    className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>
              )}

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">{l('申请事由', 'Reason / Notes')}</label>
                <textarea
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={l('填写申请背景、用途或交接说明...', 'Enter context, purpose, or coverage notes...')}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white resize-none focus:outline-none focus:border-indigo-500"
                />
              </div>

              {/* Attachment Upload */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] text-slate-400">
                    {l('附件凭证（发票/证明，最多 5 个）', 'Supporting Attachments (max 5)')}
                  </label>
                  <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadAttachment(f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-3 h-3" />
                    {uploading ? l('上传中...', 'Uploading...') : l('上传附件', 'Upload File')}
                  </button>
                </div>
                {attachments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {attachments.map((att, idx) => (
                      <span
                        key={`${att.url}-${idx}`}
                        className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-200"
                      >
                        <Paperclip className="w-3 h-3 text-sky-400" />
                        <span className="truncate max-w-[160px]">{att.name}</span>
                        <button
                          type="button"
                          onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-slate-500 hover:text-rose-400 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  {l('通知群聊（可选）', 'Notify Group Chat (optional)')}
                </label>
                <select
                  value={notifyChannelId}
                  onChange={(e) => setNotifyChannelId(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                >
                  <option value="">{l('仅保留在审批中心（不发群消息）', 'Approvals center only (no chat card)')}</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      # {localizeText(ch.name)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={submitting || !title.trim()}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white keep-white disabled:opacity-50 cursor-pointer"
              >
                {submitting
                  ? l('提交中...', 'Submitting...')
                  : notifyChannelId
                    ? l('提交并推送审批卡片', 'Submit & Notify Chat')
                    : l('提交审批申请', 'Submit Request')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Decision Modal (Approve / Reject with Comment) */}
      {decisionTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !deciding && setDecisionTarget(null)}
        >
          <form
            onSubmit={handleConfirmDecision}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">
                {decisionTarget.decision === 'approved'
                  ? l('确认同意该审批单', 'Approve Request')
                  : l('填写驳回意见', 'Reject Request')}
              </h3>
              <button
                type="button"
                onClick={() => setDecisionTarget(null)}
                className="text-slate-400 hover:text-white p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-xl bg-slate-950/70 border border-slate-800 px-3 py-2.5 text-xs space-y-1">
              <div className="font-semibold text-white">{localizeText(decisionTarget.item.title)}</div>
              <div className="text-slate-400">
                {l('申请人：', 'Applicant: ')}
                {localizeText(decisionTarget.item.applicantName)}
                {decisionTarget.item.amount > 0 ? ` · ¥${decisionTarget.item.amount.toLocaleString()}` : ''}
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                {decisionTarget.decision === 'rejected'
                  ? l('驳回原因（建议填写，便于申请人修改重提）', 'Rejection reason (recommended)')
                  : l('审批意见（选填）', 'Approval note (optional)')}
              </label>
              <textarea
                autoFocus
                rows={3}
                value={decisionComment}
                onChange={(e) => setDecisionComment(e.target.value)}
                placeholder={
                  decisionTarget.decision === 'rejected'
                    ? l('例如：请补充供应商报价单后再提交', 'e.g. Please attach vendor quote and resubmit')
                    : l('例如：预算合理，同意执行', 'e.g. Budget looks good, approved')
                }
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white resize-none focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDecisionTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={deciding}
                className={`px-4 py-2 rounded-xl text-xs font-semibold text-white keep-white disabled:opacity-50 cursor-pointer ${
                  decisionTarget.decision === 'approved'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-rose-600 hover:bg-rose-500'
                }`}
              >
                {deciding
                  ? l('处理中...', 'Processing...')
                  : decisionTarget.decision === 'approved'
                    ? l('确认同意', 'Confirm Approve')
                    : l('确认驳回', 'Confirm Reject')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(withdrawTarget)}
        title={l('确认撤回该审批申请？', 'Withdraw this request?')}
        description={
          withdrawTarget
            ? l(
                `撤回「${localizeText(withdrawTarget.title)}」后，群聊中的审批卡片将同步标记为已撤回。`,
                `Withdrawing "${localizeText(withdrawTarget.title)}" will update any linked chat card as withdrawn.`
              )
            : ''
        }
        confirmLabel={l('确认撤回', 'Withdraw')}
        tone="warning"
        busy={withdrawing}
        onConfirm={handleConfirmWithdraw}
        onCancel={() => setWithdrawTarget(null)}
      />
    </div>
  );
}
