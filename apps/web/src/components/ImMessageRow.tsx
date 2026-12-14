import React from 'react';
import { tl, localizeSystemText } from '../i18n';
import { AlertCircle, Check, CheckCheck, Clock, Copy, Loader2, MoreHorizontal, RefreshCw, Reply, Trash2, Undo2 } from 'lucide-react';
import type { InteractiveCard } from '../api';
import {
  describeMessageDelivery,
  type MessageDeliveryState,
} from '../lib/im-outbox';
import {
  ChatAttachmentList,
  parseLegacyAttachmentFromText,
  RichChatText,
  type ChatAttachment,
} from './ChatMediaViewer';
import { InteractiveCardView } from './InteractiveCardView';
import type { TytalkJoinSession } from './TytalkRoomPanel';

export interface ImReactionUser {
  userId: string;
  displayName: string;
}

export interface ImMessageItem {
  id: string;
  seq: number;
  channelId: string;
  senderId: string;
  senderName: string;
  type: 'text' | 'card';
  text?: string;
  card?: InteractiveCard;
  attachments?: ChatAttachment[];
  replyToId?: string;
  replyTo?: {
    id: string;
    senderName: string;
    preview: string;
    recalled?: boolean;
  };
  reactions?: Record<string, ImReactionUser[]>;
  mentions?: string[];
  recalled?: boolean;
  senderIsBot?: boolean;
  senderBotProvider?: string;
  readReceipt?: {
    readByUserIds: string[];
    readCount: number;
    unreadCount: number;
    totalRecipients: number;
  };
  pending?: boolean;
  clientMsgId?: string;
  deliveryState?: MessageDeliveryState;
  deliveryError?: string;
  deliveryErrorCode?: string;
  retryable?: boolean;
  createdAt: string;
}

export interface ImMessageRowActions {
  l: (zh: string, en: string) => string;
  onStartDirect: (userId: string) => void;
  onInspectProfile: (
    userId: string,
    displayName: string,
    anchor: { left: number; right: number; top: number; bottom: number },
    meta?: { isBot?: boolean; botProvider?: string }
  ) => void;
  onMentionSender: (displayName: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onReply: (msg: ImMessageItem) => void;
  onCopyText: (text: string) => void;
  onRecall: (messageId: string) => void;
  onOpenContextMenu: (
    e: React.MouseEvent,
    msg: ImMessageItem,
    cleanText: string,
    canRecall: boolean,
    isSelf: boolean,
    quotedMessageId?: string
  ) => void;
  onCardActionDone: (result: unknown) => void;
  onToastError: (msg: string) => void;
  onScrollToMessage: (messageId: string) => void;
  onPreviewImage: (att: ChatAttachment) => void;
  onPreviewPdf: (att: ChatAttachment) => void;
  onInspectReadDetail: (
    messageId: string,
    anchor: { left: number; right: number; top: number; bottom: number }
  ) => void;
  onRetryMessage?: (msg: ImMessageItem) => void;
  onDiscardMessage?: (msg: ImMessageItem) => void;
}

const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '🔥', '👀'];

const AVATAR_GRADIENTS = [
  'from-indigo-500 to-violet-600',
  'from-emerald-500 to-teal-600',
  'from-sky-500 to-blue-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-cyan-500 to-indigo-600',
];

function avatarGradient(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_GRADIENTS[h % AVATAR_GRADIENTS.length]!;
}

