import {
  compareSemver,
  satisfiesSemverRange,
  type InstalledPluginRecord,
  type PermissionDiff,
  type PluginLockfile,
  type PluginLockfileEntry,
  type PluginManifest,
  type PluginRegistryEntry,
  type Principal,
} from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';
import {
  computePermissionDiff,
  sha256Hex,
  type SignedPluginEnvelope,
} from '@nebulaloom/security';

export interface HubFederationConfig {
  hubUrl: string;
  hubPublicKeyPem: string | null;
  hasApiToken: boolean;
  hasOrgAccessToken: boolean;
  connected: boolean;
  registries: PluginRegistryEntry[];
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
  minCoreVersion?: string;
  releaseNotes?: string;
  bundleSha256?: string;
  manifest?: PluginManifest;
  registryId?: string;
  registryName?: string;
  registryUrl?: string;
}

export interface AvailablePluginUpdate {
  pluginId: string;
  pluginName: string;
  currentVersion: string;
  availableVersion: string;
  registryId: string;
  registryName: string;
  registryUrl: string;
  minCoreVersion: string;
  releaseNotes: string;
  bundleSha256?: string;
  permissionDiff: PermissionDiff;
  requiresPermissionApproval: boolean;
}

interface InternalRegistry {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  priority: number;
  publicKeyPem: string | null;
  hasApiToken: boolean;
  hasOrgAccessToken: boolean;
}

/**
 * Federated Multi-Registry Client bridging a self-hosted NebulaLoom server to one or more
 * NebulaLoom Hubs (official central marketplace + private enterprise / team staging mirrors).
 * Tokens are stored AES-256-GCM encrypted in the Kernel SecretVault.
 */
