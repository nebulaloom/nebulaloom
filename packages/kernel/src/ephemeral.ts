import { createConnection, type Socket } from 'node:net';
import { encodeRespCommand } from './event-bus.js';

export interface EphemeralStore {
  readonly driverName: 'memory' | 'redis';
  init(): Promise<void>;
  hset(bucket: string, field: string, value: unknown, ttlMs: number): Promise<void>;
  hdel(bucket: string, field: string): Promise<void>;
  hgetall<T = unknown>(bucket: string): Promise<Record<string, T>>;
  del(bucket: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * Zero-dependency single-node Ephemeral TTL Store (default for single-box deployments).
 * Holds short-lived presence, heartbeats, and transient collaborative state with strict TTL expiry.
 */
export class InMemoryEphemeralStore implements EphemeralStore {
  readonly driverName = 'memory' as const;
  private readonly buckets = new Map<string, Map<string, { value: unknown; expiresAt: number }>>();

  async init(): Promise<void> {}

  async hset(bucket: string, field: string, value: unknown, ttlMs: number): Promise<void> {
    let map = this.buckets.get(bucket);
    if (!map) {
      map = new Map();
      this.buckets.set(bucket, map);
    }
    map.set(field, { value, expiresAt: Date.now() + Math.max(1, ttlMs) });
  }

  async hdel(bucket: string, field: string): Promise<void> {
    const map = this.buckets.get(bucket);
    if (!map) return;
    map.delete(field);
    if (map.size === 0) {
      this.buckets.delete(bucket);
    }
  }

  async hgetall<T = unknown>(bucket: string): Promise<Record<string, T>> {
    const map = this.buckets.get(bucket);
    if (!map) return {};
    const now = Date.now();
    const out: Record<string, T> = {};
    for (const [k, entry] of map.entries()) {
      if (entry.expiresAt <= now) {
        map.delete(k);
      } else {
        out[k] = entry.value as T;
      }
    }
    if (map.size === 0) {
      this.buckets.delete(bucket);
    }
    return out;
  }

  async del(bucket: string): Promise<void> {
    this.buckets.delete(bucket);
  }

  async close(): Promise<void> {
    this.buckets.clear();
  }
}

type RespValue = string | number | null | RespValue[] | Error;

function tryParseRespFrame(buf: Buffer, offset = 0): { value: RespValue; nextOffset: number } | null {
  if (offset >= buf.length) return null;
  const prefix = String.fromCharCode(buf[offset]!);
  const crlf = buf.indexOf('\r\n', offset);
  if (crlf === -1) return null;

  if (prefix === '+') {
    return { value: buf.subarray(offset + 1, crlf).toString('utf8'), nextOffset: crlf + 2 };
  }
  if (prefix === '-') {
    return {
      value: new Error(buf.subarray(offset + 1, crlf).toString('utf8')),
      nextOffset: crlf + 2,
    };
  }
  if (prefix === ':') {
    return { value: Number(buf.subarray(offset + 1, crlf).toString('utf8')), nextOffset: crlf + 2 };
  }
  if (prefix === '$') {
    const len = Number(buf.subarray(offset + 1, crlf).toString('utf8'));
    if (len < 0) return { value: null, nextOffset: crlf + 2 };
    const end = crlf + 2 + len;
    if (buf.length < end + 2) return null;
    return { value: buf.subarray(crlf + 2, end).toString('utf8'), nextOffset: end + 2 };
  }
  if (prefix === '*') {
    const count = Number(buf.subarray(offset + 1, crlf).toString('utf8'));
    if (count < 0) return { value: null, nextOffset: crlf + 2 };
    let cursor = crlf + 2;
    const items: RespValue[] = [];
    for (let i = 0; i < count; i++) {
      const parsed = tryParseRespFrame(buf, cursor);
      if (!parsed) return null;
      items.push(parsed.value);
      cursor = parsed.nextOffset;
    }
    return { value: items, nextOffset: cursor };
  }
  return null;
}

/**
 * Multi-Node Redis Ephemeral TTL Store (zero external dependencies, pure RESP2 over node:net).
 * Shares doc collaborator presence & active meeting participants across horizontally scaled NebulaLoom nodes,
 * gracefully degrading to in-memory storage if Redis temporarily disconnects.
 */
export class RedisEphemeralStore implements EphemeralStore {
  readonly driverName = 'redis' as const;
  private readonly host: string;
  private readonly port: number;
  private readonly password?: string;
  private readonly keyPrefix: string;
  private readonly fallback = new InMemoryEphemeralStore();
  private socket: Socket | null = null;
  private rxBuf: Buffer = Buffer.alloc(0);
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private pending: Array<{
    resolve: (v: RespValue) => void;
    reject: (e: Error) => void;
  }> = [];

  constructor(redisUrl: string, keyPrefix = 'nebulaloom:eph:') {
    const parsed = new URL(redisUrl);
    this.host = parsed.hostname || '127.0.0.1';
    this.port = Number(parsed.port || 6379);
    this.password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
    this.keyPrefix = keyPrefix;
  }

  private fullKey(bucket: string): string {
    return `${this.keyPrefix}${bucket}`;
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const delayMs = Math.min(30_000, 1_000 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 6);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) return;
      void this.connectOnce().catch(() => {
        this.scheduleReconnect();
      });
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async connectOnce(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const sock = createConnection({ host: this.host, port: this.port });
      const onError = (err: Error) => {
        sock.destroy();
        reject(err);
      };
      sock.once('error', onError);
      sock.once('connect', () => {
        sock.off('error', onError);
        sock.setKeepAlive(true, 30_000);
        if (this.closed) {
          sock.destroy();
          resolve();
          return;
        }
        this.socket = sock;
        this.rxBuf = Buffer.alloc(0);
        this.reconnectAttempts = 0;
        sock.on('data', (chunk: Buffer) => {
          this.rxBuf = Buffer.concat([this.rxBuf, chunk]);
          while (this.pending.length > 0) {
            const parsed = tryParseRespFrame(this.rxBuf, 0);
            if (!parsed) break;
            this.rxBuf = this.rxBuf.subarray(parsed.nextOffset);
            const waiter = this.pending.shift()!;
            if (parsed.value instanceof Error) {
              waiter.reject(parsed.value);
            } else {
              waiter.resolve(parsed.value);
            }
          }
        });
        sock.on('close', () => {
          if (this.socket === sock) this.socket = null;
          while (this.pending.length > 0) {
            this.pending.shift()!.reject(new Error('Redis ephemeral socket closed'));
          }
          this.scheduleReconnect();
        });
        sock.on('error', () => {
          // Handled by close/fallback
        });
        resolve();
      });
    });

    if (this.password && !this.closed) {
      await this.sendCommand(['AUTH', this.password]);
    }
  }

