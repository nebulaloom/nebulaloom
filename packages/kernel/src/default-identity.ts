import type {
  Department,
  DirectoryProviderContract,
  DirectoryUser,
  IdentityProviderContract,
  Principal,
  RoleDefinition,
  WorkspaceSummary,
} from '@nebulaloom/protocol';

export const DEFAULT_WORKSPACE_ID = 'ws_default';

export const LOCAL_OWNER_PRINCIPAL: Principal = {
  id: 'usr_local_owner',
  workspaceId: DEFAULT_WORKSPACE_ID,
  type: 'anonymous-owner',
  username: 'owner',
  displayName: 'Local Owner',
  email: 'owner@local.nebulaloom',
  departmentId: 'dept_root',
  roles: ['owner', 'admin', 'member'],
  permissions: ['*'],
  isLocalSingleUser: true,
  isServerAdmin: true,
};

/**
 * Built-in zero-config Identity Provider.
 * Active by default for personal deployments; seamlessly replaced when
 * an auth plugin (e.g. official.auth-org) is enabled.
 */
export class LocalSingleUserIdentityProvider implements IdentityProviderContract {
  readonly mode = 'local-single-user' as const;

  async resolveSession(): Promise<Principal | null> {
    return { ...LOCAL_OWNER_PRINCIPAL };
  }

  async listUserWorkspaces(): Promise<WorkspaceSummary[]> {
    return [
      {
        id: DEFAULT_WORKSPACE_ID,
        slug: 'default',
        name: 'Personal Workspace',
        description: '本地单人工作空间',
        ownerUserId: LOCAL_OWNER_PRINCIPAL.id,
        roleKeys: ['owner', 'admin', 'member'],
        memberCount: 1,
        status: 'active',
        createdAt: new Date(0).toISOString(),
      },
    ];
  }
}

export class LocalSingleUserDirectoryProvider implements DirectoryProviderContract {
  async listUsers(workspaceId: string): Promise<DirectoryUser[]> {
    return [
      {
        id: LOCAL_OWNER_PRINCIPAL.id,
        workspaceId,
        username: LOCAL_OWNER_PRINCIPAL.username,
        displayName: LOCAL_OWNER_PRINCIPAL.displayName,
        email: LOCAL_OWNER_PRINCIPAL.email,
        departmentId: 'dept_root',
        roles: ['owner', 'admin', 'member'],
        status: 'active',
        createdAt: new Date(0).toISOString(),
      },
    ];
  }

  async getUserById(userId: string): Promise<DirectoryUser | null> {
    if (userId !== LOCAL_OWNER_PRINCIPAL.id) return null;
    const users = await this.listUsers(DEFAULT_WORKSPACE_ID);
    return users[0] ?? null;
  }

  async listDepartments(workspaceId: string): Promise<Department[]> {
    return [
      {
        id: 'dept_root',
        workspaceId,
        name: 'Personal Workspace',
        parentId: null,
        createdAt: new Date(0).toISOString(),
      },
    ];
  }

  async listRoles(workspaceId: string): Promise<RoleDefinition[]> {
    return [
      {
        id: 'role_owner',
        workspaceId,
        key: 'owner',
        name: 'Workspace Owner',
        permissions: ['*'],
        isSystem: true,
      },
    ];
  }

  async resolvePermissionsForRoles(): Promise<string[]> {
    return ['*'];
  }
}
