import { useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme?: 'light' | 'dark' | 'auto';
          language?: string;
          callback?: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        }
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

const TURNSTILE_SCRIPT_ID = 'nebulaloom-cf-turnstile-script';
const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/**
 * Returns true only on standard http(s) public web origins (never inside Tauri / Capacitor
 * native WebViews where domain-bound Turnstile challenges cannot complete).
 */
export function isWebTurnstileSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location?.protocol?.toLowerCase() ?? '';
  const host = window.location?.hostname?.toLowerCase() ?? '';
  if (proto !== 'http:' && proto !== 'https:') return false;
  if (host === 'tauri.localhost') return false;
  if ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) return false;
  return true;
}

let scriptPromise: Promise<void> | null = null;

function loadTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Turnstile script')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Failed to load Turnstile script'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

export function TurnstileWidget({
  siteKey,
  enabled,
  resetKey = 0,
  onToken,
}: {
  siteKey: string | null | undefined;
  enabled: boolean;
  resetKey?: number;
  onToken: (token: string) => void;
}) {
  const { l } = useI18n();
  const { effectiveTheme } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const [loadFailed, setLoadFailed] = useState(false);

  const active = Boolean(enabled && siteKey && isWebTurnstileSupported());
  const widgetTheme: 'light' | 'dark' =
    effectiveTheme === 'light' || effectiveTheme === 'warm' ? 'light' : 'dark';

  useEffect(() => {
    if (!active || !siteKey) return;
    let cancelled = false;
    setLoadFailed(false);

    void loadTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        if (widgetIdRef.current) {
          try {
            window.turnstile.remove(widgetIdRef.current);
          } catch {
            // ignore
          }
          widgetIdRef.current = null;
        }
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          theme: widgetTheme,
          callback: (token: string) => {
            if (!cancelled) onTokenRef.current(token);
          },
          'expired-callback': () => {
            if (!cancelled) onTokenRef.current('');
          },
          'error-callback': () => {
            if (!cancelled) onTokenRef.current('');
          },
        });
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore
        }
        widgetIdRef.current = null;
      }
    };
  }, [active, siteKey, widgetTheme]);

  useEffect(() => {
    if (!active || resetKey === 0) return;
    onTokenRef.current('');
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // ignore
      }
    }
  }, [active, resetKey]);

  if (!active) return null;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
        <ShieldCheck className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
        <span>{l('安全人机校验（Cloudflare Turnstile）', 'Human verification (Cloudflare Turnstile)')}</span>
      </div>
      <div ref={containerRef} className="min-h-[65px] flex items-center" />
      {loadFailed && (
        <div className="text-[11px] text-amber-300">
          {l(
            '人机验证组件加载失败，请检查网络连接后刷新重试',
            'Verification widget failed to load — please check your network and retry'
          )}
        </div>
      )}
    </div>
  );
}
