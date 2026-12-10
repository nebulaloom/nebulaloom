/**
 * High-clarity Web Audio ringtone & outgoing ringback synthesizer for NebulaLoom RTC calls.
 * - Incoming ringtone: unmistakable, warm marimba/bell double-arpeggio (G5-B5-D6-G6) with
 *   rich harmonics, dynamics compression, and mobile vibration pattern.
 * - Outgoing ringback: subtle classic dual-tone (440Hz + 480Hz) while waiting for peer answer.
 * - Clean instant stop() ensures zero audio tail bleeds into the live call on accept/decline.
 */

export interface RingtoneHandle {
  stop: () => void;
  setMuted: (muted: boolean) => void;
  unlock: () => void;
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

/** Prime Web Audio inside a fresh user gesture (e.g. clicking "Accept") so subsequent RTC audio unlocks smoothly. */
export function unlockAudioGesture(): void {
  try {
    const Ctor = getAudioContextCtor();
    if (!Ctor) return;
    const ctx = new Ctor();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.02);
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 120);
  } catch {
    // ignore audio restrictions
  }
}

export function startIncomingRingtone(): RingtoneHandle {
  const Ctor = getAudioContextCtor();
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let stopped = false;
  let muted = false;
  let intervalId: number | null = null;
  const activeOscs = new Set<OscillatorNode>();

  const ensureCtx = (): AudioContext | null => {
    if (stopped || !Ctor) return null;
    if (!ctx) {
      try {
        ctx = new Ctor();
        // Warm low-pass filter removes harsh upper harmonics (>1.4kHz) so ringtone stays soft & pleasant
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 1400;
        filter.Q.value = 0.7;

        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -16;
        comp.knee.value = 24;
        comp.ratio.value = 4;
        comp.attack.value = 0.01;
        comp.release.value = 0.16;

        masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(muted ? 0 : 0.22, ctx.currentTime);
        masterGain.connect(filter);
        filter.connect(comp);
        comp.connect(ctx.destination);
      } catch {
        ctx = null;
        masterGain = null;
      }
    }
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  };

  const scheduleSoftChime = (
    audioCtx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peak: number
  ) => {
    // Pure sine fundamental + very subtle warm sub-octave pad (Rhodes / soft marimba feel)
    const osc1 = audioCtx.createOscillator();
    const osc2 = audioCtx.createOscillator();
    const g1 = audioCtx.createGain();
    const g2 = audioCtx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, startTime);
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 0.5, startTime);

    g1.gain.setValueAtTime(0.0001, startTime);
    g1.gain.linearRampToValueAtTime(peak, startTime + 0.026);
    g1.gain.exponentialRampToValueAtTime(peak * 0.35, startTime + duration * 0.45);
    g1.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    g2.gain.setValueAtTime(0.0001, startTime);
    g2.gain.linearRampToValueAtTime(peak * 0.22, startTime + 0.032);
    g2.gain.exponentialRampToValueAtTime(0.0001, startTime + duration * 0.8);

    osc1.connect(g1);
    osc2.connect(g2);
    g1.connect(dest);
    g2.connect(dest);

    activeOscs.add(osc1);
    activeOscs.add(osc2);
    osc1.onended = () => activeOscs.delete(osc1);
    osc2.onended = () => activeOscs.delete(osc2);

    osc1.start(startTime);
    osc2.start(startTime);
    osc1.stop(startTime + duration + 0.03);
    osc2.stop(startTime + duration + 0.03);
  };

  const playPattern = () => {
    if (stopped || muted) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([260, 220, 260]);
      }
    } catch {
      // ignore vibration errors
    }

    const audioCtx = ensureCtx();
    if (!audioCtx || !masterGain) return;
    const now = audioCtx.currentTime + 0.02;

    // Gentle warm marimba call chime (C5 -> E5 -> G5 -> E5, mid-range, zero harshness)
    const notes: Array<[number, number, number, number]> = [
      [523.25, 0.0, 0.42, 0.72], // C5
      [659.25, 0.18, 0.44, 0.78], // E5
      [783.99, 0.36, 0.56, 0.82], // G5
      [659.25, 0.62, 0.64, 0.68], // E5
    ];

    for (const [freq, offset, dur, peak] of notes) {
      scheduleSoftChime(audioCtx, masterGain, freq, now + offset, dur, peak);
    }
  };

  const onUnlockGesture = () => {
    if (stopped) return;
    const audioCtx = ensureCtx();
    if (audioCtx && audioCtx.state === 'suspended') {
      void audioCtx.resume().then(() => {
        if (!stopped && !muted) playPattern();
      }).catch(() => {});
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pointerdown', onUnlockGesture, { passive: true });
    window.addEventListener('keydown', onUnlockGesture, { passive: true });
  }

  playPattern();
  intervalId = window.setInterval(playPattern, 2800);

  return {
    unlock: onUnlockGesture,
    setMuted: (nextMuted: boolean) => {
      muted = nextMuted;
      if (ctx && masterGain) {
        try {
          masterGain.gain.setTargetAtTime(muted ? 0 : 0.22, ctx.currentTime, 0.02);
        } catch {}
      }
      if (muted) {
        try {
          navigator.vibrate?.(0);
        } catch {}
      }
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerdown', onUnlockGesture);
        window.removeEventListener('keydown', onUnlockGesture);
      }
      try {
        navigator.vibrate?.(0);
      } catch {}
      for (const osc of activeOscs) {
        try {
          osc.stop();
        } catch {}
      }
      activeOscs.clear();
      if (ctx) {
        const toClose = ctx;
        ctx = null;
        masterGain = null;
        try {
          void toClose.close().catch(() => {});
        } catch {}
      }
    },
  };
}

/** Gentle classic outgoing ringback tone ("嘟… 嘟…") while the caller is waiting for the peer to pick up. */
export function startOutgoingRingback(): { stop: () => void } {
  const Ctor = getAudioContextCtor();
  let ctx: AudioContext | null = null;
  let stopped = false;
  let intervalId: number | null = null;
  const activeOscs = new Set<OscillatorNode>();

  const playPulse = () => {
    if (stopped || !Ctor) return;
    if (!ctx) {
      try {
        ctx = new Ctor();
      } catch {
        ctx = null;
        return;
      }
    }
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime + 0.02;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.04);
    gain.gain.setValueAtTime(0.11, now + 0.78);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.88);
    gain.connect(ctx.destination);

    for (const freq of [440, 480]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(gain);
      activeOscs.add(osc);
      osc.onended = () => activeOscs.delete(osc);
      osc.start(now);
      osc.stop(now + 0.9);
    }
  };

  playPulse();
  intervalId = window.setInterval(playPulse, 2800);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
      for (const osc of activeOscs) {
        try {
          osc.stop();
        } catch {}
      }
      activeOscs.clear();
      if (ctx) {
        const toClose = ctx;
        ctx = null;
        try {
          void toClose.close().catch(() => {});
        } catch {}
      }
    },
  };
}
