// Persistent Client IM Outbox & Honest Delivery State Machine (v2.6.0)
// Guarantees:
// - Strictly scoped per (serverUrl, workspaceId, userId) so multi-site/multi-account queues never mix
// - Survives page reloads, app restarts, Wi-Fi switches, and offline periods
// - Stable clientMsgId across retries -> zero duplicates with server DB unique index
// - Never retries permanent permission_revoked / rejected_by_peer failures
// - Honest layered delivery statuses: never disguises local save as remote peer receipt

export type MessageDeliveryState =
  | 'draft'
  | 'sending'
  | 'queued_offline'
  | 'server_accepted'
  | 'remote_queued'
  | 'remote_accepted'
  | 'delivered'
  | 'read'
  | 'failed';

export type MessageFailureReason =
  | 'network_retryable'
  | 'remote_offline'
  | 'upload_failed'
  | 'rejected_by_peer'
  | 'permission_revoked'
  | 'expired'
  | 'unknown';

export interface OutboxAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'file';
}

export interface OutboxReplySnapshot {
  id: string;
  senderName: string;
  preview: string;
  recalled?: boolean;
}

export interface OutboxEntry {
  clientMsgId: string;
  channelId: string;
  text: string;
  attachments?: OutboxAttachment[];
  replyToId?: string;
  replyTo?: OutboxReplySnapshot;
  mentions?: string[];
  createdAt: string;
  status: 'sending' | 'queued_offline' | 'failed';
  retryable: boolean;
  failureReason?: MessageFailureReason;
  errorMessage?: string;
  attempts: number;
  lastAttemptAt?: string;
}

export interface OutboxScope {
  serverUrl?: string | null;
  workspaceId?: string | null;
  userId?: string | null;
}

const OUTBOX_KEY_PREFIX = 'nebulaloom_im_outbox_v1:';
const MAX_OUTBOX_ITEMS = 200;
const OUTBOX_TTL_MS = 24 * 60 * 60_000;

export function buildOutboxStorageKey(scope: OutboxScope): string {
  const srv = (scope.serverUrl || (typeof window !== 'undefined' ? window.location.origin : 'local'))
    .trim()
    .toLowerCase()
    .replace(/\/+$/, '');
  const ws = (scope.workspaceId || 'ws_default').trim();
  const uid = (scope.userId || 'anon').trim();
  return `${OUTBOX_KEY_PREFIX}${srv}::${ws}::${uid}`;
}

export function classifySendFailure(
  err: unknown,
  isOffline?: boolean
): {
  reason: MessageFailureReason;
  retryable: boolean;
  nextStatus: 'queued_offline' | 'failed';
  messageZh: string;
  messageEn: string;
} {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  const offline =
    isOffline ??
    (typeof navigator !== 'undefined' && navigator.onLine === false);

  if (
    offline ||
    /failed to fetch|networkerror|network request failed|load failed|err_internet_disconnected|timeout|timed out|aborted|502|503|504|econnrefused|enotfound/i.test(
      lower
    )
  ) {
    return {
      reason: 'network_retryable',
      retryable: true,
      nextStatus: 'queued_offline',
      messageZh: offline ? '当前网络已断开，恢复后将自动重发' : '网络连接波动，等待自动重发',
      messageEn: offline ? 'Offline — will resend automatically when back online' : 'Network issue — queued for automatic retry',
    };
  }

  if (/上传|upload/i.test(raw)) {
    return {
      reason: 'upload_failed',
      retryable: true,
      nextStatus: 'failed',
      messageZh: '附件上传失败，请点击重试',
      messageEn: 'Attachment upload failed — tap retry',
    };
  }

  if (
    /permission|403|401|无权|撤销|不属于|已解散|forbidden|unauthorized|not a member/i.test(raw)
  ) {
    return {
      reason: 'permission_revoked',
      retryable: false,
      nextStatus: 'failed',
      messageZh: raw.trim() || '权限已变更或已移出会话，无法发送',
      messageEn: 'Permission changed or removed from channel',
    };
  }

  if (/拒收|拉黑|黑名单|当前无法与对方私聊|blocked|rejected/i.test(raw)) {
    return {
      reason: 'rejected_by_peer',
      retryable: false,
      nextStatus: 'failed',
      messageZh: raw.trim() || '对方拒收或已解除好友关系',
      messageEn: 'Rejected by recipient or contact removed',
    };
  }

  if (/过期|expired/i.test(raw)) {
    return {
      reason: 'expired',
      retryable: false,
      nextStatus: 'failed',
      messageZh: '消息已超过重试时限',
      messageEn: 'Message retry window expired',
    };
  }

  return {
    reason: 'unknown',
    retryable: true,
    nextStatus: 'failed',
    messageZh: raw.trim() || '发送失败，请点击重试',
    messageEn: raw.trim() || 'Send failed — tap to retry',
  };
}

