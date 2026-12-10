import { z } from 'zod';
import { IntentContributionSchema } from './interop.js';

export const PluginRuntimeTierSchema = z.enum([
  'in-process-trusted',
  'sandbox-worker',
  'sidecar-bridge',
]);
export type PluginRuntimeTier = z.infer<typeof PluginRuntimeTierSchema>;

export const RiskLevelSchema = z.enum(['read', 'write', 'critical']);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const PermissionDeclarationSchema = z.object({
  key: z.string().regex(/^[a-z0-9._:-]+$/i, 'Invalid permission key'),
  name: z.string().min(1),
  description: z.string().optional(),
  defaultRoles: z.array(z.string()).default(['admin']),
  riskLevel: RiskLevelSchema.default('write'),
});
export type PermissionDeclaration = z.infer<typeof PermissionDeclarationSchema>;

export const CapabilityProvideSchema = z.object({
  capability: z.string().regex(/^cap:[a-z0-9._-]+\/v[0-9]+$/),
  description: z.string().optional(),
});

export const CapabilityConsumeSchema = z.object({
  capability: z.string().regex(/^cap:[a-z0-9._-]+\/v[0-9]+$/),
  required: z.boolean().default(true),
});

export const NavItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  icon: z.string().default('puzzle'),
  route: z.string().startsWith('/'),
  order: z.number().int().default(50),
  requiredPermission: z.string().optional(),
});
export type NavItem = z.infer<typeof NavItemSchema>;

export const SlotContributionSchema = z.object({
  targetSlot: z.string().min(1),
  id: z.string().min(1),
  label: z.string().min(1),
  icon: z.string().optional(),
  action: z.string().min(1),
  description: z.string().optional(),
  requiredPermission: z.string().optional(),
});
export type SlotContribution = z.infer<typeof SlotContributionSchema>;

export const EntityFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-zA-Z0-9_]*$/),
  label: z.string().min(1),
  type: z.enum(['string', 'number', 'boolean', 'enum', 'date']),
  required: z.boolean().default(false),
  enumValues: z.array(z.string()).optional(),
});

export const EntityExtensionDeclarationSchema = z.object({
  targetEntity: z.string().min(1),
  namespace: z.string().regex(/^[a-z0-9_-]+$/),
  fields: z.array(EntityFieldSchema).min(1),
});
export type EntityExtensionDeclaration = z.infer<typeof EntityExtensionDeclarationSchema>;

export const AiToolDeclarationSchema = z.object({
  name: z.string().regex(/^[a-z0-9_.-]+$/i),
  description: z.string().min(1),
  riskLevel: RiskLevelSchema,
  requiredPermission: z.string().optional(),
  inputSchema: z.record(z.unknown()).default({ type: 'object', properties: {} }),
});
export type AiToolDeclaration = z.infer<typeof AiToolDeclarationSchema>;

export const NetworkPolicySchema = z.object({
  allowedHosts: z.array(z.string()).default([]),
  allowPrivateNetwork: z.boolean().default(false),
});
export type NetworkPolicy = z.infer<typeof NetworkPolicySchema>;

export const PricingSchema = z.object({
  model: z.enum(['free', 'commercial', 'private']).default('free'),
  licenseCheck: z.enum(['none', 'ed25519-offline']).default('none'),
  priceLabel: z.string().optional(),
});
export type PricingConfig = z.infer<typeof PricingSchema>;

export const SidecarSpecSchema = z.object({
  name: z.string().min(1),
  image: z.string().min(1),
  protocol: z.enum(['webrtc-sfu', 'http', 'grpc', 'ws']),
  ports: z.array(z.number().int().positive()).default([]),
  envHints: z.array(z.string()).default([]),
});

export const PluginMigrationSchema = z.object({
  version: z.number().int().positive(),
  name: z.string().min(1).max(80),
  upSql: z.string().min(1),
});
export type PluginMigration = z.infer<typeof PluginMigrationSchema>;

