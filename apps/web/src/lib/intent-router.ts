// Unified Intent Router (v2.5.0)
// Single canonical resolver, persistent pending-intent queue, and idempotency guard
// for all 6 user entry intents: add_contact, join_team, join_project, join_meeting, open_doc, connect_site.

import { parseScan } from './scan';

export type UserIntentKind =
  | 'add_contact'
  | 'join_team'
  | 'join_project'
  | 'join_meeting'
  | 'open_doc'
  | 'connect_site';

interface IntentMeta {
  raw: string;
  idempotencyKey: string;
  createdAt: number;
  expiresAt: number;
  sourceOrigin?: string;
}

export type UserIntent =
  | ({ kind: 'add_contact'; handle: string; domain?: string } & IntentMeta)
  | ({ kind: 'join_team'; invite: string; domain: string } & IntentMeta)
  | ({ kind: 'join_project'; invite: string; domain: string } & IntentMeta)
  | ({ kind: 'join_meeting'; roomId: string; path: string; domain?: string; provider?: 'tytalk' | 'p2p' } & IntentMeta)
  | ({ kind: 'open_doc'; mode: 'public' | 'workspace'; tokenOrDocId: string; path: string; domain?: string } & IntentMeta)
  | ({ kind: 'connect_site'; serverUrl: string; domain: string } & IntentMeta);

const INTENT_TTL_MS = 30 * 60 * 1000; // 30 minutes across login / OAuth / email activation
const DEDUPE_WINDOW_MS = 60 * 1000; // 60 seconds idempotency guard against rapid double clicks
const PENDING_INTENT_PREFIX = 'nebulaloom_pending_intent_v1:';
const RECENT_INTENT_KEY = 'nebulaloom_recent_intents_v1';

const SAFE_ID_RE = /^[a-zA-Z0-9._-]{3,128}$/;
const SAFE_DOC_TOKEN_RE = /^[a-zA-Z0-9._-]{6,160}$/;

function isValidDomainHost(hostPort: string): boolean {
  if (!hostPort || hostPort.length > 259) return false;
  const [host, port, ...extra] = hostPort.split(':');
  if (extra.length > 0 || !host || host.length > 253) return false;
  if (port !== undefined && (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)) {
    return false;
  }
  return host
    .split('.')
    .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function isSafeSiteOrigin(rawUrl: string): { serverUrl: string; domain: string } | null {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    if (!isValidDomainHost(u.host)) return null;
    const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol === 'http:' && !isLocal) return null;
    return { serverUrl: `${u.protocol}//${u.host}`, domain: u.host.toLowerCase() };
  } catch {
    return null;
  }
}

function makeMeta(kind: UserIntentKind, keyPart: string, raw: string, sourceOrigin?: string, nowMs = Date.now()): IntentMeta {
  return {
    raw: raw.trim(),
    idempotencyKey: `${kind}:${keyPart.toLowerCase()}`,
    createdAt: nowMs,
    expiresAt: nowMs + INTENT_TTL_MS,
    ...(sourceOrigin ? { sourceOrigin } : {}),
  };
}

/**
 * Safely resolves any QR payload, pasted invite/card/link, or deep link into a canonical UserIntent.
 * Deliberately strict: never executes or blindly opens arbitrary external URLs.
 */