function initials(name: string): string {
  const clean = (name || '?').trim();
  if (!clean) return '?';
  if (/[\u4e00-\u9fa5]/.test(clean)) return clean.slice(-2);
  return clean.slice(0, 2).toUpperCase();
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return hm;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return tl(`昨天 ${hm}`, `Yesterday ${hm}`);
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`;
}

export interface ImMessageRowProps {
  msg: ImMessageItem;
  showTimeDivider: boolean;
  isHighlighted: boolean;
  isReadPopoverOpen: boolean;
  isDirectChannel: boolean;
  currentUserId: string;
  isAdmin: boolean;
  readReceiptsEnabled: boolean;
  locale: string;
  actionsRef: React.MutableRefObject<ImMessageRowActions>;
}

/**
 * Memoized chat message row — isolated from composer keystroke re-renders so typing stays 60-120 FPS
 * even in channels with hundreds of rich media messages and interactive cards.
 */
export const ImMessageRow = React.memo(function ImMessageRow({
  msg,
  showTimeDivider,
  isHighlighted,
  isReadPopoverOpen,
  isDirectChannel,
  currentUserId,
  isAdmin,
  readReceiptsEnabled,
  locale: _locale,
  actionsRef,
}: ImMessageRowProps) {
  const { l } = actionsRef.current;
  const isSystem = msg.senderId === 'system';
  const isSelf = msg.senderId === currentUserId;
  const canRecall = !msg.recalled && !isSystem && (isSelf || isAdmin);

  const { cleanText, legacyAttachment } = parseLegacyAttachmentFromText(msg.text);
  const allAttachments =
    legacyAttachment || (msg.attachments && msg.attachments.length > 0)
      ? [...(msg.attachments ?? []), ...(legacyAttachment ? [legacyAttachment] : [])]
      : [];

  return (
    <div
      id={`im-msg-${msg.id}`}
      className={`im-msg-item min-w-0 max-w-full space-y-2 rounded-xl transition-colors duration-200 ${
        isHighlighted ? 'bg-indigo-500/15 ring-1 ring-indigo-500/40 p-1.5 -m-1.5' : ''
      }`}
    >
      {showTimeDivider && (
        <div className="flex justify-center my-2">
          <span className="px-2.5 py-0.5 rounded-full bg-slate-900/80 border border-slate-800/80 text-[10px] text-slate-500">
            {formatShortTime(msg.createdAt)}
          </span>
        </div>
      )}

      {msg.recalled ? (
        <div className="flex justify-center">
          <span className="px-3 py-1 rounded-full bg-slate-900/60 text-[11px] text-slate-500 italic">
            {msg.senderName} {l('撤回了一条消息', 'recalled a message')}
          </span>
        </div>
      ) : isSystem ? (
        <div className="flex justify-center">
          <div className="max-w-lg px-3.5 py-1.5 rounded-full bg-slate-900/80 border border-slate-800 text-[11px] text-slate-400 text-center">
            {localizeSystemText(msg.text)}
          </div>
        </div>
      ) : (
        <div className={`group flex items-start gap-2 sm:gap-2.5 min-w-0 max-w-full ${isSelf ? 'flex-row-reverse' : 'flex-row'}`}>
          <button
            type="button"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              actionsRef.current.onInspectProfile(
                msg.senderId,
                msg.senderName,
                { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
                { isBot: msg.senderIsBot, botProvider: msg.senderBotProvider }
              );
            }}
            title={l(`查看 ${msg.senderName} 的资料卡片`, `View ${msg.senderName}'s profile`)}
            className={`keep-white w-9 h-9 rounded-xl bg-gradient-to-br ${avatarGradient(
              msg.senderId
            )} flex items-center justify-center text-xs font-bold text-white shrink-0 shadow-sm cursor-pointer hover:ring-2 hover:ring-indigo-400 transition`}
          >
            {initials(msg.senderName)}
          </button>

          <div className={`flex flex-col flex-1 max-w-[calc(100%-3rem)] sm:max-w-[78%] min-w-0 ${isSelf ? 'items-end' : 'items-start'}`}>
            {/* Sender Name (click to @ in group chat, click to inspect profile in DM) + Time + Hover Quick Toolbar */}
            <div className={`flex items-center flex-wrap gap-x-2 gap-y-0.5 mb-1 max-w-full min-w-0 ${isSelf ? 'flex-row-reverse' : 'flex-row'}`}>
              <button
                type="button"
                onClick={(e) => {
                  if (!isDirectChannel && !isSelf) {
                    actionsRef.current.onMentionSender(msg.senderName);
                  } else {
                    const rect = e.currentTarget.getBoundingClientRect();
                    actionsRef.current.onInspectProfile(
                      msg.senderId,
                      msg.senderName,
                      { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
                      { isBot: msg.senderIsBot, botProvider: msg.senderBotProvider }
                    );
                  }
                }}
                title={
                  !isDirectChannel && !isSelf
                    ? l(`点击 @${msg.senderName}`, `Click to @${msg.senderName}`)
                    : l(`查看 ${msg.senderName} 的资料`, `View ${msg.senderName}'s profile`)
                }
                className={`text-[11px] font-medium whitespace-nowrap truncate max-w-[160px] sm:max-w-[240px] transition cursor-pointer ${
                  !isDirectChannel && !isSelf
                    ? 'text-slate-400 hover:text-indigo-400 hover:underline decoration-indigo-400/60 underline-offset-2'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {localizeSystemText(msg.senderName)}
              </button>
              {msg.senderIsBot && (
                <span className="text-[9px] px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-medium shrink-0">
                  {msg.senderBotProvider === 'openclaw' ? 'OpenClaw' : 'BOT'}
                </span>
              )}
              <span className="text-[10px] text-slate-500 shrink-0">
                {new Date(msg.createdAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                })}
              </span>

              <div className="hidden sm:inline-flex opacity-0 group-hover:opacity-100 transition items-center gap-0.5 px-1.5 py-0.5 rounded-lg bg-slate-900 border border-slate-700/80 shadow-md shrink-0">
                {QUICK_REACTIONS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => actionsRef.current.onToggleReaction(msg.id, em)}
                    className="px-1 py-0.5 rounded hover:bg-slate-800 text-xs cursor-pointer"
                    title={l(`回应 ${em}`, `React ${em}`)}
                  >
                    {em}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => actionsRef.current.onReply(msg)}
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                  title={l('引用回复', 'Reply')}
                >
                  <Reply className="w-3 h-3" />
                </button>
                {cleanText && (
                  <button
                    type="button"
                    onClick={() => actionsRef.current.onCopyText(cleanText)}
                    className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                    title={l('复制', 'Copy')}
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                )}
                {canRecall && (
                  <button
                    type="button"
                    onClick={() => actionsRef.current.onRecall(msg.id)}
                    className="p-1 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 cursor-pointer"
                    title={l('撤回消息', 'Recall')}
                  >
                    <Undo2 className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* Mobile / Touch Action Trigger (opens full context menu) */}
              {!msg.pending && (
                <button
                  type="button"
                  onClick={(e) =>
                    actionsRef.current.onOpenContextMenu(
                      e,
                      msg,
                      msg.type === 'card' ? msg.card?.header.title ?? cleanText : cleanText,
                      canRecall,
                      isSelf
                    )
                  }
                  aria-label={l('更多消息操作', 'More message actions')}
                  className="sm:hidden inline-flex items-center justify-center p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800/80 cursor-pointer shrink-0"
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Content: Card OR Text/Media Bubble */}
            {msg.type === 'card' && msg.card ? (
              <div
                className="w-full max-w-full sm:max-w-md min-w-0"
                onContextMenu={(e) =>
                  actionsRef.current.onOpenContextMenu(
                    e,
                    msg,
                    msg.card?.header.title ?? cleanText,
                    canRecall,
                    isSelf
                  )
                }
              >
                <InteractiveCardView
                  card={msg.card}
                  onActionDone={(result) => actionsRef.current.onCardActionDone(result)}
                  onError={(m) => actionsRef.current.onToastError(m)}
                />
              </div>
            ) : (
              <div
                className={`w-full max-w-full min-w-0 space-y-1.5 flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
                onContextMenu={(e) =>
                  actionsRef.current.onOpenContextMenu(e, msg, cleanText, canRecall, isSelf)
                }
              >
                {(cleanText || msg.replyTo) && (
                  <div
                    className={`max-w-full min-w-0 overflow-hidden rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed shadow-sm ${
                      isSelf
                        ? 'bg-indigo-600 text-white rounded-tr-sm'
                        : 'bg-slate-900 border border-slate-800 text-slate-100 rounded-tl-sm'
                    }`}
                  >
                    {msg.replyTo && (
                      <button
                        type="button"
                        onClick={() => actionsRef.current.onScrollToMessage(msg.replyTo!.id)}
                        onContextMenu={(e) =>
                          actionsRef.current.onOpenContextMenu(
                            e,
                            msg,
                            cleanText,
                            canRecall,
                            isSelf,
                            msg.replyTo!.id
                          )
                        }
                        title={l(
                          '点击定位到原消息 · 右键打开快捷菜单',
                          'Click to jump to original · Right-click for actions'
                        )}
                        className={`block w-full text-left mb-1.5 pl-2.5 py-0.5 rounded-r border-l-2 text-[11px] truncate max-w-full sm:max-w-sm transition cursor-pointer ${
                          isSelf
                            ? 'border-white/50 text-white/80 hover:bg-white/10'
                            : 'border-indigo-400/70 text-slate-400 hover:bg-slate-800/70'
                        }`}
                      >
                        <span className="font-medium">{msg.replyTo.senderName}：</span>
                        <span>
                          {msg.replyTo.recalled
                            ? l('原消息已撤回', 'Original message recalled')
                            : msg.replyTo.preview}
                        </span>
                      </button>
                    )}
                    {cleanText && (
                      <div className="select-text max-w-full min-w-0 [overflow-wrap:anywhere]">
                        <RichChatText text={cleanText} isSelf={isSelf} />
                      </div>
                    )}
                  </div>
                )}

                {allAttachments.length > 0 && (
                  <ChatAttachmentList
                    attachments={allAttachments}
                    onOpenImage={(att) => actionsRef.current.onPreviewImage(att)}
                    onOpenPdf={(att) => actionsRef.current.onPreviewPdf(att)}
                  />
                )}
              </div>
            )}

            {/* Emoji Reaction Pills */}
            {msg.reactions && Object.keys(msg.reactions).length > 0 && (
              <div className="flex flex-wrap gap-1 mt-1.5">
                {Object.entries(msg.reactions).map(([emoji, users]) => {
                  const reactedByMe = users.some((u) => u.userId === currentUserId);
                  return (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => actionsRef.current.onToggleReaction(msg.id, emoji)}
                      title={users.map((u) => u.displayName).join('、')}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border transition cursor-pointer ${
                        reactedByMe
                          ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                          : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <span>{emoji}</span>
                      <span className="font-mono text-[10px]">{users.length}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Honest Layered Delivery State Machine & Read Receipt */}
            {isSelf && !msg.recalled && (() => {
              const delivery = describeMessageDelivery(msg, {
                isDirectChannel,
                readReceiptsEnabled,
                l,
              });
              if (delivery.kind === 'sending') {
                return (
                  <div className="mt-1 inline-flex items-center gap-1 text-[10px] text-slate-400">
                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    <span>{delivery.label}</span>
                  </div>
                );
              }
              if (delivery.kind === 'queued_offline' || delivery.kind === 'failed') {
                const isQueued = delivery.kind === 'queued_offline';
                return (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span
                      title={delivery.detail || delivery.label}
                      className={`inline-flex items-center gap-1 font-medium ${
                        isQueued ? 'text-amber-400' : 'text-rose-400'
                      }`}
                    >
                      {isQueued ? (
                        <Clock className="w-3 h-3 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3 h-3 shrink-0" />
                      )}
                      <span>{delivery.label}</span>
                    </span>
                    {delivery.showRetry && actionsRef.current.onRetryMessage && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          actionsRef.current.onRetryMessage?.(msg);
                        }}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-indigo-500/20 hover:bg-indigo-500/35 text-indigo-300 border border-indigo-500/40 cursor-pointer"
                      >
                        <RefreshCw className="w-2.5 h-2.5" />
                        <span>{l('重试', 'Retry')}</span>
                      </button>
                    )}
                    {delivery.showDiscard && actionsRef.current.onDiscardMessage && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          actionsRef.current.onDiscardMessage?.(msg);
                        }}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 cursor-pointer"
                        title={l('移除未发送消息', 'Discard unsent message')}
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                        <span>{l('移除', 'Remove')}</span>
                      </button>
                    )}
                  </div>
                );
              }
              if (delivery.kind === 'remote_queued') {
                return (
                  <div
                    title={delivery.detail || delivery.label}
                    className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-amber-400"
                  >
                    <Clock className="w-3 h-3 shrink-0" />
                    <span>{delivery.label}</span>
                  </div>
                );
              }
              if (delivery.kind === 'read_receipt' && msg.readReceipt) {
                return (
                  <div className="mt-1 flex items-center gap-1">
                    {isDirectChannel ? (
                      <span
                        className={`inline-flex items-center gap-1 text-[10px] font-medium ${
                          msg.readReceipt.readCount > 0
                            ? 'text-emerald-400'
                            : msg.deliveryState === 'remote_accepted'
                              ? 'text-sky-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {msg.readReceipt.readCount > 0 ? (
                          <>
                            <CheckCheck className="w-3 h-3" /> {l('已读', 'Read')}
                          </>
                        ) : msg.deliveryState === 'remote_accepted' ? (
                          <>
                            <Check className="w-3 h-3" /> {l('对方站点已接收', 'Peer site received')}
                          </>
                        ) : (
                          l('未读', 'Unread')
                        )}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          actionsRef.current.onInspectReadDetail(
                            msg.id,
                            e.currentTarget.getBoundingClientRect()
                          );
                        }}
                        className={`inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 -mx-1.5 rounded-md transition cursor-pointer ${
                          isReadPopoverOpen
                            ? 'bg-indigo-500/15 text-indigo-400'
                            : msg.readReceipt.unreadCount === 0 && msg.readReceipt.totalRecipients > 0
                              ? 'text-emerald-400 hover:bg-emerald-500/10'
                              : msg.readReceipt.readCount > 0
                                ? 'text-indigo-400 hover:bg-indigo-500/10'
                                : 'text-slate-500 hover:bg-slate-800/70'
                        }`}
                        title={l('点击查看已读/未读成员明细', 'Click to view read/unread list')}
                      >
                        {msg.readReceipt.unreadCount === 0 && msg.readReceipt.totalRecipients > 0 ? (
                          <>
                            <CheckCheck className="w-3 h-3" /> {l('全部已读', 'All read')}
                          </>
                        ) : msg.readReceipt.totalRecipients === 0 ? (
                          l('服务端已接收', 'Sent')
                        ) : (
                          l(
                            `${msg.readReceipt.unreadCount}人未读`,
                            `${msg.readReceipt.unreadCount} unread`
                          )
                        )}
                      </button>
                    )}
                  </div>
                );
              }
              if (delivery.kind === 'remote_accepted') {
                return (
                  <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-sky-400">
                    <Check className="w-3 h-3" />
                    <span>{delivery.label}</span>
                  </div>
                );
              }
              return null;
            })()}
          </div>
        </div>
      )}
    </div>
  );
});

export type { TytalkJoinSession };
