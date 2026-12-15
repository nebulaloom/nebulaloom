import {
  OFFICIAL_CLOUD_SERVER,
  getActiveServerId,
  getActiveServerProfile,
  getActiveServerUrl,
  getClientPlatform,
  isNativeClient,
  normalizeServerUrl,
  saveServerProfile,
  setActiveServerId,
  setActiveServerToken,
} from './server-connection';
import { openExternalUrl } from './desktop-shell';

export type OAuthProvider = 'google' | 'github';

export type NativeOAuthFailureKind =
  | 'cancelled'
  | 'expired'
  | 'invalid'
  | 'retryable'
  | 'delivery_unknown'
  | 'browser_open_failed';

export type NativeOAuthPhase =
  | 'idle'
  | 'initializing'
  | 'waiting'
  | 'exchanging'
  | 'retryable_error'
  | 'completed';

export interface PendingNativeOAuth {
  handoffId: string;
  codeVerifier: string;
  serverId: string;
  serverUrl: string;
  provider: OAuthProvider;
  authorizeUrl: string;
  returnMode: 'loopback' | 'deeplink';
  loopbackPort?: number;
  listenerId?: number;
  expiresAt: number;
  exchangeDeadlineAt: number;
}

/** Public view exposed to React UI — deliberately omits raw PKCE codeVerifier */
export type PublicPendingNativeOAuth = Omit<PendingNativeOAuth, 'codeVerifier'>;

export interface NativeOAuthCallbackPayload {
  handoff: string;
  code?: string;
  error?: string;
  listenerId?: number;
  sourceMode?: 'loopback' | 'deeplink' | 'manual';
  sourcePort?: number;
  rawUrl?: string;
}

export interface NativeOAuthSnapshot {
  phase: NativeOAuthPhase;
  pending: PublicPendingNativeOAuth | null;
  error: string;
  failureKind: NativeOAuthFailureKind | null;
  canRetryExchange: boolean;
  storageWarning: boolean;
}

export interface NativeOAuthSuccessEvent {
  handoffId: string;
  provider: OAuthProvider;
  userLabel?: string;
}

const PENDING_STORAGE_KEY = 'nebulaloom_pending_native_oauth_v2';
const HANDOFF_RE = /^[A-Za-z0-9_-]{16,64}$/;
const CODE_RE = /^[A-Za-z0-9_-]{32,128}$/;
const NETWORK_TIMEOUT_MS = 15_000;

interface CapacitorAuthPlugin {
  openExternalBrowser?: (opts: { url: string; handoffId?: string }) => Promise<{ opened?: boolean }>;
  cancelExternalBrowser?: () => Promise<{ ok?: boolean }>;
  peekPendingCallbackUrl?: () => Promise<{ url?: string | null }>;
  ackPendingCallbackUrl?: (opts: { url: string }) => Promise<{ ok?: boolean }>;
  addListener?: (
    eventName: 'oauthCallback',
    listenerFunc: (data: { url?: string }) => void
  ) => { remove?: () => void } | Promise<{ remove?: () => void }>;
}

interface CapacitorAppPlugin {
  getLaunchUrl?: () => Promise<{ url?: string | null }>;
  addListener?: (
    eventName: 'appUrlOpen',
    listenerFunc: (data: { url?: string }) => void
  ) => { remove?: () => void } | Promise<{ remove?: () => void }>;
}