export class HubFederationClient {
  private hubUrl: string;
  private hubPublicKeyPem: string | null = null;
  private hasApiToken = false;
  private hasOrgAccessToken = false;
  private registries: InternalRegistry[] = [];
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
    this.registries = [
      {
        id: 'official',
        name: 'NebulaLoom Official Hub',
        url: this.hubUrl,
        enabled: true,
        priority: 100,
        publicKeyPem: null,
        hasApiToken: false,
        hasOrgAccessToken: false,
      },
    ];
  }

  private tokenKey(regId: string, kind: 'api_token' | 'org_access_token'): string {
    return regId === 'official' ? kind : `reg:${regId}:${kind}`;
  }

  private getPrimaryRegistry(): InternalRegistry {
    const primary =
      this.registries.find((r) => r.id === 'official') ??
      this.registries[0] ?? {
        id: 'official',
        name: 'NebulaLoom Official Hub',
        url: this.hubUrl,
        enabled: true,
        priority: 100,
        publicKeyPem: this.hubPublicKeyPem,
        hasApiToken: this.hasApiToken,
        hasOrgAccessToken: this.hasOrgAccessToken,
      };
    if (this.registries.length === 0) this.registries.push(primary);
    return primary;
  }

  private syncLegacyFieldsFromPrimary(): void {
    const primary = this.getPrimaryRegistry();
    this.hubUrl = primary.url;
    this.hubPublicKeyPem = primary.publicKeyPem;
    this.hasApiToken = primary.hasApiToken;
    this.hasOrgAccessToken = primary.hasOrgAccessToken;
  }

  private async persistRegistries(): Promise<void> {
    this.syncLegacyFieldsFromPrimary();
    const serialized = JSON.stringify(
      this.registries.map((r) => ({
        id: r.id,
        name: r.name,
        url: r.url,
        enabled: r.enabled,
        priority: r.priority,
        publicKeyPem: r.publicKeyPem,
      }))
    );
    await this.kernel.db.coreQuery(
      `INSERT INTO core_hub_config (id, hub_url, hub_public_key_pem, registries_json, updated_at)
       VALUES ('primary', $1, $2, $3, NOW())
       ON CONFLICT (id) DO UPDATE SET
         hub_url = EXCLUDED.hub_url,
         hub_public_key_pem = EXCLUDED.hub_public_key_pem,
         registries_json = EXCLUDED.registries_json,
         updated_at = NOW()`,
      [this.hubUrl, this.hubPublicKeyPem, serialized]
    );
  }

  async init(): Promise<void> {
    const rows = await this.kernel.db.coreQuery<{
      hub_url: string;
      hub_public_key_pem: string | null;
      registries_json?: string | null;
    }>('SELECT hub_url, hub_public_key_pem, registries_json FROM core_hub_config WHERE id = $1', ['primary']);

    if (rows[0]) {
      this.hubUrl = rows[0].hub_url.replace(/\/+$/, '');
      this.hubPublicKeyPem = rows[0].hub_public_key_pem;
      if (rows[0].registries_json) {
        try {
          const parsed = JSON.parse(rows[0].registries_json) as Array<Partial<InternalRegistry>>;
          if (Array.isArray(parsed) && parsed.length > 0) {
            this.registries = parsed
              .filter((r) => r && r.id && r.url)
              .map((r, idx) => ({
                id: String(r.id),
                name: String(r.name || r.id),
                url: String(r.url).replace(/\/+$/, ''),
                enabled: r.enabled !== false,
                priority: Number(r.priority ?? 100 - idx * 10),
                publicKeyPem: r.publicKeyPem ?? null,
                hasApiToken: false,
                hasOrgAccessToken: false,
              }));
          }
        } catch {
          // Keep default primary registry
        }
      } else {
        this.registries = [
          {
            id: 'official',
            name: 'NebulaLoom Official Hub',
            url: this.hubUrl,
            enabled: true,
            priority: 100,
            publicKeyPem: this.hubPublicKeyPem,
            hasApiToken: false,
            hasOrgAccessToken: false,
          },
        ];
      }
    }

    for (const reg of this.registries) {
      if (reg.publicKeyPem) {
        this.kernel.trustPublicKey(`hub:${reg.id}`, reg.publicKeyPem);
      }
      reg.hasApiToken = Boolean(
        await this.kernel.vault.getSecret('core:hub', this.tokenKey(reg.id, 'api_token'))
      );
      reg.hasOrgAccessToken = Boolean(
        await this.kernel.vault.getSecret('core:hub', this.tokenKey(reg.id, 'org_access_token'))
      );
    }
    this.syncLegacyFieldsFromPrimary();
  }

  getConfig(): HubFederationConfig {
    this.syncLegacyFieldsFromPrimary();
    return {
      hubUrl: this.hubUrl,
      hubPublicKeyPem: this.hubPublicKeyPem,
      hasApiToken: this.hasApiToken,
      hasOrgAccessToken: this.hasOrgAccessToken,
      connected: Boolean(this.hubPublicKeyPem) || this.registries.some((r) => Boolean(r.publicKeyPem)),
      registries: this.registries
        .slice()
        .sort((a, b) => b.priority - a.priority)
        .map((r) => ({
          id: r.id,
          name: r.name,
          url: r.url,
          enabled: r.enabled,
          priority: r.priority,
          publicKeyPem: r.publicKeyPem,
          hasApiToken: r.hasApiToken,
          hasOrgAccessToken: r.hasOrgAccessToken,
          connected: Boolean(r.publicKeyPem),
        })),
    };
  }

  async configureAndSync(
    input: {
      hubUrl?: string;
      apiToken?: string;
      orgAccessToken?: string;
      registries?: Array<{
        id: string;
        name?: string;
        url: string;
        enabled?: boolean;
        priority?: number;
        apiToken?: string;
        orgAccessToken?: string;
      }>;
    },
    actor: Principal
  ): Promise<HubFederationConfig> {
    this.kernel.policy.assertAllowed({
      principal: actor,
      requiredPermission: 'core.plugins.manage',
    });

    if (Array.isArray(input.registries) && input.registries.length > 0) {
      const nextList: InternalRegistry[] = [];
      for (let i = 0; i < input.registries.length; i++) {
        const raw = input.registries[i]!;
        const id = String(raw.id ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        const url = String(raw.url ?? '').trim().replace(/\/+$/, '');
        if (!id || !/^https?:\/\/.+/.test(url)) {
          throw new Error(`Registry "${raw.id}" must have a valid id and http(s):// URL`);
        }
        const prev = this.registries.find((r) => r.id === id);
        const reg: InternalRegistry = {
          id,
          name: String(raw.name ?? prev?.name ?? id).trim() || id,
          url,
          enabled: raw.enabled !== false,
          priority: Number(raw.priority ?? 100 - i * 10),
          publicKeyPem: prev?.url === url ? prev.publicKeyPem : null,
          hasApiToken: prev?.hasApiToken ?? false,
          hasOrgAccessToken: prev?.hasOrgAccessToken ?? false,
        };
        if (raw.apiToken !== undefined) {
          if (raw.apiToken.trim()) {
            await this.kernel.vault.setSecret('core:hub', this.tokenKey(id, 'api_token'), raw.apiToken.trim());
            reg.hasApiToken = true;
          } else {
            await this.kernel.vault.deleteSecret('core:hub', this.tokenKey(id, 'api_token'));
            reg.hasApiToken = false;
          }
        }
        if (raw.orgAccessToken !== undefined) {
          if (raw.orgAccessToken.trim()) {
            await this.kernel.vault.setSecret(
              'core:hub',
              this.tokenKey(id, 'org_access_token'),
              raw.orgAccessToken.trim()
            );
            reg.hasOrgAccessToken = true;
          } else {
            await this.kernel.vault.deleteSecret('core:hub', this.tokenKey(id, 'org_access_token'));
            reg.hasOrgAccessToken = false;
          }
        }
        nextList.push(reg);
      }
      this.registries = nextList;
      for (const reg of this.registries) {
        if (reg.enabled) {
          await this.syncRegistryPublicKey(reg.id).catch(() => {});
        }
      }
      await this.persistRegistries();
    } else if (input.hubUrl) {
      const normalized = input.hubUrl.trim().replace(/\/+$/, '');
      if (!/^https?:\/\/.+/.test(normalized)) {
        throw new Error('Hub URL must start with http:// or https://');
      }
      const primary = this.getPrimaryRegistry();
      primary.url = normalized;

      if (input.apiToken !== undefined) {
        if (input.apiToken.trim()) {
          await this.kernel.vault.setSecret('core:hub', this.tokenKey(primary.id, 'api_token'), input.apiToken.trim());
          primary.hasApiToken = true;
        } else {
          await this.kernel.vault.deleteSecret('core:hub', this.tokenKey(primary.id, 'api_token'));
          primary.hasApiToken = false;
        }
      }
      if (input.orgAccessToken !== undefined) {
        if (input.orgAccessToken.trim()) {
          await this.kernel.vault.setSecret(
            'core:hub',
            this.tokenKey(primary.id, 'org_access_token'),
            input.orgAccessToken.trim()
          );
          primary.hasOrgAccessToken = true;
        } else {
          await this.kernel.vault.deleteSecret('core:hub', this.tokenKey(primary.id, 'org_access_token'));
          primary.hasOrgAccessToken = false;
        }
      }
      this.syncLegacyFieldsFromPrimary();
      await this.syncRegistryPublicKey(primary.id);
    }

    await this.kernel.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      action: 'hub.config.sync',
      resource: this.hubUrl,
      decision: 'allow',
      metadata: {
        registryCount: this.registries.length,
        hasApiToken: this.hasApiToken,
        hasOrgAccessToken: this.hasOrgAccessToken,
      },
    });

    return this.getConfig();
  }

  async upsertRegistry(
    input: {
      id: string;
      name?: string;
      url: string;
      enabled?: boolean;
      priority?: number;
      apiToken?: string;
      orgAccessToken?: string;
    },
    actor: Principal
  ): Promise<HubFederationConfig> {
    this.kernel.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    const id = String(input.id ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const url = String(input.url ?? '').trim().replace(/\/+$/, '');
    if (!id || !/^https?:\/\/.+/.test(url)) {
      throw new Error('请填写合法的 Registry ID 与 http(s):// 地址');
    }
    const existing = this.registries.find((r) => r.id === id);
    const reg: InternalRegistry = existing ?? {
      id,
      name: input.name?.trim() || id,
      url,
      enabled: input.enabled !== false,
      priority: Number(input.priority ?? 50),
      publicKeyPem: null,
      hasApiToken: false,
      hasOrgAccessToken: false,
    };
    reg.name = input.name?.trim() || reg.name;
    reg.url = url;
    if (input.enabled !== undefined) reg.enabled = input.enabled;
    if (input.priority !== undefined) reg.priority = Number(input.priority);

    if (input.apiToken !== undefined) {
      if (input.apiToken.trim()) {
        await this.kernel.vault.setSecret('core:hub', this.tokenKey(id, 'api_token'), input.apiToken.trim());
        reg.hasApiToken = true;
      } else {
        await this.kernel.vault.deleteSecret('core:hub', this.tokenKey(id, 'api_token'));
        reg.hasApiToken = false;
      }
    }
    if (input.orgAccessToken !== undefined) {
      if (input.orgAccessToken.trim()) {
        await this.kernel.vault.setSecret('core:hub', this.tokenKey(id, 'org_access_token'), input.orgAccessToken.trim());
        reg.hasOrgAccessToken = true;
      } else {
        await this.kernel.vault.deleteSecret('core:hub', this.tokenKey(id, 'org_access_token'));
        reg.hasOrgAccessToken = false;
      }
    }

    if (!existing) this.registries.push(reg);
    if (reg.enabled) {
      await this.syncRegistryPublicKey(reg.id).catch(() => {});
    }
    await this.persistRegistries();
    return this.getConfig();
  }

  async removeRegistry(registryId: string, actor: Principal): Promise<HubFederationConfig> {
    this.kernel.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    if (registryId === 'official' || this.registries.length <= 1) {
      throw new Error('不能删除默认官方主插件源');
    }
    this.registries = this.registries.filter((r) => r.id !== registryId);
    await this.kernel.vault.deleteSecret('core:hub', this.tokenKey(registryId, 'api_token')).catch(() => {});
    await this.kernel.vault.deleteSecret('core:hub', this.tokenKey(registryId, 'org_access_token')).catch(() => {});
    await this.persistRegistries();
    return this.getConfig();
  }

  async syncPublicKey(): Promise<string> {
    return this.syncRegistryPublicKey(this.getPrimaryRegistry().id);
  }

  async syncRegistryPublicKey(registryId: string): Promise<string> {
    const reg = this.registries.find((r) => r.id === registryId);
    if (!reg) throw new Error(`Unknown registry "${registryId}"`);
    const res = await this.fetchFn(`${reg.url}/hub/api/public-key`);
    if (!res.ok) {
      throw new Error(`Failed to fetch Hub public key from "${reg.id}" (${res.status})`);
    }
    const data = (await res.json()) as { hubId: string; publicKeyPem: string };
    reg.publicKeyPem = data.publicKeyPem;
    this.kernel.trustPublicKey(`hub:${reg.id}`, data.publicKeyPem);
    if (reg.id === 'official') {
      this.kernel.trustPublicKey('hub:primary', data.publicKeyPem);
    }
    await this.persistRegistries();
    return data.publicKeyPem;
  }

  private async buildHeaders(registryId = 'official'): Promise<Record<string, string>> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiToken = await this.kernel.vault.getSecret('core:hub', this.tokenKey(registryId, 'api_token'));
    const orgToken = await this.kernel.vault.getSecret('core:hub', this.tokenKey(registryId, 'org_access_token'));
    if (apiToken) headers.Authorization = `Bearer ${apiToken}`;
    if (orgToken) headers['X-NebulaLoom-Org-Token'] = orgToken;
    return headers;
  }

  async fetchCatalog(
    query?: string,
    registryId?: string
  ): Promise<{ hubId: string; plugins: RemoteHubPlugin[]; registriesQueried: string[] }> {
    const targets = registryId
      ? this.registries.filter((r) => r.id === registryId)
      : this.registries
          .filter((r) => r.enabled)
          .slice()
          .sort((a, b) => b.priority - a.priority);

    if (targets.length === 0) {
      return { hubId: 'none', plugins: [], registriesQueried: [] };
    }

    const qs = query ? `?q=${encodeURIComponent(query)}` : '';
    const merged = new Map<string, RemoteHubPlugin>();
    const queried: string[] = [];
    let primaryHubId = 'nebulaloom-hub';
    let lastErr: Error | null = null;

    for (const reg of targets) {
      try {
        const headers = await this.buildHeaders(reg.id);
        const res = await this.fetchFn(`${reg.url}/hub/api/catalog${qs}`, { headers });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errBody.error || `HTTP ${res.status}`);
        }
        const data = (await res.json()) as { hubId: string; plugins: RemoteHubPlugin[] };
        if (queried.length === 0) primaryHubId = data.hubId;
        queried.push(reg.id);
        for (const p of data.plugins ?? []) {
          if (!merged.has(p.id)) {
            merged.set(p.id, {
              ...p,
              registryId: reg.id,
              registryName: reg.name,
              registryUrl: reg.url,
            });
          }
        }
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (queried.length === 0 && lastErr) {
      throw lastErr;
    }

    return { hubId: primaryHubId, plugins: [...merged.values()], registriesQueried: queried };
  }

  /**
   * RFC-005: Checks all installed plugins against all enabled registries,
   * automatically filtering out releases incompatible with `kernel.coreVersion`,
   * and returns precomputed permissionDiff previews.
   */
  async checkPluginUpdates(): Promise<{
    coreVersion: string;
    checkedAt: string;
    updates: AvailablePluginUpdate[];
    registriesChecked: string[];
  }> {
    const installed = this.kernel.listPlugins();
    const installedById = new Map(installed.map((p) => [p.manifest.id, p]));
    const updates: AvailablePluginUpdate[] = [];
    const seen = new Set<string>();
    const registriesChecked: string[] = [];

    const orderedRegs = this.registries
      .filter((r) => r.enabled)
      .slice()
      .sort((a, b) => b.priority - a.priority);

    for (const reg of orderedRegs) {
      try {
        const headers = await this.buildHeaders(reg.id);
        const res = await this.fetchFn(`${reg.url}/hub/api/catalog`, { headers });
        if (!res.ok) continue;
        registriesChecked.push(reg.id);
        const data = (await res.json()) as { plugins?: RemoteHubPlugin[] };

        for (const remote of data.plugins ?? []) {
          const local = installedById.get(remote.id);
          if (!local || seen.has(remote.id)) continue;

          // Pick highest compatible version for this server's coreVersion
          let bestVersion = remote.latestVersion;
          let bestMinCore = remote.minCoreVersion ?? '>=0.1.0';
          let bestNotes = remote.releaseNotes ?? '';
          let bestManifest = remote.manifest;
          let bestSha = remote.bundleSha256;

          if (!satisfiesSemverRange(this.kernel.coreVersion, bestMinCore)) {
            // Query full releases list to see if an older compatible release is still newer than installed
            const relRes = await this.fetchFn(
              `${reg.url}/hub/api/plugins/${encodeURIComponent(remote.id)}/releases`,
              { headers }
            ).catch(() => null);
            if (!relRes || !relRes.ok) continue;
            const relData = (await relRes.json()) as {
              releases?: Array<{
                version: string;
                minCoreVersion: string;
                releaseNotes?: string;
                bundleSha256?: string;
                manifest?: PluginManifest;
              }>;
            };
            const compat = (relData.releases ?? [])
              .filter((r) => satisfiesSemverRange(this.kernel.coreVersion, r.minCoreVersion))
              .sort((a, b) => compareSemver(b.version, a.version))[0];
            if (!compat) continue;
            bestVersion = compat.version;
            bestMinCore = compat.minCoreVersion;
            bestNotes = compat.releaseNotes ?? '';
            bestManifest = compat.manifest;
            bestSha = compat.bundleSha256;
          }

          if (compareSemver(bestVersion, local.manifest.version) <= 0) continue;

          const permissionDiff: PermissionDiff = bestManifest
            ? computePermissionDiff(local.manifest, bestManifest)
            : {
                addedPermissions: [],
                removedPermissions: [],
                addedHosts: [],
                removedHosts: [],
                requiresReconsent: false,
              };

          updates.push({
            pluginId: remote.id,
            pluginName: remote.name,
            currentVersion: local.manifest.version,
            availableVersion: bestVersion,
            registryId: reg.id,
            registryName: reg.name,
            registryUrl: reg.url,
            minCoreVersion: bestMinCore,
            releaseNotes: bestNotes,
            bundleSha256: bestSha,
            permissionDiff,
            requiresPermissionApproval: permissionDiff.requiresReconsent,
          });
          seen.add(remote.id);
        }
      } catch {
        // Ignore unreachable secondary registry during update scan
      }
    }

    return {
      coreVersion: this.kernel.coreVersion,
      checkedAt: new Date().toISOString(),
      updates,
      registriesChecked,
    };
  }

  /**
   * Downloads a signed plugin bundle from the resolved Hub registry, verifies Ed25519 + SHA-256,
   * and installs or atomically upgrades it (with permission Diff approval & auto-rollback).
   */
  async installPluginFromHub(
    pluginId: string,
    actor: Principal,
    options?: {
      version?: string;
      registryId?: string;
      expectedSha256?: string;
      licenseToken?: string;
      autoEnable?: boolean;
      approvePermissionDiff?: boolean;
    }
  ): Promise<{
    status: 'installed' | 'upgraded' | 'pending_approval';
    requiresPermissionApproval?: boolean;
    record?: InstalledPluginRecord;
    permissionDiff: PermissionDiff;
    securityScore: number;
    registryId: string;
    fromVersion?: string | null;
    toVersion?: string;
    snapshotId?: string;
  }> {
    this.kernel.policy.assertAllowed({
      principal: actor,
      requiredPermission: 'core.plugins.manage',
    });

    const candidates = options?.registryId
      ? this.registries.filter((r) => r.id === options.registryId)
      : this.registries
          .filter((r) => r.enabled)
          .slice()
          .sort((a, b) => b.priority - a.priority);

    if (candidates.length === 0) {
      throw new Error('No enabled plugin registry configured');
    }

    const qs = options?.version ? `?version=${encodeURIComponent(options.version)}` : '';
    let downloaded: {
      registry: InternalRegistry;
      release: {
        version: string;
        sourceCode: string;
        bundleSha256: string;
        signedEnvelope: SignedPluginEnvelope;
        securityScore: number;
      };
    } | null = null;
    let lastError = `Failed to download "${pluginId}" from configured registries`;

    for (const reg of candidates) {
      if (!reg.publicKeyPem) {
        await this.syncRegistryPublicKey(reg.id).catch(() => {});
      }
      const headers = await this.buildHeaders(reg.id);
      const res = await this.fetchFn(
        `${reg.url}/hub/api/plugins/${encodeURIComponent(pluginId)}/download${qs}`,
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
      if (res.ok && data.release) {
        downloaded = { registry: reg, release: data.release };
        break;
      }
      if (data.error) lastError = data.error;
      if (res.status === 403) {
        throw new Error(data.error || `Access denied for private plugin "${pluginId}" (403)`);
      }
    }

    if (!downloaded) {
      throw new Error(lastError);
    }

    const actualSha = sha256Hex(downloaded.release.sourceCode);
    if (options?.expectedSha256 && actualSha !== options.expectedSha256) {
      throw new Error(
        `SHA-256 checksum mismatch for "${pluginId}@${downloaded.release.version}" (expected ${options.expectedSha256}, got ${actualSha})`
      );
    }

    const alreadyInstalled = this.kernel.listPlugins().some((p) => p.manifest.id === pluginId);
    if (alreadyInstalled) {
      const upgraded = await this.kernel.upgradePlugin(downloaded.release.sourceCode, actor, {
        origin: 'marketplace',
        signedEnvelope: downloaded.release.signedEnvelope,
        licenseToken: options?.licenseToken,
        autoEnable: options?.autoEnable ?? true,
        approvePermissionDiff: options?.approvePermissionDiff,
      });
      if (upgraded.status === 'pending_approval') {
        return {
          status: 'pending_approval',
          requiresPermissionApproval: true,
          permissionDiff: upgraded.permissionDiff,
          securityScore: downloaded.release.securityScore,
          registryId: downloaded.registry.id,
          fromVersion: upgraded.fromVersion,
          toVersion: upgraded.toVersion,
        };
      }
      return {
        status: 'upgraded',
        requiresPermissionApproval: false,
        record: upgraded.record,
        permissionDiff: upgraded.permissionDiff,
        securityScore: downloaded.release.securityScore,
        registryId: downloaded.registry.id,
        fromVersion: upgraded.fromVersion,
        toVersion: upgraded.toVersion,
        snapshotId: upgraded.snapshotId,
      };
    }

    const installed = await this.kernel.installSandboxedPluginSource(
      downloaded.release.sourceCode,
      actor,
      {
        origin: 'marketplace',
        signedEnvelope: downloaded.release.signedEnvelope,
        licenseToken: options?.licenseToken,
        autoEnable: options?.autoEnable ?? false,
      }
    );

    return {
      status: 'installed',
      requiresPermissionApproval: false,
      record: installed.record,
      permissionDiff: installed.permissionDiff,
      securityScore: downloaded.release.securityScore,
      registryId: downloaded.registry.id,
      toVersion: installed.record.manifest.version,
    };
  }

  /** RFC-005: Exports a deterministic team plugin lockfile (`nebulaloom-plugins.lock.json`) */
  async exportLockfile(): Promise<PluginLockfile> {
    const installed = this.kernel.listPlugins();
    const bundles = await this.kernel.db.loadPluginBundles();
    const bundleById = new Map(bundles.map((b) => [b.pluginId, b]));
    const primaryRegId = this.getPrimaryRegistry().id;

    const plugins: PluginLockfileEntry[] = installed
      .slice()
      .sort((a, b) => a.manifest.id.localeCompare(b.manifest.id))
      .map((rec) => {
        const b = bundleById.get(rec.manifest.id);
        return {
          id: rec.manifest.id,
          version: rec.manifest.version,
          registry: rec.origin === 'marketplace' ? primaryRegId : undefined,
          sha256: b ? sha256Hex(b.sourceCode) : undefined,
          enabled: rec.status === 'enabled',
          origin: rec.origin,
        };
      });

    return {
      schemaVersion: 1,
      coreVersion: this.kernel.coreVersion,
      exportedAt: new Date().toISOString(),
      registries: this.registries
        .filter((r) => r.enabled)
        .map((r) => ({ id: r.id, name: r.name, url: r.url })),
      plugins,
    };
  }

  /** RFC-005: Syncs this server's plugins to match a `nebulaloom-plugins.lock.json` file */
  async syncLockfile(
    lockfile: PluginLockfile,
    actor: Principal,
    options?: { approvePermissionDiff?: boolean }
  ): Promise<{
    applied: Array<{ id: string; version: string; action: string }>;
    skipped: Array<{ id: string; version: string; reason: string }>;
    pendingApproval: Array<{ id: string; fromVersion: string | null; toVersion: string; permissionDiff: PermissionDiff }>;
    errors: Array<{ id: string; error: string }>;
  }> {
    this.kernel.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });

    if (!lockfile || lockfile.schemaVersion !== 1 || !Array.isArray(lockfile.plugins)) {
      throw new Error('无效的 nebulaloom-plugins.lock.json 格式（需要 schemaVersion: 1 与 plugins 数组）');
    }

    // Ensure registries declared in lockfile are registered
    for (const reg of lockfile.registries ?? []) {
      if (reg.id && reg.url && !this.registries.some((r) => r.id === reg.id)) {
        await this.upsertRegistry({ id: reg.id, name: reg.name, url: reg.url, enabled: true }, actor).catch(() => {});
      }
    }

    const applied: Array<{ id: string; version: string; action: string }> = [];
    const skipped: Array<{ id: string; version: string; reason: string }> = [];
    const pendingApproval: Array<{
      id: string;
      fromVersion: string | null;
      toVersion: string;
      permissionDiff: PermissionDiff;
    }> = [];
    const errors: Array<{ id: string; error: string }> = [];

    for (const entry of lockfile.plugins) {
      try {
        const cur = this.kernel.listPlugins().find((p) => p.manifest.id === entry.id);

        if (entry.origin === 'official') {
          if (!cur) {
            skipped.push({ id: entry.id, version: entry.version, reason: 'official plugin not bundled in this core' });
            continue;
          }
          if (entry.enabled && cur.status !== 'enabled') {
            await this.kernel.enablePlugin(entry.id, actor);
            applied.push({ id: entry.id, version: cur.manifest.version, action: 'enabled' });
          } else if (!entry.enabled && cur.status === 'enabled') {
            await this.kernel.disablePlugin(entry.id, actor, 'lockfile sync');
            applied.push({ id: entry.id, version: cur.manifest.version, action: 'disabled' });
          } else {
            skipped.push({ id: entry.id, version: cur.manifest.version, reason: 'already in sync' });
          }
          continue;
        }

        if (entry.origin !== 'marketplace' && !entry.registry) {
          skipped.push({ id: entry.id, version: entry.version, reason: `local/studio origin (${entry.origin})` });
          continue;
        }

        if (cur && cur.manifest.version === entry.version) {
          if (entry.enabled && cur.status !== 'enabled') {
            await this.kernel.enablePlugin(entry.id, actor);
            applied.push({ id: entry.id, version: entry.version, action: 'enabled' });
          } else if (!entry.enabled && cur.status === 'enabled') {
            await this.kernel.disablePlugin(entry.id, actor, 'lockfile sync');
            applied.push({ id: entry.id, version: entry.version, action: 'disabled' });
          } else {
            skipped.push({ id: entry.id, version: entry.version, reason: 'already at locked version' });
          }
          continue;
        }

        const res = await this.installPluginFromHub(entry.id, actor, {
          version: entry.version,
          registryId: entry.registry,
          expectedSha256: entry.sha256,
          autoEnable: entry.enabled,
          approvePermissionDiff: options?.approvePermissionDiff,
        });

        if (res.status === 'pending_approval') {
          pendingApproval.push({
            id: entry.id,
            fromVersion: res.fromVersion ?? null,
            toVersion: res.toVersion ?? entry.version,
            permissionDiff: res.permissionDiff,
          });
        } else {
          applied.push({ id: entry.id, version: entry.version, action: res.status });
        }
      } catch (err) {
        errors.push({ id: entry.id, error: err instanceof Error ? err.message : String(err) });
      }
    }

    await this.kernel.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      action: 'plugins.lockfile.sync',
      decision: errors.length > 0 ? 'error' : 'allow',
      metadata: {
        appliedCount: applied.length,
        skippedCount: skipped.length,
        pendingApprovalCount: pendingApproval.length,
        errorCount: errors.length,
      },
    });

    return { applied, skipped, pendingApproval, errors };
  }

  async publishSourceToHub(
    input: {
      sourceCode: string;
      visibility: 'public-free' | 'commercial' | 'private';
      priceCents?: number;
      orgId?: string;
      releaseNotes?: string;
      registryId?: string;
    },
    actor: Principal
  ): Promise<unknown> {
    this.kernel.policy.assertAllowed({
      principal: actor,
      requiredPermission: 'core.ai.studio',
    });

    const reg =
      (input.registryId ? this.registries.find((r) => r.id === input.registryId) : null) ??
      this.getPrimaryRegistry();
    const headers = await this.buildHeaders(reg.id);
    const res = await this.fetchFn(`${reg.url}/hub/api/plugins/publish`, {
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
      resource: reg.url,
      decision: 'allow',
      metadata: { visibility: input.visibility, registryId: reg.id },
    });
    return data;
  }
}
