import { useCallback, useEffect, useState } from 'react';
import type { BootstrapData } from '../api';

export type PreferredRtcPlugin = 'official.rtc-p2p' | 'official.rtc-tytalk';

const STORAGE_KEY = 'nebulaloom_preferred_rtc';
const CHANGE_EVENT = 'nebulaloom:rtc-preference-changed';

export function getPreferredRtcPlugin(): PreferredRtcPlugin {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'official.rtc-tytalk' || saved === 'official.rtc-p2p') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'official.rtc-tytalk';
}

export function setPreferredRtcPlugin(next: PreferredRtcPlugin): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  try {
    window.dispatchEvent(new CustomEvent<PreferredRtcPlugin>(CHANGE_EVENT, { detail: next }));
  } catch {
    // ignore non-browser envs
  }
}

export function usePreferredRtcPlugin(bootstrap: BootstrapData) {
  const p2pEnabled = bootstrap.plugins.some(
    (p) => p.manifest.id === 'official.rtc-p2p' && p.status === 'enabled'
  );
  const tytalkEnabled = bootstrap.plugins.some(
    (p) => p.manifest.id === 'official.rtc-tytalk' && p.status === 'enabled'
  );
  const [preferred, setPreferredState] = useState<PreferredRtcPlugin>(getPreferredRtcPlugin);

  useEffect(() => {
    const onChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<PreferredRtcPlugin>).detail;
      if (detail === 'official.rtc-p2p' || detail === 'official.rtc-tytalk') {
        setPreferredState(detail);
      } else {
        setPreferredState(getPreferredRtcPlugin());
      }
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEY) {
        setPreferredState(getPreferredRtcPlugin());
      }
    };
    window.addEventListener(CHANGE_EVENT, onChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setPreferred = useCallback((next: PreferredRtcPlugin) => {
    setPreferredState(next);
    setPreferredRtcPlugin(next);
  }, []);

  const activeRtcPlugin: PreferredRtcPlugin =
    preferred === 'official.rtc-p2p'
      ? p2pEnabled
        ? 'official.rtc-p2p'
        : 'official.rtc-tytalk'
      : tytalkEnabled
        ? 'official.rtc-tytalk'
        : 'official.rtc-p2p';

  return {
    preferred,
    activeRtcPlugin,
    p2pEnabled,
    tytalkEnabled,
    anyRtcEnabled: p2pEnabled || tytalkEnabled,
    setPreferred,
  };
}