function getCapacitorPlugins(): {
  auth?: CapacitorAuthPlugin;
  app?: CapacitorAppPlugin;
} {
  if (typeof window === 'undefined') return {};
  const w = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        NebulaLoomAuth?: CapacitorAuthPlugin;
        App?: CapacitorAppPlugin;
      };
    };
  };
  if (!w.Capacitor?.isNativePlatform?.()) return {};
  return {
    auth: w.Capacitor.Plugins?.NebulaLoomAuth,
    app: w.Capacitor.Plugins?.App,
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generatePkcePair(): Promise<{ codeVerifier: string; codeChallenge: string }> {
  if (typeof crypto === 'undefined' || !crypto.getRandomValues || !crypto.subtle?.digest) {
    throw new Error('当前运行环境缺少安全加密能力（WebCrypto），请升级系统 WebView 后重试');
  }
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const codeVerifier = bytesToBase64Url(random);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
  const codeChallenge = bytesToBase64Url(new Uint8Array(digest));
  if (codeChallenge.length !== 43) {
    throw new Error('PKCE 校验参数生成异常');
  }
  return { codeVerifier, codeChallenge };
}

function isLocalhostHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

export function validateNativeAuthorizeUrl(
  rawAuthorizeUrl: string,
  expectedServerUrl: string,
  provider: OAuthProvider,
  expectedHandoffId: string
): string {
  const serverParsed = new URL(expectedServerUrl);
  const authParsed = new URL(rawAuthorizeUrl);
  if (authParsed.username || authParsed.password) {
    throw new Error('服务端返回的授权地址包含非法凭据段');
  }
  if (authParsed.origin !== serverParsed.origin) {
    throw new Error('服务端返回的授权地址与当前服务器域名不一致，已阻止打开');
  }
  if (authParsed.protocol !== 'https:' && !isLocalhostHost(authParsed.hostname)) {
    throw new Error('非本机服务器的第三方登录必须使用 HTTPS 安全连接');
  }
  const expectedPath = `${serverParsed.pathname.replace(/\/+$/, '')}/api/auth/oauth/${provider}`;
  if (authParsed.pathname !== expectedPath) {
    throw new Error('服务端返回的授权路径不符合预期契约');
  }
  const handoffValues = authParsed.searchParams.getAll('handoff');
  if (handoffValues.length !== 1 || handoffValues[0] !== expectedHandoffId) {
    throw new Error('服务端返回的授权地址缺少匹配的会话标识');
  }
  return authParsed.toString();
}

export function parseNativeOAuthCallbackUrl(rawUrl: string): NativeOAuthCallbackPayload | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.username || u.password) return null;

    const isCustomScheme =
      u.protocol === 'nebulaloom:' && u.hostname === 'oauth' && u.pathname === '/callback';
    const isLoopback =
      u.protocol === 'http:' &&
      (u.hostname === '127.0.0.1' || u.hostname === 'localhost') &&
      u.pathname === '/oauth/callback';
    if (!isCustomScheme && !isLoopback) return null;

    const handoffs = u.searchParams.getAll('handoff');
    const codes = u.searchParams.getAll('code');
    const errors = u.searchParams.getAll('error');
    if (handoffs.length !== 1 || codes.length > 1 || errors.length > 1) {
      return null;
    }

    const handoff = (handoffs[0] || '').trim();
    const code = (codes[0] || '').trim() || undefined;
    const error = (errors[0] || '').trim() || undefined;
    if (!HANDOFF_RE.test(handoff)) return null;
    if (Boolean(code) === Boolean(error)) return null;
    if (code && !CODE_RE.test(code)) return null;

    const sourcePort = isLoopback && u.port ? Number(u.port) : undefined;
    return {
      handoff,
      code,
      error,
      sourceMode: isLoopback ? 'loopback' : 'deeplink',
      sourcePort: Number.isInteger(sourcePort) ? sourcePort : undefined,
      rawUrl: trimmed,
    };
  } catch {
    return null;
  }
}

export function parseManualNativeOAuthInput(raw: string): NativeOAuthCallbackPayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fromUrl = parseNativeOAuthCallbackUrl(trimmed);
  if (fromUrl) {
    return { ...fromUrl, sourceMode: 'manual' };
  }
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx > 8 && dotIdx < trimmed.length - 8) {
    const handoff = trimmed.slice(0, dotIdx).trim();
    const code = trimmed.slice(dotIdx + 1).trim();
    if (HANDOFF_RE.test(handoff) && CODE_RE.test(code)) {
      return { handoff, code, sourceMode: 'manual' };
    }
  }
  return null;
}

export async function openOAuthSystemBrowser(url: string, handoffId?: string): Promise<void> {
  if (!url || (!url.startsWith('https://') && !url.startsWith('http://'))) {
    throw new Error('无效的第三方登录授权地址');
  }
  const platform = getClientPlatform();
  if (platform === 'desktop') {
    await openExternalUrl(url);
    return;
  }
  if (platform === 'mobile') {
    const { auth } = getCapacitorPlugins();
    if (auth?.openExternalBrowser) {
      await auth.openExternalBrowser({ url, handoffId });
      return;
    }
    // Note: window.open(..., 'noopener,noreferrer') returns null even when opening succeeds in WebViews;
    // never treat null return as a failure or cancel an active browser auth flow.
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  window.location.href = url;
}

async function readTextWithAbort(response: Response, signal: AbortSignal): Promise<string> {
  if (signal.aborted) {
    void response.body?.cancel().catch(() => {});
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    throw err;
  }
  return await new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      void response.body?.cancel().catch(() => {});
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      reject(err);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    response
      .text()
      .then(
        (txt) => {
          signal.removeEventListener('abort', onAbort);
          resolve(txt);
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        }
      );
  });
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  parentController: AbortController,
  timeoutMs = NETWORK_TIMEOUT_MS
): Promise<{ response: Response; data: T | null; parseFailed: boolean }> {
  const reqCtrl = new AbortController();
  const onParentAbort = () => reqCtrl.abort();
  if (parentController.signal.aborted) {
    reqCtrl.abort();
  } else {
    parentController.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = globalThis.setTimeout(() => reqCtrl.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: reqCtrl.signal });
    // Keep timeout & parent abort active across full response body read (even if a WebView stream delays native abort)!
    const text = await readTextWithAbort(response, reqCtrl.signal);
    if (!text.trim()) {
      return { response, data: null, parseFailed: true };
    }
    try {
      return { response, data: JSON.parse(text) as T, parseFailed: false };
    } catch {
      return { response, data: null, parseFailed: true };
    }
  } finally {
    globalThis.clearTimeout(timer);
    parentController.signal.removeEventListener('abort', onParentAbort);
  }
}

