export interface NetworkBindingCheckInput {
  host: string;
  authMode: 'local-single-user' | 'multi-user';
  bootstrapToken?: string;
  allowUnsafePublicNoAuth?: boolean;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * Layer 1 Secure-by-Default Guard:
 * Refuses to bind onto public/LAN interfaces (e.g. 0.0.0.0) when running in
 * unauthenticated single-user mode unless explicitly protected or overridden.
 */
export function assertSafeNetworkBinding(input: NetworkBindingCheckInput): void {
  const normalizedHost = input.host.trim().toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(normalizedHost);

  if (isLoopback) {
    return;
  }

  if (input.authMode === 'multi-user') {
    return;
  }

  if (input.bootstrapToken && input.bootstrapToken.length >= 16) {
    return;
  }

  if (input.allowUnsafePublicNoAuth) {
    return;
  }

  const err = new Error(
    `[Secure-by-Default Guard] Refusing to bind "${input.host}" without an active auth plugin or NEBULALOOM_BOOTSTRAP_TOKEN. ` +
      `Either bind to 127.0.0.1 for personal use, enable an auth plugin (e.g. official.auth-org), ` +
      `or configure a 16+ char NEBULALOOM_BOOTSTRAP_TOKEN.`
  );
  err.name = 'UnsafeNetworkBindingError';
  throw err;
}
