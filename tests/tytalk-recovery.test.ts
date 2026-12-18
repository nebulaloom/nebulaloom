import { afterEach, describe, expect, it, vi } from 'vitest';
import { TytalkRoom } from '@tytalk/sdk';
import {
  audioGrants, claimGestureCapture, isListenAuthError, LISTEN_GRACE_MS, videoTracks, watchTytalkListen,
} from '../apps/web/src/lib/tytalk-recovery';
import { startAndroidNativeScreenShare, stopActiveAndroidScreenShare } from '../apps/web/src/lib/android-screen-share';
import { createPcmAudioStream } from '../apps/web/src/lib/pcm-audio-stream';

vi.mock('../apps/web/src/lib/pcm-audio-stream', () => ({ createPcmAudioStream: vi.fn() }));
vi.mock('../apps/web/src/i18n', () => ({ tl: (_zh: string, en: string) => en }));
vi.mock('../apps/web/src/lib/desktop-shell', () => ({ isMacDesktop: () => false }));
vi.mock('../apps/web/src/lib/desktop-updater', () => ({ isTauriDesktop: () => false }));

afterEach(async () => {
  await stopActiveAndroidScreenShare();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('TyTalk lease and gesture ownership', () => {
  it('does not renew before joining or reset the deadline on initial retries', async () => {
    vi.useFakeTimers();
    const room = new TytalkRoom({ roomToken: 'test' });
    const deadline = Date.now() + LISTEN_GRACE_MS;
    const failure = vi.fn();
    const initial = watchTytalkListen(room, vi.fn(), failure, deadline);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(initial.canBeat()).toBe(false);
    initial.stop();
    const retry = watchTytalkListen(room, vi.fn(), failure, deadline);
    await vi.advanceTimersByTimeAsync(LISTEN_GRACE_MS - 12_000);
    expect(retry.joined()).toBe(false);
    expect(retry.canBeat()).toBe(false);
    expect(failure).toHaveBeenCalledExactlyOnceWith(false);
    expect(isListenAuthError(Object.assign(new Error('expired'), { status: 403 }))).toBe(true);
    expect(isListenAuthError({ status: 503 })).toBe(false);
  });

  it('keeps short interruptions recoverable but rejects a suspended tab resuming after the cutoff', () => {
    vi.useFakeTimers();
    const room = new TytalkRoom({ roomToken: 'test' });
    const failure = vi.fn(); const change = vi.fn();
    const watcher = watchTytalkListen(room, change, failure);
    watcher.joined();
    const emit = (type: string, detail: object) => room.dispatchEvent(new CustomEvent(type, { detail }));
    emit('networkStateChange', { state: 'connected' });
    emit('connectionState', { side: 'listen', state: 'disconnected' });
    vi.advanceTimersByTime(2000);
    expect(watcher.canBeat()).toBe(true);
    emit('connectionState', { side: 'listen', state: 'connected' });
    emit('networkStateChange', { state: 'interrupted' });
    emit('reconnectFailed', { side: 'videoSub', attempts: 1, error: { status: 401 } });
    vi.advanceTimersByTime(LISTEN_GRACE_MS + 1);
    expect(watcher.canBeat()).toBe(true);
    expect(change.mock.calls.flat()).toEqual(['connected', 'reconnecting', 'connected']);
    emit('networkStateChange', { state: 'offline' });
    emit('stats', { listenState: 'connected' });
    vi.setSystemTime(Date.now() + LISTEN_GRACE_MS + 1);
    expect(watcher.canBeat()).toBe(false);
    emit('reconnected', { side: 'listen' });
    expect(failure).toHaveBeenCalledExactlyOnceWith(false);
    expect(change).toHaveBeenLastCalledWith('offline');
  });

  it('releases late unconsumed mic/camera results, without stopping a StrictMode replay or reusing ended tracks', async () => {
    const track = { readyState: 'live', stop: vi.fn(() => { track.readyState = 'ended'; }) };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    let resolve!: (r: { stream: MediaStream }) => void;
    const pending = new Promise<{ stream: MediaStream }>(r => { resolve = r; });
    const first = claimGestureCapture(pending);
    first.release();
    const replay = claimGestureCapture(pending);
    resolve({ stream });
    expect(await replay.stream()).toBe(stream);
    replay.handOff(); replay.release();
    expect(track.stop).not.toHaveBeenCalled();
    const late = Promise.resolve({ stream });
    const abandoned = claimGestureCapture(late);
    abandoned.release(); abandoned.release();
    await abandoned.stream();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(await claimGestureCapture(late).stream()).toBeUndefined();
  });

  it('drops malformed slot data without removing healthy tracks', () => {
    const mic = { slot: 0, uid: 'bob', source_kind: 'mic' };
    const camera = { ...mic, source_kind: 'camera' };
    const malformed = [null, {}, false, { ...mic, uid: 1 }, { ...camera, slot: -1 }, { ...mic, slot: 1.5 }];
    expect(audioGrants([...malformed, mic, camera])).toEqual([mic]);
    expect(videoTracks([...malformed, mic, camera])).toEqual([camera]);
    expect(videoTracks({})).toEqual([]);
    expect(audioGrants(null)).toEqual([]);
  });
});

function android() {
  vi.useFakeTimers();
  const plugin = {
    startCapture: vi.fn(async () => ({ width: 1280, height: 720, audioActive: true })),
    stopCapture: vi.fn(async () => ({ stopped: true })),
    addListener: vi.fn(async (_event: string) => ({ remove: vi.fn(async () => {}) })),
  };
  const pcmStop = vi.fn();
  vi.mocked(createPcmAudioStream).mockReturnValue({ stop: pcmStop } as unknown as ReturnType<typeof createPcmAudioStream>);
  const stops: ReturnType<typeof vi.fn>[] = [];
  vi.stubGlobal('window', { setInterval, clearInterval, Capacitor: {
    isNativePlatform: () => true, getPlatform: () => 'android', Plugins: { NebulaLoomScreenShare: plugin },
  } });
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ fillRect() {} }),
    captureStream: () => {
      const stop = vi.fn(); stops.push(stop);
      const track = { requestFrame() {}, stop };
      return { getTracks: () => [track], getVideoTracks: () => [track] };
    },
  }) });
  return { plugin, stops, pcmStop };
}

