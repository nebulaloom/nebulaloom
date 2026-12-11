/**
 * Shared PCM-16 stereo ring-buffer -> WebRTC MediaStream bridge.
 *
 * Used by BOTH:
 *  - macOS Tauri native ScreenCaptureKit system/app audio capture
 *  - Android Capacitor AudioPlaybackCapture internal app audio capture
 *
 * Converts incoming Base64-encoded interleaved Int16 stereo PCM chunks (48kHz)
 * into a smooth, low-jitter MediaStream that publishes straight into TyTalk's
 * dedicated 128kbps stereo `music` audio track (bypassing mic AEC/NS/VAD).
 */

import { tl } from '../i18n';

export interface PcmAudioStreamHandle {
  stream: MediaStream;
  pushBase64Int16: (b64: string, sampleRate?: number, channels?: number) => void;
  setGain: (gain: number) => void;
  getGain: () => number;
  stop: () => void;
}

export function createPcmAudioStream(
  sampleRate = 48000,
  channels = 2,
  initialGain = 0.5
): PcmAudioStreamHandle {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error(tl('当前环境不支持 Web Audio API', 'Web Audio API is not supported in this browser'));
  }

  const audioCtx = new AudioCtx({ sampleRate });
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }

  const dest = audioCtx.createMediaStreamDestination();
  const gainNode = audioCtx.createGain();
  let currentGain = Math.max(0, Math.min(1.5, Number.isFinite(initialGain) ? initialGain : 0.5));
  gainNode.gain.setValueAtTime(currentGain, audioCtx.currentTime);
  gainNode.connect(dest);
  const outChannels = Math.max(1, Math.min(2, channels));

  // Tight ring buffer (240ms max capacity; trims back to 45ms when backlog exceeds 110ms)
  // so shared screen audio never builds up 200ms+ of A/V sync drift during brief JS bridge stalls.
  const ringCapacitySamples = Math.floor(sampleRate * outChannels * 0.24);
  const maxBacklogSamples = Math.floor(sampleRate * outChannels * 0.11);
  const targetBacklogSamples = Math.floor(sampleRate * outChannels * 0.045);
  const ring = new Float32Array(ringCapacitySamples);
  let readPos = 0;
  let writePos = 0;
  let available = 0;
  let closed = false;

  // ScriptProcessorNode is universally supported in WKWebView, Android WebView, and Chromium without worker blob CSP issues
  const processor = audioCtx.createScriptProcessor(1024, 0, outChannels);
  processor.onaudioprocess = (ev) => {
    const outL = ev.outputBuffer.getChannelData(0);
    const outR = outChannels > 1 ? ev.outputBuffer.getChannelData(1) : null;
    const frames = outL.length;

    if (closed || available < outChannels) {
      outL.fill(0);
      if (outR) outR.fill(0);
      return;
    }

    for (let i = 0; i < frames; i++) {
      if (available >= outChannels) {
        const left = ring[readPos]!;
        readPos = (readPos + 1) % ringCapacitySamples;
        if (outChannels > 1 && outR) {
          const right = ring[readPos]!;
          readPos = (readPos + 1) % ringCapacitySamples;
          outL[i] = left;
          outR[i] = right;
          available -= 2;
        } else {
          outL[i] = left;
          available -= 1;
        }
      } else {
        outL[i] = 0;
        if (outR) outR[i] = 0;
      }
    }
  };

  processor.connect(gainNode);

  const setGain = (next: number) => {
    const clamped = Math.max(0, Math.min(1.5, Number.isFinite(next) ? next : 0.5));
    currentGain = clamped;
    if (!closed) {
      try {
        gainNode.gain.setTargetAtTime(clamped, audioCtx.currentTime, 0.02);
      } catch {
        gainNode.gain.value = clamped;
      }
    }
  };

  const getGain = () => currentGain;

  const pushBase64Int16 = (b64: string, _sr?: number, inChannels = outChannels) => {
    if (closed || !b64) return;
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {});
    }
    try {
      const bin = window.atob(b64);
      const byteLen = bin.length - (bin.length % 2);
      if (byteLen <= 0) return;
      const bytes = new Uint8Array(byteLen);
      for (let i = 0; i < byteLen; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      const view = new DataView(bytes.buffer);
      const totalInt16 = byteLen / 2;

      // Drop oldest backlog if audio fell >110ms behind live capture timeline
      if (available > maxBacklogSamples) {
        const drop = available - targetBacklogSamples;
        const alignedDrop = drop - (drop % outChannels);
        readPos = (readPos + alignedDrop) % ringCapacitySamples;
        available -= alignedDrop;
      }

      if (inChannels === 1 && outChannels === 2) {
        for (let i = 0; i < totalInt16; i++) {
          const s = view.getInt16(i * 2, true) / 32768;
          if (available + 2 > ringCapacitySamples) {
            readPos = (readPos + 2) % ringCapacitySamples;
            available -= 2;
          }
          ring[writePos] = s;
          writePos = (writePos + 1) % ringCapacitySamples;
          ring[writePos] = s;
          writePos = (writePos + 1) % ringCapacitySamples;
          available += 2;
        }
      } else {
        for (let i = 0; i < totalInt16; i++) {
          const s = view.getInt16(i * 2, true) / 32768;
          if (available + 1 > ringCapacitySamples) {
            readPos = (readPos + 1) % ringCapacitySamples;
            available -= 1;
          }
          ring[writePos] = s;
          writePos = (writePos + 1) % ringCapacitySamples;
          available += 1;
        }
      }
    } catch {
      // ignore malformed PCM packet
    }
  };

  const stop = () => {
    if (closed) return;
    closed = true;
    try {
      processor.disconnect();
      gainNode.disconnect();
    } catch {
      // ignore
    }
    for (const t of dest.stream.getTracks()) {
      try {
        t.stop();
      } catch {
        // ignore
      }
    }
    void audioCtx.close().catch(() => {});
  };

  return {
    stream: dest.stream,
    pushBase64Int16,
    setGain,
    getGain,
    stop,
  };
}
