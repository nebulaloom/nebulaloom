import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function createWsReader(ws: globalThis.WebSocket) {
  const queue: Array<Record<string, unknown>> = [];
  const waiters: Array<(msg: Record<string, unknown>) => void> = [];

  ws.addEventListener('message', (ev) => {
    try {
      const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
      const waiter = waiters.shift();
      if (waiter) {
        waiter(parsed);
      } else {
        queue.push(parsed);
      }
    } catch {
      // ignore non-json
    }
  });

  const nextFrame = (timeoutMs = 5000): Promise<Record<string, unknown>> => {
    const queued = queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(onMsg);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for WS frame after ${timeoutMs}ms`));
      }, timeoutMs);
      const onMsg = (msg: Record<string, unknown>) => {
        clearTimeout(timer);
        resolve(msg);
      };
      waiters.push(onMsg);
    });
  };

  return { nextFrame };
}

describe('NebulaLoom Realtime Sync Engine v2', () => {
  it('assigns monotonic eventSeq to durable events, skips ephemeral topics, enforces ACL, and detects cursor gaps', async () => {
    const bundle = await createNebulaLoomServer({ autoEnablePlugins: ['official.im'] });
    try {
      const baseCursor = bundle.kernel.getRealtimeCursor().latestSeq;

      // Ephemeral signals must NOT consume eventSeq or enter the replay journal
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.docs',
        topic: 'docs.presence',
        payload: { docId: 'd1', user: 'alice' },
        timestamp: new Date().toISOString(),
      });
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.bot.status',
        payload: { channelId: 'ch1', status: 'thinking' },
        timestamp: new Date().toISOString(),
      });
      expect(bundle.kernel.getRealtimeCursor().latestSeq).toBe(baseCursor);

      // Emit 4 durable events with mixed ACLs
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.message.created',
        targetUserIds: ['u_alice', 'u_bob'],
        payload: { id: 'm1', text: 'hello' },
        timestamp: new Date().toISOString(),
      });
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.message.created',
        targetUserIds: ['u_bob', 'u_carol'],
        payload: { id: 'm2', text: 'secret for bob & carol' },
        timestamp: new Date().toISOString(),
      });
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.rtc-tytalk',
        topic: 'rtc.tytalk.ended',
        payload: { id: 'mtg_1', endReason: 'peer_left' },
        timestamp: new Date().toISOString(),
      });
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.card.updated',
        targetUserIds: ['u_alice'],
        payload: { messageId: 'msg_card_1', status: 'ended' },
        timestamp: new Date().toISOString(),
      });

      const head = bundle.kernel.getRealtimeCursor().latestSeq;
      expect(head).toBe(baseCursor + 4);

      // Replay for Alice: must receive m1, rtc.tytalk.ended, im.card.updated — NEVER m2!
      const aliceReplay = await bundle.kernel.getRealtimeEventsSince({
        workspaceId: 'ws_default',
        userId: 'u_alice',
        afterEventSeq: baseCursor === 0 ? 1 : baseCursor,
      });
      if (baseCursor === 0) {
        // When afterEventSeq=1, event #1 (m1) is already seen, so Alice sees #3 and #4
        expect(aliceReplay.events.map((e) => e.topic)).toEqual([
          'rtc.tytalk.ended',
          'im.card.updated',
        ]);
      } else {
        expect(aliceReplay.events.map((e) => e.topic)).toEqual([
          'im.message.created',
          'rtc.tytalk.ended',
          'im.card.updated',
        ]);
      }
      expect(aliceReplay.events.some((e) => (e.payload as { id?: string })?.id === 'm2')).toBe(
        false
      );
      expect(aliceReplay.gap).toBe(false);
      expect(aliceReplay.nextEventSeq).toBe(head);

      // Pagination with limit=1 must advance strictly without duplicates
      const page1 = await bundle.kernel.getRealtimeEventsSince({
        workspaceId: 'ws_default',
        userId: 'u_bob',
        afterEventSeq: baseCursor + 1,
        limit: 1,
      });
      expect(page1.events).toHaveLength(1);
      expect((page1.events[0]!.payload as { id?: string }).id).toBe('m2');
      expect(page1.hasMore).toBe(true);
      expect(page1.nextEventSeq).toBe(baseCursor + 2);

      const page2 = await bundle.kernel.getRealtimeEventsSince({
        workspaceId: 'ws_default',
        userId: 'u_bob',
        afterEventSeq: page1.nextEventSeq,
        limit: 10,
      });
      expect(page2.events.map((e) => e.topic)).toEqual(['rtc.tytalk.ended']);
      expect(page2.hasMore).toBe(false);
      expect(page2.nextEventSeq).toBe(head);

      // Cursor ahead of server head -> gap: true
      const futureGap = await bundle.kernel.getRealtimeEventsSince({
        workspaceId: 'ws_default',
        userId: 'u_alice',
        afterEventSeq: head + 50,
      });
      expect(futureGap.gap).toBe(true);
      expect(futureGap.events).toHaveLength(0);
    } finally {
      await bundle.kernel.close();
    }
  });

  it('persists durable realtime events & sequence cursor across server restarts', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'nebulaloom-rt-journal-'));
    try {
      const server1 = await createNebulaLoomServer({
        dataDir,
        autoEnablePlugins: ['official.im'],
      });
      server1.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.message.created',
        payload: { id: 'persist_1', text: 'before restart 1' },
        timestamp: new Date().toISOString(),
      });
      server1.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.card.updated',
        payload: { messageId: 'persist_card_2', status: 'ended' },
        timestamp: new Date().toISOString(),
      });
      const seqAfterFirst = server1.kernel.getRealtimeCursor().latestSeq;
      expect(seqAfterFirst).toBeGreaterThanOrEqual(2);
      await server1.kernel.close();

      // Reopen on the exact same dataDir
      const server2 = await createNebulaLoomServer({
        dataDir,
        autoEnablePlugins: ['official.im'],
      });
      try {
        expect(server2.kernel.getRealtimeCursor().latestSeq).toBeGreaterThanOrEqual(seqAfterFirst);
        const replay = await server2.kernel.getRealtimeEventsSince({
          workspaceId: 'ws_default',
          userId: 'local_owner',
          afterEventSeq: seqAfterFirst - 1,
        });
        expect(replay.gap).toBe(false);
        expect(
          replay.events.some(
            (e) =>
              e.topic === 'im.card.updated' &&
              (e.payload as { messageId?: string })?.messageId === 'persist_card_2'
          )
        ).toBe(true);
      } finally {
        await server2.kernel.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('supports live WebSocket v2 handshake, ping/pong, disconnect resume replay, gap detection, and HTTP /api/events/since fallback', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    try {
      // 1. Setup admin + second user
      const setupRes = await fetch(`${running.url}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'admin',
          displayName: 'Admin',
          password: 'Password123!',
        }),
      });
      expect(setupRes.status).toBe(200);
      const setupJson = (await setupRes.json()) as {
        session: { token: string; principal: { id: string } };
      };
      const adminToken = setupJson.session.token;
      const adminId = setupJson.session.principal.id;

      // Unauthenticated HTTP catch-up must return 401
      const unauthSince = await fetch(`${running.url}/api/events/since?afterEventSeq=1`);
      expect(unauthSince.status).toBe(401);

      // 2. Connect WS v2 as admin
      const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(adminToken)}`);
      const r1 = createWsReader(ws1);
      const connected1 = await r1.nextFrame();
      expect(connected1.topic).toBe('ws.connected');
      expect(connected1.protocolVersion).toBe(2);
      expect(connected1.userId).toBe(adminId);
      expect(typeof connected1.latestEventSeq).toBe('number');
      expect(typeof connected1.instanceId).toBe('string');

      const instanceId = String(connected1.instanceId);

      // Verify ping/pong liveness round-trip
      ws1.send(JSON.stringify({ type: 'ping', id: 42 }));
      const pong1 = await r1.nextFrame();
      expect(pong1.topic).toBe('ws.pong');
      expect(pong1.id).toBe(42);
      expect(typeof pong1.latestEventSeq).toBe('number');

      // Seed baseline event so client has a non-zero cursor before disconnecting
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.message.created',
        targetUserIds: [adminId],
        payload: { id: 'msg_0', text: 'online baseline' },
        timestamp: new Date().toISOString(),
      });
      const liveBaseline = await r1.nextFrame();
      expect(liveBaseline.topic).toBe('im.message.created');
      const cursorBeforeDisconnect = Number(liveBaseline.eventSeq);
      expect(cursorBeforeDisconnect).toBeGreaterThan(0);

      // 3. Disconnect WS (simulating mobile background / WiFi->5G drop)
      ws1.close();
      await new Promise((r) => setTimeout(r, 40));

      // Emit missed burst while disconnected: 3 authorized + 1 unauthorized + 1 ephemeral
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.card.updated',
        targetUserIds: [adminId],
        payload: { messageId: 'card_1', badge: '已结束' },
        timestamp: new Date().toISOString(),
      });
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.message.created',
        targetUserIds: ['other_user_only'],
        payload: { id: 'msg_private_other', text: 'must not leak' },
        timestamp: new Date().toISOString(),
      });
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.docs',
        topic: 'docs.presence',
        payload: { docId: 'doc_1' },
        timestamp: new Date().toISOString(),
      });
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.rtc-tytalk',
        topic: 'rtc.tytalk.ended',
        targetUserIds: [adminId],
        payload: { id: 'mtg_42', endReason: 'creator_ended' },
        timestamp: new Date().toISOString(),
      });
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.message.created',
        payload: { id: 'msg_broadcast', text: 'missed broadcast' },
        timestamp: new Date().toISOString(),
      });

      // 4. Verify HTTP /api/events/since fallback returns the exact same 3 missed events
      const httpRes = await fetch(
        `${running.url}/api/events/since?afterEventSeq=${cursorBeforeDisconnect}&instanceId=${encodeURIComponent(instanceId)}`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      expect(httpRes.status).toBe(200);
      const httpJson = (await httpRes.json()) as {
        ok: boolean;
        gap: boolean;
        events: Array<{ topic: string; eventSeq: number; payload: Record<string, unknown> }>;
        nextEventSeq: number;
      };
      expect(httpJson.ok).toBe(true);
      expect(httpJson.gap).toBe(false);
      expect(httpJson.events.map((e) => e.topic)).toEqual([
        'im.card.updated',
        'rtc.tytalk.ended',
        'im.message.created',
      ]);
      expect(httpJson.events[0]!.eventSeq).toBeLessThan(httpJson.events[1]!.eventSeq);
      expect(httpJson.events[1]!.eventSeq).toBeLessThan(httpJson.events[2]!.eventSeq);

      // Mismatched instanceId on HTTP fallback triggers gap=true
      const badInstRes = await fetch(
        `${running.url}/api/events/since?afterEventSeq=${cursorBeforeDisconnect}&instanceId=wrong-inst`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      const badInstJson = (await badInstRes.json()) as { gap: boolean; reason?: string };
      expect(badInstJson.gap).toBe(true);
      expect(badInstJson.reason).toBe('instance_changed');

      // 5. Reconnect WS v2 and issue `{ type: 'resume' }`
      const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(adminToken)}`);
      const r2 = createWsReader(ws2);
      const connected2 = await r2.nextFrame();
      expect(connected2.topic).toBe('ws.connected');
      expect(Number(connected2.latestEventSeq)).toBeGreaterThan(cursorBeforeDisconnect);

      ws2.send(
        JSON.stringify({
          type: 'resume',
          afterEventSeq: cursorBeforeDisconnect,
          instanceId,
        })
      );
      const replayFrame = await r2.nextFrame();
      expect(replayFrame.topic).toBe('ws.replay');
      const replayedEvents = replayFrame.events as Array<{
        topic: string;
        eventSeq: number;
        payload: Record<string, unknown>;
      }>;
      expect(replayedEvents.map((e) => e.topic)).toEqual([
        'im.card.updated',
        'rtc.tytalk.ended',
        'im.message.created',
      ]);
      expect(replayedEvents.some((e) => e.payload?.id === 'msg_private_other')).toBe(false);
      expect(replayFrame.hasMore).toBe(false);

      // 6. Verify cursor gap and instance mismatch over WS trigger `ws.resync_required`
      ws2.send(
        JSON.stringify({
          type: 'resume',
          afterEventSeq: 999_999,
          instanceId,
        })
      );
      const gapFrame = await r2.nextFrame();
      expect(gapFrame.topic).toBe('ws.resync_required');
      expect(gapFrame.reason).toBe('cursor_gap');

      ws2.send(
        JSON.stringify({
          type: 'resume',
          afterEventSeq: cursorBeforeDisconnect,
          instanceId: 'stale-other-server-instance',
        })
      );
      const instFrame = await r2.nextFrame();
      expect(instFrame.topic).toBe('ws.resync_required');
      expect(instFrame.reason).toBe('instance_changed');

      ws2.close();
    } finally {
      await running.close();
    }
  });
});
