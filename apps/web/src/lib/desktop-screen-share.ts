import { isTauriDesktop } from './desktop-updater';
import { createPcmAudioStream, type PcmAudioStreamHandle } from './pcm-audio-stream';
import type { ScreenShareQualityMode } from './android-screen-share';
import { tl } from '../i18n';

export interface DesktopScreenSource {
  id: string;
  kind: 'display' | 'window';
  targetId: number;
  title: string;
  appName: string;
  bundleId?: string;
  width: number;
  height: number;
  isMain?: boolean;
  thumbnail?: string;
}

export interface DesktopScreenSourcesResponse {
  supported: boolean;
  hasPermission: boolean;
  supportsSystemAudio: boolean;
  error?: string;
  sources: DesktopScreenSource[];
}

export interface DesktopScreenShareSession {
  stream: MediaStream;
  audioStream?: MediaStream;
  hasAudio: boolean;
  stop: () => Promise<void>;
}

let activeDesktopCleanup: (() => Promise<void>) | null = null;
let activeDesktopPcmAudio: PcmAudioStreamHandle | null = null;

export function setActiveDesktopScreenAudioGain(gain: number): void {
  activeDesktopPcmAudio?.setGain(gain);
}

export async function listDesktopScreenSources(): Promise<DesktopScreenSourcesResponse> {
  if (!isTauriDesktop()) {
    return {
      supported: false,
      hasPermission: true,
      supportsSystemAudio: false,
      sources: [],
    };
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const res = await invoke<DesktopScreenSourcesResponse>('list_desktop_screen_sources');
    return {
      supported: Boolean(res?.supported),
      hasPermission: Boolean(res?.hasPermission),
      supportsSystemAudio: Boolean(res?.supportsSystemAudio),
      error: res?.error,
      sources: Array.isArray(res?.sources) ? res.sources : [],
    };
  } catch {
    return {
      supported: false,
      hasPermission: true,
      supportsSystemAudio: false,
      sources: [],
    };
  }
}

export async function requestDesktopScreenPermission(): Promise<boolean> {
  if (!isTauriDesktop()) return true;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<boolean>('request_desktop_screen_permission');
  } catch {
    return false;
  }
}

export async function stopActiveDesktopScreenShare(): Promise<void> {
  if (activeDesktopCleanup) {
    const fn = activeDesktopCleanup;
    activeDesktopCleanup = null;
    await fn().catch(() => {});
  } else if (isTauriDesktop()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('stop_desktop_screen_capture');
    } catch {
      // ignore
    }
  }
}

/**
 * Starts native macOS ScreenCaptureKit capture (single application window or specific display)
 * plus optional zero-echo system/app stereo audio via `SCStreamConfiguration.capturesAudio`.
 */
export async function startDesktopNativeScreenShare(opts: {
  source: DesktopScreenSource;
  mode: ScreenShareQualityMode;
  shareAudio: boolean;
  onStopped?: () => void;
}): Promise<DesktopScreenShareSession> {
  if (!isTauriDesktop()) {
    throw new Error(tl('当前非桌面端环境', 'Desktop runtime is required'));
  }

  await stopActiveDesktopScreenShare();

  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');

  const isVideo = opts.mode === 'video';
  const maxDimension = isVideo ? 1280 : 1920;
  const fps = isVideo ? 24 : 15;
  const quality = isVideo ? 78 : 86;

  const align16 = (n: number) => Math.max(256, Math.round(n) & ~15);
  const canvas = document.createElement('canvas');
  canvas.width = align16(Math.min(maxDimension, opts.source.width || 1280));
  canvas.height = align16(Math.min(maxDimension, opts.source.height || 720));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(tl('无法初始化桌面屏幕共享画布', 'Failed to initialize desktop screen-share canvas'));
  }
  ctx.fillStyle = '#0b0f19';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (typeof canvas.captureStream !== 'function') {
    throw new Error(
      tl(
        '当前系统 WebView 不支持 canvas.captureStream',
        'Current system WebView does not support canvas.captureStream'
      )
    );
  }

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
    stream = canvas.captureStream(isVideo ? 24 : 15);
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
  if (opts.shareAudio) {
    try {
      pcmAudio = createPcmAudioStream(48000, 2, 0.5);
      activeDesktopPcmAudio = pcmAudio;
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

  let unlistenFrame: (() => void) | null = null;
  let unlistenAudio: (() => void) | null = null;
  let unlistenStopped: (() => void) | null = null;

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
    if (activeDesktopCleanup === cleanupFn) {
      activeDesktopCleanup = null;
    }
    try {
      unlistenFrame?.();
    } catch {
      // ignore
    }
    try {
      unlistenAudio?.();
    } catch {
      // ignore
    }
    try {
      unlistenStopped?.();
    } catch {
      // ignore
    }
    unlistenFrame = null;
    unlistenAudio = null;
    unlistenStopped = null;
    if (lastImg && typeof (lastImg as ImageBitmap).close === 'function') {
      try { (lastImg as ImageBitmap).close(); } catch {}
      lastImg = null;
    }
    if (pcmAudio) {
      if (activeDesktopPcmAudio === pcmAudio) {
        activeDesktopPcmAudio = null;
      }
      pcmAudio.stop();
      pcmAudio = null;
    }
    try {
      await invoke('stop_desktop_screen_capture');
    } catch {
      // ignore
    }
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    if (notifyCallback) {
      opts.onStopped?.();
    }
  };
  const cleanupFn = () => cleanup(false);
  activeDesktopCleanup = cleanupFn;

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

  try {
    unlistenFrame = await listen<{ data: string; width: number; height: number }>(
      'desktop-screen-frame',
      (ev) => {
        if (closed || decoding) return;
        const b64 = ev.payload?.data;
        if (!b64) return;
        decoding = true;
        const hintW = Number(ev.payload.width) || 0;
        const hintH = Number(ev.payload.height) || 0;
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
      }
    );

    if (pcmAudio) {
      const audioRef = pcmAudio;
      unlistenAudio = await listen<{ data: string; sampleRate: number; channels: number }>(
        'desktop-screen-audio',
        (ev) => {
          if (closed) return;
          const b64 = ev.payload?.data;
          if (!b64) return;
          audioRef.pushBase64Int16(
            b64,
            Number(ev.payload.sampleRate) || 48000,
            Number(ev.payload.channels) || 2
          );
        }
      );
    }

    unlistenStopped = await listen<string>('desktop-screen-stopped', () => {
      void cleanup(true);
    });

    const started = await invoke<{ width: number; height: number; audioActive: boolean }>(
      'start_desktop_screen_capture',
      {
        args: {
          kind: opts.source.kind,
          targetId: opts.source.targetId,
          maxDimension,
          fps,
          quality,
          shareAudio: Boolean(pcmAudio),
        },
      }
    );

    if (started.width > 0 && started.height > 0) {
      canvas.width = started.width;
      canvas.height = started.height;
    }

    if (!started.audioActive && pcmAudio) {
      pcmAudio.stop();
      pcmAudio = null;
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
      hasAudio: Boolean(started.audioActive && pcmAudio),
      stop: cleanupFn,
    };
  } catch (err) {
    await cleanup(false);
    throw err;
  }
}