function readPersistedPending(): PendingNativeOAuth | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PENDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingNativeOAuth>;
    if (
      !parsed ||
      typeof parsed.handoffId !== 'string' ||
      !HANDOFF_RE.test(parsed.handoffId) ||
      typeof parsed.codeVerifier !== 'string' ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(parsed.codeVerifier) ||
      typeof parsed.serverId !== 'string' ||
      typeof parsed.serverUrl !== 'string' ||
      (parsed.provider !== 'google' && parsed.provider !== 'github') ||
      typeof parsed.authorizeUrl !== 'string' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      window.localStorage.removeItem(PENDING_STORAGE_KEY);
      return null;
    }
    const deadline =
      typeof parsed.exchangeDeadlineAt === 'number'
        ? parsed.exchangeDeadlineAt
        : parsed.expiresAt + 120_000;
    if (Date.now() >= deadline) {
      window.localStorage.removeItem(PENDING_STORAGE_KEY);
      return null;
    }
    // Re-validate authorizeUrl contract on restore (never trust unverified localStorage URLs)
    const validatedUrl = validateNativeAuthorizeUrl(
      parsed.authorizeUrl,
      parsed.serverUrl,
      parsed.provider,
      parsed.handoffId
    );
    return {
      handoffId: parsed.handoffId,
      codeVerifier: parsed.codeVerifier,
      serverId: parsed.serverId,
      serverUrl: normalizeServerUrl(parsed.serverUrl),
      provider: parsed.provider,
      authorizeUrl: validatedUrl,
      returnMode: parsed.returnMode === 'loopback' ? 'loopback' : 'deeplink',
      loopbackPort: typeof parsed.loopbackPort === 'number' ? parsed.loopbackPort : undefined,
      listenerId: typeof parsed.listenerId === 'number' ? parsed.listenerId : undefined,
      expiresAt: parsed.expiresAt,
      exchangeDeadlineAt: deadline,
    };
  } catch {
    try {
      window.localStorage.removeItem(PENDING_STORAGE_KEY);
    } catch {
      // ignore
    }
    return null;
  }
}

function persistPending(pending: PendingNativeOAuth): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(pending));
    return true;
  } catch {
    return false;
  }
}