export const PluginManifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{2,63}$/, 'Invalid plugin ID'),
  name: z.string().min(1).max(80),
  version: z.string().regex(/^\d+\.\d+\.\d+(-[a-zA-Z0-9.]+)?$/, 'Must be semver'),
  description: z.string().min(1).max(500),
  author: z.string().default('NebulaLoom Community'),
  category: z
    .enum(['core', 'auth', 'communication', 'oa', 'rtc', 'ai', 'business', 'custom'])
    .default('business'),
  runtime: PluginRuntimeTierSchema.default('sandbox-worker'),
  minCoreVersion: z.string().default('>=0.1.0'),
  pricing: PricingSchema.default({ model: 'free', licenseCheck: 'none' }),
  provides: z.array(CapabilityProvideSchema).default([]),
  consumes: z.array(CapabilityConsumeSchema).default([]),
  permissions: z
    .object({
      declare: z.array(PermissionDeclarationSchema).default([]),
      request: z.array(z.string()).default([]),
    })
    .default({ declare: [], request: [] }),
  network: NetworkPolicySchema.default({ allowedHosts: [], allowPrivateNetwork: false }),
  database: z
    .object({
      isolatedSchema: z.boolean().default(true),
    })
    .default({ isolatedSchema: true }),
  ui: z
    .object({
      navItems: z.array(NavItemSchema).default([]),
      exposeSlots: z.array(z.string()).default([]),
      injectSlots: z.array(SlotContributionSchema).default([]),
      intents: z.array(IntentContributionSchema).default([]),
    })
    .default({ navItems: [], exposeSlots: [], injectSlots: [], intents: [] }),
  hooks: z
    .object({
      expose: z.array(z.string()).default([]),
      subscribe: z.array(z.string()).default([]),
    })
    .default({ expose: [], subscribe: [] }),
  entityExtensions: z.array(EntityExtensionDeclarationSchema).default([]),
  ai: z
    .object({
      tools: z.array(AiToolDeclarationSchema).default([]),
    })
    .default({ tools: [] }),
  sidecar: SidecarSpecSchema.optional(),
  migrations: z.array(PluginMigrationSchema).default([]),
});

export type PluginManifest = z.infer<typeof PluginManifestSchema>;
export type PluginManifestInput = z.input<typeof PluginManifestSchema>;

// ==================== RFC-005 SemVer, Namespace & Lockfile Contracts ====================

function parseSemverTuple(raw: string): [number, number, number] {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]!;
  const parts = cleaned.split('.').map((p) => Number.parseInt(p, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0]! : 0,
    Number.isFinite(parts[1]) ? parts[1]! : 0,
    Number.isFinite(parts[2]) ? parts[2]! : 0,
  ];
}

export function compareSemver(a: string, b: string): number {
  const [aMaj, aMin, aPat] = parseSemverTuple(a);
  const [bMaj, bMin, bPat] = parseSemverTuple(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPat !== bPat) return aPat > bPat ? 1 : -1;
  return 0;
}

function satisfiesSingleComparator(version: string, compRaw: string): boolean {
  const comp = compRaw.trim();
  if (!comp || comp === '*' || comp === 'latest') return true;
  const m = /^(>=|<=|>|<|=|\^|~)?\s*v?(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)$/.exec(comp);
  if (!m) return false;
  const op = m[1] || '=';
  const target = m[2]!;
  const cmp = compareSemver(version, target);

  if (op === '>=') return cmp >= 0;
  if (op === '>') return cmp > 0;
  if (op === '<=') return cmp <= 0;
  if (op === '<') return cmp < 0;
  if (op === '=') return cmp === 0;

  const [vMaj, vMin, vPat] = parseSemverTuple(version);
  const [tMaj, tMin, tPat] = parseSemverTuple(target);
  if (op === '~') {
    return cmp >= 0 && vMaj === tMaj && vMin === tMin;
  }
  if (op === '^') {
    if (cmp < 0) return false;
    if (tMaj > 0) return vMaj === tMaj;
    if (tMin > 0) return vMaj === 0 && vMin === tMin;
    return vMaj === 0 && vMin === 0 && vPat === tPat;
  }
  return false;
}

