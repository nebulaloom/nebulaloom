import {
  isServerAdminOnlyPermission,
  type PermissionDiff,
  type PluginManifest,
  type Principal,
} from '@nebulaloom/protocol';

export interface PolicyEvaluationInput {
  principal: Principal;
  requiredPermission: string;
  /** If invoked through a plugin, the plugin's admin-approved permissions */
  pluginGrantedPermissions?: string[];
  pluginId?: string;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  reason: string;
}

/** Matches exact keys or prefix wildcards like `*`, `im.*`, `core.directory:*` */
export function permissionMatches(granted: string, required: string): boolean {
  if (granted === '*' || granted === required) {
    return true;
  }
  if (granted.endsWith('.*')) {
    const prefix = granted.slice(0, -1);
    return required.startsWith(prefix);
  }
  if (granted.endsWith(':*')) {
    const prefix = granted.slice(0, -1);
    return required.startsWith(prefix);
  }
  return false;
}

export function hasPermission(grantedList: string[], required: string): boolean {
  return grantedList.some((g) => permissionMatches(g, required));
}

/**
 * PolicyEngine enforces the Defense-in-Depth Permission Intersection Rule:
 *   EffectivePermission = UserPermissions ∩ PluginGrantedPermissions
 * This blocks Confused Deputy attacks where a privileged plugin acts on behalf
 * of an unprivileged user, or an admin user triggers an unapproved capability in a plugin.
 */
export class PolicyEngine {
  evaluate(input: PolicyEvaluationInput): PolicyEvaluationResult {
    const { principal, requiredPermission, pluginGrantedPermissions, pluginId } = input;

    const userAllowed = hasPermission(principal.permissions, requiredPermission);
    if (!userAllowed) {
      return {
        allowed: false,
        reason: `User "${principal.username}" lacks required permission "${requiredPermission}"`,
      };
    }

    if (principal.isServerAdmin === false && isServerAdminOnlyPermission(requiredPermission)) {
      return {
        allowed: false,
        reason: `Permission "${requiredPermission}" requires instance server administrator privileges`,
      };
    }

    if (pluginGrantedPermissions !== undefined) {
      const pluginAllowed = hasPermission(pluginGrantedPermissions, requiredPermission);
      if (!pluginAllowed) {
        return {
          allowed: false,
          reason: `Plugin "${pluginId ?? 'unknown'}" has not been granted permission "${requiredPermission}" (blocked by User ∩ Plugin intersection)`,
        };
      }
    }

    return { allowed: true, reason: 'Allowed by policy' };
  }

  assertAllowed(input: PolicyEvaluationInput): void {
    const res = this.evaluate(input);
    if (!res.allowed) {
      const err = new Error(res.reason);
      err.name = 'PermissionDeniedError';
      throw err;
    }
  }
}

/**
 * Computes permission & outbound host diff between plugin versions.
 * Any newly requested permission or outbound host triggers mandatory admin re-consent.
 */
export function computePermissionDiff(
  previous: Pick<PluginManifest, 'permissions' | 'network'> | null,
  next: Pick<PluginManifest, 'permissions' | 'network'>
): PermissionDiff {
  const prevPerms = new Set(previous?.permissions.request ?? []);
  const nextPerms = new Set(next.permissions.request ?? []);
  const prevHosts = new Set(previous?.network.allowedHosts ?? []);
  const nextHosts = new Set(next.network.allowedHosts ?? []);

  const addedPermissions = [...nextPerms].filter((p) => !prevPerms.has(p));
  const removedPermissions = [...prevPerms].filter((p) => !nextPerms.has(p));
  const addedHosts = [...nextHosts].filter((h) => !prevHosts.has(h));
  const removedHosts = [...prevHosts].filter((h) => !nextHosts.has(h));

  return {
    addedPermissions,
    removedPermissions,
    addedHosts,
    removedHosts,
    requiresReconsent:
      addedPermissions.length > 0 ||
      addedHosts.length > 0 ||
      (!previous?.network.allowPrivateNetwork && next.network.allowPrivateNetwork),
  };
}
