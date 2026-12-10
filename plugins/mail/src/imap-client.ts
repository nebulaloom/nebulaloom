import net from 'node:net';
import tls from 'node:tls';

export interface ImapConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  timeoutMs?: number;
}

export interface ImapFetchedMessage {
  uid: string;
  subject: string;
  fromAddress: string;
  fromName: string;
  toAddresses: string[];
  dateIso: string;
  textBody: string;
}

function escapeImapQuoted(val: string): string {
  return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function decodeMimeWord(raw: string): string {
  return raw.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_m, _charset, enc: string, text: string) => {
    try {
      if (enc.toUpperCase() === 'B') {
        return Buffer.from(text, 'base64').toString('utf8');
      }
      const qp = text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_h, hex: string) =>
        String.fromCharCode(parseInt(hex, 16))
      );
      return Buffer.from(qp, 'latin1').toString('utf8');
    } catch {
      return text;
    }
  });
}

function parseAddressHeader(raw: string): { address: string; name: string } {
  const decoded = decodeMimeWord(raw).trim();
  const angle = decoded.match(/^(.*)<([^>]+)>/);
  if (angle) {
    const name = angle[1]!.replace(/^["'\s]+|["'\s]+$/g, '');
    const address = angle[2]!.trim();
    return { address, name: name || address };
  }
  return { address: decoded, name: decoded };
}

function extractHeader(rawHeaders: string, name: string): string {
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, ' ');
  const re = new RegExp(`^${name}:\\s*(.*)$`, 'im');
  const m = unfolded.match(re);
  return m ? decodeMimeWord(m[1]!.trim()) : '';
}

function runImapSession<T>(
  cfg: ImapConfig,
  fn: (sendCmd: (cmd: string) => Promise<string>) => Promise<T>
): Promise<T> {
  const timeoutMs = cfg.timeoutMs ?? 12_000;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let buffer = '';
    let tagSeq = 0;
    let pending: {
      tag: string | null;
      resolve: (data: string) => void;
      reject: (err: Error) => void;
    } | null = null;

    const finish = (err: Error | null, result?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(result as T);
    };

    const socket = cfg.secure
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host, timeout: timeoutMs })
      : net.connect({ host: cfg.host, port: cfg.port, timeout: timeoutMs });

    const timer = setTimeout(() => {
      finish(new Error(`IMAP 连接超时 (${timeoutMs}ms)`));
    }, timeoutMs);

    const checkPending = () => {
      if (!pending) return;
      if (pending.tag === null) {
        const nl = buffer.indexOf('\r\n');
        if (nl >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 2);
          const cur = pending;
          pending = null;
          if (/^\* (OK|PREAUTH)/i.test(line)) cur.resolve(line);
          else cur.reject(new Error(`IMAP 服务端问候异常: ${line}`));
        }
        return;
      }
      const markerRe = new RegExp(`(^|\\r\\n)${pending.tag} (OK|NO|BAD)[^\\r\\n]*\\r\\n`, 'i');
      const m = markerRe.exec(buffer);
      if (m) {
        const endIdx = m.index + m[0].length;
        const response = buffer.slice(0, endIdx);
        buffer = buffer.slice(endIdx);
        const status = m[2]!.toUpperCase();
        const cur = pending;
        pending = null;
        if (status === 'OK') cur.resolve(response);
        else cur.reject(new Error(`IMAP 命令失败 (${status}): ${m[0].trim()}`));
      }
    };

    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      checkPending();
    });
    socket.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
    socket.on('close', () => {
      if (!settled) finish(new Error('IMAP 连接意外断开'));
    });

    const waitGreeting = () =>
      new Promise<string>((res, rej) => {
        pending = { tag: null, resolve: res, reject: rej };
        checkPending();
      });

    const sendCmd = (cmd: string) =>
      new Promise<string>((res, rej) => {
        const tag = `A${String(++tagSeq).padStart(4, '0')}`;
        pending = { tag, resolve: res, reject: rej };
        socket.write(`${tag} ${cmd}\r\n`);
        checkPending();
      });

    const startEvent = cfg.secure ? 'secureConnect' : 'connect';
    socket.once(startEvent, () => {
      void (async () => {
        try {
          await waitGreeting();
          await sendCmd(`LOGIN ${escapeImapQuoted(cfg.username)} ${escapeImapQuoted(cfg.password)}`);
          const out = await fn(sendCmd);
          await sendCmd('LOGOUT').catch(() => {});
          finish(null, out);
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      })();
    });
  });
}

export async function testImapConnection(cfg: ImapConfig): Promise<{ ok: boolean; mailboxCount: number }> {
  return runImapSession(cfg, async (sendCmd) => {
    const sel = await sendCmd('SELECT INBOX');
    const existsMatch = sel.match(/\*\s+(\d+)\s+EXISTS/i);
    return { ok: true, mailboxCount: existsMatch ? Number(existsMatch[1]) : 0 };
  });
}

export async function fetchRecentImapInbox(
  cfg: ImapConfig,
  limit = 15
): Promise<ImapFetchedMessage[]> {
  return runImapSession(cfg, async (sendCmd) => {
    const sel = await sendCmd('SELECT INBOX');
    const existsMatch = sel.match(/\*\s+(\d+)\s+EXISTS/i);
    const total = existsMatch ? Number(existsMatch[1]) : 0;
    if (total <= 0) return [];

    const startSeq = Math.max(1, total - Math.min(30, limit) + 1);
    const results: ImapFetchedMessage[] = [];
    for (let seq = total; seq >= startSeq; seq--) {
      try {
        const raw = await sendCmd(
          `FETCH ${seq} (UID BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID)] BODY.PEEK[TEXT]<0.4096>)`
        );
        const uidMatch = raw.match(/UID\s+(\d+)/i);
        const uid = uidMatch ? `imap:${uidMatch[1]}` : `imap:seq_${seq}`;
        const headerBlockMatch = raw.match(/BODY\[HEADER\.FIELDS[^\]]*\]\s*\{\d+\}\r\n([\s\S]*?)\r\n\r\n/i);
        const headers = headerBlockMatch ? headerBlockMatch[1]! : raw;
        const bodyBlockMatch = raw.match(/BODY\[TEXT\](?:<\d+>)?\s*\{\d+\}\r\n([\s\S]*?)(?:\r\n\)\r\n|\r\nA\d{4}\s+OK)/i);
        const rawBody = bodyBlockMatch ? bodyBlockMatch[1]!.trim() : '';

        const subject = extractHeader(headers, 'Subject') || '(无主题)';
        const fromParsed = parseAddressHeader(extractHeader(headers, 'From'));
        const toRaw = extractHeader(headers, 'To');
        const toAddresses = toRaw
          ? toRaw
              .split(',')
              .map((s) => parseAddressHeader(s).address)
              .filter(Boolean)
          : [cfg.username];
        const dateRaw = extractHeader(headers, 'Date');
        const parsedDate = dateRaw ? new Date(dateRaw) : new Date();
        const dateIso = Number.isNaN(parsedDate.getTime())
          ? new Date().toISOString()
          : parsedDate.toISOString();

        const cleanBody = rawBody
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s{3,}/g, '\n\n')
          .trim()
          .slice(0, 4000);

        results.push({
          uid,
          subject,
          fromAddress: fromParsed.address || 'unknown@external',
          fromName: fromParsed.name || fromParsed.address || 'External Sender',
          toAddresses,
          dateIso,
          textBody: cleanBody || subject,
        });
      } catch {
        // Skip malformed individual message while preserving other synced mail
      }
    }
    return results;
  });
}
