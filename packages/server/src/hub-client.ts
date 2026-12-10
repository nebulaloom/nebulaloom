import type { InstalledPluginRecord, PermissionDiff, Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';
import type { SignedPluginEnvelope } from '@nebulaloom/security';

export interface HubFederationConfig {
  hubUrl: string;
  hubPublicKeyPem: string | null;
  hasApiToken: boolean;
  hasOrgAccessToken: boolean;
  connected: boolean;
}

export interface RemoteHubPlugin {
  id: string;
  name: string;
  description: string;
  category: string;
  visibility: 'public-free' | 'commercial' | 'private';
  publisherId: string;
  publisherName: string;
  orgId: string | null;
  latestVersion: string;
  priceCents: number;
  currency: string;
  downloads: number;
  verifiedPublisher: boolean;
  securityScore: number;
  updatedAt: string;
}

/**
 * Federated Client bridging a self-hosted NebulaLoom server to an NebulaLoom Hub
 * (either the official central marketplace or an enterprise self-hosted private mirror).
 * Tokens are stored AES-256-GCM encrypted in the Kernel SecretVault.
 */
export class HubFederationClient {
  private hubUrl: string;
  private hubPublicKeyPem: string | null = null;
  private hasApiToken = false;
  private hasOrgAccessToken = false;
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly kernel: NebulaLoomKernel,
    options?: { defaultHubUrl?: string; fetchFn?: typeof fetch }
  ) {
    this.hubUrl = (
      options?.defaultHubUrl ??
      process.env.NEBULALOOM_HUB_URL ??
      'http://127.0.0.1:3200'
    ).replace(/\/+$/, '');
    this.fetchFn = options?.fetchFn ?? fetch;
  }

  async init(): Promise<void> {
    const rows = await this.kernel.db.coreQuery<{
      hub_url: string;
      hub_public_key_pem: string | null;
    }>('SELECT hub_url, hub_public_key_pem FROM core_hub_config WHERE id = $1', ['primary']);

    if (rows[0]) {
      this.hubUrl = rows[0].hub_url.replace(/\/+$/, '');
      this.hubPublicKeyPem = rows[0].hub_public_key_pem;
      if (this.hubPublicKeyPem) {
        this.kernel.trustPublicKey('hub:primary', this.hubPublicKeyPem);
      }
    }

    this.hasApiToken = Boolean(await this.kernel.vault.getSecret('core:hub', 'api_token'));
    this.hasOrgAccessToken = Boolean(
      await this.kernel.vault.getSecret('core:hub', 'org_access_token')
    );
  }

  getConfig(): HubFederationConfig {
    return {
      hubUrl: this.hubUrl,
      hubPublicKeyPem: this.hubPublicKeyPem,
      hasApiToken: this.hasApiToken,
      hasOrgAccessToken: this.hasOrgAccessToken,
      connected: Boolean(this.hubPublicKeyPem),
    };
  }

  async configureAndSync(
    input: {
      hubUrl: string;
      apiToken?: string;
      orgAccessToken?: string;
    },
    actor: Principal
  ): Promise<HubFederationConfig> {
    this.kernel.policy.assertAllowed({
      principal: actor,
      requiredPermission: 'core.plugins.manage',
    });

    const normalized = input.hubUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/.+/.test(normalized)) {
      throw new Error('Hub URL must start with http:// or https://');
    }
    this.hubUrl = normalized;

    if (input.apiToken !== undefined) {
      if (input.apiToken.trim()) {
        await this.kernel.vault.setSecret('core:hub', 'api_token', input.apiToken.trim());
        this.hasApiToken = true;
      } else {
        await this.kernel.vault.deleteSecret('core:hub', 'api_token');
        this.hasApiToken = false;
      }
    }

    if (input.orgAccessToken !== undefined) {
      if (input.orgAccessToken.trim()) {
        await this.kernel.vault.setSecret(
          'core:hub',
          'org_access_token',
          input.orgAccessToken.trim()
        );
        this.hasOrgAccessToken = true;
      } else {
        await this.kernel.vault.deleteSecret('core:hub', 'org_access_token');
        this.hasOrgAccessToken = false;
      }
    }

    // Fetch & trust Hub's Ed25519 Root Public Key
    await this.syncPublicKey();

    await this.kernel.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      action: 'hub.config.sync',
      resource: this.hubUrl,
      decision: 'allow',
      metadata: {
        hasApiToken: this.hasApiToken,
        hasOrgAccessToken: this.hasOrgAccessToken,
      },
    });

    return this.getConfig();
  }

  async syncPublicKey(): Promise<string> {
    const res = await this.fetchFn(`${this.hubUrl}/hub/api/public-key`);
    if (!res.ok) {
      throw new Error(`Failed to fetch Hub public key (${res.status})`);
    }
    const data = (await res.json()) as { hubId: string; publicKeyPem: string };
    this.hubPublicKeyPem = data.publicKeyPem;
    this.kernel.trustPublicKey('hub:primary', data.publicKeyPem);

    await this.kernel.db.coreQuery(
      `INSERT INTO core_hub_config (id, hub_url, hub_public_key_pem, updated_at)
       VALUES ('primary', $1, $2, NOW())
       ON CONFLICT (id) DO UPDATE SET
         hub_url = EXCLUDED.hub_url,
         hub_public_key_pem = EXCLUDED.hub_public_key_pem,
         updated_at = NOW()`,
      [this.hubUrl, data.publicKeyPem]
    );
    return data.publicKeyPem;
  }

  private async buildHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiToken = await this.kernel.vault.getSecret('core:hub', 'api_token');
    const orgToken = await this.kernel.vault.getSecret('core:hub', 'org_access_token');
    if (apiToken) headers.Authorization = `Bearer ${apiToken}`;
    if (orgToken) headers['X-NebulaLoom-Org-Token'] = orgToken;
    return headers;
  }

  async fetchCatalog(query?: string): Promise<{ hubId: string; plugins: RemoteHubPlugin[] }> {
    const headers = await this.buildHeaders();
    const qs = query ? `?q=${encodeURIComponent(query)}` : '';
    const res = await this.fetchFn(`${this.hubUrl}/hub/api/catalog${qs}`, { headers });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to query Hub catalog (${res.status})`);
    }
    return (await res.json()) as { hubId: string; plugins: RemoteHubPlugin[] };
  }

  /**
   * Downloads a signed plugin bundle from Hub, verifies its Ed25519 signature & SHA-256 digest,
   * scans & sandboxes it, persists the bundle for restart survival, and optionally enables it.
   */
  async installPluginFromHub(
    pluginId: string,
    actor: Principal,
    options?: { version?: string; licenseToken?: string; autoEnable?: boolean }
  ): Promise<{
    record: InstalledPluginRecord;
    permissionDiff: PermissionDiff;
    securityScore: number;
  }> {
    this.kernel.policy.assertAllowed({
      principal: actor,
      requiredPermission: 'core.plugins.manage',
    });

    if (!this.hubPublicKeyPem) {
      await this.syncPublicKey();
    }

    const headers = await this.buildHeaders();
    const qs = options?.version ? `?version=${encodeURIComponent(options.version)}` : '';
    const res = await this.fetchFn(
      `${this.hubUrl}/hub/api/plugins/${encodeURIComponent(pluginId)}/download${qs}`,
      { headers }
    );
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      release?: {
        version: string;
        sourceCode: string;
        bundleSha256: string;
        signedEnvelope: SignedPluginEnvelope;
        securityScore: number;
      };
    };

    if (!res.ok || !data.release) {
      throw new Error(data.error || `Failed to download "${pluginId}" from Hub (${res.status})`);
    }

    const installed = await this.kernel.installSandboxedPluginSource(
      data.release.sourceCode,
      actor,
      {
        origin: 'marketplace',
        signedEnvelope: data.release.signedEnvelope,
        licenseToken: options?.licenseToken,
        autoEnable: options?.autoEnable ?? false,
      }
    );

    return {
      record: installed.record,
      permissionDiff: installed.permissionDiff,
      securityScore: data.release.securityScore,
    };
  }

  async publishSourceToHub(
    input: {
      sourceCode: string;
      visibility: 'public-free' | 'commercial' | 'private';
      priceCents?: number;
      orgId?: string;
      releaseNotes?: string;
    },
    actor: Principal
  ): Promise<unknown> {
    this.kernel.policy.assertAllowed({
      principal: actor,
      requiredPermission: 'core.ai.studio',
    });

    const headers = await this.buildHeaders();
    const res = await this.fetchFn(`${this.hubUrl}/hub/api/plugins/publish`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      throw new Error(data.error || `Failed to publish to Hub (${res.status})`);
    }
    await this.kernel.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      action: 'hub.plugin.publish',
      resource: this.hubUrl,
      decision: 'allow',
      metadata: { visibility: input.visibility },
    });
    return data;
  }
}
