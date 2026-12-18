import { createPcmAudioStream, type PcmAudioStreamHandle } from './pcm-audio-stream';
import { tl } from '../i18n';

/**
 * Pro Native Android Screen Share bridge for NebulaLoom Capacitor client:
 * - Auto Landscape <-> Portrait canvas resize synced live from Android VirtualDisplay
 * - Anti-pixelation quality presets (`document` vs `video`) & non-interfering static keepalive
 * - Optional Android 10+ AudioPlaybackCapture bridged into an independent 48kHz stereo MediaStream
 */

export type ScreenShareQualityMode = 'document' | 'video';

interface NativeAndroidScreenSharePlugin {
  isSupported?: () => Promise<{
    supported: boolean;
    supportsAudioCapture?: boolean;
    supportsAutoRotate?: boolean;
  }>;
  startCapture: (opts?: {
    maxDimension?: number;
    fps?: number;
    quality?: number;
    shareAudio?: boolean;
  }) => Promise<{ width: number; height: number; audioActive?: boolean; alreadyActive?: boolean }>;
  stopCapture: () => Promise<{ stopped: boolean }>;
  addListener?: (
    eventName: 'screenFrame' | 'screenAudioFrame' | 'screenStopped',
    listener: (ev: Record<string, unknown>) => void
  ) => Promise<{ remove: () => Promise<void> }> | { remove: () => Promise<void> };
}

function getAndroidScreenSharePlugin(): NativeAndroidScreenSharePlugin | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: { NebulaLoomScreenShare?: NativeAndroidScreenSharePlugin };
    };
  };
  if (w.Capacitor?.isNativePlatform?.() && w.Capacitor.getPlatform?.() === 'android') {
    return w.Capacitor.Plugins?.NebulaLoomScreenShare ?? null;
  }
  return null;
}

export function isAndroidNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
  };
  return Boolean(w.Capacitor?.isNativePlatform?.() && w.Capacitor.getPlatform?.() === 'android');
}

export function hasAndroidNativeScreenShare(): boolean {
  return Boolean(getAndroidScreenSharePlugin());
}

export interface AndroidScreenShareSession {
  stream: MediaStream;
  audioStream?: MediaStream;
  hasAudio: boolean;
  stop: () => Promise<void>;
}

let activeCleanup: (() => Promise<void>) | null = null;
let activeAndroidPcmAudio: PcmAudioStreamHandle | null = null;

export function setActiveAndroidScreenAudioGain(gain: number): void {
  activeAndroidPcmAudio?.setGain(gain);
}

// The native plugin is a singleton without session IDs. Serialize only native
// start/stop (not listener registration) so an old permission prompt or stop
// cannot take over a newer session.
let nativeQueue = Promise.resolve();
function nativeOperation<T>(run: () => Promise<T>): Promise<T> {
  const task = nativeQueue.then(run);
  nativeQueue = task.then(() => {}, () => {});
  return task;
}

export async function stopActiveAndroidScreenShare(): Promise<void> {
  await activeCleanup?.();
}

