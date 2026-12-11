import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';
import {
  AUTH_BACKOFF_BASE_MS,
  AUTH_BACKOFF_MAX_MS,
  NETWORK_BACKOFF_BASE_MS,
  NETWORK_BACKOFF_MAX_MS,
  computeReconnectDelayMs,
  getNebulaLoomChannelStatus,
  nebulaloomChannelPlugin,
  preflightOpenClawChannel,
} from '../extensions/openclaw-channel-nebulaloom/src/channel.mjs';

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

async function invokeAs(
  baseUrl: string,
  token: string,
  pluginId: string,
  action: string,
  payload: Record<string, unknown> = {}
) {
  const res = await fetch(`${baseUrl}/api/plugins/${pluginId}/actions/${action}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    result?: Record<string, unknown>;
    error?: string;
  };
  return { status: res.status, json };
}

async function rawWsUpgradeRequest(
  port: number,
  pathWithQuery: string
): Promise<{ statusLine: string; headers: Record<string, string>; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      const req = [
        `GET ${pathWithQuery} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n');
      socket.write(req);
    });
    let raw = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const [headPart = '', ...bodyParts] = raw.split('\r\n\r\n');
      const lines = headPart.split('\r\n');
      const statusLine = lines[0] ?? '';
      const headers: Record<string, string> = {};
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
        }
      }
      socket.destroy();
      resolve({ statusLine, headers, body: bodyParts.join('\r\n\r\n') });
    };
    socket.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    socket.on('end', finish);
    socket.on('close', finish);
    socket.on('error', reject);
  });
}

