import { GLOBAL_WORKSPACE_ID, type RealtimeEvent } from '@nebulaloom/protocol';
import type { KernelDatabase } from './db.js';

export interface RealtimeReplayResult {
  events: RealtimeEvent[];
  latestSeq: number;
  earliestSeq: number;
  nextEventSeq: number;
  gap: boolean;
  hasMore: boolean;
}

interface RealtimeEventRow extends Record<string, unknown> {
  event_seq: string | number;
  workspace_id: string;
  plugin_id: string;
  topic: string;
  target_user_ids_json: string | null;
  payload_json: string;
  created_at: Date | string;
}

/** High-frequency transient topics that do not represent durable domain state and skip journal storage */
const EPHEMERAL_TOPICS = new Set<string>([
  'docs.presence',
  'docs.live_patch',
  'im.bot.status',
  'rtc.tytalk.participants',
  'rtc.tytalk.network',
  'rtc.p2p.signal',
  'rtc.p2p.media_state',
  'rtc.p2p.network',
]);

/**
 * Durable Monotonic Realtime Event Journal (Telegram `pts` / Linear / Matrix sync cursor model).
 *
 * - Assigns a synchronous monotonic `eventSeq` to every durable event published by ANY plugin.
 * - Keeps an in-memory rolling ring buffer for 0ms reconnect replay with zero DB read latency.
 * - Write-through persists into `core_realtime_events` (PGlite / PostgreSQL) so sequence cursors
 *   and recent events survive server restarts and automatically prune old entries.
 */
export class RealtimeEventJournal {
  private readonly db: KernelDatabase;
  private readonly maxMemoryEvents: number;
  private readonly maxPersistedEvents: number;
  private readonly retentionHours: number;

  private latestSeq = 0;
  private earliestMemorySeq = 0;
  private earliestPersistedSeq = 0;
  private readonly ring: RealtimeEvent[] = [];
  private writesSincePrune = 0;
  private closed = false;
  private readonly pendingWrites = new Set<Promise<void>>();

  constructor(
    db: KernelDatabase,
    options?: {
      maxMemoryEvents?: number;
      maxPersistedEvents?: number;
      retentionHours?: number;
    }
  ) {
    this.db = db;
    this.maxMemoryEvents = options?.maxMemoryEvents ?? 4000;
    this.maxPersistedEvents = options?.maxPersistedEvents ?? 10000;
    this.retentionHours = options?.retentionHours ?? 24;
  }

  async init(): Promise<void> {
    this.closed = false;
    try {
      const bounds = await this.db.coreQuery<{
        max_seq: string | number | null;
        min_seq: string | number | null;
      }>(`SELECT MAX(event_seq) AS max_seq, MIN(event_seq) AS min_seq FROM core_realtime_events`);
      this.latestSeq = Number(bounds[0]?.max_seq ?? 0) || 0;
      this.earliestPersistedSeq = Number(bounds[0]?.min_seq ?? 0) || 0;

      if (this.latestSeq > 0) {
        const recent = await this.db.coreQuery<RealtimeEventRow>(
          `SELECT event_seq, workspace_id, plugin_id, topic, target_user_ids_json, payload_json, created_at
           FROM core_realtime_events
           ORDER BY event_seq DESC
           LIMIT $1`,
          [Math.min(this.maxMemoryEvents, 2000)]
        );
        recent.reverse();
        for (const row of recent) {
          this.ring.push(this.rowToEvent(row));
        }
        if (this.ring.length > 0) {
          this.earliestMemorySeq = this.ring[0]!.eventSeq ?? 0;
        }
      }
    } catch {
      // Fresh / uninitialized DB fallback
      this.latestSeq = 0;
      this.earliestMemorySeq = 0;
      this.earliestPersistedSeq = 0;
    }
  }

  getCursor(): { latestSeq: number; earliestSeq: number } {
    const earliestSeq =
      this.earliestPersistedSeq > 0 ? this.earliestPersistedSeq : this.earliestMemorySeq;
    return {
      latestSeq: this.latestSeq,
      earliestSeq,
    };
  }

  /**
   * Synchronously assigns a monotonic `eventSeq` for durable events and schedules async DB write-through.
   * Ephemeral signals (presence/typing/cursor) pass straight through without touching the journal.
   */
  record(event: RealtimeEvent): RealtimeEvent {
    if (event.ephemeral || EPHEMERAL_TOPICS.has(event.topic)) {
      return { ...event, ephemeral: true };
    }

    const seq = ++this.latestSeq;
    const sequenced: RealtimeEvent = {
      ...event,
      eventSeq: seq,
      ephemeral: false,
    };

