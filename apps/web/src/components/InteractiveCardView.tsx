import { useState } from 'react';
import { invokePluginAction, type InteractiveCard } from '../api';
import { useI18n } from '../i18n';

const TONE_HEADER: Record<string, string> = {
  neutral: 'border-slate-700 bg-slate-800/70',
  info: 'border-indigo-500/40 bg-indigo-950/50',
  success: 'border-emerald-500/40 bg-emerald-950/40',
  warning: 'border-amber-500/40 bg-amber-950/40',
  danger: 'border-rose-500/40 bg-rose-950/40',
};

const TONE_BADGE: Record<string, string> = {
  neutral: 'bg-slate-700 text-slate-200',
  info: 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40',
  success: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40',
  warning: 'bg-amber-500/20 text-amber-300 border border-amber-500/40',
  danger: 'bg-rose-500/20 text-rose-300 border border-rose-500/40',
};

function friendlyCardSource(pluginId: string, l: (zh: string, en: string) => string): string {
  const map: Record<string, [string, string]> = {
    'official.docs': ['知识库文档', 'Docs'],
    'official.rtc-tytalk': ['TyTalk 会议', 'TyTalk Meeting'],
    'official.rtc-p2p': ['音视频通话', 'Audio/Video Call'],
    'official.tasks': ['待办任务', 'Tasks'],
    'official.oa-approval': ['审批', 'Approvals'],
    'official.calendar': ['团队日历', 'Calendar'],
    'official.minutes': ['会议纪要', 'Meeting Minutes'],
    'official.openclaw': ['AI 助手', 'AI Assistant'],
    'official.base': ['多维表格', 'Tables'],
    'official.im': ['团队消息', 'Messages'],
    'official.mail': ['团队邮箱', 'Mail'],
    'official.automation': ['自动化流', 'Automation'],
  };
  const hit = map[pluginId];
  return hit ? l(hit[0], hit[1]) : pluginId;
}

export function InteractiveCardView({
  card,
  onActionDone,
  onError,
}: {
  card: InteractiveCard;
  onActionDone?: (result?: unknown) => void;
  onError?: (msg: string) => void;
}) {
  const { l, localizeText } = useI18n();
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleAction = async (
    actionId: string,
    pluginId: string,
    action: string,
    payload: Record<string, unknown>
  ) => {
    setBusyId(actionId);
    try {
      const res = await invokePluginAction(pluginId, action, payload);
      onActionDone?.(res.result);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className={`max-w-lg rounded-xl border ${TONE_HEADER[card.header.tone] ?? TONE_HEADER.info} overflow-hidden shadow-lg`}
    >
      <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-white/10">
        <div>
          <div className="text-sm font-semibold text-white">{localizeText(card.header.title)}</div>
          {card.header.subtitle && (
            <div className="text-xs text-slate-400 mt-0.5">{localizeText(card.header.subtitle)}</div>
          )}
        </div>
        {card.header.badge && (
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${
              TONE_BADGE[card.header.tone] ?? TONE_BADGE.info
            }`}
          >
            {localizeText(card.header.badge)}
          </span>
        )}
      </div>

      <div className="px-4 py-3 space-y-2.5 bg-slate-900/80">
        {card.blocks.map((block, idx) => {
          if (block.type === 'text') {
            return (
              <p
                key={idx}
                className={`text-xs leading-relaxed ${block.muted ? 'text-slate-400' : 'text-slate-200'}`}
              >
                {localizeText(block.content)}
              </p>
            );
          }
          if (block.type === 'fields') {
            return (
              <div key={idx} className="grid grid-cols-2 gap-2 text-xs">
                {block.items.map((item, fIdx) => (
                  <div key={fIdx} className="bg-slate-800/60 rounded-lg px-2.5 py-1.5">
                    <div className="text-[10px] text-slate-400">{localizeText(item.label)}</div>
                    <div className="text-slate-100 font-medium mt-0.5 truncate">{localizeText(item.value)}</div>
                  </div>
                ))}
              </div>
            );
          }
          if (block.type === 'divider') {
            return <hr key={idx} className="border-slate-800" />;
          }
          if (block.type === 'status') {
            return (
              <div
                key={idx}
                className={`inline-flex items-center px-2.5 py-1 rounded-md text-xs font-medium ${
                  TONE_BADGE[block.tone] ?? TONE_BADGE.info
                }`}
              >
                {localizeText(block.label)}
              </div>
            );
          }
          if (block.type === 'actions') {
            return (
              <div key={idx} className="flex flex-wrap gap-2 pt-1">
                {block.actions.map((act) => {
                  const styleClass =
                    act.style === 'primary'
                      ? 'bg-indigo-600 hover:bg-indigo-500 text-white'
                      : act.style === 'danger'
                        ? 'bg-rose-600/90 hover:bg-rose-500 text-white'
                        : 'bg-slate-700 hover:bg-slate-600 text-slate-100';
                  return (
                    <button
                      key={act.id}
                      disabled={act.disabled || busyId !== null}
                      onClick={() => handleAction(act.id, act.pluginId, act.action, act.payload)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer disabled:opacity-50 ${styleClass}`}
                    >
                      {busyId === act.id ? l('处理中...', 'Working...') : localizeText(act.label)}
                    </button>
                  );
                })}
              </div>
            );
          }
          return null;
        })}
        <div className="text-[10px] text-slate-500 pt-1">
          {l(`来源：${friendlyCardSource(card.sourcePluginId, l)}`, `From: ${friendlyCardSource(card.sourcePluginId, l)}`)}
        </div>
      </div>
    </div>
  );
}
