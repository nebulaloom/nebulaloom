import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import { TytalkRoom } from '../apps/web/src/lib/tytalk-sdk.js';
import { subscribeNativePushActions } from '../apps/web/src/lib/mobile-push.js';
import { subscribeAndroidAudioRoute } from '../apps/web/src/lib/android-audio-route.js';

describe('IM Rich Profile Directory & Ephemeral RTC Network Quality', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  it('returns enriched org profile fields (departmentName, jobTitle, email, phone, employeeNo) from official.im list_candidates', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    await bundle.kernel.enablePlugin('official.auth-org', owner);
    const created = await bundle.kernel.invokeAction<{ user: { id: string; username: string } }>(
      'official.auth-org',
      'create_user',
      {
        username: 'alice_pm',
        displayName: '林晓',
        password: 'password123',
        email: 'linxiao@nebulaloom.dev',
        phone: '13800138000',
        jobTitle: '产品负责人',
        employeeNo: 'OL-0088',
        departmentId: 'dept_eng',
        roles: ['member'],
      },
      owner
    );
    expect(created.user.username).toBe('alice_pm');

    const listed = await bundle.kernel.invokeAction<{
      users: Array<{
        id: string;
        username: string;
        displayName: string;
        email?: string;
        phone?: string;
        jobTitle?: string;
        employeeNo?: string;
        departmentId?: string | null;
        departmentName?: string;
        roles: string[];
        status?: string;
        isBot?: boolean;
      }>;
    }>('official.im', 'list_candidates', {}, owner);

    const alice = listed.users.find((u) => u.username === 'alice_pm');
    expect(alice).toBeDefined();
    expect(alice?.displayName).toBe('林晓');
    expect(alice?.email).toBe('linxiao@nebulaloom.dev');
    expect(alice?.phone).toBe('13800138000');
    expect(alice?.jobTitle).toBe('产品负责人');
    expect(alice?.employeeNo).toBe('OL-0088');
    expect(alice?.departmentId).toBe('dept_eng');
    expect(alice?.departmentName).toBeTruthy();
    expect(alice?.isBot).toBe(false);
    expect(alice?.status).toBe('active');
  });

  it('broadcasts ephemeral rtc.tytalk.network without advancing realtime event journal seq and preserves peer network across media updates', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url.endsWith('/api/v1/sdk/rooms')) {
        return new Response(
          JSON.stringify({
            room: {
              id: 'rm_net_1',
              app_id: 'app_net',
              room_name: String((body as { room_name?: string }).room_name ?? 'room'),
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
            room_token: `tok_${req.uid}`,
            uid: req.uid,
            role: req.role,
            room: { id: 'rm_net_1', room_name: '网络同步测试会', slot_count: 8 },
            ice_servers: [],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/close')) {
        return new Response(JSON.stringify({ room: { id: 'rm_net_1', status: 'closed' } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'save_config',
      {
        baseUrl: 'https://app.tytalk.cn',
        appId: 'app_net',
        appSecret: 'sec_net_123',
      },
      owner
    );

    const started = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      session: { uid: string };
    }>(
      'official.rtc-tytalk',
      'start_meeting',
      { channelId: 'chn_general', roomName: '网络同步测试会' },
      owner
    );

    const observedNetworkEvents: Array<{ topic: string; payload: Record<string, unknown> }> = [];
    const unsubscribe = bundle.kernel.onRealtimeEvent((ev) => {
      if (ev.topic === 'rtc.tytalk.network') {
        observedNetworkEvents.push({
          topic: ev.topic,
          payload: ev.payload as Record<string, unknown>,
        });
      }
    });

    const seqBefore = bundle.kernel.getRealtimeCursor().latestSeq;

    const netRes = await bundle.kernel.invokeAction<{
      ok: boolean;
      state?: {
        network?: { level: string; rttMs: number | null; lossPct: number; upKbps: number; downKbps: number };
      };
    }>(
      'official.rtc-tytalk',
      'update_network_quality',
      {
        meetingId: started.meeting.id,
        uid: started.session.uid,
        level: 'fair',
        rttMs: 185,
        lossPct: 3.2,
        upKbps: 240,
        downKbps: 680,
      },
      owner
    );
    unsubscribe();

    expect(netRes.ok).toBe(true);
    expect(netRes.state?.network?.level).toBe('fair');
    expect(netRes.state?.network?.rttMs).toBe(185);
    expect(netRes.state?.network?.lossPct).toBe(3.2);

    // Ephemeral heartbeat MUST broadcast to live listeners WITHOUT writing to core_realtime_events
    expect(observedNetworkEvents.length).toBe(1);
    expect(observedNetworkEvents[0]?.payload.uid).toBe(started.session.uid);
    expect(bundle.kernel.getRealtimeCursor().latestSeq).toBe(seqBefore);

    // Subsequent update_media_state must preserve the participant's reported network quality
    const mediaRes = await bundle.kernel.invokeAction<{
      mediaStates: Array<{ uid: string; speaking: boolean; micMuted: boolean; network?: { level: string; rttMs: number | null } }>;
    }>(
      'official.rtc-tytalk',
      'update_media_state',
      {
        meetingId: started.meeting.id,
        uid: started.session.uid,
        speaking: true,
        micMuted: false,
      },
      owner
    );
    const selfState = mediaRes.mediaStates.find((s) => s.uid === started.session.uid);
    expect(selfState?.speaking).toBe(true);
    expect(selfState?.micMuted).toBe(false);
    expect(selfState?.network?.level).toBe('fair');
    expect(selfState?.network?.rttMs).toBe(185);
  });

  it('computes 3-second sliding-window lossPct, live bitrates, and 4-tier networkQuality in TytalkRoom', async () => {
    vi.useFakeTimers();
    const room = new TytalkRoom({ baseUrl: 'https://app.tytalk.cn', roomToken: 'tok_test' });
    const samples: Array<Record<string, unknown>> = [];
    room.addEventListener('stats', (ev) => {
      samples.push((ev as CustomEvent<Record<string, unknown>>).detail);
    });

    let tick = 0;
    const makeStatsMap = (entries: Array<Record<string, unknown>>) => ({
      forEach(fn: (v: Record<string, unknown>) => void) {
        for (const e of entries) fn(e);
      },
    });

    (room as unknown as { listenPC: unknown }).listenPC = {
      connectionState: 'connected',
      async getStats() {
        tick += 1;
        // Tick 1: baseline (excellent: 35ms, 0 loss)
        // Tick 2: poor burst (+100 rx, +20 lost => 16.7% loss, 310ms RTT, +25KB rx in 1s => ~200kbps)
        if (tick === 1) {
          return makeStatsMap([
            { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.035 },
            { type: 'inbound-rtp', kind: 'audio', packetsReceived: 100, packetsLost: 0, bytesReceived: 10_000 },
          ]);
        }
        return makeStatsMap([
          { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.31 },
          { type: 'inbound-rtp', kind: 'audio', packetsReceived: 200, packetsLost: 20, bytesReceived: 35_000 },
        ]);
      },
    };
    (room as unknown as { publishPC: unknown }).publishPC = {
      connectionState: 'connected',
      async getStats() {
        return makeStatsMap([
          { type: 'outbound-rtp', packetsSent: tick * 50, bytesSent: tick * 15_000 },
        ]);
      },
    };

    (room as unknown as { _startStatsPoller: () => void })._startStatsPoller();

    await vi.advanceTimersByTimeAsync(1000);
    expect(samples.length).toBeGreaterThanOrEqual(1);
    expect(samples[0]?.networkQuality).toBe('excellent');
    expect(samples[0]?.rttMs).toBe(35);
    expect(samples[0]?.lossPct).toBe(0);

    await vi.advanceTimersByTimeAsync(1000);
    expect(samples.length).toBeGreaterThanOrEqual(2);
    const second = samples[1]!;
    expect(second.networkQuality).toBe('poor');
    expect(second.rttMs).toBe(310);
    expect(second.lossPct).toBe(16.7);
    expect(Number(second.downKbps)).toBeGreaterThanOrEqual(190);
    expect(Number(second.upKbps)).toBeGreaterThanOrEqual(110);

    if ((room as unknown as { _statsTimer: ReturnType<typeof setInterval> | null })._statsTimer) {
      clearInterval((room as unknown as { _statsTimer: ReturnType<typeof setInterval> })._statsTimer);
    }
  });

  it('handles synchronous Capacitor native-bridge addListener() and void remove() handles without throwing', async () => {
    let pushRemoved = false;
    let audioRemoved = false;
    let pushCb: ((a: { type: 'open_route'; route?: string }) => void) | null = null;
    let audioCb: ((s: { active: boolean; activeRoute: 'bluetooth'; preferredRoute: 'auto'; hasBluetooth: boolean; hasWired: boolean }) => void) | null = null;

    vi.stubGlobal('window', {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
          NebulaLoomPush: {
            consumePendingAction: () => Promise.resolve({ action: null }),
            // Exact Android Capacitor native-bridge.js shape: returns sync { remove(): void }, NOT a Promise!
            addListener: (_ev: string, fn: (a: { type: 'open_route'; route?: string }) => void) => {
              pushCb = fn;
              return {
                remove: () => {
                  pushRemoved = true;
                },
              };
            },
          },
          NebulaLoomAudioRoute: {
            addListener: (_ev: string, fn: (s: { active: boolean; activeRoute: 'bluetooth'; preferredRoute: 'auto'; hasBluetooth: boolean; hasWired: boolean }) => void) => {
              audioCb = fn;
              return {
                remove: () => {
                  audioRemoved = true;
                },
              };
            },
          },
        },
      },
    });

    const gotRoutes: string[] = [];
    const gotAudio: string[] = [];
    const unsubPush = subscribeNativePushActions((act) => {
      if (act.route) gotRoutes.push(act.route);
    });
    const unsubAudio = subscribeAndroidAudioRoute((st) => {
      gotAudio.push(st.activeRoute);
    });

    // Flush Promise.resolve microtasks
    await Promise.resolve();
    await Promise.resolve();

    pushCb?.({ type: 'open_route', route: '/im' });
    audioCb?.({
      active: true,
      activeRoute: 'bluetooth',
      preferredRoute: 'auto',
      hasBluetooth: true,
      hasWired: false,
    });

    expect(gotRoutes).toEqual(['/im']);
    expect(gotAudio).toEqual(['bluetooth']);

    expect(() => unsubPush()).not.toThrow();
    expect(() => unsubAudio()).not.toThrow();
    expect(pushRemoved).toBe(true);
    expect(audioRemoved).toBe(true);
  });
});
