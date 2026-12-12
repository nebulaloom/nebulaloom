/**
 * Canonical workspace sentinel for cross-workspace & federated user-targeted realtime events
 * and channels. Always requires explicit `targetUserIds` filtering at delivery time.
 */
export const GLOBAL_WORKSPACE_ID = '__global__';

export interface FederatedIdentity {
  /** Canonical federated handle, e.g. "@alice@company-a.com" */
  handle: string;
  username: string;
  domain: string;
  displayName: string;
  publicKeyPem?: string;
}

export interface ParsedUserHandle {
  username: string;
  domain: string;
  handle: string;
  isRemote: boolean;
}

/**
 * Parses `@alice@domain.com`, `alice@domain.com`, `@alice`, or `nlc:@alice@domain.com`
 * into a canonical federated handle.
 */
export function parseUserHandle(raw: string, localDomain = ''): ParsedUserHandle | null {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^nlc:/i, '')
    .replace(/^@+/, '');
  if (!cleaned) return null;
  const localNorm = localDomain.trim().toLowerCase();
  const atIdx = cleaned.indexOf('@');
  if (atIdx < 0) {
    const username = cleaned.toLowerCase();
    if (!/^[a-z0-9._-]{2,64}$/.test(username)) return null;
    const domain = localNorm || 'local';
    return {
      username,
      domain,
      handle: `@${username}@${domain}`,
      isRemote: false,
    };
  }
  const username = cleaned.slice(0, atIdx).trim().toLowerCase();
  const domain = cleaned.slice(atIdx + 1).trim().toLowerCase().replace(/\/+$/, '');
  if (!/^[a-z0-9._-]{2,64}$/.test(username)) return null;
  if (!/^[a-z0-9][a-z0-9.-]*(:[0-9]{1,5})?$/.test(domain)) return null;
  const isRemote = Boolean(domain !== 'local' && (!localNorm || domain !== localNorm));
  return {
    username,
    domain,
    handle: `@${username}@${domain}`,
    isRemote,
  };
}

export function formatUserHandle(username: string, domain = ''): string {
  const u = username.trim().toLowerCase();
  const d = domain.trim().toLowerCase() || 'local';
  return `@${u}@${d}`;
}

export interface ContactRecord {
  id: string;
  ownerUserId: string;
  peerUserId?: string | null;
  peerHandle: string;
  peerUsername: string;
  peerDomain: string;
  peerDisplayName: string;
  status: 'pending_outgoing' | 'pending_incoming' | 'accepted' | 'blocked';
  note?: string;
  remark?: string;
  isRemote: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * cap:contacts/v1 — Global cross-workspace & cross-site contact graph provided by `official.auth-org`.
 * Decouples personal external relationships from any single workspace membership.
 */
export interface ContactsCapabilityV1 {
  getLocalDomain(): string;
  isAcceptedContact(ownerUserId: string, peerIdOrHandle: string): Promise<boolean>;
  getContactByPeer(ownerUserId: string, peerIdOrHandle: string): Promise<ContactRecord | null>;
  listAcceptedContacts(ownerUserId: string): Promise<ContactRecord[]>;
  resolveLocalUserByUsername(
    username: string
  ): Promise<{ id: string; username: string; displayName: string; handle: string; domain: string } | null>;
  resolveLocalUserById(
    userId: string
  ): Promise<{ id: string; username: string; displayName: string; handle: string; domain: string } | null>;
  ingestRemoteContactRequest(input: {
    requestId?: string;
    targetUsername: string;
    fromHandle: string;
    fromUsername: string;
    fromDomain: string;
    fromDisplayName: string;
    note?: string;
  }): Promise<ContactRecord | null>;
  ingestRemoteContactAccept(input: {
    requestId?: string;
    targetUsername: string;
    fromHandle: string;
    fromUsername: string;
    fromDomain: string;
    fromDisplayName: string;
  }): Promise<ContactRecord | null>;
}

export interface InstanceIdentityPublic {
  publicDomain: string;
  instanceFingerprint: string;
  publicKeyPem: string;
  federationEnabled: boolean;
  allowlistDomains: string[];
  denylistDomains: string[];
  updatedAt: string;
}

/**
 * cap:federation/v1 — Optional server-to-server federation capability implemented by
 * `official.federation` when installed and enabled. Zero outbound/inbound federation
 * occurs when this capability is absent or disabled.
 */
export interface FederationCapabilityV1 {
  isEnabled(): boolean;
  getLocalDomain(): string | null;
  getLocalHandle(username: string): string | null;
  resolveRemoteUser(handle: string): Promise<FederatedIdentity | null>;
  deliverSignedEvent(
    targetDomain: string,
    eventType: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; remoteId?: string; rejected?: boolean; alreadyAccepted?: boolean }>;
}