function getStore(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  if (storage) return storage;
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function loadOutbox(
  scope: OutboxScope,
  nowMs = Date.now(),
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): OutboxEntry[] {
  const store = getStore(storage);
  if (!store) return [];
  const key = buildOutboxStorageKey(scope);
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as OutboxEntry[];
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (item) =>
        item &&
        typeof item.clientMsgId === 'string' &&
        typeof item.channelId === 'string' &&
        (nowMs - Date.parse(item.createdAt || '') <= OUTBOX_TTL_MS || Number.isNaN(Date.parse(item.createdAt || '')))
    );
    // Any item left in 'sending' across a reload/crash should become 'queued_offline' for safe idempotent resume
    return valid.map((item) =>
      item.status === 'sending' ? { ...item, status: 'queued_offline', retryable: true } : item
    );
  } catch {
    return [];
  }
}

export function saveOutbox(
  scope: OutboxScope,
  entries: OutboxEntry[],
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): void {
  const store = getStore(storage);
  if (!store) return;
  const key = buildOutboxStorageKey(scope);
  try {
    if (entries.length === 0) {
      store.removeItem(key);
    } else {
      store.setItem(key, JSON.stringify(entries.slice(-MAX_OUTBOX_ITEMS)));
    }
  } catch {
    // ignore storage quota failures
  }
}

export function enqueueOutboxEntry(
  scope: OutboxScope,
  entry: OutboxEntry,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): OutboxEntry[] {
  const current = loadOutbox(scope, Date.now(), storage).filter(
    (e) => e.clientMsgId !== entry.clientMsgId
  );
  const next = [...current, entry].slice(-MAX_OUTBOX_ITEMS);
  saveOutbox(scope, next, storage);
  return next;
}

export function updateOutboxEntry(
  scope: OutboxScope,
  clientMsgId: string,
  patch: Partial<OutboxEntry>,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): OutboxEntry[] {
  const current = loadOutbox(scope, Date.now(), storage);
  const next = current.map((e) => (e.clientMsgId === clientMsgId ? { ...e, ...patch } : e));
  saveOutbox(scope, next, storage);
  return next;
}

export function removeOutboxEntry(
  scope: OutboxScope,
  clientMsgId: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): OutboxEntry[] {
  const next = loadOutbox(scope, Date.now(), storage).filter(
    (e) => e.clientMsgId !== clientMsgId
  );
  saveOutbox(scope, next, storage);
  return next;
}

export function clearOutboxForScope(
  scope: OutboxScope,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): void {
  saveOutbox(scope, [], storage);
}

/**
 * Merges confirmed server messages with local outbox entries strictly deduplicating by
 * both server `id` and `clientMsgId`. Returns confirmed clientMsgIds so outbox can be pruned cleanly.
 */
export function mergeChannelMessagesWithOutbox<
  T extends {
    id: string;
    seq: number;
    clientMsgId?: string;
    createdAt: string;
    pending?: boolean;
    deliveryState?: MessageDeliveryState;
  }
