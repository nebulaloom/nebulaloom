import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { createConnection, createServer, type Server as NetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { LocalPasswordResetInput, LocalPasswordResetResult } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';
import { sha256Hex } from '@nebulaloom/security';

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%^&*-_=+';
const ALL_CHARS = UPPER + LOWER + DIGITS + SYMBOLS;

function randomCharFrom(charset: string): string {
  const limit = 256 - (256 % charset.length);
  while (true) {
    const b = randomBytes(1)[0]!;
    if (b < limit) return charset[b % charset.length]!;
  }
}

/**
 * Generates a cryptographically strong random recovery password with unbiased
 * rejection sampling and guaranteed mixed character classes.
 */
export function generateStrongRecoveryPassword(length = 20): string {
  const targetLen = Math.max(12, Math.min(64, Math.floor(length)));
  const chars: string[] = [
    randomCharFrom(UPPER),
    randomCharFrom(UPPER),
    randomCharFrom(LOWER),
    randomCharFrom(LOWER),
    randomCharFrom(DIGITS),
    randomCharFrom(DIGITS),
    randomCharFrom(SYMBOLS),
    randomCharFrom(SYMBOLS),
  ];
  while (chars.length < targetLen) {
    chars.push(randomCharFrom(ALL_CHARS));
  }
  // Cryptographic Fisher-Yates shuffle
  for (let i = chars.length - 1; i > 0; i--) {
    const limit = 256 - (256 % (i + 1));
    let r = 0;
    while (true) {
      const b = randomBytes(1)[0]!;
      if (b < limit) {
        r = b % (i + 1);
        break;
      }
    }
    const tmp = chars[i]!;
    chars[i] = chars[r]!;
    chars[r] = tmp;
  }
  return chars.join('');
}

/**
 * Computes the container-local / host-local Unix domain socket path used by the
 * `reset-password` CLI to communicate with a live running NebulaLoom process
 * without hitting PGlite single-writer lock conflicts or exposing any network port.
 */
export function resolveLocalAdminSocketPath(dataDir?: string, explicitPath?: string): string {
  const override = (explicitPath ?? process.env.NEBULALOOM_LOCAL_ADMIN_SOCK ?? '').trim();
  if (override) return override;
  const resolvedDataDir = dataDir ? resolve(dataDir) : '';
  if (resolvedDataDir) {
    const candidate = join(dirname(resolvedDataDir), '.local-admin.sock');
    // Keep Unix socket path strictly under macOS/Linux sun_path limit (104 bytes)
    if (candidate.length <= 96) {
      return candidate;
    }
    return join(tmpdir(), `nl-admin-${sha256Hex(resolvedDataDir).slice(0, 12)}.sock`);
  }
  return join(tmpdir(), 'nebulaloom-local-admin.sock');
}

export async function applyStartupAdminPasswordReset(
  kernel: NebulaLoomKernel,
  options?: {
    resetAdminPassword?: string;
    resetAdminUsername?: string;
    silent?: boolean;
  }
): Promise<LocalPasswordResetResult | null> {
  const rawPassword =
    options?.resetAdminPassword !== undefined
      ? options.resetAdminPassword
      : (process.env.NEBULALOOM_RESET_ADMIN_PASSWORD ?? '');
  if (!rawPassword) return null;

  const rawUsername = (
    options?.resetAdminUsername !== undefined
      ? options.resetAdminUsername
      : (process.env.NEBULALOOM_RESET_ADMIN_USERNAME ?? '')
  ).trim();

  const idp = kernel.getIdentityProvider();
  if (!idp.resetPasswordLocal) {
    if (!options?.silent) {
      console.warn(
        '[NebulaLoom Recovery] NEBULALOOM_RESET_ADMIN_PASSWORD is set, but multi-user auth plugin (official.auth-org) is not enabled.'
      );
    }
    return null;
  }

  // Non-reversible fingerprint so the same env value applies strictly ONCE (one-shot flag)
  const oneShotKey = `env_admin_reset:${sha256Hex(`${(rawUsername || 'admin').toLowerCase()}:${rawPassword}`)}`;
  const result = await idp.resetPasswordLocal({
    username: rawUsername || undefined,
    resolveDefaultAdmin: !rawUsername,
    newPassword: rawPassword,
    forceChangePassword: true,
    source: 'env',
    oneShotKey,
  });

  if (!options?.silent) {
    if (result.applied) {
      console.warn(
        `[NebulaLoom Recovery] One-shot password reset APPLIED for @${result.username} (revoked ${result.revokedSessionCount} active session(s), mustChangePassword=true, audit recorded). Please unset NEBULALOOM_RESET_ADMIN_PASSWORD from your environment.`
      );
    } else if (result.alreadyConsumed) {
      console.info(
        `[NebulaLoom Recovery] NEBULALOOM_RESET_ADMIN_PASSWORD was already consumed earlier for @${result.username} (skipped). You can safely remove it from your environment.`
      );
    } else {
      console.warn(
        `[NebulaLoom Recovery] NEBULALOOM_RESET_ADMIN_PASSWORD skipped (${result.reason ?? 'no matching account'}).`
      );
    }
  }
  return result;
}

export interface LocalAdminSocketHandle {
  socketPath: string;
  close: () => Promise<void>;
}

interface LocalAdminRequest {
  action: 'reset_password';
  username: string;
  newPassword: string;
  forceChangePassword?: boolean;
}

interface LocalAdminResponse {
  ok: boolean;
  result?: LocalPasswordResetResult;
  error?: string;
}

/**
 * Starts a local-only `0600` Unix domain socket server inside the container/host.
 * Never binds to any TCP/UDP network interface, so remote callers cannot reach it.
 */
export async function startLocalAdminSocketServer(options: {
  socketPath: string;
  onResetPassword: (input: LocalPasswordResetInput) => Promise<LocalPasswordResetResult>;
}): Promise<LocalAdminSocketHandle> {
  const { socketPath, onResetPassword } = options;
  if (existsSync(socketPath)) {
    try {
      unlinkSync(socketPath);
    } catch {
      // ignore stale cleanup errors
    }
  }

  const server: NetServer = createServer((socket) => {
    let buffer = '';
    socket.setTimeout(10_000);
    socket.on('timeout', () => {
      socket.destroy();
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (buffer.length > 32 * 1024) {
        socket.end(JSON.stringify({ ok: false, error: 'Payload too large' }) + '\n');
        return;
      }
      const newlineIdx = buffer.indexOf('\n');
      if (newlineIdx === -1) return;
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = '';
      void (async () => {
        try {
          const req = JSON.parse(line) as LocalAdminRequest;
          if (req.action !== 'reset_password') {
            socket.end(JSON.stringify({ ok: false, error: 'Unsupported local admin action' }) + '\n');
            return;
          }
          const result = await onResetPassword({
            username: req.username,
            newPassword: req.newPassword,
            forceChangePassword: req.forceChangePassword ?? true,
            source: 'cli',
          });
          socket.end(JSON.stringify({ ok: true, result } satisfies LocalAdminResponse) + '\n');
        } catch (err) {
          socket.end(
            JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            } satisfies LocalAdminResponse) + '\n'
          );
        }
      })();
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(socketPath, () => {
      server.removeListener('error', rejectListen);
      try {
        chmodSync(socketPath, 0o600);
      } catch {
        // best effort on platforms supporting POSIX permissions
      }
      resolveListen();
    });
  });

  return {
    socketPath,
    close: async () => {
      await new Promise<void>((res) => server.close(() => res()));
      if (existsSync(socketPath)) {
        try {
          unlinkSync(socketPath);
        } catch {
          // ignore
        }
      }
    },
  };
}

/**
 * Attempts to send a local password reset request to an actively running server via its
 * `0600` Unix domain socket. Returns `null` when no local server is listening.
 */
export async function invokeLocalAdminSocketReset(
  socketPath: string,
  req: Omit<LocalAdminRequest, 'action'>
): Promise<LocalAdminResponse | null> {
  if (!existsSync(socketPath)) return null;
  return new Promise<LocalAdminResponse | null>((resolveReq, rejectReq) => {
    let settled = false;
    let raw = '';
    const socket = createConnection({ path: socketPath });
    socket.setTimeout(8_000);

    socket.once('connect', () => {
      socket.write(`${JSON.stringify({ action: 'reset_password', ...req } satisfies LocalAdminRequest)}\n`);
    });
    socket.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    socket.once('end', () => {
      if (settled) return;
      settled = true;
      try {
        resolveReq(JSON.parse(raw.trim()) as LocalAdminResponse);
      } catch {
        rejectReq(new Error('Invalid response from local admin socket'));
      }
    });
    socket.once('timeout', () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      rejectReq(new Error('Timed out waiting for local NebulaLoom server'));
    });
    socket.once('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') {
        resolveReq(null);
        return;
      }
      rejectReq(err);
    });
  });
}