    this.ring.push(sequenced);
    if (this.earliestMemorySeq === 0) {
      this.earliestMemorySeq = seq;
    }
    if (this.earliestPersistedSeq === 0) {
      this.earliestPersistedSeq = seq;
    }
    if (this.ring.length > this.maxMemoryEvents) {
      this.ring.shift();
      this.earliestMemorySeq = this.ring[0]?.eventSeq ?? seq;
    }

    if (!this.closed) {
      const writePromise = this.persistEvent(sequenced)
        .catch(() => {
          // Best-effort persistence: never crash live event delivery on transient DB contention
        })
        .finally(() => {
          this.pendingWrites.delete(writePromise);
        });
      this.pendingWrites.add(writePromise);
    }

    return sequenced;
  }

  private async persistEvent(event: RealtimeEvent): Promise<void> {
    if (this.closed || !event.eventSeq) return;
    let payloadJson = '{}';
    try {
      payloadJson = JSON.stringify(event.payload ?? null);
    } catch {
      payloadJson = '{}';
    }
    await this.db.coreQuery(
      `INSERT INTO core_realtime_events
       (event_seq, workspace_id, plugin_id, topic, target_user_ids_json, payload_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)
       ON CONFLICT (event_seq) DO NOTHING`,
      [
        event.eventSeq,
        event.workspaceId,
        event.pluginId,
        event.topic,
        event.targetUserIds ? JSON.stringify(event.targetUserIds) : null,
        payloadJson,
        event.timestamp,
      ]
    );

    this.writesSincePrune++;
    if (this.writesSincePrune >= 250) {
      this.writesSincePrune = 0;
      await this.prunePersisted();
    }
  }

  async pruneNow(): Promise<void> {
    await this.flush();
    await this.prunePersisted();
  }

  private async prunePersisted(): Promise<void> {
    if (this.closed) return;
    const cutoffSeq = Math.max(0, this.latestSeq - this.maxPersistedEvents);
    await this.db.coreQuery(
      `DELETE FROM core_realtime_events
       WHERE event_seq <= $1
          OR created_at < NOW() - ($2::text || ' hours')::interval`,
      [cutoffSeq, String(this.retentionHours)]
    );
    const minRow = await this.db.coreQuery<{ min_seq: string | number | null }>(
      `SELECT MIN(event_seq) AS min_seq FROM core_realtime_events`
    );
    this.earliestPersistedSeq = Number(minRow[0]?.min_seq ?? 0) || this.earliestMemorySeq;
  }