describe('OpenClaw Diagnostics, Preflight, 4-State Status & Sharing DM Allowlist', () => {
  it('computes exponential backoff with 5-minute cap for auth failures vs 30s cap for network errors', () => {
    expect(AUTH_BACKOFF_BASE_MS).toBe(60_000);
    expect(AUTH_BACKOFF_MAX_MS).toBe(300_000);
    expect(NETWORK_BACKOFF_BASE_MS).toBe(1_500);
    expect(NETWORK_BACKOFF_MAX_MS).toBe(30_000);

    // Auth failures stop 30s rapid polling and cap at 5 minutes (300_000ms)
    expect(computeReconnectDelayMs({ isAuthError: true, attempt: 0 })).toBe(60_000);
    expect(computeReconnectDelayMs({ isAuthError: true, attempt: 1 })).toBe(120_000);
    expect(computeReconnectDelayMs({ isAuthError: true, attempt: 2 })).toBe(240_000);
    expect(computeReconnectDelayMs({ isAuthError: true, attempt: 3 })).toBe(300_000);
    expect(computeReconnectDelayMs({ isAuthError: true, attempt: 8 })).toBe(300_000);

    // Network errors reconnect quickly and cap at 30s
    expect(computeReconnectDelayMs({ isAuthError: false, attempt: 0 })).toBe(1_500);
    expect(computeReconnectDelayMs({ isAuthError: false, attempt: 1 })).toBe(3_000);
    expect(computeReconnectDelayMs({ isAuthError: false, attempt: 2 })).toBe(6_000);
    expect(computeReconnectDelayMs({ isAuthError: false, attempt: 5 })).toBe(30_000);
  });

  it('exposes /api/openclaw/v1/preflight + JSON upgrade 401 reasons and tracks 4 bot states (pending/connected/token_invalid/disabled)', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.openclaw'],
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    try {
      const setupRes = await fetch(`${running.url}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: '管理员', password: 'Password123!' }),
      });
      const adminToken = ((await setupRes.json()) as { session: { token: string } }).session.token;

      // 1. Create bot -> initial state must be 'pending'
      const created = await invokeAs(running.url, adminToken, 'official.openclaw', 'create_bot', {
        name: '运维助手',
        handle: 'ops-bot',
        visibility: 'private',
        dmPolicy: 'owner_only',
      });
      expect(created.status).toBe(200);
      const createdResult = created.json.result as {
        bot: { id: string; connectionState: string };
        botToken: string;
      };
      const botId = createdResult.bot.id;
      const oldToken = createdResult.botToken;
      expect(createdResult.bot.connectionState).toBe('pending');

      // 2. Preflight missing token & invalid token
      const missingRes = await fetch(`${running.url}/api/openclaw/v1/preflight`);
      expect(missingRes.status).toBe(401);
      const missingJson = (await missingRes.json()) as { ok: boolean; code: string; error: string };
      expect(missingJson.ok).toBe(false);
      expect(missingJson.code).toBe('missing_token');

      const invalidRes = await fetch(`${running.url}/api/openclaw/v1/preflight?token=ocl_wrong_token`);
      expect(invalidRes.status).toBe(401);
      const invalidJson = (await invalidRes.json()) as { ok: boolean; code: string; error: string };
      expect(invalidJson.ok).toBe(false);
      expect(invalidJson.code).toBe('invalid_token');

      // 3. Raw WS upgrade rejection returns HTTP 401 + readable JSON body with code=invalid_token
      const rawReject = await rawWsUpgradeRequest(port, '/ws/openclaw?token=ocl_wrong_token');
      expect(rawReject.statusLine).toContain('401');
      expect(rawReject.headers['x-openclaw-error-code']).toBe('invalid_token');
      expect(rawReject.headers['content-type']).toContain('application/json');
      const rejectPayload = JSON.parse(rawReject.body) as { ok: boolean; code: string; error: string };
      expect(rejectPayload.ok).toBe(false);
      expect(rejectPayload.code).toBe('invalid_token');
      expect(rejectPayload.error).toContain('401');

      // 4. Preflight with valid token (both Bearer and query) succeeds
      const okBearer = await preflightOpenClawChannel({
        serverUrl: running.url,
        botToken: oldToken,
      });
      expect(okBearer.ok).toBe(true);
      expect(okBearer.httpStatus).toBe(200);
      expect(okBearer.botId).toBe(botId);

      const okQuery = await fetch(
        `${running.url}/api/openclaw/v1/preflight?token=${encodeURIComponent(oldToken)}`
      );
      expect(okQuery.status).toBe(200);

      // 5. Connect WS -> bot becomes 'connected'
      const ws1 = new WebSocket(
        `${running.url.replace('http://', 'ws://')}/ws/openclaw?token=${encodeURIComponent(oldToken)}`
      );
      await new Promise<void>((resolve, reject) => {
        ws1.addEventListener('error', reject, { once: true });
        ws1.addEventListener('message', (ev) => {
          const frame = JSON.parse(String(ev.data)) as { type?: string };
          if (frame.type === 'hello') resolve();
        });
      });

      const listConnected = await invokeAs(running.url, adminToken, 'official.openclaw', 'list_bots');
      const connectedBot = (
        listConnected.json.result?.bots as Array<{ id: string; connectionState: string }>
      ).find((b) => b.id === botId);
      expect(connectedBot?.connectionState).toBe('connected');

      // 6. Rotate token -> existing WS receives close 4401 (token_rotated), bot flips to 'token_invalid'
      const closedPromise = new Promise<{ code: number; reason: string }>((resolve) => {
        ws1.addEventListener(
          'close',
          (ev) => resolve({ code: ev.code, reason: ev.reason }),
          { once: true }
        );
      });
      const rotated = await invokeAs(running.url, adminToken, 'official.openclaw', 'rotate_token', {
        botId,
      });
      expect(rotated.status).toBe(200);
      const newToken = (rotated.json.result as { botToken: string }).botToken;
      const closeInfo = await closedPromise;
      expect(closeInfo.code).toBe(4401);
      expect(closeInfo.reason).toBe('token_rotated');

      // Stale token probe matches previous_token_hash and keeps connectionState='token_invalid'
      const staleProbe = await preflightOpenClawChannel({
        serverUrl: running.url,
        botToken: oldToken,
      });
      expect(staleProbe.ok).toBe(false);
      expect(staleProbe.httpStatus).toBe(401);
      expect(staleProbe.code).toBe('invalid_token');
      expect(staleProbe.isAuthError).toBe(true);
      expect(staleProbe.state).toBe('token_invalid');
      expect(staleProbe.statusText).toContain('Token 失效');
      expect(staleProbe.botId).toBe(botId);

      const listInvalid = await invokeAs(running.url, adminToken, 'official.openclaw', 'list_bots');
      const invalidBot = (
        listInvalid.json.result?.bots as Array<{
          id: string;
          connectionState: string;
          lastAuthError: { code: string; message: string } | null;
        }>
      ).find((b) => b.id === botId);
      expect(invalidBot?.connectionState).toBe('token_invalid');
      expect(invalidBot?.lastAuthError?.code).toBe('invalid_token');

      // 7. Disable bot -> preflight & raw upgrade return 401 code=disabled, card state='disabled'
      await invokeAs(running.url, adminToken, 'official.openclaw', 'update_bot', {
        botId,
        enabled: false,
      });
      const disabledProbe = await preflightOpenClawChannel({
        serverUrl: running.url,
        botToken: newToken,
      });
      expect(disabledProbe.ok).toBe(false);
      expect(disabledProbe.httpStatus).toBe(401);
      expect(disabledProbe.code).toBe('disabled');
      expect(disabledProbe.state).toBe('disabled');

      const rawDisabled = await rawWsUpgradeRequest(
        port,
        `/ws/openclaw?token=${encodeURIComponent(newToken)}`
      );
      expect(rawDisabled.statusLine).toContain('401');
      expect(rawDisabled.headers['x-openclaw-error-code']).toBe('disabled');
      expect(JSON.parse(rawDisabled.body).code).toBe('disabled');

      const listDisabled = await invokeAs(running.url, adminToken, 'official.openclaw', 'list_bots');
      const disabledBot = (
        listDisabled.json.result?.bots as Array<{ id: string; connectionState: string }>
      ).find((b) => b.id === botId);
      expect(disabledBot?.connectionState).toBe('disabled');

      // 8. Re-enable and connect with newToken -> recovers to 'connected' and clears lastAuthError
      await invokeAs(running.url, adminToken, 'official.openclaw', 'update_bot', {
        botId,
        enabled: true,
      });
      const ws2 = new WebSocket(
        `${running.url.replace('http://', 'ws://')}/ws/openclaw?token=${encodeURIComponent(newToken)}`
      );
      await new Promise<void>((resolve, reject) => {
        ws2.addEventListener('error', reject, { once: true });
        ws2.addEventListener('message', (ev) => {
          const frame = JSON.parse(String(ev.data)) as { type?: string };
          if (frame.type === 'hello') resolve();
        });
      });

      const listRecovered = await invokeAs(running.url, adminToken, 'official.openclaw', 'list_bots');
      const recoveredBot = (
        listRecovered.json.result?.bots as Array<{
          id: string;
          connectionState: string;
          lastAuthError: unknown;
        }>
      ).find((b) => b.id === botId);
      expect(recoveredBot?.connectionState).toBe('connected');
      expect(recoveredBot?.lastAuthError).toBeNull();
      ws2.close(1000, 'test_done');
    } finally {
      await running.close();
    }
  });

  it('channel client logs HTTP status + reason on 401 (never opaque code=1006) and switches to slow auth backoff', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.openclaw'],
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    try {
      const setupRes = await fetch(`${running.url}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: '管理员', password: 'Password123!' }),
      });
      const adminToken = ((await setupRes.json()) as { session: { token: string } }).session.token;

      const created = await invokeAs(running.url, adminToken, 'official.openclaw', 'create_bot', {
        name: '日志测试机器人',
        handle: 'diag-bot',
      });
      const { bot, botToken } = created.json.result as {
        bot: { id: string };
        botToken: string;
      };

      // Part A: Invalid token triggers preflight 401 -> error log includes http=401, code=invalid_token, Token 失效，请重置
      const logs: Array<{ level: string; msg: string }> = [];
      const statuses: Array<Record<string, unknown>> = [];
      const ac1 = new AbortController();
      const run1 = nebulaloomChannelPlugin.gateway.startAccount({
        accountId: 'test-invalid',
        cfg: {
          channels: {
            nebulaloom: {
              enabled: true,
              serverUrl: running.url,
              botToken: 'ocl_definitely_invalid_token',
              botId: bot.id,
            },
          },
        },
        abortSignal: ac1.signal,
        authBackoffBaseMs: 60_000,
        authBackoffMaxMs: 300_000,
        setStatus: (s: Record<string, unknown>) => statuses.push(s),
        log: {
          info: (msg: string) => logs.push({ level: 'info', msg }),
          warn: (msg: string) => logs.push({ level: 'warn', msg }),
          error: (msg: string) => logs.push({ level: 'error', msg }),
        },
      });

      // Wait briefly for preflight to finish and schedule slow backoff
      await new Promise((r) => setTimeout(r, 250));
      ac1.abort();
      await run1;

      const errLogs = logs.filter((l) => l.level === 'error').map((l) => l.msg);
      expect(errLogs.length).toBeGreaterThanOrEqual(1);
      expect(errLogs[0]).toContain('http=401');
      expect(errLogs[0]).toContain('code=invalid_token');
      expect(errLogs[0]).toContain('Token 失效，请重置');
      expect(errLogs[0]).toContain('backing off 60000ms');

      const statusSnap = getNebulaLoomChannelStatus('test-invalid');
      expect(statusSnap?.state).toBe('token_invalid');
      expect(statusSnap?.statusText).toBe('Token 失效，请重置');
      expect(statusSnap?.httpStatus).toBe(401);
      expect(statusSnap?.code).toBe('invalid_token');
      expect(statusSnap?.nextRetryMs).toBe(60_000);
      expect(statuses.some((s) => s.state === 'token_invalid')).toBe(true);

      // Part B: Connected client rotated mid-flight -> receives 4401, logs explicit reason & enters slow backoff
      const logs2: Array<{ level: string; msg: string }> = [];
      const ac2 = new AbortController();
      const run2 = nebulaloomChannelPlugin.gateway.startAccount({
        accountId: 'test-rotate',
        cfg: {
          channels: {
            nebulaloom: {
              enabled: true,
              serverUrl: running.url,
              botToken,
            },
          },
        },
        abortSignal: ac2.signal,
        authBackoffBaseMs: 60_000,
        authBackoffMaxMs: 300_000,
        log: {
          info: (msg: string) => logs2.push({ level: 'info', msg }),
          warn: (msg: string) => logs2.push({ level: 'warn', msg }),
          error: (msg: string) => logs2.push({ level: 'error', msg }),
        },
      });

      // Wait for hello/connected
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        if (getNebulaLoomChannelStatus('test-rotate')?.state === 'connected') break;
        await new Promise((r) => setTimeout(r, 40));
      }
      expect(getNebulaLoomChannelStatus('test-rotate')?.state).toBe('connected');

      // Rotate token on server -> forces 4401 close
      await invokeAs(running.url, adminToken, 'official.openclaw', 'rotate_token', { botId: bot.id });
      const deadline2 = Date.now() + 3000;
      while (Date.now() < deadline2) {
        if (getNebulaLoomChannelStatus('test-rotate')?.state === 'token_invalid') break;
        await new Promise((r) => setTimeout(r, 40));
      }
      ac2.abort();
      await run2;

      const rotateSnap = getNebulaLoomChannelStatus('test-rotate');
      expect(rotateSnap?.state).toBe('token_invalid');
      expect(rotateSnap?.statusText).toBe('Token 失效，请重置');
      expect(rotateSnap?.nextRetryMs).toBe(60_000);
      const rotateErrLogs = logs2.filter((l) => l.level === 'error').map((l) => l.msg);
      expect(rotateErrLogs.some((m) => m.includes('http=401') && m.includes('Token 失效，请重置'))).toBe(true);
    } finally {
      await running.close();
    }
  });

  it('supports additive DM allowlist when sharing a bot under dm_policy=managers', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.openclaw'],
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    try {
      const setupRes = await fetch(`${running.url}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: '管理员', password: 'Password123!' }),
      });
      const adminToken = ((await setupRes.json()) as { session: { token: string } }).session.token;

      // Create second admin (manager2), shared member (alice), and unshared member (bob)
      const createManager2 = await invokeAs(running.url, adminToken, 'official.auth-org', 'create_user', {
        username: 'manager2',
        displayName: '副管理员',
        password: 'Password123!',
        roles: ['admin'],
      });
      const createAlice = await invokeAs(running.url, adminToken, 'official.auth-org', 'create_user', {
        username: 'alice',
        displayName: '普通成员Alice',
        password: 'Password123!',
        roles: ['member'],
      });
      await invokeAs(running.url, adminToken, 'official.auth-org', 'create_user', {
        username: 'bob',
        displayName: '未共享成员Bob',
        password: 'Password123!',
        roles: ['member'],
      });

      const manager2Id = (createManager2.json.result?.user as { id: string }).id;
      const aliceId = (createAlice.json.result?.user as { id: string }).id;

      const loginAs = async (username: string) => {
        const res = await fetch(`${running.url}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username, password: 'Password123!' }),
        });
        return ((await res.json()) as { session: { token: string } }).session.token;
      };
      const manager2Token = await loginAs('manager2');
      const aliceToken = await loginAs('alice');
      const bobToken = await loginAs('bob');

      // 1. Share bot with alice & manager2 under dmPolicy='managers' WITHOUT adding alice to dmAllowUserIds
      const created = await invokeAs(running.url, adminToken, 'official.openclaw', 'create_bot', {
        name: '共享测试助手',
        handle: 'shared-bot',
        visibility: 'shared',
        sharedUserIds: [aliceId, manager2Id],
        dmPolicy: 'managers',
        dmAllowUserIds: [],
      });
      expect(created.status).toBe(200);
      const botId = (created.json.result?.bot as { id: string }).id;

      // Alice sees the bot, but cannot DM (canDirectChat=false, open_dm rejected)
      const aliceList1 = await invokeAs(running.url, aliceToken, 'official.openclaw', 'list_bots');
      const aliceBot1 = (
        aliceList1.json.result?.bots as Array<{ id: string; canDirectChat: boolean; dmDeniedReason: string | null }>
      ).find((b) => b.id === botId);
      expect(aliceBot1).toBeDefined();
      expect(aliceBot1?.canDirectChat).toBe(false);
      expect(aliceBot1?.dmDeniedReason).toContain('管理员');

      const aliceDmDenied = await invokeAs(running.url, aliceToken, 'official.openclaw', 'open_dm', { botId });
      expect(aliceDmDenied.status).toBe(403);

      // Manager2 (admin) CAN DM
      const mgrDmOk = await invokeAs(running.url, manager2Token, 'official.openclaw', 'open_dm', { botId });
      expect(mgrDmOk.status).toBe(200);

      // 2. Owner checks "同时加入单聊白名单" -> dmPolicy stays 'managers' + dmAllowUserIds=[aliceId]
      const updated = await invokeAs(running.url, adminToken, 'official.openclaw', 'update_bot', {
        botId,
        visibility: 'shared',
        sharedUserIds: [aliceId, manager2Id],
        dmPolicy: 'managers',
        dmAllowUserIds: [aliceId],
      });
      expect(updated.status).toBe(200);

      // Now Alice CAN DM, Manager2 STILL CAN DM, and unshared Bob is STILL denied
      const aliceList2 = await invokeAs(running.url, aliceToken, 'official.openclaw', 'list_bots');
      const aliceBot2 = (
        aliceList2.json.result?.bots as Array<{ id: string; canDirectChat: boolean }>
      ).find((b) => b.id === botId);
      expect(aliceBot2?.canDirectChat).toBe(true);

      const aliceDmOk = await invokeAs(running.url, aliceToken, 'official.openclaw', 'open_dm', { botId });
      expect(aliceDmOk.status).toBe(200);

      const mgrDmStillOk = await invokeAs(running.url, manager2Token, 'official.openclaw', 'open_dm', { botId });
      expect(mgrDmStillOk.status).toBe(200);

      const bobDmDenied = await invokeAs(running.url, bobToken, 'official.openclaw', 'open_dm', { botId });
      expect(bobDmDenied.status).toBe(403);
    } finally {
      await running.close();
    }
  });

  it('defaults shared bots to dm_policy=shared (shared = can DM), auto-promotes on visibility->shared, and migrates legacy managers+shared rows on startup', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'nebulaloom-openclaw-mig-'));
    try {
      const bundle1 = await createNebulaLoomServer({
        dataDir: tempDir,
        autoEnablePlugins: ['official.auth-org', 'official.im', 'official.openclaw'],
      });
      const port1 = await getFreePort();
      const running1 = await bundle1.listen({ host: '127.0.0.1', port: port1 });

      let aliceId = '';
      let legacyManagersBotId = '';
      let legacyAllBotId = '';
      let untouchedManagersBotId = '';
      try {
        const setupRes = await fetch(`${running1.url}/api/auth/setup-admin`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'admin', displayName: '管理员', password: 'Password123!' }),
        });
        const adminToken = ((await setupRes.json()) as { session: { token: string } }).session.token;

        const createAlice = await invokeAs(running1.url, adminToken, 'official.auth-org', 'create_user', {
          username: 'alice',
          displayName: '普通成员Alice',
          password: 'Password123!',
          roles: ['member'],
        });
        await invokeAs(running1.url, adminToken, 'official.auth-org', 'create_user', {
          username: 'bob',
          displayName: '未共享成员Bob',
          password: 'Password123!',
          roles: ['member'],
        });
        aliceId = (createAlice.json.result?.user as { id: string }).id;

        const loginAs = async (username: string) => {
          const res = await fetch(`${running1.url}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username, password: 'Password123!' }),
          });
          return ((await res.json()) as { session: { token: string } }).session.token;
        };
        const aliceToken = await loginAs('alice');
        const bobToken = await loginAs('bob');

        // 1. Creating a shared bot without explicit dmPolicy defaults to 'shared' (never 'managers')
        const sharedBotRes = await invokeAs(running1.url, adminToken, 'official.openclaw', 'create_bot', {
          name: '默认共享即单聊助手',
          handle: 'default-shared',
          visibility: 'shared',
          sharedUserIds: [aliceId],
        });
        expect(sharedBotRes.status).toBe(200);
        const sharedBot = sharedBotRes.json.result?.bot as { id: string; dmPolicy: string };
        expect(sharedBot.dmPolicy).toBe('shared');

        // Alice can immediately 1-on-1 DM without any allowlist setup; unshared Bob is blocked
        const aliceDmNow = await invokeAs(running1.url, aliceToken, 'official.openclaw', 'open_dm', {
          botId: sharedBot.id,
        });
        expect(aliceDmNow.status).toBe(200);
        const bobDmNow = await invokeAs(running1.url, bobToken, 'official.openclaw', 'open_dm', {
          botId: sharedBot.id,
        });
        expect(bobDmNow.status).toBe(403);

        // 2. Upgrading a private bot to visibility='shared' without dmPolicy auto-promotes to 'shared'
        const privBotRes = await invokeAs(running1.url, adminToken, 'official.openclaw', 'create_bot', {
          name: '私有转共享助手',
          handle: 'priv-to-shared',
          visibility: 'private',
        });
        const privBotId = (privBotRes.json.result?.bot as { id: string }).id;
        const promoted = await invokeAs(running1.url, adminToken, 'official.openclaw', 'update_bot', {
          botId: privBotId,
          visibility: 'shared',
          sharedUserIds: [aliceId],
        });
        expect(promoted.status).toBe(200);
        expect((promoted.json.result?.bot as { dmPolicy: string }).dmPolicy).toBe('shared');
        const alicePromotedDm = await invokeAs(running1.url, aliceToken, 'official.openclaw', 'open_dm', {
          botId: privBotId,
        });
        expect(alicePromotedDm.status).toBe(200);

        // 3. Seed legacy rows to verify startup migration:
        //    (a) dm_policy='managers' with non-empty shared_user_ids_json -> should migrate to 'shared'
        //    (b) visibility='shared' with dm_policy='all' -> should normalize to 'shared'
        //    (c) visibility='workspace' with dm_policy='managers' and empty shared_user_ids -> stays 'managers'
        const leg1 = await invokeAs(running1.url, adminToken, 'official.openclaw', 'create_bot', {
          name: '老版本管理员策略共享机器人',
          handle: 'legacy-mgr-shared',
          visibility: 'shared',
          sharedUserIds: [aliceId],
          dmPolicy: 'managers',
        });
        legacyManagersBotId = (leg1.json.result?.bot as { id: string }).id;

        const leg2 = await invokeAs(running1.url, adminToken, 'official.openclaw', 'create_bot', {
          name: '临时all共享机器人',
          handle: 'legacy-all-shared',
          visibility: 'shared',
          sharedUserIds: [aliceId],
          dmPolicy: 'all',
        });
        legacyAllBotId = (leg2.json.result?.bot as { id: string }).id;

        const leg3 = await invokeAs(running1.url, adminToken, 'official.openclaw', 'create_bot', {
          name: '全员可见仅管理员单聊',
          handle: 'ws-mgr-only',
          visibility: 'workspace',
          dmPolicy: 'managers',
        });
        untouchedManagersBotId = (leg3.json.result?.bot as { id: string }).id;
      } finally {
        await running1.close();
      }

      // Restart server on the same dataDir -> plugin setup() executes legacy migration automatically
      const bundle2 = await createNebulaLoomServer({
        dataDir: tempDir,
        autoEnablePlugins: ['official.auth-org', 'official.im', 'official.openclaw'],
      });
      const port2 = await getFreePort();
      const running2 = await bundle2.listen({ host: '127.0.0.1', port: port2 });
      try {
        const login = async (username: string) => {
          const res = await fetch(`${running2.url}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username, password: 'Password123!' }),
          });
          return ((await res.json()) as { session: { token: string } }).session.token;
        };
        const adminToken = await login('admin');
        const aliceToken = await login('alice');

        const listAdmin = await invokeAs(running2.url, adminToken, 'official.openclaw', 'list_bots');
        const bots = listAdmin.json.result?.bots as Array<{ id: string; dmPolicy: string }>;
        expect(bots.find((b) => b.id === legacyManagersBotId)?.dmPolicy).toBe('shared');
        expect(bots.find((b) => b.id === legacyAllBotId)?.dmPolicy).toBe('shared');
        expect(bots.find((b) => b.id === untouchedManagersBotId)?.dmPolicy).toBe('managers');

        // Migrated bot now allows Alice to DM immediately
        const aliceMigratedDm = await invokeAs(running2.url, aliceToken, 'official.openclaw', 'open_dm', {
          botId: legacyManagersBotId,
        });
        expect(aliceMigratedDm.status).toBe(200);
      } finally {
        await running2.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('allows any group member (even when NOT in sharedUserIds) to @mention a group bot and receive its reply', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.openclaw'],
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    try {
      const setupRes = await fetch(`${running.url}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: '管理员', password: 'Password123!' }),
      });
      const adminToken = ((await setupRes.json()) as { session: { token: string } }).session.token;

      const createAlice = await invokeAs(running.url, adminToken, 'official.auth-org', 'create_user', {
        username: 'alice',
        displayName: '共享成员Alice',
        password: 'Password123!',
        roles: ['member'],
      });
      const createBob = await invokeAs(running.url, adminToken, 'official.auth-org', 'create_user', {
        username: 'bob',
        displayName: '非共享群成员Bob',
        password: 'Password123!',
        roles: ['member'],
      });
      const aliceId = (createAlice.json.result?.user as { id: string }).id;
      const bobId = (createBob.json.result?.user as { id: string }).id;

      const bobLogin = await fetch(`${running.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'bob', password: 'Password123!' }),
      });
      const bobToken = ((await bobLogin.json()) as { session: { token: string } }).session.token;

      // Bot is shared ONLY with Alice (NOT Bob!)
      const created = await invokeAs(running.url, adminToken, 'official.openclaw', 'create_bot', {
        name: '群协作龙虾',
        handle: 'group-claw',
        visibility: 'shared',
        sharedUserIds: [aliceId],
        groupTriggerMode: 'mention',
      });
      expect(created.status).toBe(200);
      const { bot, botToken } = created.json.result as {
        bot: { id: string; handle: string };
        botToken: string;
      };

      // Create a project group containing admin, alice, bob, and invite the bot into the group
      const groupRes = await invokeAs(running.url, adminToken, 'official.im', 'create_group', {
        name: '研发联调群',
        memberIds: [aliceId, bobId],
      });
      expect(groupRes.status).toBe(200);
      const groupId = (groupRes.json.result?.channel as { id: string }).id;

      const joinRes = await invokeAs(running.url, adminToken, 'official.openclaw', 'join_group', {
        botId: bot.id,
        channelId: groupId,
      });
      expect(joinRes.status).toBe(200);

      // Bob is NOT shared -> Bob still cannot 1-on-1 DM the bot
      const bobDmRes = await invokeAs(running.url, bobToken, 'official.openclaw', 'open_dm', {
        botId: bot.id,
      });
      expect(bobDmRes.status).toBe(403);

      // Yet Bob CAN see the bot in IM candidates (for group @mention autocomplete) with canDirectChat=false
      const bobCandidates = await invokeAs(running.url, bobToken, 'official.im', 'list_candidates');
      const botCandidate = (
        bobCandidates.json.result?.users as Array<{ id: string; canDirectChat?: boolean; isBot?: boolean }>
      ).find((u) => u.id === bot.id);
      expect(botCandidate?.isBot).toBe(true);
      expect(botCandidate?.canDirectChat).toBe(false);

      // Connect OpenClaw stream for the bot
      const inboundFrames: Array<Record<string, unknown>> = [];
      const ws = new WebSocket(
        `${running.url.replace('http://', 'ws://')}/ws/openclaw?token=${encodeURIComponent(botToken)}`
      );
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener('error', reject, { once: true });
        ws.addEventListener('message', (ev) => {
          const frame = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (frame.type === 'hello') resolve();
          else inboundFrames.push(frame);
        });
      });

      // Non-shared group member Bob @mentions the bot in the group!
      const sendRes = await invokeAs(running.url, bobToken, 'official.im', 'send_message', {
        channelId: groupId,
        text: '@group-claw 请总结一下今天的联调状态',
      });
      expect(sendRes.status).toBe(200);

      // Bot stream MUST receive Bob's @mention frame
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        if (inboundFrames.some((f) => f.type === 'message' && f.senderId === bobId)) break;
        await new Promise((r) => setTimeout(r, 30));
      }
      const received = inboundFrames.find((f) => f.type === 'message' && f.senderId === bobId);
      expect(received).toBeDefined();
      expect(received?.chatType).toBe('group');
      expect(received?.channelId).toBe(groupId);
      expect(received?.text).toBe('请总结一下今天的联调状态');

      // Bot replies back to the group -> Bob receives the reply in group messages
      const replyRes = await fetch(`${running.url}/api/openclaw/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${botToken}`,
        },
        body: JSON.stringify({
          channelId: groupId,
          text: '收到 Bob 的群内 @提问，联调状态一切正常！',
          replyToId: String(received?.messageId ?? ''),
        }),
      });
      expect(replyRes.status).toBe(201);

      const bobMsgs = await invokeAs(running.url, bobToken, 'official.im', 'list_messages', {
        channelId: groupId,
      });
      const msgs = bobMsgs.json.result?.messages as Array<{ senderId: string; text: string }>;
      expect(
        msgs.some(
          (m) => m.senderId === bot.id && m.text.includes('收到 Bob 的群内 @提问')
        )
      ).toBe(true);
      ws.close(1000, 'test_done');
    } finally {
      await running.close();
    }
  });
});
