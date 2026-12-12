import { createConnection, type Socket } from 'node:net';
import type { RealtimeEvent } from '@nebulaloom/protocol';

export type RealtimeEventListener = (event: RealtimeEvent) => void;

export interface RealtimeEventBus {
  readonly driverName: 'memory' | 'redis';
  init(): Promise<void>;
  publish(event: RealtimeEvent): Promise<void> | void;
  subscribe(listener: RealtimeEventListener): () => void;
  close(): Promise<void>;
}

/** Zero-dependency single-node Event Bus (default for personal / single-server deployment) */
export class InMemoryEventBus implements RealtimeEventBus {
  readonly driverName = 'memory' as const;
  private readonly listeners = new Set<RealtimeEventListener>();

  async init(): Promise<void> {}

  publish(event: RealtimeEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  subscribe(listener: RealtimeEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    this.listeners.clear();
  }
}

/** Encodes a Redis RESP2 command array */
export function encodeRespCommand(args: string[]): string {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const bytes = Buffer.byteLength(arg, 'utf8');
    out += `$${bytes}\r\n${arg}\r\n`;
  }
  return out;
}

/** Parses complete RESP2 array frames (specifically Pub/Sub `message` frames) from a TCP stream */
export function extractRespMessages(buffer: string): {
  messages: Array<{ channel: string; payload: string }>;
  remaining: string;
} {
  const messages: Array<{ channel: string; payload: string }> = [];
  let cursor = 0;

  while (cursor < buffer.length) {
    const first = buffer[cursor];
    if (first === '+' || first === '-' || first === ':') {
      const end = buffer.indexOf('\r\n', cursor);
      if (end === -1) break;
      cursor = end + 2;
      continue;
    }
    if (first === '*') {
      const headerEnd = buffer.indexOf('\r\n', cursor);
      if (headerEnd === -1) break;
      const count = Number(buffer.slice(cursor + 1, headerEnd));
      if (!Number.isInteger(count) || count < 0) {
        cursor = headerEnd + 2;
        continue;
      }

      let pos = headerEnd + 2;
      const elements: Array<string | number> = [];
      let incomplete = false;

      for (let i = 0; i < count; i++) {
        if (pos >= buffer.length) {
          incomplete = true;
          break;
        }
        const prefix = buffer[pos];
        if (prefix === '$') {
          const lenEnd = buffer.indexOf('\r\n', pos);
          if (lenEnd === -1) {
            incomplete = true;
            break;
          }
          const byteLen = Number(buffer.slice(pos + 1, lenEnd));
          const dataStart = lenEnd + 2;
          // Use Buffer slicing for exact UTF-8 byte length
          const remainingBuf = Buffer.from(buffer.slice(dataStart), 'utf8');
          if (remainingBuf.length < byteLen + 2) {
            incomplete = true;
            break;
          }
          const value = remainingBuf.subarray(0, byteLen).toString('utf8');
          elements.push(value);
          pos = dataStart + value.length + 2;
        } else if (prefix === ':') {
          const lineEnd = buffer.indexOf('\r\n', pos);
          if (lineEnd === -1) {
            incomplete = true;
            break;
          }
          elements.push(Number(buffer.slice(pos + 1, lineEnd)));
          pos = lineEnd + 2;
        } else {
          const lineEnd = buffer.indexOf('\r\n', pos);
          if (lineEnd === -1) {
            incomplete = true;
            break;
          }
          elements.push(buffer.slice(pos + 1, lineEnd));
          pos = lineEnd + 2;
        }
      }

      if (incomplete) break;

      if (
        elements[0] === 'message' &&
        typeof elements[1] === 'string' &&
        typeof elements[2] === 'string'
      ) {
        messages.push({ channel: elements[1], payload: elements[2] });
      }
      cursor = pos;
      continue;
    }
    // Skip unexpected byte to prevent stall
    cursor++;
  }

  return { messages, remaining: buffer.slice(cursor) };
}

/**
 * Multi-Node Enterprise Redis Pub/Sub Event Bus (zero external dependencies, pure RESP2 over node:net).
 * Broadcasts realtime events across horizontally scaled NebulaLoom server replicas.
 */
export class RedisPubSubEventBus implements RealtimeEventBus {
  readonly driverName = 'redis' as const;
  private readonly host: string;
  private readonly port: number;
  private readonly password?: string;
  private readonly channel: string;
  private readonly listeners = new Set<RealtimeEventListener>();

  private pubSocket: Socket | null = null;
  private subSocket: Socket | null = null;
  private subBuffer = '';
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;

  constructor(redisUrl: string, channel = 'nebulaloom:realtime:events') {
    const parsed = new URL(redisUrl);
    this.host = parsed.hostname || '127.0.0.1';
    this.port = Number(parsed.port || 6379);
    this.password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
    this.channel = channel;
  }

  private connectSocket(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const sock = createConnection({ host: this.host, port: this.port });
      const onError = (err: Error) => {
        sock.destroy();
        reject(err);
      };
      sock.once('error', onError);
      sock.once('connect', () => {
        sock.off('error', onError);
        sock.setKeepAlive(true, 30_000);
        if (this.password) {
          sock.write(encodeRespCommand(['AUTH', this.password]));
        }
        resolve(sock);
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const delayMs = Math.min(30_000, 1_000 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 6);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) return;
      void this.connectBoth().catch(() => {
        this.scheduleReconnect();
      });
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async connectBoth(): Promise<void> {
    const [pub, sub] = await Promise.all([this.connectSocket(), this.connectSocket()]);
    if (this.closed) {
      pub.destroy();
      sub.destroy();
      return;
    }
    this.pubSocket?.destroy();
    this.subSocket?.destroy();
    this.pubSocket = pub;
    this.subSocket = sub;
    this.subBuffer = '';
    this.reconnectAttempts = 0;

    pub.on('error', () => {
      // Handled on close
    });
    pub.on('close', () => {
      if (this.pubSocket === pub) this.pubSocket = null;
      this.scheduleReconnect();
    });

    sub.on('error', () => {
      // Handled on close
    });
    sub.on('close', () => {
      if (this.subSocket === sub) this.subSocket = null;
      this.scheduleReconnect();
    });

    sub.on('data', (chunk: Buffer) => {
      this.subBuffer += chunk.toString('utf8');
      const { messages, remaining } = extractRespMessages(this.subBuffer);
      this.subBuffer = remaining;
      for (const msg of messages) {
        if (msg.channel !== this.channel) continue;
        try {
          const event = JSON.parse(msg.payload) as RealtimeEvent;
          for (const fn of this.listeners) {
            try {
              fn(event);
            } catch {
              // Isolate listener failure
            }
          }
        } catch {
          // Ignore malformed event JSON
        }
      }
    });

    sub.write(encodeRespCommand(['SUBSCRIBE', this.channel]));
  }

  async init(): Promise<void> {
    this.closed = false;
    await this.connectBoth();
  }

  async publish(event: RealtimeEvent): Promise<void> {
    if (!this.pubSocket || this.pubSocket.destroyed) {
      this.scheduleReconnect();
      for (const fn of this.listeners) {
        try {
          fn(event);
        } catch {
          // ignore
        }
      }
      return;
    }
    const payload = JSON.stringify(event);
    await new Promise<void>((resolve, reject) => {
      this.pubSocket!.write(encodeRespCommand(['PUBLISH', this.channel, payload]), (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  subscribe(listener: RealtimeEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.listeners.clear();
    this.pubSocket?.destroy();
    this.subSocket?.destroy();
    this.pubSocket = null;
    this.subSocket = null;
  }
}
