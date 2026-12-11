import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, PlusCircle, XCircle } from 'lucide-react';
import { invokePluginAction } from '../api';
import { readHotCache, writeHotCache } from '../lib/client-cache';
import { useI18n } from '../i18n';

interface ApprovalItem {
  id: string;
  type: string;
  title: string;
  amount: number;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  applicantName: string;
  decidedBy?: string;
  decisionComment?: string;
  createdAt: string;
}

export function OaView({
  realtimeTick,
  onToast,
}: {
  realtimeTick: number;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const [items, setItems] = useState<ApprovalItem[]>(
    () => readHotCache<ApprovalItem[]>('oa:approvals') ?? []
  );
  const [type, setType] = useState('expense');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('2800');
  const [reason, setReason] = useState('');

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
          channelId: 'chn_general',
        }
      );
      setTitle('');
      setReason('');
      await load();
      onToast(
        res.result.cardSentToChannel
          ? l(
              '审批单已创建，并已自动向全员协同群推送交互审批卡片！',
              'Approval created and interactive card sent to team chat!'
            )
          : l('审批单已创建', 'Approval created')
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
        <h2 className="text-xl font-bold text-white">{l('OA 行政审批流', 'OA Approval Workflows')}</h2>
        <p className="text-xs text-slate-400 mt-1">
          {l(
            '演示“插件扩展插件”：独立数据 Schema 隔离 + 可选消费 cap:messaging/v1 推送群聊交互卡片 + 暴露 beforeApprove 扩展钩子。',
            'Plugin-extending-plugin showcase: isolated DB schema + optional cap:messaging/v1 interactive IM cards + beforeApprove hook pipeline.'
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
          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
            className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          >
            <option value="expense">{l('报销 / 采购', 'Expense / Procurement')}</option>
            <option value="leave">{l('员工请假', 'Time Off / Leave')}</option>
            <option value="general">{l('通用行政审批', 'General Approval')}</option>
          </select>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            placeholder={l('标题（例如：采购开发测试服务器）', 'Title (e.g. Cloud Test Server Procurement)')}
            className="md:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          />
          <input
            type="number"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={l('金额 (¥)', 'Amount')}
            className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          />
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={l('填写申请事由...', 'Enter reason or notes...')}
            className="flex-1 min-w-0 rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          />
          <button
            type="submit"
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer shrink-0 whitespace-nowrap"
          >
            {l('提交并推送群卡片', 'Submit & Send Card')}
          </button>
        </div>
      </form>

      <div className="space-y-3">
        {items.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
            {l(
              '暂无审批单，试试在上方发起一条，或让内置 AI Harness 帮你发起审批。',
              'No approvals yet. Create one above or ask the built-in AI Harness to submit one.'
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
                <>
                  <span className="inline-flex items-center gap-1 text-xs text-amber-300 mr-2">
                    <Clock className="w-3.5 h-3.5" /> {l('待审批', 'Pending')}
                  </span>
                  <button
                    onClick={() => handleDecide(item.id, 'approved')}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white cursor-pointer"
                  >
                    {l('同意', 'Approve')}
                  </button>
                  <button
                    onClick={() => handleDecide(item.id, 'rejected')}
                    className="px-3 py-1.5 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-xs font-medium text-white cursor-pointer"
                  >
                    {l('驳回', 'Reject')}
                  </button>
                </>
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
