import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, PlusCircle, XCircle } from 'lucide-react';
import { invokePluginAction, type Principal } from '../api';
import { readHotCache, writeHotCache } from '../lib/client-cache';
import { useI18n } from '../i18n';

interface ApprovalItem {
  id: string;
  type: string;
  title: string;
  amount: number;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  applicantId?: string;
  applicantName: string;
  channelId?: string | null;
  decidedBy?: string;
  decisionComment?: string;
  createdAt: string;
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
  const [items, setItems] = useState<ApprovalItem[]>(
    () => readHotCache<ApprovalItem[]>('oa:approvals') ?? []
  );
  const [channels, setChannels] = useState<Array<{ id: string; name: string; type?: string }>>([]);
  const [type, setType] = useState('expense');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [notifyChannelId, setNotifyChannelId] = useState<string>('');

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

  const load = async () => {
    try {
      const res = await invokePluginAction<{ approvals: ApprovalItem[] }>(
        'official.oa-approval',
        'list_approvals'
      );
      setItems(res.result.approvals);
      writeHotCache('oa:approvals', res.result.approvals);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  useEffect(() => {
    void load();
  }, [realtimeTick]);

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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const res = await invokePluginAction<{ cardSentToChannel: boolean }>(
        'official.oa-approval',
        'create_approval',
        {
          type,
          title: title.trim(),
          amount: Number(amount || 0),
          reason: reason.trim(),
          channelId: notifyChannelId,
        }
      );
      setTitle('');
      setAmount('');
      setReason('');
      setNotifyChannelId('');
      await load();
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
    }
  };

  const handleDecide = async (id: string, decision: 'approved' | 'rejected') => {
    try {
      await invokePluginAction('official.oa-approval', 'decide_approval', {
        approvalId: id,
        decision,
        comment:
          decision === 'approved'
            ? l('审批中心确认同意', 'Approved in Approval Center')
            : l('审批中心驳回', 'Rejected in Approval Center'),
      });
      await load();
      onToast(
        decision === 'approved'
          ? l(`审批单 ${id} 已同意（群聊卡片已实时同步更新）`, `Approval ${id} approved (chat card synced)`)
          : l(`审批单 ${id} 已驳回（群聊卡片已实时同步更新）`, `Approval ${id} rejected (chat card synced)`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-5 overflow-y-auto h-full">
      <div>
        <h2 className="text-xl font-bold text-white">{l('OA 行政审批', 'Approvals')}</h2>
        <p className="text-xs text-slate-400 mt-1">
          {l(
            '发起报销、请假与行政审批，按需推送到指定群聊同步审批进度，所有处理记录自动写入审计链。',
            'Submit expense, leave, and procurement requests with optional group-chat notification cards and full audit history.'
          )}
        </p>
      </div>

      <form
        onSubmit={handleCreate}
        className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3"
      >
        <div className="text-sm font-semibold text-white flex items-center gap-2">
          <PlusCircle className="w-4 h-4 text-indigo-400" /> {l('发起新审批', 'New Approval Request')}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">{l('审批类型', 'Category')}</label>
            <select
              value={type}
              onChange={(e) => setType(e.target.value)}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
            >
              <option value="expense">{l('报销 / 采购', 'Expense / Procurement')}</option>
              <option value="leave">{l('员工请假', 'Time Off / Leave')}</option>
              <option value="general">{l('通用行政审批', 'General Approval')}</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <label className="block text-[11px] text-slate-400 mb-1">{l('申请标题 *', 'Title *')}</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              placeholder={l('例如：采购开发测试服务器', 'e.g. Cloud Test Server Procurement')}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">{l('涉及金额 (¥，选填)', 'Amount (optional)')}</label>
            <input
              type="number"
              min="0"
              step="any"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={l('例如 580', 'e.g. 580')}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
            />
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="block text-[11px] text-slate-400 mb-1">{l('申请事由', 'Reason / Notes')}</label>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={l('填写申请背景、用途或时间说明...', 'Enter context, purpose, or dates...')}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">{l('通知群聊（可选）', 'Notify Group Chat (optional)')}</label>
            <select
              value={notifyChannelId}
              onChange={(e) => setNotifyChannelId(e.target.value)}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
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
        <div className="flex justify-end">
          <button
            type="submit"
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white keep-white cursor-pointer shrink-0 whitespace-nowrap"
          >
            {notifyChannelId
              ? l('提交并推送审批卡片', 'Submit & Notify Chat')
              : l('提交审批申请', 'Submit Request')}
          </button>
        </div>
      </form>

      <div className="space-y-3">
        {items.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
            {l(
              '暂无审批单，试试在上方发起一条，或让内置 AI 助手帮你发起审批。',
              'No approvals yet. Create one above or ask the AI Assistant to submit one.'
            )}
          </div>
        )}
        {items.map((item) => (
          <div
            key={item.id}
            className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3"
          >
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-white">{localizeText(item.title)}</span>
                <span className="text-[11px] font-mono text-slate-400">{item.id}</span>
                {item.amount > 0 && (
                  <span className="text-xs font-semibold text-amber-300">
                    ¥ {item.amount.toLocaleString()}
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-400">
                {l('申请人：', 'Applicant: ')}
                {localizeText(item.applicantName)} · {l('事由：', 'Reason: ')}
                {item.reason || l('无', 'None')}
              </div>
              {item.decidedBy && (
                <div className="text-xs text-slate-500">
                  {l('处理人：', 'Reviewed by: ')}
                  {localizeText(item.decidedBy)}
                  {l('（', ' (')}
                  {item.decisionComment || l('已处理', 'Processed')}
                  {l('）', ')')}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {item.status === 'pending' ? (
                canApprove && (Boolean(item.applicantId && item.applicantId !== principal?.id) || isWorkspaceOwnerOrAdmin) ? (
                  <>
                    <span className="inline-flex items-center gap-1 text-xs text-amber-300 mr-2">
                      <Clock className="w-3.5 h-3.5" /> {l('待审批', 'Pending')}
                    </span>
                    <button
                      onClick={() => handleDecide(item.id, 'approved')}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white keep-white cursor-pointer"
                    >
                      {l('同意', 'Approve')}
                    </button>
                    <button
                      onClick={() => handleDecide(item.id, 'rejected')}
                      className="px-3 py-1.5 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-xs font-medium text-white keep-white cursor-pointer"
                    >
                      {l('驳回', 'Reject')}
                    </button>
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-medium">
                    <Clock className="w-3.5 h-3.5" /> {l('待管理员审批', 'Awaiting Reviewer')}
                  </span>
                )
              ) : item.status === 'approved' ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" /> {l('已通过', 'Approved')}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-500/20 text-rose-300 text-xs font-medium">
                  <XCircle className="w-3.5 h-3.5" /> {l('已驳回', 'Rejected')}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