describe('Android capture rollback', () => {
  it('rolls back a partly registered listener set, timer, PCM, video and only this native capture', async () => {
    const { plugin, stops, pcmStop } = android();
    const remove = vi.fn(async () => { throw new Error('already detached'); });
    plugin.addListener.mockResolvedValueOnce({ remove }).mockRejectedValueOnce(new Error('registration failed'));
    await expect(startAndroidNativeScreenShare()).rejects.toThrow('registration failed');
    expect(plugin.stopCapture).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(pcmStop).toHaveBeenCalledTimes(1);
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    const next = await startAndroidNativeScreenShare();
    expect(plugin.stopCapture).toHaveBeenCalledTimes(1);
    await next.stop(); await next.stop();
    expect(plugin.stopCapture).toHaveBeenCalledTimes(2);
    expect(stops[1]).toHaveBeenCalledTimes(1);
  });

  it('stops a late native start before permitting a successor, not after it starts', async () => {
    const { plugin, stops } = android();
    let resume!: () => void;
    const pause = new Promise<void>(r => { resume = r; });
    plugin.startCapture.mockImplementationOnce(async () => {
      await pause;
      return { width: 720, height: 1280, audioActive: false };
    });
    const controller = new AbortController();
    const first = startAndroidNativeScreenShare({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    const next = startAndroidNativeScreenShare();
    resume();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    const session = await next;
    expect(plugin.stopCapture).toHaveBeenCalledTimes(1);
    expect(plugin.stopCapture.mock.invocationCallOrder[0]).toBeLessThan(plugin.startCapture.mock.invocationCallOrder[1]!);
    expect(stops).toHaveLength(1);
    expect(stops[0]).not.toHaveBeenCalled();
    await session.stop();
  });

  it('removes a late handle after cancellation without tearing down the successor', async () => {
    const { plugin, stops } = android();
    const remove = vi.fn(async () => {});
    let resume!: () => void;
    const pause = new Promise<void>(r => { resume = r; });
    plugin.addListener.mockImplementationOnce(async () => { await pause; return { remove }; });
    const controller = new AbortController();
    const first = startAndroidNativeScreenShare({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(plugin.addListener).toHaveBeenCalledTimes(1);
    controller.abort();
    const next = await startAndroidNativeScreenShare();
    resume();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(plugin.stopCapture).toHaveBeenCalledTimes(1);
    expect(stops[1]).not.toHaveBeenCalled();
    await next.stop();
  });
});
