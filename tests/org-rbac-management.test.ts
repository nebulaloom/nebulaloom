import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('Enterprise Organization, Department Tree, Per-User RBAC Overrides & Account Security', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.kernel.close();
    }
  });

  it('supports member profile editing, per-user direct grant/deny overrides, security controls, last-admin lockout guards, dept hierarchy cycle protection, and custom role lifecycle', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
    });
    servers.push(bundle);

    const localOwner = (await bundle.kernel.resolvePrincipal())!;
    const adminSess = await bundle.kernel.invokeAction<{ token: string; principal: { id: string } }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: '超级管理员', password: 'AdminPassword123!' },
      localOwner
    );
    const admin = (await bundle.kernel.resolvePrincipal(adminSess.token))!;

    // 1. Create two employees with rich profile fields
    const aliceCreated = await bundle.kernel.invokeAction<{ user: { id: string; jobTitle?: string } }>(
      'official.auth-org',
      'create_user',
      {
        username: 'alice',
        displayName: '林晓月',
        password: 'AlicePassword123!',
        jobTitle: '前端工程师',
        employeeNo: 'EMP-101',
        phone: '13800001111',
        departmentId: 'dept_eng',
        roles: ['intern'],
      },
      admin
    );
    const aliceId = aliceCreated.user.id;
    expect(aliceCreated.user.jobTitle).toBe('前端工程师');

    const bobCreated = await bundle.kernel.invokeAction<{ user: { id: string } }>(
      'official.auth-org',
      'create_user',
      {
        username: 'bob',
        displayName: '周明远',
        password: 'BobPassword123!',
        departmentId: 'dept_eng',
        roles: ['member'],
      },
      admin
    );
    const bobId = bobCreated.user.id;

    const aliceSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'alice', password: 'AlicePassword123!' },
      localOwner
    );
    const bobSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'bob', password: 'BobPassword123!' },
      localOwner
    );

    // 2. Verify initial role permissions: intern (alice) cannot create_group, member (bob) can
    const aliceInitial = (await bundle.kernel.resolvePrincipal(aliceSess.token))!;
    expect(aliceInitial.permissions).not.toContain('im.group.create');
    const bobInitial = (await bundle.kernel.resolvePrincipal(bobSess.token))!;
    expect(bobInitial.permissions).toContain('im.group.create');

    // 3. Per-user permission overrides:
    //    - Grant alice (`intern`) `im.group.create` directly without changing her role
    //    - Deny bob (`member`) `im.group.create` directly overriding his role
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'update_user',
      {
        userId: aliceId,
        displayName: '林晓月（Tech Lead）',
        jobTitle: '高级前端工程师',
        directGrants: ['im.group.create'],
      },
      admin
    );
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'update_user_permissions',
      {
        userId: bobId,
        directGrants: [],
        directDenies: ['im.group.create'],
      },
      admin
    );

    const aliceAfterGrant = (await bundle.kernel.resolvePrincipal(aliceSess.token))!;
    expect(aliceAfterGrant.displayName).toBe('林晓月（Tech Lead）');
    expect(aliceAfterGrant.permissions).toContain('im.group.create');

    const bobAfterDeny = (await bundle.kernel.resolvePrincipal(bobSess.token))!;
    expect(bobAfterDeny.permissions).not.toContain('im.group.create');
    await expect(
      bundle.kernel.invokeAction(
        'official.im',
        'create_group',
        { name: '非法建群测试', memberIds: [] },
        bobAfterDeny
      )
    ).rejects.toThrow(/lacks required permission "im.group.create"/);

    // 4. Last-admin lockout protection across disable, role strip, delete & batch update
    await expect(
      bundle.kernel.invokeAction(
        'official.auth-org',
        'update_user_roles',
        { userId: admin.id, roles: ['member'] },
        admin
      )
    ).rejects.toThrow(/至少必须保留 1 名/);
    await expect(
      bundle.kernel.invokeAction(
        'official.auth-org',
        'set_user_status',
        { userId: admin.id, status: 'disabled' },
        admin
      )
    ).rejects.toThrow(/不能停用当前登录的管理员自身/);
    await expect(
      bundle.kernel.invokeAction('official.auth-org', 'delete_user', { userId: admin.id }, admin)
    ).rejects.toThrow(/不能删除当前登录的管理员自身/);

    // 5. Account security: disable user immediately invalidates session & blocks login
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'set_user_status',
      { userId: bobId, status: 'disabled' },
      admin
    );
    expect(await bundle.kernel.resolvePrincipal(bobSess.token)).toBeNull();
    await expect(
      bundle.kernel.invokeAction(
        'official.auth-org',
        'login',
        { username: 'bob', password: 'BobPassword123!' },
        localOwner
      )
    ).rejects.toThrow(/停用/);

    // Re-enable + admin_reset_password with revokeSessions
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'set_user_status',
      { userId: bobId, status: 'active' },
      admin
    );
    const bobRelogged = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'bob', password: 'BobPassword123!' },
      localOwner
    );
    expect(await bundle.kernel.resolvePrincipal(bobRelogged.token)).not.toBeNull();

    await bundle.kernel.invokeAction(
      'official.auth-org',
      'admin_reset_password',
      { userId: bobId, newPassword: 'NewBobPassword456!', revokeSessions: true },
      admin
    );
    expect(await bundle.kernel.resolvePrincipal(bobRelogged.token)).toBeNull();
    const bobNewSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'bob', password: 'NewBobPassword456!' },
      localOwner
    );
    expect(await bundle.kernel.resolvePrincipal(bobNewSess.token)).not.toBeNull();

    // Force revoke sessions
    const revoked = await bundle.kernel.invokeAction<{ revokedCount: number }>(
      'official.auth-org',
      'revoke_user_sessions',
      { userId: bobId },
      admin
    );
    expect(revoked.revokedCount).toBeGreaterThanOrEqual(1);
    expect(await bundle.kernel.resolvePrincipal(bobNewSess.token)).toBeNull();

    // 6. Nested department CRUD + cycle guard + safe reparent on delete
    const feDept = await bundle.kernel.invokeAction<{ departmentId: string }>(
      'official.auth-org',
      'create_department',
      { name: '前端架构组', parentId: 'dept_eng', leaderUserId: aliceId, description: '负责客户端与 WebUI' },
      admin
    );
    const uiDept = await bundle.kernel.invokeAction<{ departmentId: string }>(
      'official.auth-org',
      'create_department',
      { name: '设计系统小组', parentId: feDept.departmentId },
      admin
    );
    await expect(
      bundle.kernel.invokeAction(
        'official.auth-org',
        'update_department',
        { departmentId: feDept.departmentId, parentId: uiDept.departmentId },
        admin
      )
    ).rejects.toThrow(/不能将部门移动到自身或其下级子部门中/);

    // Batch move alice & bob into feDept, then delete feDept -> both move safely up to dept_eng!
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'batch_update_users',
      { userIds: [aliceId, bobId], departmentId: feDept.departmentId },
      admin
    );
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'delete_department',
      { departmentId: feDept.departmentId },
      admin
    );
    const orgStateAfterDeptDel = await bundle.kernel.invokeAction<{
      users: Array<{ id: string; departmentId: string | null }>;
      departments: Array<{ id: string; parentId: string | null }>;
    }>('official.auth-org', 'list_org_state', {}, admin);
    expect(orgStateAfterDeptDel.users.find((u) => u.id === aliceId)?.departmentId).toBe('dept_eng');
    expect(orgStateAfterDeptDel.departments.find((d) => d.id === uiDept.departmentId)?.parentId).toBe(
      'dept_eng'
    );

    // 7. Custom role create -> assign via set_role_member -> delete safely falls back to member
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'upsert_role',
      {
        key: 'finance_auditor',
        name: '财务审计员',
        description: '仅审计审批与通讯录',
        permissions: ['org.directory.read'],
      },
      admin
    );
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'update_user_roles',
      { userId: bobId, roles: ['finance_auditor'] },
      admin
    );
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'set_role_member',
      { roleKey: 'finance_auditor', userId: aliceId, assign: true },
      admin
    );
    // Refuses deleting built-in system role
    await expect(
      bundle.kernel.invokeAction('official.auth-org', 'delete_role', { key: 'admin' }, admin)
    ).rejects.toThrow(/不可删除/);

    // Deleting custom role safely falls back bob (who had ONLY finance_auditor) to 'member'
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'delete_role',
      { key: 'finance_auditor' },
      admin
    );
    const finalOrg = await bundle.kernel.invokeAction<{
      users: Array<{ id: string; roles: string[] }>;
    }>('official.auth-org', 'list_org_state', {}, admin);
    expect(finalOrg.users.find((u) => u.id === bobId)?.roles).toEqual(['member']);

    // 8. Delete non-admin member cleanly
    await bundle.kernel.invokeAction('official.auth-org', 'delete_user', { userId: bobId }, admin);
    const afterDelete = await bundle.kernel.invokeAction<{ users: Array<{ id: string }> }>(
      'official.auth-org',
      'list_org_state',
      {},
      admin
    );
    expect(afterDelete.users.some((u) => u.id === bobId)).toBe(false);
  });
});
