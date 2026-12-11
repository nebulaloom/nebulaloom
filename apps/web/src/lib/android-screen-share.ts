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

export async function stopActiveAndroidScreenShare(): Promise<void> {
  if (activeCleanup) {
    const fn = activeCleanup;
    activeCleanup = null;
    await fn().catch(() => {});
  } else {
    const plugin = getAndroidScreenSharePlugin();
    if (plugin) {
      await plugin.stopCapture().catch(() => {});
    }
  }
}

export async function startAndroidNativeScreenShare(opts?: {
  mode?: ScreenShareQualityMode;
  shareAudio?: boolean;
  onStopped?: () => void;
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

  await stopActiveAndroidScreenShare();

  const mode: ScreenShareQualityMode = opts?.mode === 'video' ? 'video' : 'document';
  const wantAudio = Boolean(opts?.shareAudio);

  const started = await plugin.startCapture({
    maxDimension: mode === 'video' ? 960 : 1280,
    fps: mode === 'video' ? 22 : 15,
    quality: mode === 'video' ? 78 : 86,
    shareAudio: wantAudio,
  });

  const align16 = (n: number) => Math.max(256, Math.round(n) & ~15);
  const canvas = document.createElement('canvas');
  canvas.width = align16(started.width || 720);
  canvas.height = align16(started.height || 1280);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    await plugin.stopCapture().catch(() => {});
    throw new Error(tl('无法初始化屏幕共享画布', 'Failed to initialize screen-share canvas'));
  }

  ctx.fillStyle = '#0b0f19';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (typeof canvas.captureStream !== 'function') {
    await plugin.stopCapture().catch(() => {});
    throw new Error(
      tl(
        '当前 WebView 不支持 canvas.captureStream，请更新系统 Android System WebView',
        'Current WebView does not support canvas.captureStream. Please update Android System WebView.'
      )
    );
  }

  // Prefer demand-driven captureStream(0) + requestFrame() so WebRTC NEVER captures a mid-clear
  // black/torn frame during resize or drawImage; fallback safely to timed captureStream(fps).
  let stream = canvas.captureStream(0);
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

  let pcmAudio: PcmAudioStreamHandle | null = null;
  if (started.audioActive) {
    try {
      pcmAudio = createPcmAudioStream(48000, 2, 0.5);
      activeAndroidPcmAudio = pcmAudio;
    } catch {
      pcmAudio = null;
    }
  }

  let closed = false;
  let decoding = false;
  let lastImg: CanvasImageSource | null = null;
  let lastImgW = 0;
  let lastImgH = 0;
  let lastFramePaintedAt = 0;
  let frameHandle: { remove: () => Promise<void> } | null = null;
  let audioHandle: { remove: () => Promise<void> } | null = null;
  let stopHandle: { remove: () => Promise<void> } | null = null;

  // Static screen keepalive ONLY when no live frame arrived for >1.5s (never interferes with moving video!)
  const keepaliveTimer = window.setInterval(() => {
    if (closed || decoding) return;
    if (Date.now() - lastFramePaintedAt < 1500) return;
    if (lastImg && lastImgW > 0 && lastImgH > 0) {
      ctx.drawImage(lastImg, 0, 0, canvas.width, canvas.height);
      pushCanvasFrame();
    }
  }, 1500);

  const cleanup = async (notifyCallback = false) => {
    if (closed) return;
    closed = true;
    window.clearInterval(keepaliveTimer);
    if (activeCleanup === cleanupFn) {
      activeCleanup = null;
    }
    if (frameHandle) {
      await Promise.resolve(frameHandle.remove?.()).catch(() => {});
      frameHandle = null;
    }
    if (audioHandle) {
      await Promise.resolve(audioHandle.remove?.()).catch(() => {});
      audioHandle = null;
    }
    if (stopHandle) {
      await Promise.resolve(stopHandle.remove?.()).catch(() => {});
      stopHandle = null;
    }
    if (lastImg && typeof (lastImg as ImageBitmap).close === 'function') {
      try { (lastImg as ImageBitmap).close(); } catch {}
      lastImg = null;
    }
    if (pcmAudio) {
      if (activeAndroidPcmAudio === pcmAudio) {
        activeAndroidPcmAudio = null;
      }
      pcmAudio.stop();
      pcmAudio = null;
    }
    await plugin.stopCapture().catch(() => {});
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    if (notifyCallback) {
      opts?.onStopped?.();
    }
  };
  const cleanupFn = () => cleanup(false);
  activeCleanup = cleanupFn;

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

  if (typeof plugin.addListener === 'function') {
    frameHandle = await plugin.addListener('screenFrame', (ev) => {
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
      audioHandle = await plugin.addListener('screenAudioFrame', (ev) => {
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

    stopHandle = await plugin.addListener('screenStopped', () => {
      void cleanup(true);
    });
  }

  const vTrack = stream.getVideoTracks()[0];
  if (vTrack) {
    const origStop = vTrack.stop.bind(vTrack);
    vTrack.stop = () => {
      origStop();
      void cleanup(false);
    };
  }

  return {
    stream,
    audioStream: pcmAudio?.stream,
    hasAudio: Boolean(pcmAudio),
    stop: cleanupFn,
  };
}