function removePersistedPending(expectedHandoffId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (expectedHandoffId) {
      const current = readPersistedPending();
      if (current && current.handoffId !== expectedHandoffId) return;
    }
    window.localStorage.removeItem(PENDING_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function toPublicPending(pending: PendingNativeOAuth | null): PublicPendingNativeOAuth | null {
  if (!pending) return null;
  const { codeVerifier: _omit, ...rest } = pending;
  return rest;
}

interface InitializingTransaction {
  generation: number;
  serverId: string;
  serverUrl: string;
  controller: AbortController;
  listenerId?: number;
}

interface InternalTransaction {
  generation: number;
  pending: PendingNativeOAuth;
  controller: AbortController;
  lastCallback?: NativeOAuthCallbackPayload;
  retryNotBefore?: number;
  exchanging: boolean;
}

class NativeOAuthCoordinator {
  private generation = 0;
  private initializingTx: InitializingTransaction | null = null;
  private activeTx: InternalTransaction | null = null;
  private expiryTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private phase: NativeOAuthPhase = 'idle';
  private error = '';
  private failureKind: NativeOAuthFailureKind | null = null;
  private storageWarning = false;
  private readonly committedHandoffs = new Set<string>();
  private readonly snapshotListeners = new Set<(snap: NativeOAuthSnapshot) => void>();
  private readonly authSuccessListeners = new Set<(ev: NativeOAuthSuccessEvent) => void>();
  private nativeListenersBound = false;

  constructor() {
    if (typeof window !== 'undefined' && isNativeClient()) {
      const restored = readPersistedPending();
      if (restored && this.matchesCurrentServer(restored.serverId, restored.serverUrl)) {
        this.generation += 1;
        this.activeTx = {
          generation: this.generation,
          pending: restored,
          controller: new AbortController(),
          exchanging: false,
        };
        this.phase = 'waiting';
        this.scheduleExpiryTimer(this.activeTx);
      } else if (restored) {
        removePersistedPending(restored.handoffId);
      }
    }
  }

  private matchesCurrentServer(serverId: string, serverUrl: string): boolean {
    const activeId = getActiveServerId();
    const activeUrl = normalizeServerUrl(getActiveServerUrl());
    return Boolean(activeId && activeId === serverId && activeUrl === normalizeServerUrl(serverUrl));
  }

  private isInitStillValid(initTx: InitializingTransaction): boolean {
    return (
      this.initializingTx === initTx &&
      this.generation === initTx.generation &&
      !initTx.controller.signal.aborted &&
      this.matchesCurrentServer(initTx.serverId, initTx.serverUrl)
    );
  }

  private isTxStillValid(tx: InternalTransaction): boolean {
    return (
      this.activeTx === tx &&
      this.generation === tx.generation &&
      !tx.controller.signal.aborted &&
      this.matchesCurrentServer(tx.pending.serverId, tx.pending.serverUrl)
    );
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer !== null) {
      globalThis.clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
  }

  private scheduleExpiryTimer(tx: InternalTransaction): void {
    this.clearExpiryTimer();
    const delayMs = Math.max(0, tx.pending.exchangeDeadlineAt - Date.now());
    this.expiryTimer = globalThis.setTimeout(() => {
      this.expireTransactionIfDue(tx);
    }, Math.min(delayMs, 2_147_483_647));
  }

  private expireTransactionIfDue(tx: InternalTransaction): void {
    if (!this.isTxStillValid(tx) || tx.exchanging) return;
    if (Date.now() < tx.pending.exchangeDeadlineAt) {
      this.scheduleExpiryTimer(tx);
      return;
    }
    this.clearExpiryTimer();
    this.activeTx = null;
    removePersistedPending(tx.pending.handoffId);
    void this.stopDesktopListener(tx.pending.listenerId);
    void this.cancelMobileBrowserIfSupported();
    this.phase = 'idle';
    this.failureKind = 'expired';
    this.error = '本次第三方登录已超时过期，请重新点击登录';
    this.emitSnapshot();
  }

  getSnapshot(): NativeOAuthSnapshot {
    return {
      phase: this.phase,
      pending: toPublicPending(this.activeTx ? this.activeTx.pending : null),
      error: this.error,
      failureKind: this.failureKind,
      canRetryExchange: Boolean(
        this.phase === 'retryable_error' && this.activeTx?.lastCallback?.code
      ),
      storageWarning: this.storageWarning,
    };
  }

  private emitSnapshot(): void {
    const snap = this.getSnapshot();
    for (const fn of this.snapshotListeners) {
      try {
        fn(snap);
      } catch {
        // ignore listener errors
      }
    }
  }

  subscribeSnapshot(listener: (snap: NativeOAuthSnapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  subscribeAuthSuccess(listener: (ev: NativeOAuthSuccessEvent) => void): () => void {
    this.authSuccessListeners.add(listener);
    return () => {
      this.authSuccessListeners.delete(listener);
    };
  }

  private async stopDesktopListener(listenerId?: number): Promise<void> {
    if (getClientPlatform() !== 'desktop' || !listenerId) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('stop_desktop_oauth_loopback', { listenerId });
    } catch {
      // ignore
    }
  }

  private async cancelMobileBrowserIfSupported(): Promise<void> {
    if (getClientPlatform() !== 'mobile') return;
    const { auth } = getCapacitorPlugins();
    if (auth?.cancelExternalBrowser) {
      await auth.cancelExternalBrowser().catch(() => {});
    }
  }

  private async ackNativeCallback(payload: NativeOAuthCallbackPayload): Promise<void> {
    // Manual code entry never owns a native callback cache entry
    if (payload.sourceMode === 'manual') return;
    const platform = getClientPlatform();
    if (platform === 'desktop' && payload.listenerId) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('ack_desktop_oauth_callback', {
          listenerId: payload.listenerId,
          handoff: payload.handoff,
        });
      } catch {
        // ignore
      }
    } else if (platform === 'mobile' && payload.rawUrl) {
      const { auth } = getCapacitorPlugins();
      if (auth?.ackPendingCallbackUrl) {
        await auth.ackPendingCallbackUrl({ url: payload.rawUrl }).catch(() => {});
      }
    }
  }

  ensureNativeListeners(): void {
    if (this.nativeListenersBound || typeof window === 'undefined' || !isNativeClient()) {
      return;
    }
    this.nativeListenersBound = true;
    const platform = getClientPlatform();

    // Proactively re-check expiry & buffered callbacks when the user switches back to the App
    const onForeground = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (this.activeTx) {
        this.expireTransactionIfDue(this.activeTx);
      }
      void this.checkBufferedCallbacks();
    };
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('focus', onForeground);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onForeground);
    }

    if (platform === 'desktop') {
      void (async () => {
        try {
          const [{ listen }, { invoke }] = await Promise.all([
            import('@tauri-apps/api/event'),
            import('@tauri-apps/api/core'),
          ]);
          await listen<{
            listenerId?: number;
            handoff?: string;
            code?: string;
            error?: string;
          }>('desktop-oauth-callback', (ev) => {
            const p = ev.payload;
            if (!p?.handoff) return;
            void this.handleCallback({
              handoff: p.handoff,
              code: p.code,
              error: p.error,
              listenerId: p.listenerId,
              sourceMode: 'loopback',
            });
          });
          const buffered = await invoke<{
            listenerId?: number;
            handoff?: string;
            code?: string;
            error?: string;
          } | null>('peek_pending_desktop_oauth_callback', {
            listenerId: this.activeTx?.pending.listenerId ?? null,
          }).catch(() => null);
          if (buffered?.handoff) {
            void this.handleCallback({
              handoff: buffered.handoff,
              code: buffered.code,
              error: buffered.error,
              listenerId: buffered.listenerId,
              sourceMode: 'loopback',
            });
          }
        } catch {
          // ignore if Tauri APIs unavailable
        }
      })();
    } else if (platform === 'mobile') {
      const { auth, app } = getCapacitorPlugins();
      const deliverRawUrl = (raw?: string | null) => {
        if (!raw) return;
        const parsed = parseNativeOAuthCallbackUrl(raw);
        if (parsed) {
          void this.handleCallback(parsed);
        }
      };

      if (auth?.addListener) {
        void Promise.resolve(
          auth.addListener('oauthCallback', (ev) => deliverRawUrl(ev?.url))
        ).catch(() => {});
      }
      if (auth?.peekPendingCallbackUrl) {
        void auth
          .peekPendingCallbackUrl()
          .then((res) => deliverRawUrl(res?.url))
          .catch(() => {});
      }
      if (app?.addListener) {
        void Promise.resolve(
          app.addListener('appUrlOpen', (ev) => deliverRawUrl(ev?.url))
        ).catch(() => {});
      }
      if (app?.getLaunchUrl) {
        void app
          .getLaunchUrl()
          .then((res) => deliverRawUrl(res?.url))
          .catch(() => {});
      }
    }
  }

  async checkBufferedCallbacks(): Promise<void> {
    if (!isNativeClient() || !this.activeTx) return;
    this.expireTransactionIfDue(this.activeTx);
    if (!this.activeTx) return;
    const platform = getClientPlatform();
    if (platform === 'desktop') {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const buffered = await invoke<{
          listenerId?: number;
          handoff?: string;
          code?: string;
          error?: string;
        } | null>('peek_pending_desktop_oauth_callback', {
          listenerId: this.activeTx.pending.listenerId ?? null,
        });
        if (buffered?.handoff) {
          await this.handleCallback({
            handoff: buffered.handoff,
            code: buffered.code,
            error: buffered.error,
            listenerId: buffered.listenerId,
            sourceMode: 'loopback',
          });
        }
      } catch {
        // ignore
      }
    } else if (platform === 'mobile') {
      const { auth } = getCapacitorPlugins();
      if (auth?.peekPendingCallbackUrl) {
        const res = await auth.peekPendingCallbackUrl().catch(() => null);
        if (res?.url) {
          const parsed = parseNativeOAuthCallbackUrl(res.url);
          if (parsed) await this.handleCallback(parsed);
        }
      }
    }
  }

  private sendBestEffortCancel(pending: PendingNativeOAuth): void {
    void fetch(`${pending.serverUrl}/api/auth/oauth/native/cancel`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-NebulaLoom-Client': 'native',
      },
      body: JSON.stringify({
        handoffId: pending.handoffId,
        codeVerifier: pending.codeVerifier,
      }),
    }).catch(() => {});
  }

  invalidate(
    reason: 'cancelled' | 'server_changed' | 'other_auth' | 'superseded' = 'cancelled'
  ): void {
    const prevInit = this.initializingTx;
    const prevTx = this.activeTx;
    this.generation += 1;
    this.initializingTx = null;
    this.activeTx = null;
    this.clearExpiryTimer();
    this.phase = 'idle';
    this.error = '';
    this.failureKind = reason === 'cancelled' ? 'cancelled' : null;
    this.storageWarning = false;

    if (prevInit) {
      prevInit.controller.abort();
      void this.stopDesktopListener(prevInit.listenerId);
    }
    if (prevTx) {
      prevTx.controller.abort();
      removePersistedPending(prevTx.pending.handoffId);
      void this.stopDesktopListener(prevTx.pending.listenerId);
      if (prevTx.lastCallback) {
        void this.ackNativeCallback(prevTx.lastCallback);
      }
      this.sendBestEffortCancel(prevTx.pending);
    }
    if (prevInit || prevTx) {
      void this.cancelMobileBrowserIfSupported();
    }
    this.emitSnapshot();
  }

  async start(params: {
    provider: OAuthProvider;
    inviteCode?: string;
    orgName?: string;
    createOrg?: boolean;
  }): Promise<void> {
    if (!isNativeClient()) {
      throw new Error('Native OAuth flow is only used inside desktop or mobile clients');
    }
    this.ensureNativeListeners();

    // Synchronously invalidate any prior initializing OR active transaction before starting a new one
    this.invalidate('superseded');
    const myGen = this.generation;

    // Explicitly pin active server profile BEFORE registering initializing transaction
    let activeProfile = getActiveServerProfile();
    if (!activeProfile) {
      const saved = saveServerProfile({
        name: OFFICIAL_CLOUD_SERVER.name,
        url: OFFICIAL_CLOUD_SERVER.url,
      });
      setActiveServerId(saved.id);
      activeProfile = saved;
    }
    const serverId = activeProfile.id;
    const serverUrl = normalizeServerUrl(activeProfile.url);
    if (!serverUrl) {
      this.phase = 'idle';
      this.error = '未配置有效的服务器地址';
      this.failureKind = 'invalid';
      this.emitSnapshot();
      return;
    }

    // Register initializingTx BEFORE the first await so invalidate() aborts in-flight init immediately!
    const initTx: InitializingTransaction = {
      generation: myGen,
      serverId,
      serverUrl,
      controller: new AbortController(),
    };
    this.initializingTx = initTx;
    this.phase = 'initializing';
    this.error = '';
    this.failureKind = null;
    this.storageWarning = false;
    this.emitSnapshot();

    const platform = getClientPlatform();
    const returnMode: 'loopback' | 'deeplink' = platform === 'desktop' ? 'loopback' : 'deeplink';
    let loopbackPort: number | undefined;

    try {
      const { codeVerifier, codeChallenge } = await generatePkcePair();
      if (!this.isInitStillValid(initTx)) return;

      if (returnMode === 'loopback') {
        const { invoke } = await import('@tauri-apps/api/core');
        if (!this.isInitStillValid(initTx)) return;

        const started = await invoke<{ listenerId: number; port: number }>(
          'start_desktop_oauth_loopback'
        );
        if (!this.isInitStillValid(initTx)) {
          void this.stopDesktopListener(started.listenerId);
          return;
        }
        initTx.listenerId = started.listenerId;
        loopbackPort = started.port;
      }

      const { response: initRes, data: initData } = await fetchJsonWithTimeout<{
        ok?: boolean;
        handoffId?: string;
        authorizeUrl?: string;
        expiresInSec?: number;
        exchangeWindowSec?: number;
        error?: string;
      }>(
        `${serverUrl}/api/auth/oauth/native/init`,
        {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-NebulaLoom-Client': 'native',
          },
          body: JSON.stringify({
            provider: params.provider,
            codeChallenge,
            returnMode,
            ...(loopbackPort ? { loopbackPort } : {}),
            ...(params.inviteCode?.trim() ? { inviteCode: params.inviteCode.trim() } : {}),
            ...(params.orgName?.trim() ? { orgName: params.orgName.trim() } : {}),
            createOrg: params.createOrg === false ? false : true,
          }),
        },
        initTx.controller
      );

      if (!this.isInitStillValid(initTx)) {
        void this.stopDesktopListener(initTx.listenerId);
        return;
      }

      if (initRes.status === 404) {
        this.initializingTx = null;
        void this.stopDesktopListener(initTx.listenerId);
        this.phase = 'idle';
        this.error =
          '当前服务端版本暂不支持客户端一键第三方登录回跳，请升级服务端至 v2.10.1+ 或使用邮箱/密码登录';
        this.failureKind = 'invalid';
        this.emitSnapshot();
        return;
      }

      const data = initData ?? {};
      if (!initRes.ok || !data.ok || !data.handoffId || !data.authorizeUrl) {
        this.initializingTx = null;
        void this.stopDesktopListener(initTx.listenerId);
        this.phase = 'idle';
        this.error = data.error || `发起第三方登录失败（HTTP ${initRes.status}）`;
        this.failureKind = initRes.status === 429 || initRes.status >= 500 ? 'retryable' : 'invalid';
        this.emitSnapshot();
        return;
      }

      const validatedAuthorizeUrl = validateNativeAuthorizeUrl(
        data.authorizeUrl,
        serverUrl,
        params.provider,
        data.handoffId
      );

      if (returnMode === 'loopback' && initTx.listenerId) {
        const { invoke } = await import('@tauri-apps/api/core');
        if (!this.isInitStillValid(initTx)) {
          void this.stopDesktopListener(initTx.listenerId);
          return;
        }
        const serverOrigin = new URL(serverUrl).origin;
        const bound = await invoke<boolean>('bind_desktop_oauth_handoff', {
          listenerId: initTx.listenerId,
          handoffId: data.handoffId,
          serverOrigin,
        });
        if (!this.isInitStillValid(initTx)) {
          void this.stopDesktopListener(initTx.listenerId);
          return;
        }
        if (!bound) {
          throw new Error('本机 OAuth 回调监听器已失效，请重新点击登录');
        }
      }

      const now = Date.now();
      const pendingSec = Math.max(60, Number(data.expiresInSec) || 600);
      const exchangeSec = Math.max(60, Number(data.exchangeWindowSec) || 120);
      const pending: PendingNativeOAuth = {
        handoffId: data.handoffId,
        codeVerifier,
        serverId,
        serverUrl,
        provider: params.provider,
        authorizeUrl: validatedAuthorizeUrl,
        returnMode,
        loopbackPort,
        listenerId: initTx.listenerId,
        expiresAt: now + pendingSec * 1000,
        exchangeDeadlineAt: now + (pendingSec + exchangeSec) * 1000,
      };

      const tx: InternalTransaction = {
        generation: myGen,
        pending,
        controller: initTx.controller,
        exchanging: false,
      };
      this.initializingTx = null;
      this.activeTx = tx;
      this.storageWarning = !persistPending(pending);
      this.phase = 'waiting';
      this.error = '';
      this.failureKind = null;
      this.scheduleExpiryTimer(tx);
      this.emitSnapshot();

      try {
        await openOAuthSystemBrowser(pending.authorizeUrl, pending.handoffId);
      } catch (openErr) {
        if (!this.isTxStillValid(tx)) return;
        this.clearExpiryTimer();
        this.activeTx = null;
        removePersistedPending(pending.handoffId);
        void this.stopDesktopListener(pending.listenerId);
        this.sendBestEffortCancel(pending);
        this.phase = 'idle';
        this.failureKind = 'browser_open_failed';
        this.error =
          openErr instanceof Error
            ? openErr.message
            : '无法打开系统浏览器完成登录，请检查系统默认浏览器设置后重试';
        this.emitSnapshot();
      }
    } catch (err) {
      if (!this.isInitStillValid(initTx)) {
        void this.stopDesktopListener(initTx.listenerId);
        return;
      }
      this.initializingTx = null;
      void this.stopDesktopListener(initTx.listenerId);
      this.activeTx = null;
      this.clearExpiryTimer();
      this.phase = 'idle';
      this.failureKind = 'retryable';
      this.error =
        err instanceof Error && err.name === 'AbortError'
          ? '连接服务端超时，请检查网络后重试'
          : err instanceof Error
            ? err.message
            : String(err);
      this.emitSnapshot();
    }
  }

  async reopenBrowser(): Promise<void> {
    const tx = this.activeTx;
    if (!tx || !this.isTxStillValid(tx)) return;
    if (Date.now() >= tx.pending.exchangeDeadlineAt) {
      this.expireTransactionIfDue(tx);
      return;
    }
    try {
      const safeUrl = validateNativeAuthorizeUrl(
        tx.pending.authorizeUrl,
        tx.pending.serverUrl,
        tx.pending.provider,
        tx.pending.handoffId
      );
      await openOAuthSystemBrowser(safeUrl, tx.pending.handoffId);
    } catch (err) {
      if (!this.isTxStillValid(tx)) return;
      this.error = err instanceof Error ? err.message : '无法打开系统浏览器';
      this.failureKind = 'browser_open_failed';
      this.emitSnapshot();
    }
  }

  private finalizeTerminalFailureSync(
    tx: InternalTransaction,
    payload: NativeOAuthCallbackPayload,
    failureKind: NativeOAuthFailureKind,
    errorMsg: string
  ): void {
    this.clearExpiryTimer();
    this.activeTx = null;
    removePersistedPending(tx.pending.handoffId);
    this.phase = 'idle';
    this.failureKind = failureKind;
    this.error = errorMsg;
    void this.stopDesktopListener(tx.pending.listenerId);
    void this.ackNativeCallback(payload);
    this.emitSnapshot();
  }

  async submitManualCode(rawInput: string): Promise<void> {
    const parsed = parseManualNativeOAuthInput(rawInput);
    if (!parsed) {
      this.error = '登录码格式无效，请从浏览器成功页完整复制一次性登录码';
      this.failureKind = 'invalid';
      this.emitSnapshot();
      return;
    }
    const tx = this.activeTx;
    if (!tx || !this.isTxStillValid(tx) || parsed.handoff !== tx.pending.handoffId) {
      this.error = '该登录码与当前登录会话不匹配或已过期，请重新点击登录';
      this.failureKind = 'expired';
      this.emitSnapshot();
      return;
    }
    await this.handleCallback(parsed, { explicitRetry: true });
  }

  async retryLastExchange(): Promise<void> {
    const tx = this.activeTx;
    if (
      this.phase !== 'retryable_error' ||
      !tx ||
      !this.isTxStillValid(tx) ||
      !tx.lastCallback?.code
    ) {
      return;
    }
    if (tx.retryNotBefore && Date.now() < tx.retryNotBefore) {
      const waitSec = Math.max(1, Math.ceil((tx.retryNotBefore - Date.now()) / 1000));
      this.error = `请等待 ${waitSec} 秒后再重试完成登录`;
      this.emitSnapshot();
      return;
    }
    await this.handleCallback(tx.lastCallback, { explicitRetry: true });
  }

  async handleCallback(
    payload: NativeOAuthCallbackPayload,
    options: { explicitRetry?: boolean } = {}
  ): Promise<void> {
    const tx = this.activeTx;
    if (!tx || !this.isTxStillValid(tx)) return;
    if (payload.handoff !== tx.pending.handoffId) return;
    if (this.committedHandoffs.has(payload.handoff)) return;

    // Prevent foreground/event re-delivery from implicitly retrying a retryable_error without user action
    if (this.phase === 'retryable_error' && !options.explicitRetry) {
      return;
    }
    // Enforce server Retry-After cooldown across BOTH Retry button and manual code submit
    if (this.phase === 'retryable_error' && tx.retryNotBefore && Date.now() < tx.retryNotBefore) {
      const waitSec = Math.max(1, Math.ceil((tx.retryNotBefore - Date.now()) / 1000));
      this.error = `请等待 ${waitSec} 秒后再重试完成登录`;
      this.emitSnapshot();
      return;
    }

    // Validate callback channel matches the active transaction mode, port, and listenerId
    if (payload.sourceMode && payload.sourceMode !== 'manual') {
      if (payload.sourceMode !== tx.pending.returnMode) return;
      if (
        payload.sourceMode === 'loopback' &&
        payload.sourcePort &&
        tx.pending.loopbackPort &&
        payload.sourcePort !== tx.pending.loopbackPort
      ) {
        return;
      }
      if (
        payload.sourceMode === 'loopback' &&
        payload.listenerId &&
        tx.pending.listenerId &&
        payload.listenerId !== tx.pending.listenerId
      ) {
        return;
      }
    }

    if (Date.now() >= tx.pending.exchangeDeadlineAt) {
      this.finalizeTerminalFailureSync(
        tx,
        payload,
        'expired',
        '本次第三方登录已超时过期，请重新点击登录'
      );
      return;
    }

    if (tx.exchanging) {
      return;
    }

    if (payload.error || !payload.code) {
      this.finalizeTerminalFailureSync(
        tx,
        payload,
        payload.error === 'cancelled' ? 'cancelled' : 'invalid',
        payload.error === 'cancelled'
          ? '您已取消第三方登录'
          : payload.error || '第三方授权未完成，请重试'
      );
      return;
    }

    tx.exchanging = true;
    tx.lastCallback = payload;
    this.phase = 'exchanging';
    this.error = '';
    this.failureKind = null;
    this.emitSnapshot();

    // NOTE: Do NOT ACK the native callback before exchange settles (preserves crash/WebView-rebuild recovery!)
    try {
      const {
        response: res,
        data: parsedJson,
        parseFailed,
      } = await fetchJsonWithTimeout<{
        ok?: boolean;
        provider?: OAuthProvider;
        userLabel?: string;
        session?: { token?: string };
        retryable?: boolean;
        consumed?: boolean;
        outcomeUnknown?: boolean;
        error?: string;
      }>(
        `${tx.pending.serverUrl}/api/auth/oauth/native/exchange`,
        {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-NebulaLoom-Client': 'native',
          },
          body: JSON.stringify({
            handoffId: tx.pending.handoffId,
            code: payload.code,
            codeVerifier: tx.pending.codeVerifier,
          }),
        },
        tx.controller
      );

      if (!this.isTxStillValid(tx)) {
        return;
      }

      const json = parsedJson ?? {};

      if (!res.ok || parseFailed || !json.ok || !json.session?.token) {
        tx.exchanging = false;
        // ONLY allow retry when server explicitly proves consumed === false on 429 or 503
        const provenUnconsumedRetryable =
          !parseFailed &&
          (res.status === 429 || res.status === 503) &&
          json.retryable === true &&
          json.consumed === false;
        if (provenUnconsumedRetryable) {
          const retryAfterRaw = Number.parseInt(res.headers.get('retry-after') || '', 10);
          const retryAfterSec =
            Number.isFinite(retryAfterRaw) && retryAfterRaw > 0 ? Math.min(retryAfterRaw, 120) : 0;
          tx.retryNotBefore = retryAfterSec > 0 ? Date.now() + retryAfterSec * 1000 : undefined;
          this.phase = 'retryable_error';
          this.failureKind = 'retryable';
          this.error =
            res.status === 429
              ? `请求暂时受限，请${retryAfterSec > 0 ? ` ${retryAfterSec} 秒后` : '稍后'}点击「重试完成登录」`
              : json.error || `服务端暂时繁忙（HTTP ${res.status}），请点击「重试完成登录」`;
          this.emitSnapshot();
          return;
        }

        const isUnknownOutcome =
          parseFailed || json.consumed === true || json.outcomeUnknown === true || res.status >= 500;
        this.finalizeTerminalFailureSync(
          tx,
          payload,
          isUnknownOutcome ? 'delivery_unknown' : 'invalid',
          json.error ||
            (isUnknownOutcome
              ? `无法确认服务端换票结果（HTTP ${res.status}），请重新点击第三方登录`
              : `客户端登录凭证无效或已过期（HTTP ${res.status}），请重新登录`)
        );
        return;
      }

      // Final strict transaction & server-ownership verification BEFORE synchronous commit
      if (!this.isTxStillValid(tx) || this.committedHandoffs.has(tx.pending.handoffId)) {
        return;
      }

      // 1. Reliably persist Session Token FIRST (before marking committed or clearing activeTx!)
      try {
        setActiveServerToken(json.session.token);
      } catch (saveErr) {
        tx.exchanging = false;
        this.finalizeTerminalFailureSync(
          tx,
          payload,
          'delivery_unknown',
          saveErr instanceof Error
            ? `登录凭证保存失败（${saveErr.message}），请检查本机存储后重试`
            : '登录凭证保存失败，请检查本机存储后重试'
        );
        return;
      }

      // 2. Synchronous atomic commit (ZERO await before snapshot/notification so no stale race can interleave!)
      const successEvent: NativeOAuthSuccessEvent = {
        handoffId: tx.pending.handoffId,
        provider: json.provider || tx.pending.provider,
        userLabel: json.userLabel,
      };
      this.committedHandoffs.add(tx.pending.handoffId);
      this.clearExpiryTimer();
      this.activeTx = null;
      removePersistedPending(tx.pending.handoffId);
      this.phase = 'completed';
      this.error = '';
      this.failureKind = null;

      // Fire-and-forget post-commit cleanup scoped strictly to this transaction
      void this.stopDesktopListener(tx.pending.listenerId);
      void this.ackNativeCallback(payload);

      this.emitSnapshot();
      for (const fn of this.authSuccessListeners) {
        try {
          fn(successEvent);
        } catch {
          // ignore listener errors
        }
      }
    } catch (err) {
      if (!this.isTxStillValid(tx)) {
        return;
      }
      // Network interruption or response body read timeout after /exchange was sent -> honest delivery_unknown
      tx.exchanging = false;
      this.finalizeTerminalFailureSync(
        tx,
        payload,
        'delivery_unknown',
        err instanceof Error && err.name === 'AbortError'
          ? '登录换票请求超时，无法确认服务端是否已完成处理，请重新点击登录'
          : '网络中断导致无法确认登录换票结果，请重新点击第三方登录'
      );
    }
  }
}

export const nativeOAuthCoordinator = new NativeOAuthCoordinator();
