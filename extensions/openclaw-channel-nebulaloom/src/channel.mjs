/**
 * OpenClaw Channel Plugin for NebulaLoom (`channels.nebulaloom`).
 *
 * Implements the standard OpenClaw ChannelPlugin adapter contract:
 *  - `config`: resolves single-account or multi-account (`accounts`) credentials
 *  - `gateway.startAccount(ctx)`: connects over WebSocket to `${serverUrl}/ws/openclaw?token=${botToken}`
 *    with automatic exponential-backoff reconnect & heartbeat ping/pong
 *  - `outbound.sendText({ to, text, replyToId, accountId, cfg })`: posts replies via
 *    `POST ${serverUrl}/api/openclaw/v1/messages` directly into the NebulaLoom DM or Group as the Bot
 */

let nebulaloomPluginRuntime = null;

export function setNebulaLoomRuntime(runtime) {
  nebulaloomPluginRuntime = runtime ?? null;
}

export function getNebulaLoomRuntime() {
  return nebulaloomPluginRuntime;
}

function normalizeBaseUrl(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

function buildStreamUrl(serverUrl, botToken) {
  const base = normalizeBaseUrl(serverUrl);
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  return `${wsBase}/ws/openclaw?token=${encodeURIComponent(botToken)}`;
}

export function resolveNebulaLoomAccount(cfg, accountId = 'default') {
  const ch = cfg?.channels?.nebulaloom ?? {};
  const pluginCfg = cfg?.plugins?.entries?.nebulaloom?.config ?? {};
  const accounts = ch.accounts ?? pluginCfg.accounts ?? {};
  if (accountId && accounts[accountId]) {
    const acct = accounts[accountId];
    return {
      accountId,
      enabled: acct.enabled !== false,
      serverUrl: normalizeBaseUrl(acct.serverUrl || ch.serverUrl || pluginCfg.serverUrl),
      botToken: String(acct.botToken || ch.botToken || pluginCfg.botToken || '').trim(),
      dmPolicy: acct.dmPolicy || ch.dmPolicy || pluginCfg.dmPolicy || 'open',
      groupPolicy: acct.groupPolicy || ch.groupPolicy || pluginCfg.groupPolicy || 'open',
    };
  }
  return {
    accountId: accountId || 'default',
    enabled: ch.enabled !== false && pluginCfg.enabled !== false,
    serverUrl: normalizeBaseUrl(ch.serverUrl || pluginCfg.serverUrl),
    botToken: String(ch.botToken || pluginCfg.botToken || '').trim(),
    dmPolicy: ch.dmPolicy || pluginCfg.dmPolicy || 'open',
    groupPolicy: ch.groupPolicy || pluginCfg.groupPolicy || 'open',
  };
}

// Track live stop callbacks per account so OpenClaw hot-reloads / stopAccount tear down immediately
const activeAccountCleanups = new Map();

export async function sendNebulaLoomMessage({ serverUrl, botToken, channelId, text, replyToId, card }) {
  const base = normalizeBaseUrl(serverUrl);
  const res = await fetch(`${base}/api/openclaw/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${botToken}`,
    },
    body: JSON.stringify({
      channelId,
      text,
      replyToId,
      card,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error || `NebulaLoom send failed (HTTP ${res.status})`);
  }
  return json;
}

export const nebulaloomChannelPlugin = {
  id: 'nebulaloom',
  meta: {
    id: 'nebulaloom',
    label: 'NebulaLoom',
    selectionLabel: 'NebulaLoom (Organization OS IM)',
    docsPath: '/channels/nebulaloom',
    blurb: 'Connect OpenClaw to NebulaLoom DMs and Group Chats via WebSocket stream.',
  },
  capabilities: {
    chatTypes: ['direct', 'group'],
    threads: true,
    reactions: false,
    media: false,
  },
  config: {
    listAccountIds: (cfg) => {
      const ch = cfg?.channels?.nebulaloom ?? {};
      const pluginCfg = cfg?.plugins?.entries?.nebulaloom?.config ?? {};
      const accounts = ch.accounts ?? pluginCfg.accounts;
      const acctKeys = accounts ? Object.keys(accounts) : [];
      if (acctKeys.length > 0) return acctKeys;
      const serverUrl = ch.serverUrl || pluginCfg.serverUrl;
      const botToken = ch.botToken || pluginCfg.botToken;
      return botToken && serverUrl ? ['default'] : [];
    },
    resolveAccount: (cfg, accountId) => resolveNebulaLoomAccount(cfg, accountId),
    isConfigured: (account) => Boolean(account?.serverUrl && account?.botToken),
  },
  gateway: {
    async startAccount(ctx) {
      const account = ctx.account ?? resolveNebulaLoomAccount(ctx.cfg, ctx.accountId);
      if (!account.serverUrl || !account.botToken) {
        ctx.log?.warn?.('[nebulaloom] Missing serverUrl or botToken; skipping channel startup');
        return;
      }

      // Immediately clean up any previous generation for this accountId so reloads never retain old sockets
      const prevCleanup = activeAccountCleanups.get(account.accountId);
      if (prevCleanup) {
        activeAccountCleanups.delete(account.accountId);
        try {
          prevCleanup();
        } catch {
          // ignore
        }
      }

      const logInfo = (msg) => ctx.log?.info?.(`[nebulaloom:${account.accountId}] ${msg}`);
      const logWarn = (msg) => ctx.log?.warn?.(`[nebulaloom:${account.accountId}] ${msg}`);
      const logErr = (msg) => ctx.log?.error?.(`[nebulaloom:${account.accountId}] ${msg}`);

      // Warn clearly if channels.nebulaloom.botToken and plugins.entries.nebulaloom.config.botToken diverge
      const chTok = String(ctx.cfg?.channels?.nebulaloom?.botToken || '').trim();
      const plTok = String(ctx.cfg?.plugins?.entries?.nebulaloom?.config?.botToken || '').trim();
      if (chTok && plTok && chTok !== plTok) {
        logWarn(
          'Detected different botToken values in channels.nebulaloom vs plugins.entries.nebulaloom.config; using channels.nebulaloom.botToken. Keep both synced to avoid 401 disconnects.'
        );
      }

      let activeWs = null;
      let pingTimer = null;
      let reconnectTimer = null;
      let stopped = false;
      let attempt = 0;
      let lastWsError = '';

      const sendWsStatus = (channelId, status, detail = '') => {
        if (!channelId || !activeWs || activeWs.readyState !== WebSocket.OPEN) return;
        try {
          activeWs.send(
            JSON.stringify({
              type: 'status',
              channelId,
              status,
              detail,
            })
          );
        } catch {
          // ignore transient socket errors
        }
      };

      const dispatchInboundToOpenClaw = async (frame) => {
        const isGroup = frame.chatType === 'group';
        const peerKind = isGroup ? 'group' : 'direct';
        const peerId = isGroup ? frame.channelId : frame.senderId;
        let deliveredCount = 0;

        const replyDeliver = async (payload) => {
          const replyText =
            typeof payload === 'string'
              ? payload.trim()
              : String(payload?.text ?? payload?.body ?? '').trim();
          if (!replyText || replyText === 'NO_REPLY' || replyText === 'HEARTBEAT_OK') return;
          await sendNebulaLoomMessage({
            serverUrl: account.serverUrl,
            botToken: account.botToken,
            channelId: frame.channelId,
            text: replyText,
            replyToId: isGroup ? frame.messageId : undefined,
          });
          deliveredCount += 1;
          logInfo(`Delivered reply to ${frame.channelId} (${replyText.length} chars)`);
        };

        // OpenClaw 2026+ injects PluginRuntime into register(api.runtime), not startAccount(ctx.runtime)
        const core = getNebulaLoomRuntime() ?? ctx.runtime;
        const replyRuntime = core?.channel?.reply;
        const routingRuntime = core?.channel?.routing;
        const sessionRuntime = core?.channel?.session;

        if (typeof replyRuntime?.dispatchReplyWithBufferedBlockDispatcher === 'function') {
          let route = null;
          if (typeof routingRuntime?.resolveAgentRoute === 'function') {
            try {
              route = routingRuntime.resolveAgentRoute({
                cfg: ctx.cfg,
                channel: 'nebulaloom',
                accountId: account.accountId,
                peer: { kind: peerKind, id: peerId },
              });
            } catch (routeErr) {
              logWarn(
                `resolveAgentRoute failed, falling back to default agent: ${
                  routeErr instanceof Error ? routeErr.message : String(routeErr)
                }`
              );
            }
          }

          const agentId = route?.agentId || ctx.cfg?.defaultAgent || 'main';
          const explicitDmScope = ctx.cfg?.session?.dmScope;
          const dmScope = explicitDmScope || 'per-channel-peer';
          let sessionKey = route?.sessionKey;
          // Isolate NebulaLoom DMs per user by default so they never collide with an overflowing global :main session
          if (!isGroup && !explicitDmScope && sessionKey && sessionKey.endsWith(':main')) {
            sessionKey = undefined;
          }
          if (!sessionKey && typeof routingRuntime?.buildAgentSessionKey === 'function') {
            try {
              sessionKey = routingRuntime.buildAgentSessionKey({
                agentId,
                channel: 'nebulaloom',
                accountId: account.accountId,
                peer: { kind: peerKind, id: peerId },
                dmScope,
              });
            } catch {
              sessionKey = undefined;
            }
          }
          if (!sessionKey) {
            sessionKey = `agent:${agentId}:nebulaloom:${peerKind}:${peerId}`;
          }

          const timestampMs = Date.parse(frame.timestamp) || Date.now();
          const rawText = String(frame.rawText ?? frame.text ?? '');
          const cleanText = String(frame.text ?? rawText).trim();
          const envelopeFrom = isGroup
            ? `${frame.channelName || frame.channelId}:${frame.senderName || frame.senderId}`
            : frame.senderName || frame.senderId;

          let formattedBody = cleanText;
          if (typeof replyRuntime.formatAgentEnvelope === 'function') {
            try {
              const envelope =
                typeof replyRuntime.resolveEnvelopeFormatOptions === 'function'
                  ? replyRuntime.resolveEnvelopeFormatOptions(ctx.cfg)
                  : undefined;
              formattedBody = replyRuntime.formatAgentEnvelope({
                channel: 'NebulaLoom',
                from: envelopeFrom,
                timestamp: new Date(timestampMs),
                envelope,
                body: cleanText,
              });
            } catch {
              formattedBody = cleanText;
            }
          }

          const rawContext = {
            Body: formattedBody,
            BodyForAgent: cleanText,
            RawBody: rawText,
            CommandBody: cleanText,
            From: `nebulaloom:${frame.senderId}`,
            To: `nebulaloom:${frame.channelId}`,
            SessionKey: sessionKey,
            AccountId: account.accountId,
            ChatType: peerKind,
            GroupSubject: isGroup ? frame.channelName : undefined,
            SenderName: frame.senderName,
            SenderId: frame.senderId,
            SenderUsername: frame.senderUsername,
            Provider: 'nebulaloom',
            Surface: 'nebulaloom',
            OriginatingChannel: 'nebulaloom',
            OriginatingTo: `nebulaloom:${frame.channelId}`,
            MessageSid: frame.messageId,
            Timestamp: timestampMs,
            CommandAuthorized: true,
          };

          const ctxPayload =
            typeof replyRuntime.finalizeInboundContext === 'function'
              ? replyRuntime.finalizeInboundContext(rawContext)
              : rawContext;

          if (
            typeof sessionRuntime?.recordInboundSession === 'function' &&
            typeof sessionRuntime?.resolveStorePath === 'function'
          ) {
            try {
              const storePath = sessionRuntime.resolveStorePath(ctx.cfg?.session?.store, {
                agentId,
              });
              await sessionRuntime.recordInboundSession({
                storePath,
                sessionKey: ctxPayload.SessionKey ?? sessionKey,
                ctx: ctxPayload,
                onRecordError: (err) =>
                  logWarn(
                    `recordInboundSession warning: ${err instanceof Error ? err.message : String(err)}`
                  ),
              });
            } catch (recErr) {
              logWarn(
                `Session store record skipped: ${recErr instanceof Error ? recErr.message : String(recErr)}`
              );
            }
          }

          logInfo(
            `Dispatching message ${frame.messageId} (${peerKind}) to agent="${agentId}" session="${
              ctxPayload.SessionKey ?? sessionKey
            }"`
          );
          sendWsStatus(frame.channelId, 'processing', '正在思考并调用工具处理...');

          let lastDispatchErr = '';
          try {
            await replyRuntime.dispatchReplyWithBufferedBlockDispatcher({
              ctx: ctxPayload,
              cfg: ctx.cfg,
              dispatcherOptions: {
                deliver: replyDeliver,
                onError: (err) => {
                  lastDispatchErr = err instanceof Error ? err.message : String(err);
                  logErr(`dispatch error: ${lastDispatchErr}`);
                },
              },
            });
          } catch (dispatchErr) {
            lastDispatchErr = dispatchErr instanceof Error ? dispatchErr.message : String(dispatchErr);
            logErr(`dispatch threw: ${lastDispatchErr}`);
          } finally {
            if (deliveredCount > 0) {
              sendWsStatus(frame.channelId, 'done', '处理完成');
            } else if (lastDispatchErr) {
              sendWsStatus(frame.channelId, 'error', '处理异常');
            } else {
              sendWsStatus(frame.channelId, 'idle', '');
            }
          }

          if (deliveredCount === 0 && lastDispatchErr) {
            await sendNebulaLoomMessage({
              serverUrl: account.serverUrl,
              botToken: account.botToken,
              channelId: frame.channelId,
              text: `⚠️ OpenClaw 处理消息时发生异常：${lastDispatchErr.slice(0, 240)}`,
              replyToId: isGroup ? frame.messageId : undefined,
            }).catch(() => {});
          }
          return;
        }

        if (typeof ctx.handleInboundMessage === 'function') {
          const out = await ctx.handleInboundMessage({
            channel: 'nebulaloom',
            accountId: account.accountId,
            chatType: frame.chatType,
            chatId: frame.channelId,
            messageId: frame.messageId,
            senderId: frame.senderId,
            senderName: frame.senderName,
            text: frame.text,
          });
          if (out) await replyDeliver(out);
          return;
        }

        logWarn(`Received NebulaLoom message ${frame.messageId}, but no OpenClaw runtime dispatcher was attached`);
      };

      const connect = () => {
        if (stopped || ctx.abortSignal?.aborted) return;
        const wsUrl = buildStreamUrl(account.serverUrl, account.botToken);
        logInfo(`Connecting OpenClaw channel stream to ${account.serverUrl}...`);
        lastWsError = '';

        const ws = new WebSocket(wsUrl);
        activeWs = ws;

        ws.addEventListener('open', () => {
          if (stopped || activeWs !== ws) {
            try {
              ws.close(1000, 'superseded');
            } catch {}
            return;
          }
          attempt = 0;
          logInfo('NebulaLoom channel WebSocket stream connected');
          if (pingTimer) clearInterval(pingTimer);
          pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'ping' }));
            }
          }, 25_000);
        });

        ws.addEventListener('message', (ev) => {
          if (stopped || activeWs !== ws) return;
          try {
            const frame = JSON.parse(String(ev.data));
            if (frame.type === 'hello') {
              logInfo(`Authenticated as bot "${frame.bot?.name}" (@${frame.bot?.handle})`);
            } else if (frame.type === 'message') {
              void dispatchInboundToOpenClaw(frame).catch((err) =>
                logErr(`Failed to handle message: ${err instanceof Error ? err.message : String(err)}`)
              );
            }
          } catch {
            // ignore non-JSON frames
          }
        });

        ws.addEventListener('close', (ev) => {
          if (activeWs === ws) {
            activeWs = null;
          }
          if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
          }
          if (stopped || ctx.abortSignal?.aborted) return;
          const delayMs = Math.min(30_000, 1500 * Math.pow(2, attempt++));
          const detail = [
            ev?.code ? `code=${ev.code}` : '',
            ev?.reason ? `reason=${ev.reason}` : '',
            lastWsError ? `err=${lastWsError}` : '',
          ]
            .filter(Boolean)
            .join(', ');
          logWarn(
            `Stream disconnected${detail ? ` (${detail})` : ''}; reconnecting in ${delayMs}ms...`
          );
          reconnectTimer = setTimeout(connect, delayMs);
        });

        ws.addEventListener('error', (ev) => {
          const msg =
            (ev && typeof ev === 'object' && 'message' in ev && ev.message) ||
            (ev && typeof ev === 'object' && 'error' in ev && ev.error?.message) ||
            '';
          if (msg) lastWsError = String(msg);
        });
      };

      connect();

      await new Promise((resolve) => {
        let resolved = false;
        const teardown = () => {
          if (resolved) return;
          resolved = true;
          stopped = true;
          if (activeAccountCleanups.get(account.accountId) === teardown) {
            activeAccountCleanups.delete(account.accountId);
          }
          if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
          }
          if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          const ws = activeWs;
          activeWs = null;
          if (ws) {
            try {
              ws.close(1000, 'channel_stopped');
            } catch {
              // ignore
            }
          }
          resolve();
        };

        activeAccountCleanups.set(account.accountId, teardown);

        if (ctx.abortSignal?.aborted) {
          teardown();
          return;
        }
        ctx.abortSignal?.addEventListener('abort', teardown, { once: true });
      });
    },
    async stopAccount(ctx) {
      const accountId = ctx?.accountId || ctx?.account?.accountId || 'default';
      const cleanup = activeAccountCleanups.get(accountId);
      if (cleanup) {
        activeAccountCleanups.delete(accountId);
        try {
          cleanup();
        } catch {
          // ignore
        }
      }
    },
  },
  outbound: {
    deliveryMode: 'direct',
    async sendText(params) {
      const account = params.account ?? resolveNebulaLoomAccount(params.cfg, params.accountId);
      if (!account.serverUrl || !account.botToken) {
        return { ok: false, error: 'NebulaLoom channel account is not configured' };
      }
      const target = String(params.to ?? '').replace(/^nebulaloom:/i, '').trim();
      try {
        const res = await sendNebulaLoomMessage({
          serverUrl: account.serverUrl,
          botToken: account.botToken,
          channelId: target,
          text: params.text,
          replyToId: params.replyToId,
        });
        return { ok: true, messageId: res.messageId };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  },
};
