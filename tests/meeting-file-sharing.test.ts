import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveCard, MessagingCapabilityV1, Principal } from '@nebulaloom/protocol';
import type { PluginContext } from '@nebulaloom/sdk';
import { rtcTytalkPlugin } from '@nebulaloom/plugin-rtc-tytalk';
import { PGliteSqlBackend } from '../packages/kernel/src/db-backend.js';

describe('NebulaLoom In-Meeting File Sharing & Stage Presentation', () => {
  const backends: PGliteSqlBackend[] = [];

  afterEach(async () => {
    vi.unstubAllGlobals();
    while (backends.length > 0) {
      await backends.pop()?.close();
    }
  });

  function stubTytalkApi() {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url.endsWith('/api/v1/sdk/rooms')) {
        return new Response(
          JSON.stringify({
            room: {
              id: 'rm_files_01',
              app_id: 'app_files',
              room_name: String((body as { room_name?: string })?.room_name ?? 'room'),
              profile: 'av_meeting',
              slot_count: 8,
              status: 'open',
              room_epoch: 1,
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/token')) {
        const req = body as { uid: string; role: string };
        return new Response(
          JSON.stringify({
            room_token: `tok_${req.uid}_${req.role}`,
            uid: req.uid,
            role: req.role,
            room: { id: 'rm_files_01', room_name: '方案评审会', slot_count: 8 },
            ice_servers: [],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/close')) {
        return new Response(JSON.stringify({ room: { id: 'rm_files_01', status: 'closed' } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);
  }

  async function mountRtcPlugin() {
    const backend = new PGliteSqlBackend();
    await backend.init();
    await backend.provisionPluginSchema('plugin_rtc_tytalk_test', 'official.rtc-tytalk');
    backends.push(backend);

    const actions = new Map<
      string,
      (payload: Record<string, unknown>, meta: { principal: Principal }) => Promise<unknown>
    >();
    const secrets = new Map<string, string>();
    const events: Array<{ topic: string; payload: Record<string, unknown> }> = [];
    const shutdownListeners: Array<() => void> = [];
    const sentCards: Array<{ channelId: string; senderId: string; card: InteractiveCard }> = [];
    const sentTexts: Array<{ channelId: string; senderId: string; text: string }> = [];
    const audits: Array<{ action: string; resource: string; decision: string }> = [];

    const messagingCap: MessagingCapabilityV1 = {
      sendTextMessage: async (input) => {
        sentTexts.push({ channelId: input.channelId, senderId: input.senderId, text: input.text });
        return { messageId: `msg_${sentTexts.length}` };
      },
      sendInteractiveCard: async (input) => {
        sentCards.push({ channelId: input.channelId, senderId: input.senderId, card: input.card });
        return { messageId: `cardmsg_${sentCards.length}` };
      },
      updateInteractiveCard: async () => {},
      listChannelsForUser: async () => [{ id: 'chn_general', type: 'group', name: 'General', memberIds: ['*'] }],
      createChannel: async () => ({ channelId: 'chn_general' }),
    };

    const capabilities = new Map<string, unknown>([['cap:messaging/v1', messagingCap]]);

    const ctx = {
      pluginId: 'official.rtc-tytalk',
      db: {
        schemaName: 'plugin_rtc_tytalk_test',
        query: <T extends Record<string, unknown>>(sql: string, params?: unknown[]) =>
          backend.queryInSchema<T>('plugin_rtc_tytalk_test', sql, params),
        exec: (sql: string) => backend.execInSchema('plugin_rtc_tytalk_test', sql),
      },
      secrets: {
        get: async (key: string) => secrets.get(key) ?? null,
        set: async (key: string, value: string) => {
          secrets.set(key, value);
        },
        delete: async (key: string) => {
          secrets.delete(key);
        },
      },
      events: {
        publish: (topic: string, payload: Record<string, unknown>) => {
          events.push({ topic, payload });
        },
        subscribe: (topic: string, handler: () => void) => {
          if (topic === 'kernel.shutdown') shutdownListeners.push(handler);
          return () => {};
        },
      },
      actions: {
        register: (
          name: string,
          handler: (payload: Record<string, unknown>, meta: { principal: Principal }) => Promise<unknown>
        ) => {
          actions.set(name, handler);
        },
      },
      tools: {
        register: () => {},
      },
      capabilities: {
        register: (id: string, impl: unknown) => capabilities.set(id, impl),
        get: <T,>(id: string) => capabilities.get(id) as T | undefined,
        getAll: <T,>(id: string) => (capabilities.has(id) ? [capabilities.get(id) as T] : []),
        getByProvider: <T,>(id: string) => capabilities.get(id) as T | undefined,
        call: async () => undefined,
        listProviders: () => [],
      },
      entities: {
        setExtension: async () => {},
        getExtensions: async () => ({}),
        registerPreviewResolver: () => {},
        resolvePreview: async () => null,
      },
      links: {
        link: async () => ({ id: 'lnk_mock', workspaceId: 'ws_default', fromUri: '', toUri: '', relation: 'references', createdByPluginId: 'official.rtc-tytalk', createdAt: new Date().toISOString() }),
        unlink: async () => false,
        listFor: async () => [],
      },
      domainEvents: {
        emit: async () => ({ id: 'evt_mock', workspaceId: 'ws_default', topic: '', sourcePluginId: 'official.rtc-tytalk', payload: {}, createdAt: new Date().toISOString() }),
        on: () => () => {},
        listRecent: async () => [],
      },
      scheduler: {
        schedule: async () => ({ id: 'job_mock', workspaceId: 'ws_default', pluginId: 'official.rtc-tytalk', jobKey: '', payload: {}, nextRunAt: new Date().toISOString(), status: 'active' as const, runCount: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }),
        registerHandler: () => {},
        cancel: async () => false,
        listJobs: async () => [],
      },
      identity: {
        getDirectoryProvider: () => null,
      },
      security: {
        checkPermission: (principal: Principal, perm: string) => ({
          allowed: principal.permissions.includes('*') || principal.permissions.includes(perm),
        }),
        assertPermission: (principal: Principal, perm: string) => {
          if (!principal.permissions.includes('*') && !principal.permissions.includes(perm)) {
            throw new Error(`Missing permission: ${perm}`);
          }
        },
        audit: async (entry: { action: string; resource: string; decision: string }) => {
          audits.push(entry);
        },
      },
      logger: {
        info: () => {},
        warn: () => {},
        error: () => {},
      },
    } as unknown as PluginContext;

    await rtcTytalkPlugin.setup(ctx);

    const invoke = async <T = unknown>(
      action: string,
      payload: Record<string, unknown>,
      principal: Principal
    ): Promise<T> => {
      const fn = actions.get(action);
      if (!fn) throw new Error(`Unknown action: ${action}`);
      return (await fn(payload, { principal })) as T;
    };

    return {
      invoke,
      events,
      sentCards,
      sentTexts,
      audits,
      shutdown: () => shutdownListeners.forEach((fn) => fn()),
    };
  }

  it('supports Mode A upload/doc sharing, chat sync card, Mode B stage presentation sync, permissions, and end-meeting cleanup', async () => {
    stubTytalkApi();
    const { invoke, events, sentCards, audits, shutdown } = await mountRtcPlugin();

    const host: Principal = {
      id: 'usr_host',
      workspaceId: 'ws_default',
      type: 'user',
      username: 'host',
      displayName: 'Host',
      roles: ['admin'],
      permissions: ['*'],
    };
    const memberA: Principal = {
      id: 'usr_alice',
      workspaceId: 'ws_default',
      type: 'user',
      username: 'alice',
      displayName: 'Alice',
      roles: ['member'],
      permissions: ['rtc.meeting.start', 'im.message.send'],
    };
    const memberB: Principal = {
      id: 'usr_bob',
      workspaceId: 'ws_default',
      type: 'user',
      username: 'bob',
      displayName: 'Bob',
      roles: ['member'],
      permissions: ['rtc.meeting.start', 'im.message.send'],
    };

    try {
      await invoke(
        'save_config',
        { baseUrl: 'https://app.tytalk.cn', appId: 'app_files', appSecret: 'sec_files' },
        host
      );

      const started = await invoke<{ meeting: { id: string } }>(
        'start_meeting',
        { channelId: 'chn_general', roomName: 'Q4 方案评审会' },
        host
      );
      const meetingId = started.meeting.id;

      // 1. Mode A: Member A uploads a PDF file and syncs to linked group chat
      const uploadShared = await invoke<{
        file: {
          id: string;
          sourceKind: string;
          fileKind: string;
          title: string;
          storageFileId: string | null;
          syncedToChat: boolean;
        };
        activeStage: null | Record<string, unknown>;
      }>(
        'share_meeting_file',
        {
          meetingId,
          sourceKind: 'upload',
          title: 'Q4-产品路线图.pdf',
          storageFileId: 'blob_pdf_001',
          mimeType: 'application/pdf',
          sizeBytes: 245_760,
          syncToChat: true,
          presentImmediately: false,
        },
        memberA
      );
      expect(uploadShared.file.sourceKind).toBe('upload');
      expect(uploadShared.file.fileKind).toBe('pdf');
      expect(uploadShared.file.syncedToChat).toBe(true);
      expect(uploadShared.activeStage).toBeNull();

      // Verify A2UI card landed in linked group chat
      const syncedCard = sentCards.find(
        (c) => c.channelId === 'chn_general' && c.card.cardId === `card_${uploadShared.file.id}`
      );
      expect(syncedCard?.card.header.title).toContain('Q4-产品路线图.pdf');

      // 2. Mode A + B: Member A shares a Knowledge Base Excel sheet and immediately presents it
      const docShared = await invoke<{
        file: { id: string; sourceKind: string; fileKind: string; docId: string | null };
        activeStage: {
          fileId: string;
          presenterId: string;
          fileKind: string;
          sheetIndex: number;
        } | null;
      }>(
        'share_meeting_file',
        {
          meetingId,
          sourceKind: 'doc',
          docId: 'doc_budget_sheet',
          docType: 'sheet',
          title: 'Q4 预算表',
          syncToChat: false,
          presentImmediately: true,
        },
        memberA
      );
      expect(docShared.file.sourceKind).toBe('doc');
      expect(docShared.file.fileKind).toBe('sheet');
      expect(docShared.activeStage?.fileId).toBe(docShared.file.id);
      expect(docShared.activeStage?.presenterId).toBe(memberA.id);

      // 3. Mode B: Presenter (Member A) syncs sheet tab, scroll, and zoom
      const synced = await invoke<{
        ok: boolean;
        stage: { sheetIndex: number; scrollPct: number; zoom: number };
      }>(
        'sync_stage_presentation',
        {
          meetingId,
          fileId: docShared.file.id,
          sheetIndex: 2,
          scrollPct: 0.45,
          zoom: 1.25,
        },
        memberA
      );
      expect(synced.ok).toBe(true);
      expect(synced.stage.sheetIndex).toBe(2);
      expect(synced.stage.scrollPct).toBe(0.45);
      expect(synced.stage.zoom).toBe(1.25);

      // 4. Unauthorized non-host peer (Member B) cannot hijack sync, stop presentation, or remove Member A's file
      await expect(
        invoke('sync_stage_presentation', { meetingId, page: 5 }, memberB)
      ).rejects.toThrow(/主讲人|主持人/);

      await expect(
        invoke('stop_stage_presentation', { meetingId }, memberB)
      ).rejects.toThrow(/主讲人|主持人/);

      await expect(
        invoke('remove_meeting_file', { meetingId, fileId: docShared.file.id }, memberB)
      ).rejects.toThrow(/上传者|主持人/);

      // 5. List meeting files returns both shared files + active stage snapshot
      const listed = await invoke<{
        files: Array<{ id: string }>;
        activeStage: { fileId: string; sheetIndex: number } | null;
      }>('list_meeting_files', { meetingId }, memberB);
      expect(listed.files.length).toBe(2);
      expect(listed.activeStage?.fileId).toBe(docShared.file.id);
      expect(listed.activeStage?.sheetIndex).toBe(2);

      // 6. Removing active presented file auto-clears the main stage
      const removed = await invoke<{
        removed: boolean;
        stageCleared: boolean;
      }>('remove_meeting_file', { meetingId, fileId: docShared.file.id }, memberA);
      expect(removed.removed).toBe(true);
      expect(removed.stageCleared).toBe(true);

      const listedAfterRemove = await invoke<{
        files: Array<{ id: string }>;
        activeStage: null | Record<string, unknown>;
      }>('list_meeting_files', { meetingId }, host);
      expect(listedAfterRemove.files.length).toBe(1);
      expect(listedAfterRemove.activeStage).toBeNull();

      // 7. Start presenting the uploaded PDF and flip pages, then verify end_meeting clears active stage
      const pdfStage = await invoke<{
        stage: { fileId: string; page: number; presenterId: string };
      }>(
        'start_stage_presentation',
        { meetingId, fileId: uploadShared.file.id, page: 3 },
        host
      );
      expect(pdfStage.stage.page).toBe(3);
      expect(pdfStage.stage.presenterId).toBe(host.id);

      await invoke('end_meeting', { meetingId }, host);
      const listedAfterEnd = await invoke<{
        files: Array<{ id: string }>;
        activeStage: null | Record<string, unknown>;
      }>('list_meeting_files', { meetingId }, host);
      expect(listedAfterEnd.activeStage).toBeNull();

      // Verify all realtime event topics and security audits were emitted
      const topics = new Set(events.map((e) => e.topic));
      expect(topics.has('rtc.meeting.file_shared')).toBe(true);
      expect(topics.has('rtc.meeting.file_removed')).toBe(true);
      expect(topics.has('rtc.meeting.stage_doc_changed')).toBe(true);
      expect(topics.has('rtc.meeting.stage_doc_sync')).toBe(true);
      expect(audits.some((a) => a.action === 'rtc.tytalk.file.share')).toBe(true);
      expect(audits.some((a) => a.action === 'rtc.tytalk.stage.start')).toBe(true);
      expect(audits.some((a) => a.action === 'rtc.tytalk.file.remove')).toBe(true);
    } finally {
      shutdown();
    }
  });
});
