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
  ): Promise<{ ok: boolean; remoteId?: string }>;
}