  private rowToEvent(row: RealtimeEventRow): RealtimeEvent {
    let payload: unknown = null;
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      payload = null;
    }
    let targetUserIds: string[] | undefined;
    if (row.target_user_ids_json) {
      try {
        const parsed = JSON.parse(row.target_user_ids_json) as unknown;
        if (Array.isArray(parsed)) targetUserIds = parsed.map(String);
      } catch {
        targetUserIds = undefined;
      }
    }
    return {
      eventSeq: Number(row.event_seq),
      workspaceId: row.workspace_id,
      pluginId: row.plugin_id,
      topic: row.topic,
      targetUserIds,
      payload,
      timestamp:
        typeof row.created_at === 'string' ? row.created_at : row.created_at.toISOString(),
      ephemeral: false,
    };
  }

  /**
   * Returns all authorized durable events strictly after `afterEventSeq` for `(workspaceId, userId)`.
   * Signals `gap: true` if the cursor is ahead of server state or older than the retained history window.
   */
  async getEventsSince(params: {
    workspaceId: string;
    userId: string;
    afterEventSeq: number;
    replayFirstWake?: boolean;
    limit?: number;
  }): Promise<RealtimeReplayResult> {
    const limit = Math.min(500, Math.max(1, Math.floor(params.limit ?? 200)));
    const afterSeq = Math.max(0, Math.floor(params.afterEventSeq || 0));

    // In multi-node PostgreSQL deployments, check if a peer replica advanced MAX(event_seq)
    if (this.db.backend.driverName === 'postgres' && !this.closed) {
      try {
        const bounds = await this.db.coreQuery<{
          max_seq: string | number | null;
          min_seq: string | number | null;
        }>(`SELECT MAX(event_seq) AS max_seq, MIN(event_seq) AS min_seq FROM core_realtime_events`);
        const dbMax = Number(bounds[0]?.max_seq ?? 0) || 0;
        const dbMin = Number(bounds[0]?.min_seq ?? 0) || 0;
        if (dbMax > this.latestSeq) this.latestSeq = dbMax;
        if (dbMin > 0) this.earliestPersistedSeq = dbMin;
      } catch {
        // fallback to in-memory bounds
      }
    }

    const earliestKnown =
      this.earliestPersistedSeq > 0 ? this.earliestPersistedSeq : this.earliestMemorySeq;

    // First-time connection (cursor = 0): bookmark current head without replaying entire history
    if (afterSeq === 0 && !params.replayFirstWake) {
      return {
        events: [],
        latestSeq: this.latestSeq,
        earliestSeq: earliestKnown,
        nextEventSeq: this.latestSeq,
        gap: false,
        hasMore: false,
      };
    }

    // Cursor ahead of server (e.g. DB reset or server switch) -> full resync required
    if (afterSeq > this.latestSeq) {
      return {
        events: [],
        latestSeq: this.latestSeq,
        earliestSeq: earliestKnown,
        nextEventSeq: this.latestSeq,
        gap: true,
        hasMore: false,
      };
    }

    // Already completely caught up
    if (afterSeq === this.latestSeq) {
      return {
        events: [],
        latestSeq: this.latestSeq,
        earliestSeq: earliestKnown,
        nextEventSeq: this.latestSeq,
        gap: false,
        hasMore: false,
      };
    }

    // Fast path: served purely from in-memory ring buffer (0ms, zero DB load)
    const canServeFromMemory =
      this.db.backend.driverName !== 'postgres' &&
      this.ring.length > 0 &&
      afterSeq >= this.earliestMemorySeq - 1;

    if (canServeFromMemory) {
      const matched: RealtimeEvent[] = [];
      let hasMore = false;
      for (const ev of this.ring) {
        const seq = ev.eventSeq ?? 0;
        if (seq <= afterSeq) continue;
        const isGlobal = ev.workspaceId === GLOBAL_WORKSPACE_ID;
        if (!isGlobal && ev.workspaceId !== params.workspaceId) continue;
        if (isGlobal && (!ev.targetUserIds || !ev.targetUserIds.includes(params.userId))) continue;
        if (ev.targetUserIds && !ev.targetUserIds.includes(params.userId)) continue;
        if (matched.length < limit) {
          matched.push(ev);
        } else {
          hasMore = true;
          break;
        }
      }
      const nextEventSeq = hasMore
        ? (matched[matched.length - 1]?.eventSeq ?? afterSeq)
        : this.latestSeq;
      return {
        events: matched,
        latestSeq: this.latestSeq,
        earliestSeq: earliestKnown,
        nextEventSeq,
        gap: false,
        hasMore,
      };
    }

    // Cursor older than persisted retention window -> gap detected
    if (earliestKnown > 0 && afterSeq < earliestKnown - 1) {
      return {
        events: [],
        latestSeq: this.latestSeq,
        earliestSeq: earliestKnown,
        nextEventSeq: this.latestSeq,
        gap: true,
        hasMore: false,
      };
    }

    // DB fallback path (older than memory ring OR multi-node PostgreSQL)
    await this.flush();
    const rows = await this.db.coreQuery<RealtimeEventRow>(
      `SELECT event_seq, workspace_id, plugin_id, topic, target_user_ids_json, payload_json, created_at
       FROM core_realtime_events
       WHERE (workspace_id = $1 OR workspace_id = $2) AND event_seq > $3
       ORDER BY event_seq ASC
       LIMIT $4`,
      [params.workspaceId, GLOBAL_WORKSPACE_ID, afterSeq, limit * 3]
    );

    const matched: RealtimeEvent[] = [];
    let hasMore = false;
    let lastScannedSeq = afterSeq;
    for (const r of rows) {
      const ev = this.rowToEvent(r);
      const isGlobal = ev.workspaceId === GLOBAL_WORKSPACE_ID;
      if (isGlobal && (!ev.targetUserIds || !ev.targetUserIds.includes(params.userId))) {
        lastScannedSeq = ev.eventSeq ?? lastScannedSeq;
        continue;
      }
      if (ev.targetUserIds && !ev.targetUserIds.includes(params.userId)) {
        lastScannedSeq = ev.eventSeq ?? lastScannedSeq;
        continue;
      }
      if (matched.length < limit) {
        matched.push(ev);
        lastScannedSeq = ev.eventSeq ?? lastScannedSeq;
      } else {
        hasMore = true;
        break;
      }
    }
    if (!hasMore && rows.length >= limit * 3 && lastScannedSeq < this.latestSeq) {
      hasMore = true;
    }

    return {
      events: matched,
      latestSeq: this.latestSeq,
      earliestSeq: earliestKnown,
      nextEventSeq: hasMore ? lastScannedSeq : this.latestSeq,
      gap: false,
      hasMore,
    };
  }

  async flush(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.allSettled([...this.pendingWrites]);
  }

  async close(): Promise<void> {
    await this.flush();
    this.closed = true;
  }
}