>(
  serverMessages: T[],
  outboxMessages: T[]
): { merged: T[]; confirmedClientIds: string[] } {
  const byId = new Map<string, T>();
  const confirmedClientIdSet = new Set<string>();

  for (const m of serverMessages) {
    if (!m?.id) continue;
    // If a server message shares a clientMsgId with an existing entry, prefer the confirmed one
    if (m.clientMsgId) {
      confirmedClientIdSet.add(m.clientMsgId);
      byId.delete(m.clientMsgId);
    }
    const prev = byId.get(m.id);
    byId.set(m.id, prev ? { ...prev, ...m } : m);
  }

  const confirmed = Array.from(byId.values()).sort((a, b) => {
    const seqDiff = (Number(a.seq) || 0) - (Number(b.seq) || 0);
    if (seqDiff !== 0) return seqDiff;
    return a.id.localeCompare(b.id);
  });

  const pendingTail: T[] = [];
  const confirmedClientIds: string[] = [];
  const seenPending = new Set<string>();

  for (const ob of outboxMessages) {
    const cid = ob.clientMsgId || ob.id;
    if (confirmedClientIdSet.has(cid) || byId.has(ob.id)) {
      confirmedClientIds.push(cid);
      continue;
    }
    if (seenPending.has(cid)) continue;
    seenPending.add(cid);
    pendingTail.push(ob);
  }

  pendingTail.sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));

  return {
    merged: [...confirmed, ...pendingTail],
    confirmedClientIds,
  };
}

export function describeMessageDelivery(
  msg: {
    pending?: boolean;
    deliveryState?: MessageDeliveryState;
    deliveryError?: string;
    deliveryErrorCode?: string;
    retryable?: boolean;
    readReceipt?: {
      readCount: number;
      unreadCount: number;
      totalRecipients: number;
    };
  },
  opts: {
    isDirectChannel: boolean;
    readReceiptsEnabled: boolean;
    l: (zh: string, en: string) => string;
  }
): {
  kind: 'sending' | 'queued_offline' | 'failed' | 'remote_queued' | 'remote_accepted' | 'read_receipt' | 'server_accepted' | 'none';
  label: string;
  detail?: string;
  tone: 'muted' | 'amber' | 'sky' | 'emerald' | 'rose';
  showRetry?: boolean;
  showDiscard?: boolean;
} {
  const { l } = opts;
  const state = msg.deliveryState;

  if (msg.pending || state === 'sending') {
    return { kind: 'sending', label: l('发送中…', 'Sending...'), tone: 'muted' };
  }

  if (state === 'queued_offline') {
    return {
      kind: 'queued_offline',
      label: l('等待网络重发', 'Waiting for network'),
      detail: msg.deliveryError,
      tone: 'amber',
      showRetry: true,
      showDiscard: true,
    };
  }

  if (state === 'failed') {
    const code = msg.deliveryErrorCode;
    const reasonLabel =
      code === 'permission_revoked'
        ? l('权限已撤销 · 已停止发送', 'Permission revoked')
        : code === 'rejected_by_peer'
          ? l('对方拒收', 'Rejected by recipient')
          : code === 'upload_failed'
            ? l('附件上传失败', 'Upload failed')
            : code === 'expired'
              ? l('超过 24 小时未送达', 'Expired after 24h')
              : l('发送失败', 'Failed to send');
    const canRetry =
      msg.retryable !== false &&
      code !== 'permission_revoked' &&
      code !== 'rejected_by_peer' &&
      code !== 'expired';
    return {
      kind: 'failed',
      label: reasonLabel,
      detail: msg.deliveryError,
      tone: 'rose',
      showRetry: canRetry,
      showDiscard: true,
    };
  }

  if (state === 'remote_queued') {
    return {
      kind: 'remote_queued',
      label: l('对方站点暂离线 · 等待补投', 'Peer site offline · Queued'),
      detail: msg.deliveryError,
      tone: 'amber',
    };
  }

  if (opts.readReceiptsEnabled && msg.readReceipt) {
    return {
      kind: 'read_receipt',
      label:
        state === 'remote_accepted'
          ? l('对方站点已接收', 'Received by peer site')
          : l('服务端已接收', 'Server received'),
      tone: state === 'remote_accepted' ? 'sky' : 'muted',
    };
  }

  if (state === 'remote_accepted') {
    return {
      kind: 'remote_accepted',
      label: l('对方站点已接收', 'Received by peer site'),
      tone: 'sky',
    };
  }

  if (state === 'server_accepted') {
    return {
      kind: 'server_accepted',
      label: l('服务端已接收', 'Received by server'),
      tone: 'muted',
    };
  }

  return { kind: 'none', label: '', tone: 'muted' };
}