/**
 * Deterministic SemVer range matcher supporting >=, >, <=, <, =, ^, ~, *,
 * whitespace/comma-separated AND clauses, and `||` OR branches.
 */
export function satisfiesSemverRange(version: string, rangeRaw: string): boolean {
  const range = String(rangeRaw ?? '').trim();
  if (!range || range === '*') return true;
  const orBranches = range.split('||').map((s) => s.trim()).filter(Boolean);
  if (orBranches.length === 0) return true;
  return orBranches.some((branch) => {
    const clauses = branch
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return clauses.length > 0 && clauses.every((clause) => satisfiesSingleComparator(version, clause));
  });
}

export interface HubNamespaceValidationResult {
  valid: boolean;
  reason?: string;
  namespaceKind?: 'official' | 'org' | 'community';
  namespace?: string;
}

/**
 * RFC-005 Hub Plugin Namespace Enforcement:
 * - `official.*`: hard-reserved for official verified NebulaLoom publishers.
 * - `org.<orgSlug>.<slug>`: requires publisher membership in the matching orgSlug.
 * - `<devHandle>.<slug>`: mandatory two-segment namespace for third-party Hub releases.
 */
export function validateHubPluginNamespace(
  pluginId: string,
  ctx: {
    publisherUsername: string;
    publisherVerified: boolean;
    orgSlug?: string | null;
  }
): HubNamespaceValidationResult {
  const id = String(pluginId ?? '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(id)) {
    return { valid: false, reason: `插件 ID "${id}" 格式非法` };
  }

  const segments = id.split('.');
  if (segments.length < 2 || segments.some((s) => !s || !/^[a-z0-9][a-z0-9_-]*$/.test(s))) {
    return {
      valid: false,
      reason: `Hub 发布要求强制采用两段式命名空间 <devOrOrg>.<slug>（如 acme.crm-sync），当前 ID "${id}" 不符合规范`,
    };
  }

  const prefix = segments[0]!;
  if (prefix === 'official') {
    const isOfficialAccount =
      ctx.publisherVerified &&
      (ctx.publisherUsername === 'nebulaloom' || ctx.publisherUsername === 'official');
    if (!isOfficialAccount) {
      return {
        valid: false,
        reason: '命名空间 "official.*" 为 NebulaLoom 官方硬保留前缀，普通开发者不可注册或发布',
      };
    }
    return { valid: true, namespaceKind: 'official', namespace: 'official' };
  }

  if (prefix === 'org') {
    if (segments.length < 3) {
      return {
        valid: false,
        reason: `组织私有命名空间必须采用三段式 org.<orgSlug>.<slug>（如 org.acme.erp），当前 ID "${id}" 缺少组织标识`,
      };
    }
    const declaredOrgSlug = segments[1]!;
    if (!ctx.orgSlug || ctx.orgSlug.toLowerCase() !== declaredOrgSlug.toLowerCase()) {
      return {
        valid: false,
        reason: `命名空间 "org.${declaredOrgSlug}.*" 必须绑定所属 Hub 组织 (orgSlug="${declaredOrgSlug}") 后方可发布`,
      };
    }
    return { valid: true, namespaceKind: 'org', namespace: `org.${declaredOrgSlug}` };
  }

  return { valid: true, namespaceKind: 'community', namespace: prefix };
}

export interface PluginRegistryEntry {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  priority: number;
  publicKeyPem?: string | null;
  hasApiToken?: boolean;
  hasOrgAccessToken?: boolean;
  connected?: boolean;
}

export interface PluginLockfileEntry {
  id: string;
  version: string;
  registry?: string;
  sha256?: string;
  enabled: boolean;
  origin: 'official' | 'marketplace' | 'studio' | 'local';
}

export interface PluginLockfile {
  schemaVersion: 1;
  coreVersion: string;
  exportedAt: string;
  registries: Array<{ id: string; name: string; url: string }>;
  plugins: PluginLockfileEntry[];
}