  async init(): Promise<void> {
    this.closed = false;
    await this.connectOnce();
  }

  private sendCommand(args: string[]): Promise<RespValue> {
    const sock = this.socket;
    if (!sock || sock.destroyed) {
      return Promise.reject(new Error('Redis ephemeral connection unavailable'));
    }
    return new Promise<RespValue>((resolve, reject) => {
      this.pending.push({ resolve, reject });
      sock.write(encodeRespCommand(args));
    });
  }

  async hset(bucket: string, field: string, value: unknown, ttlMs: number): Promise<void> {
    const wrapped = JSON.stringify({ v: value, exp: Date.now() + Math.max(1, ttlMs) });
    try {
      const key = this.fullKey(bucket);
      await this.sendCommand(['HSET', key, field, wrapped]);
      await this.sendCommand(['PEXPIRE', key, String(Math.max(ttlMs, 1000))]);
    } catch {
      await this.fallback.hset(bucket, field, value, ttlMs);
    }
  }

  async hdel(bucket: string, field: string): Promise<void> {
    try {
      await this.sendCommand(['HDEL', this.fullKey(bucket), field]);
    } catch {
      await this.fallback.hdel(bucket, field);
    }
  }

  async hgetall<T = unknown>(bucket: string): Promise<Record<string, T>> {
    try {
      const res = await this.sendCommand(['HGETALL', this.fullKey(bucket)]);
      if (!Array.isArray(res)) return {};
      const now = Date.now();
      const out: Record<string, T> = {};
      const expiredFields: string[] = [];
      for (let i = 0; i + 1 < res.length; i += 2) {
        const field = String(res[i] ?? '');
        const raw = typeof res[i + 1] === 'string' ? (res[i + 1] as string) : '';
        try {
          const parsed = JSON.parse(raw) as { v: T; exp: number };
          if (parsed.exp <= now) {
            expiredFields.push(field);
          } else {
            out[field] = parsed.v;
          }
        } catch {
          expiredFields.push(field);
        }
      }
      if (expiredFields.length > 0) {
        void this.sendCommand(['HDEL', this.fullKey(bucket), ...expiredFields]).catch(() => {});
      }
      return out;
    } catch {
      return this.fallback.hgetall<T>(bucket);
    }
  }

  async del(bucket: string): Promise<void> {
    try {
      await this.sendCommand(['DEL', this.fullKey(bucket)]);
    } catch {
      await this.fallback.del(bucket);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket && !this.socket.destroyed) {
      try {
        this.socket.write(encodeRespCommand(['QUIT']));
      } catch {
        // ignore
      }
      this.socket.destroy();
    }
    this.socket = null;
    await this.fallback.close();
  }
}