export function resolveIntentFromInput(
  rawInput: string,
  currentOrigin?: string,
  nowMs = Date.now()
): UserIntent | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 1024) return null;

  // 1. Reuse strict parseScan() for team invites, project invites, and personal contact cards
  const scanned = parseScan(trimmed);
  if (scanned) {
    if (scanned.kind === 'team') {
      return {
        kind: 'join_team',
        invite: scanned.invite,
        domain: scanned.domain,
        ...makeMeta('join_team', scanned.invite, trimmed, currentOrigin, nowMs),
      };
    }
    if (scanned.kind === 'project') {
      return {
        kind: 'join_project',
        invite: scanned.invite,
        domain: scanned.domain,
        ...makeMeta('join_project', scanned.invite, trimmed, currentOrigin, nowMs),
      };
    }
    const atParts = scanned.handle.replace(/^@/, '').split('@');
    return {
      kind: 'add_contact',
      handle: scanned.handle,
      domain: atParts[1] || undefined,
      ...makeMeta('add_contact', scanned.handle, trimmed, currentOrigin, nowMs),
    };
  }

  // 2. Explicit custom deep-link schemes: nebulaloom:// or nl-site://
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('nebulaloom://contact/')) {
    const rawHandle = decodeURIComponent(trimmed.slice('nebulaloom://contact/'.length)).trim();
    const withAt = rawHandle.startsWith('@') ? rawHandle : `@${rawHandle}`;
    const contactScan = parseScan(withAt);
    if (contactScan?.kind === 'contact') {
      const domain = contactScan.handle.replace(/^@/, '').split('@')[1];
      return {
        kind: 'add_contact',
        handle: contactScan.handle,
        domain: domain || undefined,
        ...makeMeta('add_contact', contactScan.handle, trimmed, currentOrigin, nowMs),
      };
    }
    return null;
  }

  if (lower.startsWith('nebulaloom://meet/')) {
    const room = decodeURIComponent(trimmed.slice('nebulaloom://meet/'.length)).split(/[?#]/)[0]?.trim() ?? '';
    if (SAFE_ID_RE.test(room)) {
      return {
        kind: 'join_meeting',
        roomId: room,
        path: `/meet/${encodeURIComponent(room)}`,
        ...makeMeta('join_meeting', room, trimmed, currentOrigin, nowMs),
      };
    }
    return null;
  }

  if (lower.startsWith('nl-site://') || lower.startsWith('nebulaloom://site/')) {
    const rawHost = trimmed.replace(/^(?:nl-site:\/\/|nebulaloom:\/\/site\/)/i, '').split(/[/?#]/)[0]?.trim() ?? '';
    if (isValidDomainHost(rawHost)) {
      const isLocal = rawHost.startsWith('localhost') || rawHost.startsWith('127.0.0.1');
      const serverUrl = `${isLocal ? 'http' : 'https'}://${rawHost.toLowerCase()}`;
      return {
        kind: 'connect_site',
        serverUrl,
        domain: rawHost.toLowerCase(),
        ...makeMeta('connect_site', rawHost, trimmed, currentOrigin, nowMs),
      };
    }
    return null;
  }

  if (lower.startsWith('connect:')) {
    const site = isSafeSiteOrigin(trimmed.slice('connect:'.length));
    if (site) {
      return {
        kind: 'connect_site',
        serverUrl: site.serverUrl,
        domain: site.domain,
        ...makeMeta('connect_site', site.domain, trimmed, currentOrigin, nowMs),
      };
    }
    return null;
  }

  // 3. Relative in-app paths: /meet/:room, /share/doc/:token, /docs?doc=:id
  if (trimmed.startsWith('/')) {
    try {
      const u = new URL(trimmed, currentOrigin || 'https://app.nebulaloom.com');
      return resolveIntentFromUrl(u, trimmed, currentOrigin, nowMs, false);
    } catch {
      return null;
    }
  }

  // 4. Structured HTTP(S) URLs (only known NebulaLoom paths/query intents — never arbitrary URLs)
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      if (!isValidDomainHost(u.host) || u.username || u.password) return null;
      return resolveIntentFromUrl(u, trimmed, currentOrigin, nowMs, true);
    } catch {
      return null;
    }
  }

  return null;
}

function resolveIntentFromUrl(
  u: URL,
  raw: string,
  currentOrigin: string | undefined,
  nowMs: number,
  includeHost: boolean
): UserIntent | null {
  const domain = includeHost ? u.host.toLowerCase() : undefined;

  // Query-based intents
  const addContact = (u.searchParams.get('addContact') || u.searchParams.get('contact') || '').trim();
  if (addContact) {
    const withAt = addContact.startsWith('@') ? addContact : `@${addContact}`;
    const contactScan = parseScan(withAt);
    if (contactScan?.kind === 'contact') {
      const handleDomain = contactScan.handle.replace(/^@/, '').split('@')[1] || domain;
      return {
        kind: 'add_contact',
        handle: contactScan.handle,
        domain: handleDomain,
        ...makeMeta('add_contact', contactScan.handle, raw, currentOrigin, nowMs),
      };
    }
  }

  const connectSiteRaw = (u.searchParams.get('connectSite') || u.searchParams.get('server') || '').trim();
  if (connectSiteRaw) {
    const normalized = /^https?:\/\//i.test(connectSiteRaw) ? connectSiteRaw : `https://${connectSiteRaw}`;
    const site = isSafeSiteOrigin(normalized);
    if (site) {
      return {
        kind: 'connect_site',
        serverUrl: site.serverUrl,
        domain: site.domain,
        ...makeMeta('connect_site', site.domain, raw, currentOrigin, nowMs),
      };
    }
  }

  const projectCode = (u.searchParams.get('projectInvite') || u.searchParams.get('projectCode') || '').trim().toUpperCase();
  if (/^PRJ-[A-Z0-9]{4}-[A-Z0-9]{4}(?:@[A-Z0-9.-]+(?::\d+)?)?$/i.test(projectCode)) {
    const hasAt = projectCode.includes('@');
    const invite = hasAt ? projectCode : domain ? `${projectCode}@${domain}` : projectCode;
    const invDomain = hasAt ? projectCode.split('@')[1]!.toLowerCase() : domain ?? '';
    return {
      kind: 'join_project',
      invite,
      domain: invDomain,
      ...makeMeta('join_project', invite, raw, currentOrigin, nowMs),
    };
  }

  const teamCode = (u.searchParams.get('inviteCode') || u.searchParams.get('fedInvite') || u.searchParams.get('autoFedJoin') || '').trim();
  if (teamCode) {
    const scannedTeam = parseScan(teamCode) ?? (domain ? parseScan(`${teamCode}@${domain}`) : null);
    if (scannedTeam?.kind === 'team') {
      return {
        kind: 'join_team',
        invite: scannedTeam.invite,
        domain: scannedTeam.domain || domain || '',
        ...makeMeta('join_team', scannedTeam.invite, raw, currentOrigin, nowMs),
      };
    }
  }

  // Public shared doc: /share/doc/:token
  const publicDocMatch = /^\/share\/doc\/([^/?#]+)$/.exec(u.pathname);
  if (publicDocMatch) {
    const token = decodeURIComponent(publicDocMatch[1]!).trim();
    if (SAFE_DOC_TOKEN_RE.test(token)) {
      return {
        kind: 'open_doc',
        mode: 'public',
        tokenOrDocId: token,
        path: `/share/doc/${encodeURIComponent(token)}`,
        domain,
        ...makeMeta('open_doc', `public:${token}`, raw, currentOrigin, nowMs),
      };
    }
  }

  // Public/guest meeting: /meet/:roomId or ?meeting=:roomId
  const meetMatch = /^\/meet\/([^/?#]+)$/.exec(u.pathname);
  const queryMeeting = (u.searchParams.get('meeting') || '').trim();
  const roomId = meetMatch ? decodeURIComponent(meetMatch[1]!).trim() : queryMeeting;
  if (roomId && SAFE_ID_RE.test(roomId)) {
    const providerParam = (u.searchParams.get('provider') || '').toLowerCase();
    const provider = providerParam === 'p2p' ? 'p2p' : providerParam === 'tytalk' ? 'tytalk' : undefined;
    const qs = provider ? `?provider=${provider}` : '';
    return {
      kind: 'join_meeting',
      roomId,
      path: `/meet/${encodeURIComponent(roomId)}${qs}`,
      domain,
      provider,
      ...makeMeta('join_meeting', roomId, raw, currentOrigin, nowMs),
    };
  }

  // Workspace doc: /docs?doc=:docId or /docs/:docId or /?doc=:docId
  const docQuery = (u.searchParams.get('doc') || '').trim();
  const docPathMatch = /^\/docs\/([^/?#]+)$/.exec(u.pathname);
  const docId = docQuery || (docPathMatch ? decodeURIComponent(docPathMatch[1]!).trim() : '');
  if (docId && SAFE_ID_RE.test(docId)) {
    return {
      kind: 'open_doc',
      mode: 'workspace',
      tokenOrDocId: docId,
      path: `/docs?doc=${encodeURIComponent(docId)}`,
      domain,
      ...makeMeta('open_doc', `workspace:${docId}`, raw, currentOrigin, nowMs),
    };
  }

  return null;
}

/**
 * Extracts any actionable entry intent from the current browser Location.
 */
export function resolveIntentFromLocation(
  loc?: Pick<Location, 'href' | 'pathname' | 'search' | 'origin'>,
  nowMs = Date.now()
): UserIntent | null {
  const target = loc ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!target) return null;
  if (!target.search && target.pathname === '/') return null;
  try {
    const u = new URL(target.href);
    return resolveIntentFromUrl(u, target.href, target.origin, nowMs, true);
  } catch {
    return null;
  }
}

const TRANSIENT_INTENT_PARAMS = [
  'autoFedJoin',
  'inviteCode',
  'fedInvite',
  'projectInvite',
  'projectCode',
  'addContact',
  'contact',
  'connectSite',
  'meeting',
];

export function stripIntentParamsFromUrl(url: URL): boolean {
  let mutated = false;
  for (const key of TRANSIENT_INTENT_PARAMS) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      mutated = true;
    }
  }
  return mutated;
}

// ==================== Persistent Pending Intent Store & Idempotency Guard ====================

function storageKey(scopeKey: string): string {
  return `${PENDING_INTENT_PREFIX}${scopeKey || 'default'}`;
}

export function savePendingIntent(
  intent: UserIntent | null,
  scopeKey = 'default',
  storages?: { session?: Pick<Storage, 'setItem' | 'removeItem'>; local?: Pick<Storage, 'setItem' | 'removeItem'> }
): void {
  const key = storageKey(scopeKey);
  const sess = storages?.session ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
  const loc = storages?.local ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  for (const store of [sess, loc]) {
    if (!store) continue;
    try {
      if (intent) store.setItem(key, JSON.stringify(intent));
      else store.removeItem(key);
    } catch {
      // ignore quota/private-mode errors
    }
  }
}

export function loadPendingIntent(
  scopeKey = 'default',
  nowMs = Date.now(),
  storages?: { session?: Pick<Storage, 'getItem' | 'removeItem'>; local?: Pick<Storage, 'getItem' | 'removeItem'> }
): UserIntent | null {
  const key = storageKey(scopeKey);
  const sess = storages?.session ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
  const loc = storages?.local ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  for (const store of [sess, loc]) {
    if (!store) continue;
    try {
      const raw = store.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as UserIntent;
      if (!parsed || typeof parsed.kind !== 'string' || typeof parsed.idempotencyKey !== 'string') {
        store.removeItem(key);
        continue;
      }
      if (typeof parsed.expiresAt === 'number' && nowMs > parsed.expiresAt) {
        store.removeItem(key);
        continue;
      }
      return parsed;
    } catch {
      try {
        store.removeItem(key);
      } catch {
        // ignore
      }
    }
  }
  return null;
}

export function clearPendingIntent(
  scopeKey = 'default',
  storages?: { session?: Pick<Storage, 'removeItem'>; local?: Pick<Storage, 'removeItem'> }
): void {
  savePendingIntent(null, scopeKey, {
    session: storages?.session ? { setItem: () => {}, removeItem: storages.session.removeItem.bind(storages.session) } : undefined,
    local: storages?.local ? { setItem: () => {}, removeItem: storages.local.removeItem.bind(storages.local) } : undefined,
  });
}

export function markIntentExecuted(
  idempotencyKey: string,
  nowMs = Date.now(),
  store?: Pick<Storage, 'getItem' | 'setItem'>
): void {
  const s = store ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
  if (!s) return;
  try {
    const map = JSON.parse(s.getItem(RECENT_INTENT_KEY) || '{}') as Record<string, number>;
    for (const [k, ts] of Object.entries(map)) {
      if (nowMs - ts > DEDUPE_WINDOW_MS) delete map[k];
    }
    map[idempotencyKey] = nowMs;
    s.setItem(RECENT_INTENT_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function wasIntentRecentlyExecuted(
  idempotencyKey: string,
  nowMs = Date.now(),
  store?: Pick<Storage, 'getItem'>
): boolean {
  const s = store ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
  if (!s) return false;
  try {
    const map = JSON.parse(s.getItem(RECENT_INTENT_KEY) || '{}') as Record<string, number>;
    const ts = map[idempotencyKey];
    return typeof ts === 'number' && nowMs - ts <= DEDUPE_WINDOW_MS;
  } catch {
    return false;
  }
}

/**
 * Plain-language bilingual description for ordinary users (zero protocol jargon).
 */
export function describeIntentForUser(
  intent: UserIntent,
  l: (zh: string, en: string) => string
): { badge: string; title: string; subtitle: string; actionLabel: string } {
  switch (intent.kind) {
    case 'add_contact':
      return {
        badge: l('添加联系人', 'Add Contact'),
        title: l(`添加好友 ${intent.handle}`, `Connect with ${intent.handle}`),
        subtitle: l('核实对方资料并发送好友申请', 'Verify profile and send a contact request'),
        actionLabel: l('核实并添加', 'Verify & Add'),
      };
    case 'join_team':
      return {
        badge: l('团队邀请', 'Team Invite'),
        title: l('加入受邀团队', 'Join Invited Team'),
        subtitle: intent.domain
          ? l(`来自 ${intent.domain} · 确认后再加入`, `From ${intent.domain} · Preview before joining`)
          : l('先预览团队信息，确认后再加入', 'Preview team details before joining'),
        actionLabel: l('预览并加入团队', 'Preview & Join Team'),
      };
    case 'join_project':
      return {
        badge: l('项目邀请', 'Project Invite'),
        title: l('加入协作项目', 'Join Collaboration Project'),
        subtitle: intent.domain
          ? l(`来自 ${intent.domain} · 仅访问本项目内资料`, `From ${intent.domain} · Scoped strictly to this project`)
          : l('先预览项目信息，确认后再加入', 'Preview project details before joining'),
        actionLabel: l('预览并加入项目', 'Preview & Join Project'),
      };
    case 'join_meeting':
      return {
        badge: l('加入会议', 'Join Meeting'),
        title: l(`进入会议室 ${intent.roomId}`, `Join Meeting ${intent.roomId}`),
        subtitle: l('无需创建组织，直接进入会前准备', 'No organization required — go straight to meeting lobby'),
        actionLabel: l('进入会前准备', 'Enter Lobby'),
      };
    case 'open_doc':
      return {
        badge: intent.mode === 'public' ? l('公开文档', 'Shared Doc') : l('知识库文档', 'Document'),
        title: l('打开目标文档', 'Open Document'),
        subtitle:
          intent.mode === 'public'
            ? l('在授权范围内直接阅读', 'Read directly within shared permissions')
            : l('登录后自动直达该文档', 'Opens directly after sign-in'),
        actionLabel: l('立即打开', 'Open Now'),
      };
    case 'connect_site':
      return {
        badge: l('连接站点', 'Connect Site'),
        title: l(`切换到 ${intent.domain}`, `Connect to ${intent.domain}`),
        subtitle: l('将自动记住该站点，随时可切回', 'Saved to your site list so you can switch back anytime'),
        actionLabel: l('确认连接站点', 'Connect Site'),
      };
  }
}