export async function startAndroidNativeScreenShare(opts?: {
  mode?: ScreenShareQualityMode;
  shareAudio?: boolean;
  onStopped?: () => void;
  signal?: AbortSignal;
}): Promise<AndroidScreenShareSession> {
  const plugin = getAndroidScreenSharePlugin();
  if (!plugin) {
    throw new Error(
      tl(
        '当前 Android 客户端版本过旧，尚未包含原生屏幕共享模块，请在「设置 → 检查更新」升级至最新版本后重试',
        'This Android client version does not include the native screen-share module yet. Please update via Settings → Check for Updates and retry.'
      )
    );
  }

  const mode: ScreenShareQualityMode = opts?.mode === 'video' ? 'video' : 'document';
  let closed = false;
  let ownsCapture = false;
  let stream: MediaStream | undefined;
  let pcmAudio: PcmAudioStreamHandle | null = null;
  let keepaliveTimer: number | undefined;
  let lastImg: CanvasImageSource | null = null;
  const handles: { remove: () => Promise<void> }[] = [];
  const remove = async (handle: typeof handles[number]) => {
    try { await handle.remove(); } catch { /* already detached */ }
  };
  const assertCurrent = () => {
    if (closed || opts?.signal?.aborted) throw new DOMException('Screen share cancelled', 'AbortError');
  };
  const cleanup = async (notify = false) => {
    if (closed) return;
    closed = true;
    opts?.signal?.removeEventListener('abort', cleanupFn);
    if (activeCleanup === cleanupFn) activeCleanup = null;
    const stopped = ownsCapture ? nativeOperation(() => plugin.stopCapture()).catch(() => {}) : null;
    window.clearInterval(keepaliveTimer);
    for (const handle of handles) void remove(handle);
    try { (lastImg as ImageBitmap | null)?.close?.(); } catch {}
    lastImg = null;
    if (activeAndroidPcmAudio === pcmAudio) activeAndroidPcmAudio = null;
    try { pcmAudio?.stop(); } catch {}
    for (const track of stream?.getTracks() ?? []) {
      try { track.stop(); } catch {}
    }
    if (notify) opts?.onStopped?.();
    await stopped;
  };
  const cleanupFn = () => cleanup(false);
  const listen = async (...args: Parameters<NonNullable<typeof plugin.addListener>>) => {
    assertCurrent();
    if (!plugin.addListener) throw new Error(tl('无法订阅屏幕共享事件', 'Screen-share events are unavailable'));
    const handle = await plugin.addListener(...args);
    if (closed) void remove(handle);
    else handles.push(handle);
    assertCurrent();
  };

  assertCurrent();
  void activeCleanup?.();
  activeCleanup = cleanupFn;
  opts?.signal?.addEventListener('abort', cleanupFn, { once: true });
  try {
    const started = await nativeOperation(async () => {
      assertCurrent();
      const capture = await plugin.startCapture({
        maxDimension: mode === 'video' ? 960 : 1280,
        fps: mode === 'video' ? 22 : 15,
        quality: mode === 'video' ? 78 : 86,
        shareAudio: Boolean(opts?.shareAudio),
      });
      if (capture.alreadyActive) throw new Error(tl('已有屏幕共享正在进行', 'Screen capture is already active'));
      if (closed) await plugin.stopCapture().catch(() => {});
      else ownsCapture = true;
      return capture;
    });
    assertCurrent();

    const align16 = (n: number) => Math.max(256, Math.round(n) & ~15);
    const canvas = document.createElement('canvas');
    canvas.width = align16(started.width || 720);
    canvas.height = align16(started.height || 1280);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error(tl('无法初始化屏幕共享画布', 'Failed to initialize screen-share canvas'));
    }

    ctx.fillStyle = '#0b0f19';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (typeof canvas.captureStream !== 'function') {
      throw new Error(
        tl(
          '当前 WebView 不支持 canvas.captureStream，请更新系统 Android System WebView',
          'Current WebView does not support canvas.captureStream. Please update Android System WebView.'
        )
      );
    }

    // Prefer demand-driven captureStream(0) + requestFrame() so WebRTC NEVER captures a mid-clear
    // black/torn frame during resize or drawImage; fallback safely to timed captureStream(fps).
    stream = canvas.captureStream(0);
    let captureTrack = stream.getVideoTracks()[0] as
      | (MediaStreamTrack & { requestFrame?: () => void })
      | undefined;
    const useManualFramePush = typeof captureTrack?.requestFrame === 'function';
    if (!useManualFramePush) {
      for (const t of stream.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
      stream = canvas.captureStream(mode === 'video' ? 20 : 14);
      captureTrack = stream.getVideoTracks()[0] as
        | (MediaStreamTrack & { requestFrame?: () => void })
        | undefined;
    }
    const pushCanvasFrame = () => {
      if (useManualFramePush && captureTrack?.requestFrame) {
        try {
          captureTrack.requestFrame();
        } catch {
          // ignore
        }
      }
    };
    pushCanvasFrame();

    if (started.audioActive) {
      try {
        pcmAudio = createPcmAudioStream(48000, 2, 0.5);
        activeAndroidPcmAudio = pcmAudio;
      } catch {
        pcmAudio = null;
      }
    }

    let decoding = false;
    let lastImgW = 0;
    let lastImgH = 0;
    let lastFramePaintedAt = 0;

    // Static screen keepalive ONLY when no live frame arrived for >1.5s (never interferes with moving video!)
    keepaliveTimer = window.setInterval(() => {
      if (closed || decoding) return;
      if (Date.now() - lastFramePaintedAt < 1500) return;
      if (lastImg && lastImgW > 0 && lastImgH > 0) {
        ctx.drawImage(lastImg, 0, 0, canvas.width, canvas.height);
        pushCanvasFrame();
      }
    }, 1500);

    const paintDecoded = (src: CanvasImageSource, natW: number, natH: number, hintW: number, hintH: number) => {
      decoding = false;
      if (closed) {
        if (typeof (src as ImageBitmap).close === 'function') {
          try { (src as ImageBitmap).close(); } catch {}
        }
        return;
      }
      const w = align16(hintW || natW);
      const h = align16(hintH || natH);
      if (w > 0 && h > 0 && (canvas.width !== w || canvas.height !== h)) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
      pushCanvasFrame();
      if (lastImg && lastImg !== src && typeof (lastImg as ImageBitmap).close === 'function') {
        try { (lastImg as ImageBitmap).close(); } catch {}
      }
      lastImg = src;
      lastImgW = natW;
      lastImgH = natH;
      lastFramePaintedAt = Date.now();
    };

    await listen('screenFrame', (ev) => {
      if (closed || decoding) return;
      const b64 = typeof ev.data === 'string' ? ev.data : '';
      if (!b64) return;
      decoding = true;
      const hintW = Number(ev.width) || 0;
      const hintH = Number(ev.height) || 0;
      // Decode JPEG off the JS main thread via createImageBitmap so audio ScriptProcessorNode never stutters.
      if (typeof globalThis.createImageBitmap === 'function' && typeof Blob === 'function') {
        try {
          const bin = window.atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          void globalThis.createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
            .then((bmp) => paintDecoded(bmp, bmp.width, bmp.height, hintW, hintH))
            .catch(() => { decoding = false; });
          return;
        } catch {
          // fallback to Image element below
        }
      }
      const img = new Image();
      img.onload = () => paintDecoded(img, img.naturalWidth, img.naturalHeight, hintW, hintH);
      img.onerror = () => {
        decoding = false;
      };
      img.src = `data:image/jpeg;base64,${b64}`;
    });

    if (pcmAudio) {
      const audioRef = pcmAudio;
      await listen('screenAudioFrame', (ev) => {
        if (closed) return;
        const b64 = typeof ev.data === 'string' ? ev.data : '';
        if (!b64) return;
        audioRef.pushBase64Int16(
          b64,
          Number(ev.sampleRate) || 48000,
          Number(ev.channels) || 2
        );
      });
    }

    await listen('screenStopped', () => {
      void cleanup(true);
    });

    const vTrack = stream.getVideoTracks()[0];
    if (!vTrack) throw new Error(tl('无法采集屏幕画面', 'Screen capture produced no video track'));
    const origStop = vTrack.stop.bind(vTrack);
    vTrack.stop = () => {
      if (closed) origStop();
      else void cleanup(false);
    };
    return { stream, audioStream: pcmAudio?.stream, hasAudio: Boolean(pcmAudio), stop: cleanupFn };
  } catch (err) {
    await cleanup(false);
    throw err;
  }
}
