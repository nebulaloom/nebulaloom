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
});

export type PluginManifest = z.infer<typeof PluginManifestSchema>;
export type PluginManifestInput = z.input<typeof PluginManifestSchema>;
