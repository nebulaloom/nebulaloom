import { createHmac, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';
import { RealtimeEventJournal } from '../packages/kernel/src/realtime-journal';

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

describe('Stage 2: Mobile Background Long-Poll & Multi-Channel Push Gateway', () => {
  it('replays a first Play wake only for its recipient without changing normal cursor-zero behavior', async () => {
    const journal = new RealtimeEventJournal({ backend: { driverName: 'pglite' }, coreQuery: async () => [] } as never);
    const event = journal.record({ workspaceId: 'ws', pluginId: 'official.im', topic: 'im.message.created',
      targetUserIds: ['recipient'], payload: { id: 'first' }, timestamp: new Date().toISOString() });
    expect(event.eventSeq).toBe(1);
    const query = { workspaceId: 'ws', userId: 'recipient', afterEventSeq: 0 };
    expect((await journal.getEventsSince(query)).events).toEqual([]);
    expect((await journal.getEventsSince({ ...query, replayFirstWake: true })).events).toEqual([event]);
    expect((await journal.getEventsSince({ ...query, userId: 'other', replayFirstWake: true })).events).toEqual([]);
    expect((await journal.getEventsSince({ ...query, workspaceId: 'other', replayFirstWake: true })).events).toEqual([]);
    await journal.close();
  });

  it('resolves GET /api/events/since?waitMs=5000 immediately (<1s) when an authorized event arrives', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    try {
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
      const { session } = (await setupRes.json()) as {
        session: { token: string; principal: { id: string } };
      };
      const token = session.token;
      const adminId = session.principal.id;

      // Seed 1 baseline event so afterEventSeq > 0
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.im',
        topic: 'im.message.created',
        targetUserIds: [adminId],
        payload: { id: 'seed_1', text: 'seed' },
        timestamp: new Date().toISOString(),
      });
      const baseCursor = bundle.kernel.getRealtimeCursor();

      const startedAt = Date.now();
      const longPollPromise = fetch(
        `${running.url}/api/events/since?afterEventSeq=${baseCursor.latestSeq}&instanceId=${encodeURIComponent(baseCursor.instanceId)}&waitMs=5000`,
        { headers: { Authorization: `Bearer ${token}` } }
      );

      // Fire an unauthorized event for another user first (must NOT wake admin), then an incoming call for admin
      setTimeout(() => {
        bundle.kernel.broadcastRealtime({
          workspaceId: 'ws_default',
          pluginId: 'official.im',
          topic: 'im.message.created',
          targetUserIds: ['someone_else'],
          payload: { id: 'other_msg' },
          timestamp: new Date().toISOString(),
        });
      }, 60);

      setTimeout(() => {
        bundle.kernel.broadcastRealtime({
          workspaceId: 'ws_default',
          pluginId: 'official.rtc-tytalk',
          topic: 'rtc.call.incoming',
          targetUserIds: [adminId],
          payload: {
            inviteId: 'inv_lp_1',
            meetingId: 'mtg_lp_1',
            roomId: 'rm_lp_1',
            roomName: '紧急语音通话',
            callType: 'audio',
            inviterId: 'u_caller',
            inviterName: '张三',
            calleeId: adminId,
          },
          timestamp: new Date().toISOString(),
        });
      }, 150);

      const res = await longPollPromise;
      const elapsedMs = Date.now() - startedAt;
      expect(res.status).toBe(200);
      expect(elapsedMs).toBeGreaterThanOrEqual(120);
      expect(elapsedMs).toBeLessThan(2500);

      const json = (await res.json()) as {
        ok: boolean;
        events: Array<{ topic: string; payload: Record<string, unknown> }>;
        nextEventSeq: number;
      };
      expect(json.ok).toBe(true);
      expect(json.events).toHaveLength(1);
      expect(json.events[0]!.topic).toBe('rtc.call.incoming');
      expect(json.events[0]!.payload.inviteId).toBe('inv_lp_1');
      expect(json.nextEventSeq).toBeGreaterThan(baseCursor.latestSeq);
    } finally {
      await running.close();
    }
  });

  it('registers mobile devices, encrypts Push Gateway config (FCM v1 + UnifiedPush + HMAC Webhook), dispatches calls & auto-deactivates invalid tokens', async () => {
    const outboundCalls: Array<{
      url: string;
      headers: Record<string, string>;
      body: string;
    }> = [];
    let simulateUnregisteredFcm = false;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawHeaders)) {
        headers[k.toLowerCase()] = String(v);
      }
      const body = typeof init?.body === 'string' ? init.body : '';
      outboundCalls.push({ url, headers, body });

      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({ access_token: 'mock-fcm-oauth-token', expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('fcm.googleapis.com/v1/projects/')) {
        if (simulateUnregisteredFcm) {
          return new Response(
            JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }),
            { status: 404, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ name: 'projects/nebulaloom-test/messages/1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
      pushFetchFn: mockFetch,
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    try {
      // 1. Setup admin
      const setupRes = await fetch(`${running.url}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'admin',
          displayName: 'Admin',
          password: 'Password123!',
        }),
      });
      const { session } = (await setupRes.json()) as {
        session: { token: string; principal: { id: string } };
      };
      const adminToken = session.token;
      const adminId = session.principal.id;

      // 2. Register 3 devices: native_fgs (Android zero-Google), UnifiedPush, and FCM
      for (const dev of [
        {
          platform: 'android',
          provider: 'native_fgs',
          pushToken: 'and_device_001',
          deviceName: 'Xiaomi 15 Pro',
          appVersion: '0.1.24',
        },
        {
          platform: 'android',
          provider: 'unifiedpush',
          pushToken: 'https://ntfy.example.org/nebulaloom-topic-1',
          deviceName: 'Pixel 9 (ntfy)',
        },
        {
          platform: 'android',
          provider: 'fcm',
          pushToken: 'fcm_tok_abc123',
          deviceName: 'Pixel 9 (FCM)',
        },
      ]) {
        const regRes = await fetch(`${running.url}/api/push/devices/register`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify(dev),
        });
        expect(regRes.status).toBe(201);
      }

      const listRes = await fetch(`${running.url}/api/push/devices`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const listJson = (await listRes.json()) as { devices: Array<{ provider: string }> };
      expect(listJson.devices).toHaveLength(3);

      // 3. Configure FCM v1 (real RSA-2048 keypair) + HMAC Webhook Relay
      const { privateKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });
      const fcmServiceAccountJson = JSON.stringify({
        type: 'service_account',
        project_id: 'nebulaloom-test',
        client_email: 'push@nebulaloom-test.iam.gserviceaccount.com',
        private_key: privateKey,
      });

      const putCfgRes = await fetch(`${running.url}/api/push/config`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          enabled: true,
          fcmServiceAccountJson,
          webhookUrl: 'https://relay.example.internal/push',
          webhookSecret: 'super-hmac-secret',
        }),
      });
      expect(putCfgRes.status).toBe(200);
      const putCfgJson = (await putCfgRes.json()) as {
        config: {
          fcmConfigured: boolean;
          fcmProjectId: string;
          webhookConfigured: boolean;
          hasWebhookSecret: boolean;
        };
      };
      expect(putCfgJson.config.fcmConfigured).toBe(true);
      expect(putCfgJson.config.fcmProjectId).toBe('nebulaloom-test');
      expect(putCfgJson.config.webhookConfigured).toBe(true);
      expect(putCfgJson.config.hasWebhookSecret).toBe(true);

      // 4. Send test push and assert FCM v1 OAuth2 + send, UnifiedPush, and HMAC-signed Webhook all succeed!
      const testRes = await fetch(`${running.url}/api/push/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ title: 'Push Check', body: 'Hello Mobile' }),
      });
      expect(testRes.status).toBe(200);
      const testJson = (await testRes.json()) as { sent: number; failed: number };
      expect(testJson.sent).toBe(3); // fcm + unifiedpush + native_fgs->global webhook
      expect(testJson.failed).toBe(0);

      // Verify FCM OAuth2 + v1 API call
      const fcmSend = outboundCalls.find((c) =>
        c.url.includes('fcm.googleapis.com/v1/projects/nebulaloom-test/messages:send')
      );
      expect(fcmSend).toBeDefined();
      expect(fcmSend!.headers.authorization).toBe('Bearer mock-fcm-oauth-token');

      // Verify UnifiedPush call
      const upCall = outboundCalls.find((c) =>
        c.url.startsWith('https://ntfy.example.org/nebulaloom-topic-1')
      );
      expect(upCall).toBeDefined();
      expect(upCall!.headers.urgency).toBe('high');

      // Verify HMAC-SHA256 signature on Webhook Relay
      const whCall = outboundCalls.find((c) => c.url === 'https://relay.example.internal/push');
      expect(whCall).toBeDefined();
      const expectedSig =
        'sha256=' + createHmac('sha256', 'super-hmac-secret').update(whCall!.body).digest('hex');
      expect(whCall!.headers['x-nebulaloom-push-signature']).toBe(expectedSig);

      // 5. Emit real incoming call event and verify high-priority call_incoming push fires automatically
      outboundCalls.length = 0;
      bundle.kernel.broadcastRealtime({
        workspaceId: 'ws_default',
        pluginId: 'official.rtc-tytalk',
        topic: 'rtc.call.incoming',
        targetUserIds: [adminId],
        payload: {
          inviteId: 'inv_push_99',
          meetingId: 'mtg_push_99',
          roomId: 'rm_push_99',
          roomName: '架构评审通话',
          callType: 'video',
          inviterId: 'u_other',
          inviterName: '李四',
          calleeId: adminId,
        },
        timestamp: new Date().toISOString(),
      });
      await new Promise((r) => setTimeout(r, 80));

      const fcmCallPush = outboundCalls.find((c) =>
        c.url.includes('fcm.googleapis.com/v1/projects/nebulaloom-test/messages:send')
      );
      expect(fcmCallPush).toBeDefined();
      const fcmPayload = JSON.parse(fcmCallPush!.body) as {
        message: { data: Record<string, string>; android: { priority: string } };
      };
      expect(fcmPayload.message.data.kind).toBe('call_incoming');
      expect(fcmPayload.message.data.inviteId).toBe('inv_push_99');
      expect(fcmPayload.message.data.callType).toBe('video');
      expect(fcmPayload.message.android.priority).toBe('HIGH');

      // Google Play uses a distinct, authenticated wake-only registration. Never change
      // the old FCM payload or expose the wake metadata in an unrelated webhook.
      const registerPlay = (platform: string) => fetch(`${running.url}/api/push/devices/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ platform, provider: 'fcm_play', pushToken: 'fixture_play' }),
      });
      expect((await registerPlay('ios')).status).toBe(400);
      expect((await registerPlay('android')).status).toBe(201);
      const messages = () => outboundCalls.filter(c => c.url.includes('fcm.googleapis.com/v1/'))
        .map(c => JSON.parse(c.body).message);
      for (const topic of ['rtc.call.incoming', 'im.message.created', 'rtc.tytalk.ended']) {
        outboundCalls.length = 0;
        bundle.kernel.broadcastRealtime({
          workspaceId: 'ws_default', pluginId: 'official.rtc-tytalk', topic, targetUserIds: [adminId],
          timestamp: new Date().toISOString(), payload: { calleeId: adminId, text: 'private fixture',
            inviterName: 'private fixture', inviteId: 'fixture-invite', meetingId: 'fixture-room' },
        });
        const cursor = bundle.kernel.getRealtimeCursor();
        await vi.waitFor(() => {
          expect(messages()).toHaveLength(2);
          expect(outboundCalls.some(c => c.url === 'https://relay.example.internal/push')).toBe(true);
        });
        const wake = messages().find(m => m.token === 'fixture_play');
        expect(wake).toEqual({ token: 'fixture_play', data: { kind: 'nebulaloom_wake',
          instanceId: cursor.instanceId, eventSeq: String(cursor.latestSeq), topic },
          android: { priority: 'HIGH', ttl: topic === 'rtc.call.incoming' ? '35s' : topic === 'im.message.created' ? '3600s' : '30s' } });
        const relay = outboundCalls.find(c => c.url === 'https://relay.example.internal/push')!;
        expect(relay.body).not.toContain(cursor.instanceId);
        if (topic === 'rtc.call.incoming') expect(messages().find(m => m.token === 'fcm_tok_abc123').data.inviteId).toBe('fixture-invite');
        const replay = await fetch(`${running.url}/api/events/since?afterEventSeq=${cursor.latestSeq - 1}&instanceId=${cursor.instanceId}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        expect(await replay.json()).toMatchObject({ ok: true, gap: false, events: [
          { topic, eventSeq: cursor.latestSeq, payload: { inviteId: 'fixture-invite' } },
        ] });
      }
      outboundCalls.length = 0;
      const check = await bundle.kernel.pushGateway.sendTestPush({ workspaceId: 'ws_default', userId: adminId });
      expect(check.skipped).toBe(1);
      expect(messages().map(m => m.token)).toEqual(['fcm_tok_abc123']);
      expect(await bundle.kernel.pushGateway.unregisterDevice({ workspaceId: 'ws_default', userId: adminId, pushToken: 'fixture_play' })).toBe(1);

      // 6. Simulate FCM 404 UNREGISTERED -> token must auto-deactivate!
      simulateUnregisteredFcm = true;
      await fetch(`${running.url}/api/push/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({}),
      });
      const listAfter = (await (
        await fetch(`${running.url}/api/push/devices`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as { devices: Array<{ provider: string }> };
      expect(listAfter.devices.some((d) => d.provider === 'fcm')).toBe(false);
      expect(listAfter.devices).toHaveLength(2);
    } finally {
      await running.close();
    }
  });
});
