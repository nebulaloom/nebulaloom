import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FolderPlus,
  Globe,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  MessageSquare,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Table2,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData } from '../api';
import { OrgFederationPanel } from '../components/OrgFederationPanel';
import { useI18n } from '../i18n';

interface OrgUser {
  id: string;
  username: string;
  orgUsername?: string;
  orgDisplayName?: string;
  loginHandle?: string;
  membershipType?: 'internal' | 'external_federated';
  homeServer?: string | null;
  federatedHandle?: string | null;
  displayName: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  employeeNo?: string;
  departmentId: string | null;
  roles: string[];
  directGrants?: string[];
  directDenies?: string[];
  effectivePermissions?: string[];
  status: 'active' | 'disabled';
  lastLoginAt?: string | null;
  activeSessionCount?: number;
  createdAt: string;
}

interface OrgDept {
  id: string;
  name: string;
  parentId: string | null;
  leaderUserId?: string | null;
  description?: string;
  createdAt?: string;
}

interface OrgRole {
  id?: string;
  key: string;
  name: string;
  description?: string;
  permissions: string[];
  isSystem?: boolean;
}

interface OrgCapabilities {
  canManageUsers: boolean;
  canManageRoles: boolean;
  canManageDepartments: boolean;
}

type PermDecl = BootstrapData['declaredPermissions'][number];

const AVATAR_GRADIENTS = [
  'from-indigo-500 to-violet-600',
  'from-emerald-500 to-teal-600',
  'from-sky-500 to-blue-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-cyan-500 to-indigo-600',
];

function avatarGradient(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_GRADIENTS[h % AVATAR_GRADIENTS.length]!;
}

function userInitials(name: string): string {
  const clean = (name || '?').trim();
  if (!clean) return '?';
  if (/[\u4e00-\u9fa5]/.test(clean)) return clean.slice(-2);
  return clean.slice(0, 2).toUpperCase();
}

function formatDateTime(iso: string | null | undefined, neverText: string): string {
  if (!iso) return neverText;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
}

export function OrgView({
  bootstrap,
  realtimeTick = 0,
  onRefreshBootstrap,
  onNavigate,
  onToast,
}: {
  bootstrap: BootstrapData;
  realtimeTick?: number;
  onRefreshBootstrap: () => void;
  onNavigate?: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, locale, localizeText } = useI18n();
  const currentUserId = bootstrap.principal?.id ?? '';

  // Core org state
  const [users, setUsers] = useState<OrgUser[]>([]);
  const [departments, setDepartments] = useState<OrgDept[]>([]);
  const [roles, setRoles] = useState<OrgRole[]>([]);
  const [caps, setCaps] = useState<OrgCapabilities>({
    canManageUsers: Boolean(
      bootstrap.principal?.permissions.includes('*') ||
        bootstrap.principal?.permissions.includes('org.users.manage')
    ),
    canManageRoles: Boolean(
      bootstrap.principal?.permissions.includes('*') ||
        bootstrap.principal?.permissions.includes('org.roles.manage')
    ),
    canManageDepartments: Boolean(
      bootstrap.principal?.permissions.includes('*') ||
        bootstrap.principal?.permissions.includes('org.departments.manage')
    ),
  });
  const [loading, setLoading] = useState(true);

  // Top-level tabs
  const [activeTab, setActiveTab] = useState<'members' | 'roles' | 'matrix' | 'federation'>('members');

  // Department tree & member filters
  const [selectedDeptId, setSelectedDeptId] = useState<string>('ALL');
  const [expandedDeptIds, setExpandedDeptIds] = useState<Record<string, boolean>>({
    dept_hq: true,
  });
  const [memberSearch, setMemberSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'active' | 'disabled'>('ALL');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);

  // Batch toolbar state
  const [batchDeptId, setBatchDeptId] = useState('');
  const [batchRoleKey, setBatchRoleKey] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);

  // Member Slide-Over Inspector Drawer
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<'profile' | 'permissions' | 'security'>('profile');
  const [drawerProfile, setDrawerProfile] = useState({
    displayName: '',
    email: '',
    phone: '',
    jobTitle: '',
    employeeNo: '',
    departmentId: '',
  });
  const [drawerRoles, setDrawerRoles] = useState<string[]>([]);
  const [drawerGrants, setDrawerGrants] = useState<string[]>([]);
  const [drawerDenies, setDrawerDenies] = useState<string[]>([]);
  const [drawerPermSearch, setDrawerPermSearch] = useState('');
  const [savingDrawer, setSavingDrawer] = useState(false);
  const [resetPwd, setResetPwd] = useState('');
  const [resetRevokeSessions, setResetRevokeSessions] = useState(true);
  const [confirmDeleteUser, setConfirmDeleteUser] = useState(false);

  // Create Member Modal
  const [showCreateUserModal, setShowCreateUserModal] = useState(false);
  const [newUser, setNewUser] = useState({
    username: '',
    displayName: '',
    password: '',
    email: '',
    phone: '',
    jobTitle: '',
    employeeNo: '',
    departmentId: 'dept_eng',
    roles: ['member'] as string[],
  });
  const [creatingUser, setCreatingUser] = useState(false);

  // Create / Edit Department Modal
  const [deptModal, setDeptModal] = useState<{
    mode: 'create' | 'edit';
    departmentId?: string;
    name: string;
    parentId: string;
    leaderUserId: string;
    description: string;
  } | null>(null);
  const [savingDept, setSavingDept] = useState(false);

  // Role Workbench state
  const [selectedRoleKey, setSelectedRoleKey] = useState<string>('member');
  const [roleSubTab, setRoleSubTab] = useState<'perms' | 'members'>('perms');
  const [roleEditName, setRoleEditName] = useState('');
  const [roleEditDesc, setRoleEditDesc] = useState('');
  const [permSearch, setPermSearch] = useState('');
  const [riskFilter, setRiskFilter] = useState<'ALL' | 'read' | 'write' | 'critical'>('ALL');
  const [addMemberRoleUserId, setAddMemberRoleUserId] = useState('');
  const [showCreateRoleModal, setShowCreateRoleModal] = useState(false);
  const [newRoleForm, setNewRoleForm] = useState({
    key: '',
    name: '',
    description: '',
    cloneFrom: 'member',
  });
  const [savingRole, setSavingRole] = useState(false);

  // Matrix tab filters
  const [matrixSearch, setMatrixSearch] = useState('');
  const [matrixRiskFilter, setMatrixRiskFilter] = useState<'ALL' | 'read' | 'write' | 'critical'>('ALL');

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await invokePluginAction<{
        users: OrgUser[];
        departments: OrgDept[];
        roles: OrgRole[];
        capabilities?: OrgCapabilities;
      }>('official.auth-org', 'list_org_state');
      setUsers(res.result.users);
      setDepartments(res.result.departments);
      setRoles(res.result.roles);
      if (res.result.capabilities) {
        setCaps(res.result.capabilities);
      }
      setExpandedDeptIds((prev) => {
        const next = { ...prev };
        for (const d of res.result.departments) {
          if (next[d.id] === undefined && (!d.parentId || d.id === 'dept_hq')) {
            next[d.id] = true;
          }
        }
        return next;
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (realtimeTick > 0) {
      void load(true);
    }
  }, [realtimeTick]);

  // Close drawer / modals on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deptModal) setDeptModal(null);
        else if (showCreateUserModal) setShowCreateUserModal(false);
        else if (showCreateRoleModal) setShowCreateRoleModal(false);
        else if (editingUserId) setEditingUserId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deptModal, showCreateUserModal, showCreateRoleModal, editingUserId]);

  const roleMap = useMemo(() => new Map(roles.map((r) => [r.key, r])), [roles]);
  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const pluginNameMap = useMemo(() => {
    const m = new Map<string, string>();
    m.set('core', l('核心平台底座', 'Core Platform'));
    for (const p of bootstrap.plugins) {
      m.set(p.manifest.id, p.manifest.name);
    }
    return m;
  }, [bootstrap.plugins, l]);

  // Group declared permissions by pluginId
  const permissionsByPlugin = useMemo(() => {
    const map = new Map<string, PermDecl[]>();
    for (const perm of bootstrap.declaredPermissions) {
      const pid = perm.pluginId || 'core';
      const list = map.get(pid) ?? [];
      list.push(perm);
      map.set(pid, list);
    }
    return Array.from(map.entries()).map(([pluginId, perms]) => ({
      pluginId,
      pluginName: pluginNameMap.get(pluginId) ?? pluginId,
      perms,
    }));
  }, [bootstrap.declaredPermissions, pluginNameMap]);

  // Department tree helpers
  const deptChildrenMap = useMemo(() => {
    const map = new Map<string, OrgDept[]>();
    for (const d of departments) {
      const pid = d.parentId && deptMap.has(d.parentId) ? d.parentId : '__root__';
      const arr = map.get(pid) ?? [];
      arr.push(d);
      map.set(pid, arr);
    }
    return map;
  }, [departments, deptMap]);

  const getDescendantDeptIds = (rootId: string): Set<string> => {
    const result = new Set<string>([rootId]);
    const queue = [rootId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const child of deptChildrenMap.get(cur) ?? []) {
        if (!result.has(child.id)) {
          result.add(child.id);
          queue.push(child.id);
        }
      }
    }
    return result;
  };

  // Recursive member count per department
  const deptMemberCountMap = useMemo(() => {
    const directCounts = new Map<string, number>();
    for (const u of users) {
      if (u.departmentId) {
        directCounts.set(u.departmentId, (directCounts.get(u.departmentId) ?? 0) + 1);
      }
    }
    const totals = new Map<string, number>();
    for (const d of departments) {
      let sum = 0;
      for (const id of getDescendantDeptIds(d.id)) {
        sum += directCounts.get(id) ?? 0;
      }
      totals.set(d.id, sum);
    }
    return totals;
  }, [users, departments, deptChildrenMap]);

  // Flat indented list of departments for <select> dropdowns
  const flatDeptOptions = useMemo(() => {
    const out: Array<{ id: string; label: string; depth: number }> = [];
    const walk = (parentKey: string, depth: number) => {
      for (const d of deptChildrenMap.get(parentKey) ?? []) {
        out.push({
          id: d.id,
          label: `${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '└ ' : ''}${localizeText(d.name)}`,
          depth,
        });
        walk(d.id, depth + 1);
      }
    };
    walk('__root__', 0);
    return out;
  }, [deptChildrenMap, locale]);

  // Filtered member list
  const filteredUsers = useMemo(() => {
    const deptScope =
      selectedDeptId === 'ALL' || selectedDeptId === 'UNASSIGNED'
        ? null
        : getDescendantDeptIds(selectedDeptId);
    const q = memberSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (selectedDeptId === 'UNASSIGNED' && u.departmentId) return false;
      if (deptScope && (!u.departmentId || !deptScope.has(u.departmentId))) return false;
      if (roleFilter !== 'ALL' && !u.roles.includes(roleFilter)) return false;
      if (statusFilter !== 'ALL' && u.status !== statusFilter) return false;
      if (q) {
        const hay = [u.displayName, u.username, u.email, u.phone, u.jobTitle, u.employeeNo]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [users, selectedDeptId, deptChildrenMap, roleFilter, statusFilter, memberSearch]);

  const unassignedCount = useMemo(() => users.filter((u) => !u.departmentId).length, [users]);
  const activeCount = useMemo(() => users.filter((u) => u.status === 'active').length, [users]);
  const disabledCount = users.length - activeCount;

  // Sync editing user drawer state whenever user opens a member
  const editingUser = useMemo(
    () => (editingUserId ? users.find((u) => u.id === editingUserId) ?? null : null),
    [editingUserId, users]
  );

  const openMemberDrawer = (u: OrgUser, initialTab: 'profile' | 'permissions' | 'security' = 'profile') => {
    setEditingUserId(u.id);
    setDrawerTab(initialTab);
    setDrawerProfile({
      displayName: u.displayName,
      email: u.email ?? '',
      phone: u.phone ?? '',
      jobTitle: u.jobTitle ?? '',
      employeeNo: u.employeeNo ?? '',
      departmentId: u.departmentId ?? '',
    });
    setDrawerRoles([...u.roles]);
    setDrawerGrants([...(u.directGrants ?? [])]);
    setDrawerDenies([...(u.directDenies ?? [])]);
    setDrawerPermSearch('');
    setResetPwd('');
    setResetRevokeSessions(true);
    setConfirmDeleteUser(false);
  };

  // Sync role editor fields when switching selected role
  const selectedRole = useMemo(
    () => roles.find((r) => r.key === selectedRoleKey) ?? roles[0] ?? null,
    [roles, selectedRoleKey]
  );

  useEffect(() => {
    if (selectedRole) {
      setRoleEditName(selectedRole.name);
      setRoleEditDesc(selectedRole.description ?? '');
      if (selectedRole.key !== selectedRoleKey) {
        setSelectedRoleKey(selectedRole.key);
      }
    }
  }, [selectedRole?.key, selectedRole?.name, selectedRole?.description]);

  // Compute inherited permissions for the drawer member based on currently checked drawerRoles
  const drawerRolePermSources = useMemo(() => {
    const map = new Map<string, string[]>();
    let isWildcard = false;
    for (const rk of drawerRoles) {
      const r = roleMap.get(rk);
      if (!r) continue;
      if (r.permissions.includes('*')) {
        isWildcard = true;
      }
      for (const pk of r.permissions) {
        const list = map.get(pk) ?? [];
        list.push(r.name);
        map.set(pk, list);
      }
    }
    return { map, isWildcard };
  }, [drawerRoles, roleMap]);

  const drawerEffectiveCount = useMemo(() => {
    if (drawerRolePermSources.isWildcard) return bootstrap.declaredPermissions.length;
    const denySet = new Set(drawerDenies);
    const set = new Set<string>();
    for (const pk of drawerRolePermSources.map.keys()) {
      if (!denySet.has(pk)) set.add(pk);
    }
    for (const pk of drawerGrants) {
      if (!denySet.has(pk)) set.add(pk);
    }
    return set.size;
  }, [drawerRolePermSources, drawerGrants, drawerDenies, bootstrap.declaredPermissions.length]);

  const setDrawerPermOverride = (permKey: string, mode: 'inherit' | 'grant' | 'deny') => {
    if (mode === 'inherit') {
      setDrawerGrants((prev) => prev.filter((p) => p !== permKey));
      setDrawerDenies((prev) => prev.filter((p) => p !== permKey));
    } else if (mode === 'grant') {
      setDrawerDenies((prev) => prev.filter((p) => p !== permKey));
      setDrawerGrants((prev) => (prev.includes(permKey) ? prev : [...prev, permKey]));
    } else {
      setDrawerGrants((prev) => prev.filter((p) => p !== permKey));
      setDrawerDenies((prev) => (prev.includes(permKey) ? prev : [...prev, permKey]));
    }
  };

  // ==================== Actions ====================

  const handleStartDirectChat = async (targetUser: OrgUser) => {
    try {
      const res = await invokePluginAction<{ channel: { id: string } }>(
        'official.im',
        'create_direct',
        { targetUserId: targetUser.id }
      );
      if (res.result.channel?.id && onNavigate) {
        onNavigate(`/im?channel=${encodeURIComponent(res.result.channel.id)}`);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newUser.roles.length === 0) {
      onToast(l('请至少选择 1 个角色', 'Select at least 1 role'), 'error');
      return;
    }
    setCreatingUser(true);
    try {
      const createRes = await invokePluginAction<{ loginHandle?: string }>('official.auth-org', 'create_user', {
        username: newUser.username,
        displayName: newUser.displayName,
        password: newUser.password,
        email: newUser.email || undefined,
        phone: newUser.phone || undefined,
        jobTitle: newUser.jobTitle || undefined,
        employeeNo: newUser.employeeNo || undefined,
        departmentId: newUser.departmentId || null,
        roles: newUser.roles,
      });
      const loginHandle = createRes?.result?.loginHandle || newUser.username;
      setShowCreateUserModal(false);
      setNewUser({
        username: '',
        displayName: '',
        password: '',
        email: '',
        phone: '',
        jobTitle: '',
        employeeNo: '',
        departmentId: selectedDeptId !== 'ALL' && selectedDeptId !== 'UNASSIGNED' ? selectedDeptId : 'dept_eng',
        roles: ['member'],
      });
      await load(true);
      onRefreshBootstrap();
      onToast(
        l(
          `成员已创建！登录账号：${loginHandle}（本组织自治命名，不与其他组织冲突）`,
          `Member created! Login handle: ${loginHandle}`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleSaveDrawerProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setSavingDrawer(true);
    try {
      await invokePluginAction('official.auth-org', 'update_user', {
        userId: editingUser.id,
        displayName: drawerProfile.displayName,
        email: drawerProfile.email,
        phone: drawerProfile.phone,
        jobTitle: drawerProfile.jobTitle,
        employeeNo: drawerProfile.employeeNo,
        departmentId: drawerProfile.departmentId || null,
      });
      await load(true);
      if (editingUser.id === currentUserId) onRefreshBootstrap();
      onToast(l('成员基本信息已保存', 'Member profile updated'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingDrawer(false);
    }
  };

  const handleSaveDrawerPermissions = async () => {
    if (!editingUser) return;
    if (drawerRoles.length === 0) {
      onToast(l('成员至少需要保留 1 个角色', 'Member must have at least 1 role'), 'error');
      return;
    }
    setSavingDrawer(true);
    try {
      await invokePluginAction('official.auth-org', 'update_user', {
        userId: editingUser.id,
        roles: drawerRoles,
        directGrants: drawerGrants,
        directDenies: drawerDenies,
      });
      await load(true);
      onRefreshBootstrap();
      onToast(
        l(
          `成员「${editingUser.displayName}」的角色与个人权限已实时生效`,
          `Roles & permissions for ${editingUser.displayName} updated`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingDrawer(false);
    }
  };

  const handleToggleUserStatus = async (u: OrgUser) => {
    const nextStatus = u.status === 'active' ? 'disabled' : 'active';
    setSavingDrawer(true);
    try {
      await invokePluginAction('official.auth-org', 'set_user_status', {
        userId: u.id,
        status: nextStatus,
      });
      await load(true);
      onRefreshBootstrap();
      onToast(
        nextStatus === 'disabled'
          ? l(`已停用「${u.displayName}」并强制下线其全部设备`, `${u.displayName} disabled & signed out`)
          : l(`已重新启用「${u.displayName}」`, `${u.displayName} re-enabled`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingDrawer(false);
    }
  };

  const handleAdminResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setSavingDrawer(true);
    try {
      await invokePluginAction('official.auth-org', 'admin_reset_password', {
        userId: editingUser.id,
        newPassword: resetPwd,
        revokeSessions: resetRevokeSessions,
      });
      setResetPwd('');
      await load(true);
      onToast(
        l(
          `已重置「${editingUser.displayName}」的登录密码${resetRevokeSessions ? '并清除旧登录会话' : ''}`,
          `Password reset for ${editingUser.displayName}`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingDrawer(false);
    }
  };

  const handleRevokeSessions = async (u: OrgUser) => {
    setSavingDrawer(true);
    try {
      const res = await invokePluginAction<{ revokedCount: number }>(
        'official.auth-org',
        'revoke_user_sessions',
        { userId: u.id }
      );
      await load(true);
      onToast(
        l(
          `已强制下线「${u.displayName}」的 ${res.result.revokedCount} 个活跃会话`,
          `Revoked ${res.result.revokedCount} active sessions`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingDrawer(false);
    }
  };

  const handleDeleteUser = async (u: OrgUser) => {
    setSavingDrawer(true);
    try {
      await invokePluginAction('official.auth-org', 'delete_user', { userId: u.id });
      setEditingUserId(null);
      setSelectedUserIds((prev) => prev.filter((id) => id !== u.id));
      await load(true);
      onRefreshBootstrap();
      onToast(l(`成员「${u.displayName}」已删除`, `Member ${u.displayName} deleted`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingDrawer(false);
    }
  };

  const handleBatchUpdate = async (patch: {
    departmentId?: string | null;
    roles?: string[];
    status?: 'active' | 'disabled';
  }) => {
    if (selectedUserIds.length === 0) return;
    setBatchBusy(true);
    try {
      await invokePluginAction('official.auth-org', 'batch_update_users', {
        userIds: selectedUserIds,
        ...patch,
      });
      setSelectedUserIds([]);
      setBatchDeptId('');
      setBatchRoleKey('');
      await load(true);
      onRefreshBootstrap();
      onToast(l(`已完成 ${selectedUserIds.length} 名成员的批量调整`, `Updated ${selectedUserIds.length} members`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleSaveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptModal) return;
    setSavingDept(true);
    try {
      if (deptModal.mode === 'create') {
        await invokePluginAction('official.auth-org', 'create_department', {
          name: deptModal.name,
          parentId: deptModal.parentId || null,
          leaderUserId: deptModal.leaderUserId || null,
          description: deptModal.description,
        });
        onToast(l(`部门「${deptModal.name}」已创建`, `Department "${deptModal.name}" created`));
      } else {
        await invokePluginAction('official.auth-org', 'update_department', {
          departmentId: deptModal.departmentId,
          name: deptModal.name,
          parentId: deptModal.parentId || null,
          leaderUserId: deptModal.leaderUserId || null,
          description: deptModal.description,
        });
        onToast(l(`部门「${deptModal.name}」已更新`, `Department "${deptModal.name}" updated`));
      }
      setDeptModal(null);
      await load(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingDept(false);
    }
  };

  const handleDeleteDepartment = async (dept: OrgDept) => {
    if (!window.confirm(l(`确定删除部门「${dept.name}」？部门成员与子部门将自动归属到上级部门。`, `Delete department "${dept.name}"? Members and sub-departments will move to parent.`))) {
      return;
    }
    try {
      await invokePluginAction('official.auth-org', 'delete_department', { departmentId: dept.id });
      if (selectedDeptId === dept.id) setSelectedDeptId('ALL');
      await load(true);
      onToast(l(`部门「${dept.name}」已删除`, `Department "${dept.name}" deleted`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  // Role operations
  const upsertRolePerms = async (role: OrgRole, nextPerms: string[], nextName?: string, nextDesc?: string) => {
    if (role.key === 'admin' && nextName === undefined) return;
    setSavingRole(true);
    try {
      await invokePluginAction('official.auth-org', 'upsert_role', {
        key: role.key,
        name: nextName ?? role.name,
        description: nextDesc ?? role.description ?? '',
        permissions: role.key === 'admin' ? ['*'] : nextPerms,
      });
      await load(true);
      onRefreshBootstrap();
      onToast(l(`角色「${nextName ?? role.name}」配置已实时生效`, `Role "${nextName ?? role.name}" updated`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingRole(false);
    }
  };

  const toggleRolePermission = async (role: OrgRole, permKey: string) => {
    if (!caps.canManageRoles || role.key === 'admin') return;
    const has = role.permissions.includes(permKey);
    const nextPerms = has
      ? role.permissions.filter((p) => p !== permKey)
      : [...role.permissions, permKey];
    await upsertRolePerms(role, nextPerms);
  };

  const togglePluginBatchPerms = async (role: OrgRole, pluginPerms: PermDecl[], grantAll: boolean) => {
    if (!caps.canManageRoles || role.key === 'admin') return;
    const keys = new Set(pluginPerms.map((p) => p.key));
    const base = role.permissions.filter((p) => !keys.has(p));
    const nextPerms = grantAll ? [...base, ...keys] : base;
    await upsertRolePerms(role, nextPerms);
  };

  const handleCreateCustomRole = async (e: React.FormEvent) => {
    e.preventDefault();
    const cloned = newRoleForm.cloneFrom ? roleMap.get(newRoleForm.cloneFrom) : undefined;
    const initialPerms = cloned
      ? cloned.permissions.includes('*')
        ? bootstrap.declaredPermissions.map((p) => p.key)
        : cloned.permissions
      : ['org.directory.read'];
    setSavingRole(true);
    try {
      await invokePluginAction('official.auth-org', 'upsert_role', {
        key: newRoleForm.key.trim().toLowerCase(),
        name: newRoleForm.name.trim(),
        description: newRoleForm.description.trim(),
        permissions: initialPerms,
      });
      const createdKey = newRoleForm.key.trim().toLowerCase();
      setShowCreateRoleModal(false);
      setNewRoleForm({ key: '', name: '', description: '', cloneFrom: 'member' });
      await load(true);
      setSelectedRoleKey(createdKey);
      onToast(l(`自定义角色「${newRoleForm.name.trim()}」已创建`, `Custom role created`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingRole(false);
    }
  };

  const handleDeleteRole = async (role: OrgRole) => {
    if (
      !window.confirm(
        l(
          `确定删除自定义角色「${role.name}」？仅持有该角色的成员将自动调整为「正式员工」。`,
          `Delete custom role "${role.name}"? Members holding only this role will fall back to "member".`
        )
      )
    ) {
      return;
    }
    try {
      await invokePluginAction('official.auth-org', 'delete_role', { key: role.key });
      setSelectedRoleKey('member');
      await load(true);
      onRefreshBootstrap();
      onToast(l(`角色「${role.name}」已删除`, `Role "${role.name}" deleted`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSetRoleMember = async (roleKey: string, userId: string, assign: boolean) => {
    try {
      await invokePluginAction('official.auth-org', 'set_role_member', { roleKey, userId, assign });
      setAddMemberRoleUserId('');
      await load(true);
      onRefreshBootstrap();
      onToast(assign ? l('已将成员加入该角色', 'Member added to role') : l('已移出该角色', 'Member removed from role'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  // Recursive department tree renderer
  const renderDeptNodes = (parentKey: string, depth: number) => {
    const children = deptChildrenMap.get(parentKey) ?? [];
    return children.map((dept) => {
      const subDepts = deptChildrenMap.get(dept.id) ?? [];
      const expanded = Boolean(expandedDeptIds[dept.id]);
      const active = selectedDeptId === dept.id;
      const count = deptMemberCountMap.get(dept.id) ?? 0;
      const leader = dept.leaderUserId ? userMap.get(dept.leaderUserId) : null;
      return (
        <div key={dept.id}>
          <div
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => setSelectedDeptId(dept.id)}
            className={`group flex items-center justify-between gap-1.5 pr-2 py-1.5 rounded-lg text-xs cursor-pointer transition ${
              active
                ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/35'
                : 'text-slate-300 hover:bg-slate-800/70 border border-transparent'
            }`}
          >
            <div className="flex items-center gap-1 min-w-0 flex-1">
              {subDepts.length > 0 ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedDeptIds((prev) => ({ ...prev, [dept.id]: !prev[dept.id] }));
                  }}
                  className="p-0.5 rounded hover:bg-slate-700/60 text-slate-400 shrink-0 cursor-pointer"
                >
                  {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                </button>
              ) : (
                <span className="w-4 shrink-0" />
              )}
              <Building2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{localizeText(dept.name)}</div>
                {leader && (
                  <div className="text-[10px] text-slate-500 truncate">
                    {l('负责人', 'Lead')}: {leader.displayName}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              {caps.canManageDepartments && (
                <div className="hidden group-hover:flex items-center gap-0.5 mr-0.5">
                  <button
                    type="button"
                    title={l('新建子部门', 'Add Sub-department')}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeptModal({
                        mode: 'create',
                        name: '',
                        parentId: dept.id,
                        leaderUserId: '',
                        description: '',
                      });
                    }}
                    className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-emerald-400 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title={l('编辑部门', 'Edit Department')}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeptModal({
                        mode: 'edit',
                        departmentId: dept.id,
                        name: dept.name,
                        parentId: dept.parentId ?? '',
                        leaderUserId: dept.leaderUserId ?? '',
                        description: dept.description ?? '',
                      });
                    }}
                    className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-indigo-300 cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  {dept.id !== 'dept_hq' && (
                    <button
                      type="button"
                      title={l('删除部门', 'Delete Department')}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteDepartment(dept);
                      }}
                      className="p-1 rounded hover:bg-rose-950/70 text-slate-400 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              )}
              <span className="text-[10px] font-mono text-slate-500 px-1.5 py-0.5 rounded bg-slate-950/60">
                {count}
              </span>
            </div>
          </div>
          {expanded && subDepts.length > 0 && renderDeptNodes(dept.id, depth + 1)}
        </div>
      );
    });
  };

  const riskBadge = (risk?: string) => {
    if (risk === 'critical') {
      return (
        <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-rose-500/15 text-rose-400 border border-rose-500/25">
          {l('高危', 'Critical')}
        </span>
      );
    }
    if (risk === 'write') {
      return (
        <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-400 border border-amber-500/25">
          {l('写入', 'Write')}
        </span>
      );
    }
    return (
      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-800 text-slate-400 border border-slate-700">
        {l('只读', 'Read')}
      </span>
    );
  };

  const allFilteredSelected =
    filteredUsers.length > 0 && filteredUsers.every((u) => selectedUserIds.includes(u.id));

  const roleMembers = useMemo(
    () => (selectedRole ? users.filter((u) => u.roles.includes(selectedRole.key)) : []),
    [users, selectedRole]
  );
  const roleNonMembers = useMemo(
    () => (selectedRole ? users.filter((u) => !u.roles.includes(selectedRole.key)) : []),
    [users, selectedRole]
  );

  return (
    <div className="h-full flex flex-col overflow-hidden bg-slate-950/30">
      {/* ==================== Top Header & Segmented Tabs ==================== */}
      <div className="shrink-0 border-b border-slate-800 bg-slate-900/70 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-indigo-400 shrink-0" />
              {l('组织架构、通讯录与权限管理', 'People, Directory & Roles')}
            </h2>
            <div className="flex items-center gap-1.5 text-[11px]">
              <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700/80">
                {l(`${activeCount} 启用`, `${activeCount} Active`)}
                {disabledCount > 0 ? l(` · ${disabledCount} 停用`, ` · ${disabledCount} Disabled`) : ''}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700/80">
                {l(`${departments.length} 部门`, `${departments.length} Depts`)}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700/80">
                {l(`${roles.length} 角色`, `${roles.length} Roles`)}
              </span>
            </div>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            {caps.canManageUsers || caps.canManageRoles || caps.canManageDepartments
              ? l(
                  '支持多级部门树、成员资料编辑、多角色分配、个人特例权限覆写（授予/禁用）、密码重置与强退会话。',
                  'Manage department hierarchy, member profiles, role-based permissions, per-user overrides, password resets & active sessions.'
                )
              : l(
                  '企业通讯录视图：可按部门检索同事并一键发起私聊（需管理员权限方可调整成员与角色）。',
                  'Directory view: browse departments, search colleagues, and start direct messages.'
                )}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Segmented Navigation */}
          <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-950/80 border border-slate-800">
            <button
              type="button"
              onClick={() => setActiveTab('members')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'members'
                  ? 'bg-indigo-600 text-white shadow-xs keep-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              {l('组织与成员', 'Members')}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('roles')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'roles'
                  ? 'bg-indigo-600 text-white shadow-xs keep-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              {l('角色与权限', 'Roles')}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('matrix')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'matrix'
                  ? 'bg-indigo-600 text-white shadow-xs keep-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              {l('权限总览矩阵', 'Matrix')}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('federation')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'federation'
                  ? 'bg-emerald-600 text-white shadow-xs keep-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              {l('跨站联邦接入', 'Federation')}
            </button>
          </div>

          <button
            type="button"
            onClick={() => void load()}
            title={l('刷新数据', 'Refresh')}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {caps.canManageUsers && onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('/plugins?tab=enterprise')}
              title={l('导出组织核心业务数据与合规审计', 'Export workspace core data & audit logs')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-emerald-300 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {l('数据备份与导出', 'Data Export')}
            </button>
          )}

          {caps.canManageUsers && activeTab === 'members' && (
            <button
              type="button"
              onClick={() => {
                setNewUser((cur) => ({
                  ...cur,
                  departmentId:
                    selectedDeptId !== 'ALL' && selectedDeptId !== 'UNASSIGNED'
                      ? selectedDeptId
                      : cur.departmentId || 'dept_eng',
                }));
                setShowCreateUserModal(true);
              }}
              className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white shadow-sm cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              {l('新增成员', 'Add Member')}
            </button>
          )}
          {caps.canManageRoles && activeTab === 'roles' && (
            <button
              type="button"
              onClick={() => setShowCreateRoleModal(true)}
              className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white shadow-sm cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {l('新建自定义角色', 'New Role')}
            </button>
          )}
        </div>
      </div>

      {/* ==================== TAB 1: ORGANIZATION TREE & MEMBERS ==================== */}
      {activeTab === 'federation' && (
        <OrgFederationPanel
          bootstrap={bootstrap}
          canManage={caps.canManageUsers}
          onRefreshBootstrap={onRefreshBootstrap}
          onToast={onToast}
        />
      )}

      {activeTab === 'members' && (
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          {/* Left Department Tree Sidebar */}
          <aside className="w-full md:w-64 lg:w-72 shrink-0 border-b md:border-b-0 md:border-r border-slate-800 bg-slate-900/40 flex flex-col max-h-56 md:max-h-none">
            <div className="px-3.5 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-indigo-400" />
                {l('组织架构', 'Departments')}
              </span>
              {caps.canManageDepartments && (
                <button
                  type="button"
                  onClick={() =>
                    setDeptModal({
                      mode: 'create',
                      name: '',
                      parentId:
                        selectedDeptId !== 'ALL' && selectedDeptId !== 'UNASSIGNED'
                          ? selectedDeptId
                          : 'dept_hq',
                      leaderUserId: '',
                      description: '',
                    })
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer"
                >
                  <FolderPlus className="w-3 h-3 text-emerald-400" />
                  {l('新建部门', 'Add')}
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
              <button
                type="button"
                onClick={() => setSelectedDeptId('ALL')}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition ${
                  selectedDeptId === 'ALL'
                    ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/35'
                    : 'text-slate-300 hover:bg-slate-800/70 border border-transparent'
                }`}
              >
                <span className="flex items-center gap-1.5 font-medium">
                  <Users className="w-3.5 h-3.5 text-indigo-400" />
                  {l('全部组织成员', 'All Members')}
                </span>
                <span className="text-[10px] font-mono text-slate-500 px-1.5 py-0.5 rounded bg-slate-950/60">
                  {users.length}
                </span>
              </button>

              {renderDeptNodes('__root__', 0)}

              {unassignedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedDeptId('UNASSIGNED')}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition ${
                    selectedDeptId === 'UNASSIGNED'
                      ? 'bg-amber-500/15 text-amber-300 border border-amber-500/35'
                      : 'text-slate-400 hover:bg-slate-800/70 border border-transparent'
                  }`}
                >
                  <span>{l('未分配部门', 'Unassigned')}</span>
                  <span className="text-[10px] font-mono text-slate-500 px-1.5 py-0.5 rounded bg-slate-950/60">
                    {unassignedCount}
                  </span>
                </button>
              )}
            </div>
          </aside>

          {/* Right Member List & Filters */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            {/* Search & Filter Toolbar */}
            <div className="shrink-0 px-4 py-3 border-b border-slate-800/80 bg-slate-900/30 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  placeholder={l(
                    '搜索姓名、@用户名、职位、工号、邮箱或手机号...',
                    'Search name, @username, title, email, phone...'
                  )}
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 focus:border-indigo-500/60 text-xs text-slate-100 outline-none"
                />
              </div>
              <select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className="rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
              >
                <option value="ALL">{l('全部角色', 'All Roles')}</option>
                {roles.map((r) => (
                  <option key={r.key} value={r.key}>
                    {localizeText(r.name)}
                  </option>
                ))}
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'active' | 'disabled')}
                className="rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
              >
                <option value="ALL">{l('全部状态', 'All Status')}</option>
                <option value="active">{l('正常启用', 'Active')}</option>
                <option value="disabled">{l('已停用', 'Disabled')}</option>
              </select>
            </div>

            {/* Selected Department Header & Batch Action Bar */}
            {selectedDeptId !== 'ALL' && selectedDeptId !== 'UNASSIGNED' && deptMap.get(selectedDeptId) && (
              <div className="shrink-0 px-4 py-2 border-b border-slate-800/60 bg-indigo-950/15 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <Building2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="font-semibold text-white truncate">
                    {localizeText(deptMap.get(selectedDeptId)?.name)}
                  </span>
                  {deptMap.get(selectedDeptId)?.description && (
                    <span className="text-slate-400 truncate">
                      · {deptMap.get(selectedDeptId)?.description}
                    </span>
                  )}
                </div>
                {caps.canManageDepartments && (
                  <button
                    type="button"
                    onClick={() => {
                      const d = deptMap.get(selectedDeptId)!;
                      setDeptModal({
                        mode: 'edit',
                        departmentId: d.id,
                        name: d.name,
                        parentId: d.parentId ?? '',
                        leaderUserId: d.leaderUserId ?? '',
                        description: d.description ?? '',
                      });
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" /> {l('编辑本部门', 'Edit Dept')}
                  </button>
                )}
              </div>
            )}

            {(caps.canManageUsers || caps.canManageRoles) && selectedUserIds.length > 0 && (
              <div className="shrink-0 px-4 py-2 border-b border-indigo-500/30 bg-indigo-950/35 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-indigo-300">
                  {l(`已勾选 ${selectedUserIds.length} 名成员`, `${selectedUserIds.length} selected`)}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {caps.canManageUsers && (
                    <div className="inline-flex items-center gap-1">
                      <select
                        value={batchDeptId}
                        onChange={(e) => setBatchDeptId(e.target.value)}
                        className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-[11px] text-slate-200"
                      >
                        <option value="">{l('批量调部门…', 'Move to dept...')}</option>
                        {flatDeptOptions.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                      {batchDeptId && (
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => void handleBatchUpdate({ departmentId: batchDeptId })}
                          className="keep-white px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-[11px] text-white cursor-pointer"
                        >
                          {l('确认', 'Apply')}
                        </button>
                      )}
                    </div>
                  )}
                  {caps.canManageRoles && (
                    <div className="inline-flex items-center gap-1">
                      <select
                        value={batchRoleKey}
                        onChange={(e) => setBatchRoleKey(e.target.value)}
                        className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-[11px] text-slate-200"
                      >
                        <option value="">{l('批量设角色…', 'Assign role...')}</option>
                        {roles.map((r) => (
                          <option key={r.key} value={r.key}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                      {batchRoleKey && (
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => void handleBatchUpdate({ roles: [batchRoleKey] })}
                          className="keep-white px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-[11px] text-white cursor-pointer"
                        >
                          {l('应用', 'Apply')}
                        </button>
                      )}
                    </div>
                  )}
                  {caps.canManageUsers && (
                    <>
                      <button
                        type="button"
                        disabled={batchBusy}
                        onClick={() => void handleBatchUpdate({ status: 'active' })}
                        className="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[11px] text-emerald-300 cursor-pointer"
                      >
                        {l('批量启用', 'Enable')}
                      </button>
                      <button
                        type="button"
                        disabled={batchBusy}
                        onClick={() => void handleBatchUpdate({ status: 'disabled' })}
                        className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-[11px] text-rose-300 cursor-pointer"
                      >
                        {l('批量停用', 'Disable')}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedUserIds([])}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
                  >
                    {l('取消', 'Clear')}
                  </button>
                </div>
              </div>
            )}

            {/* Member List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {(caps.canManageUsers || caps.canManageRoles) && filteredUsers.length > 0 && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 px-3 pb-1 text-[11px] text-slate-400">
                  <label className="inline-flex items-center gap-2 cursor-pointer whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={allFilteredSelected}
                      onChange={() => {
                        if (allFilteredSelected) {
                          setSelectedUserIds([]);
                        } else {
                          setSelectedUserIds(filteredUsers.map((u) => u.id));
                        }
                      }}
                      className="accent-indigo-500"
                    />
                    <span>
                      {l(
                        `全选当前列表（共 ${filteredUsers.length} 人）`,
                        `Select all (${filteredUsers.length})`
                      )}
                    </span>
                  </label>
                  <span className="text-slate-500 sm:text-slate-400">
                    {l('点击成员行可修改资料、角色与个人权限', 'Click any member to inspect or edit')}
                  </span>
                </div>
              )}

              {filteredUsers.map((u) => {
                const isSelf = u.id === currentUserId;
                const deptName = u.departmentId
                  ? localizeText(deptMap.get(u.departmentId)?.name) || l('未分配', 'Unassigned')
                  : l('未分配', 'Unassigned');
                const grantCount = u.directGrants?.length ?? 0;
                const denyCount = u.directDenies?.length ?? 0;
                const checked = selectedUserIds.includes(u.id);
                const isSelectedDrawer = editingUserId === u.id;

                return (
                  <div
                    key={u.id}
                    onClick={() => openMemberDrawer(u, 'profile')}
                    className={`group flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition cursor-pointer ${
                      isSelectedDrawer
                        ? 'bg-indigo-600/15 border-indigo-500/50'
                        : u.status === 'disabled'
                          ? 'bg-slate-900/40 border-slate-800/70 opacity-75 hover:opacity-100 hover:border-slate-700'
                          : 'bg-slate-900/70 border-slate-800 hover:border-slate-700 hover:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      {(caps.canManageUsers || caps.canManageRoles) && (
                        <input
                          type="checkbox"
                          checked={checked}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() =>
                            setSelectedUserIds((prev) =>
                              checked ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                            )
                          }
                          className="accent-indigo-500 shrink-0 cursor-pointer"
                        />
                      )}
                      <div className="relative shrink-0">
                        <div
                          className={`keep-white w-9 h-9 rounded-xl bg-gradient-to-br ${avatarGradient(u.id)} flex items-center justify-center text-xs font-bold text-white shadow-xs`}
                        >
                          {userInitials(u.displayName)}
                        </div>
                        <span
                          title={u.status === 'active' ? l('账号正常', 'Active') : l('已停用', 'Disabled')}
                          className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-slate-900 ${
                            u.status === 'active' ? 'bg-emerald-400' : 'bg-rose-500'
                          }`}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-white truncate">
                            {u.orgDisplayName || u.displayName}
                          </span>
                          <span className="text-[11px] font-mono text-slate-500">
                            @{u.orgUsername || u.username}
                          </span>
                          {u.loginHandle && u.loginHandle !== (u.orgUsername || u.username) && !u.homeServer && (
                            <span
                              title={l('组织专属登录账号', 'Org-scoped login handle')}
                              className="px-1.5 py-0.2 rounded bg-slate-800/90 border border-slate-700/70 text-[10px] font-mono text-slate-300"
                            >
                              {u.loginHandle}
                            </span>
                          )}
                          {(u.membershipType === 'external_federated' || u.homeServer) && (
                            <span
                              title={u.federatedHandle || u.homeServer || ''}
                              className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 text-[10px] font-medium"
                            >
                              <Globe className="w-2.5 h-2.5" />
                              {l(`外部 · ${u.homeServer || '跨站'}`, `External · ${u.homeServer || 'Federated'}`)}
                            </span>
                          )}
                          {isSelf && (
                            <span className="px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 text-[10px] font-medium">
                              {l('我', 'You')}
                            </span>
                          )}
                          {u.jobTitle && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 text-[10px]">
                              <Briefcase className="w-2.5 h-2.5 text-slate-400" />
                              {u.jobTitle}
                            </span>
                          )}
                          {u.employeeNo && (
                            <span className="text-[10px] font-mono text-slate-500">#{u.employeeNo}</span>
                          )}
                          {u.status === 'disabled' && (
                            <span className="px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-400 text-[10px] font-medium">
                              {l('已停用', 'Disabled')}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-3 mt-1 text-[11px] text-slate-400 flex-wrap">
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="w-3 h-3 text-slate-500" />
                            {deptName}
                          </span>
                          {u.email && (
                            <span className="inline-flex items-center gap-1 truncate max-w-[200px]">
                              <Mail className="w-3 h-3 text-slate-500 shrink-0" />
                              <span className="truncate">{u.email}</span>
                            </span>
                          )}
                          {u.phone && (
                            <span className="inline-flex items-center gap-1">
                              <Phone className="w-3 h-3 text-slate-500" />
                              {u.phone}
                            </span>
                          )}
                          {(u.activeSessionCount ?? 0) > 0 && (
                            <span className="text-[10px] text-emerald-400">
                              ● {l(`${u.activeSessionCount} 台设备在线`, `${u.activeSessionCount} active`)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Roles + Per-user Overrides + Quick Actions */}
                    <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                      <div className="flex flex-wrap items-center gap-1">
                        {u.roles.map((rk) => {
                          const roleObj = roleMap.get(rk);
                          return (
                            <span
                              key={rk}
                              className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                                rk === 'admin'
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                  : rk === 'manager'
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                              }`}
                            >
                              {roleObj ? localizeText(roleObj.name) : rk}
                            </span>
                          );
                        })}
                        {grantCount > 0 && (
                          <span
                            title={l('包含额外授予的个人特例权限', 'Has direct permission grants')}
                            className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                          >
                            +{grantCount} {l('特例', 'grant')}
                          </span>
                        )}
                        {denyCount > 0 && (
                          <span
                            title={l('包含强制禁用的个人权限', 'Has direct permission denies')}
                            className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-rose-500/15 text-rose-400 border border-rose-500/30"
                          >
                            -{denyCount} {l('禁用', 'deny')}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        {!isSelf && u.status === 'active' && onNavigate && (
                          <button
                            type="button"
                            title={l('发起私聊', 'Direct Message')}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleStartDirectChat(u);
                            }}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-indigo-600/30 border border-slate-700 text-slate-300 hover:text-indigo-300 cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {(caps.canManageUsers || caps.canManageRoles) && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openMemberDrawer(u, caps.canManageRoles ? 'permissions' : 'profile');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-medium text-slate-200 cursor-pointer"
                          >
                            <SlidersHorizontal className="w-3 h-3 text-indigo-400" />
                            {l('管理', 'Manage')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {filteredUsers.length === 0 && (
                <div className="py-16 text-center text-xs text-slate-500 space-y-2">
                  <Users className="w-8 h-8 mx-auto text-slate-600" />
                  <div>{l('当前筛选条件下没有匹配的组织成员', 'No matching members found')}</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: ROLE & PLUGIN PERMISSION WORKBENCH ==================== */}
      {activeTab === 'roles' && (
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          {/* Left Role List */}
          <aside className="w-full md:w-64 lg:w-72 shrink-0 border-b md:border-b-0 md:border-r border-slate-800 bg-slate-900/40 flex flex-col max-h-56 md:max-h-none">
            <div className="px-3.5 py-2.5 border-b border-slate-800/80 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-emerald-400" />
                {l(`全部角色（${roles.length}）`, `All Roles (${roles.length})`)}
              </span>
              {caps.canManageRoles && (
                <button
                  type="button"
                  onClick={() => setShowCreateRoleModal(true)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer"
                >
                  <Plus className="w-3 h-3 text-emerald-400" />
                  {l('新建', 'New')}
                </button>
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {roles.map((r) => {
                const active = selectedRole?.key === r.key;
                const count = users.filter((u) => u.roles.includes(r.key)).length;
                const isWild = r.permissions.includes('*');
                return (
                  <button
                    key={r.key}
                    type="button"
                    onClick={() => setSelectedRoleKey(r.key)}
                    className={`w-full text-left px-3 py-2 rounded-xl border transition cursor-pointer ${
                      active
                        ? 'bg-indigo-600/20 border-indigo-500/45 text-white'
                        : 'bg-slate-950/40 border-slate-800/80 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate">{localizeText(r.name)}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.2 rounded shrink-0 ${
                          r.isSystem
                            ? 'bg-slate-800 text-slate-400'
                            : 'bg-indigo-500/20 text-indigo-300'
                        }`}
                      >
                        {r.isSystem ? l('系统', 'System') : l('自定义', 'Custom')}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1 text-[10px] text-slate-500">
                      <span className="font-mono truncate">{r.key}</span>
                      <span className="shrink-0">
                        {count} {l('人', 'u')} · {isWild ? l('全量 *', 'All *') : `${r.permissions.length} ${l('项', 'p')}`}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Role Editor */}
          {selectedRole && (
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
              {/* Role Metadata & Sub-tabs */}
              <div className="shrink-0 px-5 py-3.5 border-b border-slate-800 bg-slate-900/40 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex-1 min-w-[220px] space-y-1.5">
                    {caps.canManageRoles ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          value={roleEditName}
                          onChange={(e) => setRoleEditName(e.target.value)}
                          className="rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-1 text-sm font-semibold text-white w-48"
                        />
                        <input
                          value={roleEditDesc}
                          onChange={(e) => setRoleEditDesc(e.target.value)}
                          placeholder={l('角色职责说明…', 'Role description...')}
                          className="rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-1 text-xs text-slate-300 flex-1 min-w-[200px]"
                        />
                        {(roleEditName !== selectedRole.name ||
                          roleEditDesc !== (selectedRole.description ?? '')) && (
                          <button
                            type="button"
                            disabled={savingRole}
                            onClick={() =>
                              void upsertRolePerms(
                                selectedRole,
                                selectedRole.permissions,
                                roleEditName,
                                roleEditDesc
                              )
                            }
                            className="keep-white px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer"
                          >
                            {l('保存名称/说明', 'Save Info')}
                          </button>
                        )}
                      </div>
                    ) : (
                      <div>
                        <div className="text-sm font-bold text-white">{selectedRole.name}</div>
                        <div className="text-xs text-slate-400">{selectedRole.description}</div>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="inline-flex p-0.5 rounded-lg bg-slate-950 border border-slate-800">
                      <button
                        type="button"
                        onClick={() => setRoleSubTab('perms')}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                          roleSubTab === 'perms'
                            ? 'bg-slate-800 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {l('插件权限配置', 'Permissions')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setRoleSubTab('members')}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                          roleSubTab === 'members'
                            ? 'bg-slate-800 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {l(`角色成员 (${roleMembers.length})`, `Members (${roleMembers.length})`)}
                      </button>
                    </div>

                    {caps.canManageRoles &&
                      !selectedRole.isSystem &&
                      !['admin', 'manager', 'member'].includes(selectedRole.key) && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteRole(selectedRole)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {l('删除角色', 'Delete')}
                        </button>
                      )}
                  </div>
                </div>

                {selectedRole.key === 'admin' && (
                  <div className="text-xs text-amber-300 bg-amber-950/35 border border-amber-500/30 rounded-xl px-3 py-2 flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                    {l(
                      '超级管理员（admin）内置全量通配符权限 `*` 不可裁剪；如需精细化分权，请编辑其他角色、新建自定义角色，或在成员详情中配置个人特例权限。',
                      'Super Admin (`admin`) holds wildcard `*` permissions. Customize other roles, create custom roles, or configure per-user overrides.'
                    )}
                  </div>
                )}
              </div>

              {roleSubTab === 'perms' ? (
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  {/* Permission Filter Bar */}
                  <div className="shrink-0 px-5 py-2.5 border-b border-slate-800/70 flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[180px]">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        value={permSearch}
                        onChange={(e) => setPermSearch(e.target.value)}
                        placeholder={l('搜索权限名称、标识或插件…', 'Search permission name, key or plugin...')}
                        className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100 outline-none"
                      />
                    </div>
                    <select
                      value={riskFilter}
                      onChange={(e) => setRiskFilter(e.target.value as 'ALL' | 'read' | 'write' | 'critical')}
                      className="rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
                    >
                      <option value="ALL">{l('全部风险等级', 'All Risk Levels')}</option>
                      <option value="critical">{l('仅高危权限', 'Critical Only')}</option>
                      <option value="write">{l('仅写入权限', 'Write Only')}</option>
                      <option value="read">{l('仅只读权限', 'Read Only')}</option>
                    </select>
                  </div>

                  {/* Grouped by Plugin */}
                  <div className="flex-1 overflow-y-auto p-5 space-y-4">
                    {permissionsByPlugin.map((group) => {
                      const q = permSearch.trim().toLowerCase();
                      const visiblePerms = group.perms.filter((p) => {
                        if (riskFilter !== 'ALL' && p.riskLevel !== riskFilter) return false;
                        if (q) {
                          const hay = `${p.name} ${p.key} ${group.pluginName} ${group.pluginId}`.toLowerCase();
                          if (!hay.includes(q)) return false;
                        }
                        return true;
                      });
                      if (visiblePerms.length === 0) return null;

                      const isWild = selectedRole.permissions.includes('*');
                      const grantedCount = isWild
                        ? group.perms.length
                        : group.perms.filter((p) => selectedRole.permissions.includes(p.key)).length;

                      return (
                        <div
                          key={group.pluginId}
                          className="rounded-2xl border border-slate-800 bg-slate-900/60 overflow-hidden"
                        >
                          <div className="px-4 py-2.5 border-b border-slate-800/80 bg-slate-900/90 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <ShieldCheck className="w-4 h-4 text-indigo-400 shrink-0" />
                              <span className="text-xs font-semibold text-white truncate">
                                {group.pluginName}
                              </span>
                              <span className="text-[10px] font-mono text-slate-500">
                                {group.pluginId}
                              </span>
                              <span className="px-1.5 py-0.2 rounded-full bg-indigo-500/15 text-indigo-300 text-[10px] font-mono">
                                {grantedCount}/{group.perms.length}
                              </span>
                            </div>
                            {caps.canManageRoles && selectedRole.key !== 'admin' && (
                              <div className="flex items-center gap-1.5 text-[11px]">
                                <button
                                  type="button"
                                  disabled={savingRole}
                                  onClick={() => void togglePluginBatchPerms(selectedRole, group.perms, true)}
                                  className="px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-emerald-600/25 text-slate-300 hover:text-emerald-300 cursor-pointer"
                                >
                                  {l('本组全选', 'Select All')}
                                </button>
                                <button
                                  type="button"
                                  disabled={savingRole}
                                  onClick={() => void togglePluginBatchPerms(selectedRole, group.perms, false)}
                                  className="px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-rose-600/25 text-slate-300 hover:text-rose-300 cursor-pointer"
                                >
                                  {l('清空', 'Clear')}
                                </button>
                              </div>
                            )}
                          </div>

                          <div className="grid grid-cols-1 xl:grid-cols-2 gap-2 p-3">
                            {visiblePerms.map((perm) => {
                              const checked = isWild || selectedRole.permissions.includes(perm.key);
                              return (
                                <label
                                  key={perm.key}
                                  className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 transition ${
                                    checked
                                      ? 'bg-indigo-600/10 border-indigo-500/35'
                                      : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                                  } ${caps.canManageRoles && selectedRole.key !== 'admin' ? 'cursor-pointer' : 'opacity-85'}`}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="text-xs font-medium text-slate-100">
                                        {perm.name}
                                      </span>
                                      {riskBadge(perm.riskLevel)}
                                    </div>
                                    <div className="text-[10px] font-mono text-slate-500 truncate mt-0.5">
                                      {perm.key}
                                    </div>
                                  </div>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={!caps.canManageRoles || selectedRole.key === 'admin' || savingRole}
                                    onChange={() => void toggleRolePermission(selectedRole, perm.key)}
                                    className="w-4 h-4 accent-indigo-500 shrink-0 cursor-pointer"
                                  />
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                /* Role Members Sub-tab */
                <div className="flex-1 overflow-y-auto p-5 space-y-4">
                  {caps.canManageRoles && (
                    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 flex flex-wrap items-center gap-2">
                      <select
                        value={addMemberRoleUserId}
                        onChange={(e) => setAddMemberRoleUserId(e.target.value)}
                        className="flex-1 min-w-[200px] rounded-xl bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-slate-200"
                      >
                        <option value="">
                          {l('选择要加入此角色的组织成员…', 'Select a member to assign this role...')}
                        </option>
                        {roleNonMembers.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.displayName} (@{u.username})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!addMemberRoleUserId}
                        onClick={() =>
                          void handleSetRoleMember(selectedRole.key, addMemberRoleUserId, true)
                        }
                        className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-xs font-medium text-white cursor-pointer"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        {l('添加到角色', 'Assign')}
                      </button>
                    </div>
                  )}

                  <div className="space-y-2">
                    {roleMembers.map((u) => (
                      <div
                        key={u.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`keep-white w-8 h-8 rounded-lg bg-gradient-to-br ${avatarGradient(u.id)} flex items-center justify-center text-[11px] font-bold text-white shrink-0`}
                          >
                            {userInitials(u.displayName)}
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">
                              {u.displayName}{' '}
                              <span className="font-mono text-slate-500 font-normal">@{u.username}</span>
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {u.departmentId
                                ? localizeText(deptMap.get(u.departmentId)?.name) || l('未分配', 'Unassigned')
                                : l('未分配', 'Unassigned')}
                              {u.jobTitle ? ` · ${u.jobTitle}` : ''}
                            </div>
                          </div>
                        </div>

                        {caps.canManageRoles && (
                          <button
                            type="button"
                            onClick={() => void handleSetRoleMember(selectedRole.key, u.id, false)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-950/70 border border-slate-700 hover:border-rose-500/40 text-[11px] text-slate-300 hover:text-rose-300 cursor-pointer"
                          >
                            <UserMinus className="w-3 h-3" />
                            {l('移出角色', 'Remove')}
                          </button>
                        )}
                      </div>
                    ))}
                    {roleMembers.length === 0 && (
                      <div className="py-12 text-center text-xs text-slate-500">
                        {l('暂无成员拥有该角色', 'No members currently assigned to this role')}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3: CROSS-ROLE COMPARISON MATRIX ==================== */}
      {activeTab === 'matrix' && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="shrink-0 px-5 py-3 border-b border-slate-800 bg-slate-900/40 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={matrixSearch}
                onChange={(e) => setMatrixSearch(e.target.value)}
                placeholder={l('过滤权限项或插件…', 'Filter permissions or plugins...')}
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100 outline-none"
              />
            </div>
            <select
              value={matrixRiskFilter}
              onChange={(e) => setMatrixRiskFilter(e.target.value as 'ALL' | 'read' | 'write' | 'critical')}
              className="rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
            >
              <option value="ALL">{l('全部风险等级', 'All Risk Levels')}</option>
              <option value="critical">{l('高危', 'Critical')}</option>
              <option value="write">{l('写入', 'Write')}</option>
              <option value="read">{l('只读', 'Read')}</option>
            </select>
            <span className="text-[11px] text-slate-400 ml-auto">
              {caps.canManageRoles
                ? l('点击任意非 admin 单元格即可实时开关对应角色权限', 'Click any non-admin cell to toggle live')
                : l('只读预览模式', 'Read-only preview')}
            </span>
          </div>

          <div className="flex-1 overflow-auto p-4">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-slate-900 border-b border-slate-700">
                <tr>
                  <th className="text-left px-3 py-2.5 font-semibold text-slate-300 min-w-[260px]">
                    {l('插件 / 权限项', 'Plugin / Permission')}
                  </th>
                  {roles.map((r) => (
                    <th
                      key={r.key}
                      className="text-center px-3 py-2.5 font-semibold text-slate-200 min-w-[104px]"
                    >
                      <div className="truncate">{localizeText(r.name)}</div>
                      <div className="text-[10px] font-mono text-slate-500 font-normal">{r.key}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {permissionsByPlugin.map((group) => {
                  const q = matrixSearch.trim().toLowerCase();
                  const visible = group.perms.filter((p) => {
                    if (matrixRiskFilter !== 'ALL' && p.riskLevel !== matrixRiskFilter) return false;
                    if (q && !`${p.name} ${p.key} ${group.pluginName}`.toLowerCase().includes(q)) {
                      return false;
                    }
                    return true;
                  });
                  if (visible.length === 0) return null;
                  return [
                    <tr key={`grp_${group.pluginId}`} className="bg-slate-900/90 border-y border-slate-800">
                      <td colSpan={roles.length + 1} className="px-3 py-1.5 font-semibold text-indigo-300">
                        {group.pluginName}{' '}
                        <span className="text-[10px] font-mono text-slate-500 font-normal">
                          ({group.pluginId})
                        </span>
                      </td>
                    </tr>,
                    ...visible.map((perm) => (
                      <tr
                        key={perm.key}
                        className="border-b border-slate-800/70 hover:bg-slate-900/40 transition"
                      >
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-100 font-medium">{perm.name}</span>
                            {riskBadge(perm.riskLevel)}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500">{perm.key}</div>
                        </td>
                        {roles.map((r) => {
                          const isWild = r.permissions.includes('*');
                          const has = isWild || r.permissions.includes(perm.key);
                          const editable = caps.canManageRoles && r.key !== 'admin';
                          return (
                            <td key={r.key} className="text-center px-3 py-2">
                              <button
                                type="button"
                                disabled={!editable || savingRole}
                                onClick={() => void toggleRolePermission(r, perm.key)}
                                title={
                                  r.key === 'admin'
                                    ? l('超级管理员默认拥有全部权限', 'Admin has wildcard *')
                                    : `${r.name} · ${perm.name}`
                                }
                                className={`inline-flex items-center justify-center w-6 h-6 rounded-lg border transition ${
                                  has
                                    ? isWild
                                      ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                                      : 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                                    : 'bg-slate-950/70 border-slate-800 text-slate-600'
                                } ${editable ? 'cursor-pointer hover:scale-105' : 'cursor-default opacity-80'}`}
                              >
                                {has ? <Check className="w-3.5 h-3.5" /> : <span className="text-[10px]">—</span>}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    )),
                  ];
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== RIGHT SLIDE-OVER MEMBER INSPECTOR DRAWER ==================== */}
      {editingUser && (
        <>
          <div className="fixed inset-0 z-40 bg-black/30" onClick={() => setEditingUserId(null)} />
          <aside className="fixed inset-y-0 right-0 z-50 w-full max-w-lg border-l border-slate-700/90 bg-slate-900 shadow-2xl flex flex-col">
            {/* Drawer Header */}
            <div className="shrink-0 px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`keep-white w-10 h-10 rounded-xl bg-gradient-to-br ${avatarGradient(editingUser.id)} flex items-center justify-center text-xs font-bold text-white shrink-0`}
                >
                  {userInitials(editingUser.displayName)}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white truncate">
                      {editingUser.displayName}
                    </span>
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10px] font-medium ${
                        editingUser.status === 'active'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-rose-500/20 text-rose-400'
                      }`}
                    >
                      {editingUser.status === 'active' ? l('已启用', 'Active') : l('已停用', 'Disabled')}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">
                    @{editingUser.username} · {editingUser.id}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingUserId(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer Sub-tabs */}
            <div className="shrink-0 px-5 pt-2.5 border-b border-slate-800 flex items-center gap-4 text-xs">
              <button
                type="button"
                onClick={() => setDrawerTab('profile')}
                className={`pb-2.5 font-medium border-b-2 transition cursor-pointer ${
                  drawerTab === 'profile'
                    ? 'border-indigo-500 text-indigo-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {l('基本信息与岗位', 'Profile & Dept')}
              </button>
              <button
                type="button"
                onClick={() => setDrawerTab('permissions')}
                className={`pb-2.5 font-medium border-b-2 transition cursor-pointer ${
                  drawerTab === 'permissions'
                    ? 'border-indigo-500 text-indigo-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {l('角色与个人权限', 'Roles & Permissions')}
              </button>
              {caps.canManageUsers && (
                <button
                  type="button"
                  onClick={() => setDrawerTab('security')}
                  className={`pb-2.5 font-medium border-b-2 transition cursor-pointer ${
                    drawerTab === 'security'
                      ? 'border-indigo-500 text-indigo-300'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {l('账号安全', 'Account Security')}
                </button>
              )}
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-5">
              {drawerTab === 'profile' && (
                <form onSubmit={handleSaveDrawerProfile} className="space-y-3.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-400">
                        {l('显示姓名 *', 'Display Name *')}
                      </label>
                      <input
                        required
                        disabled={!caps.canManageUsers}
                        value={drawerProfile.displayName}
                        onChange={(e) =>
                          setDrawerProfile({ ...drawerProfile, displayName: e.target.value })
                        }
                        className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white disabled:opacity-65"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-400">
                        {l('所属部门', 'Department')}
                      </label>
                      <select
                        disabled={!caps.canManageUsers}
                        value={drawerProfile.departmentId}
                        onChange={(e) =>
                          setDrawerProfile({ ...drawerProfile, departmentId: e.target.value })
                        }
                        className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white disabled:opacity-65"
                      >
                        <option value="">{l('未分配部门', 'Unassigned')}</option>
                        {flatDeptOptions.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-400">
                        {l('职位 / 头衔', 'Job Title')}
                      </label>
                      <input
                        disabled={!caps.canManageUsers}
                        value={drawerProfile.jobTitle}
                        onChange={(e) =>
                          setDrawerProfile({ ...drawerProfile, jobTitle: e.target.value })
                        }
                        placeholder={l('如：高级前端工程师', 'e.g. Senior Engineer')}
                        className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white disabled:opacity-65"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-400">
                        {l('员工工号', 'Employee No.')}
                      </label>
                      <input
                        disabled={!caps.canManageUsers}
                        value={drawerProfile.employeeNo}
                        onChange={(e) =>
                          setDrawerProfile({ ...drawerProfile, employeeNo: e.target.value })
                        }
                        placeholder={l('如：EMP-008', 'e.g. EMP-008')}
                        className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white disabled:opacity-65"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-400">
                        {l('企业邮箱', 'Email')}
                      </label>
                      <input
                        type="email"
                        disabled={!caps.canManageUsers}
                        value={drawerProfile.email}
                        onChange={(e) =>
                          setDrawerProfile({ ...drawerProfile, email: e.target.value })
                        }
                        placeholder="name@company.com"
                        className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white disabled:opacity-65"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-400">
                        {l('联系电话', 'Phone')}
                      </label>
                      <input
                        disabled={!caps.canManageUsers}
                        value={drawerProfile.phone}
                        onChange={(e) =>
                          setDrawerProfile({ ...drawerProfile, phone: e.target.value })
                        }
                        placeholder={l('选填', 'Optional')}
                        className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white disabled:opacity-65"
                      />
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-950/60 border border-slate-800 px-3.5 py-2.5 text-[11px] text-slate-400 flex flex-wrap justify-between gap-2">
                    <span>
                      {l('创建时间', 'Created')}: {formatDateTime(editingUser.createdAt, l('从未登录', 'Never signed in'))}
                    </span>
                    <span>
                      {l('最近登录', 'Last Login')}: {formatDateTime(editingUser.lastLoginAt, l('从未登录', 'Never signed in'))}
                    </span>
                  </div>

                  {caps.canManageUsers && (
                    <div className="pt-2 flex justify-end">
                      <button
                        type="submit"
                        disabled={savingDrawer}
                        className="keep-white px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
                      >
                        {savingDrawer ? l('保存中…', 'Saving...') : l('保存基本资料', 'Save Profile')}
                      </button>
                    </div>
                  )}
                </form>
              )}

              {drawerTab === 'permissions' && (
                <div className="space-y-5">
                  {/* Multi-role assignment */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-white">
                        {l('分配角色（支持多选叠加）', 'Assigned Roles (Multi-select)')}
                      </span>
                      <span className="text-[11px] text-indigo-300 font-mono">
                        {drawerRolePermSources.isWildcard
                          ? l('全量通配权限 *', 'Wildcard *')
                          : l(`实际生效 ${drawerEffectiveCount} 项`, `${drawerEffectiveCount} effective`)}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {roles.map((r) => {
                        const active = drawerRoles.includes(r.key);
                        return (
                          <button
                            key={r.key}
                            type="button"
                            disabled={!caps.canManageRoles}
                            onClick={() => {
                              setDrawerRoles((prev) =>
                                active ? prev.filter((k) => k !== r.key) : [...prev, r.key]
                              );
                            }}
                            className={`text-left px-3 py-2 rounded-xl border transition ${
                              active
                                ? 'bg-indigo-600/20 border-indigo-500/50 text-white'
                                : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                            } ${caps.canManageRoles ? 'cursor-pointer' : 'opacity-75 cursor-default'}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold truncate">{r.name}</span>
                              {active && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate mt-0.5">
                              {r.description || r.key}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Per-user fine-grained permission overrides */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-white">
                          {l('个人特例权限（覆写角色默认规则）', 'Per-User Permission Overrides')}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {l(
                            '无需新建角色，可直接对单个成员追加授予或强制禁用某项插件权限。',
                            'Grant extra permissions or explicitly deny inherited ones for this individual.'
                          )}
                        </div>
                      </div>
                    </div>

                    {drawerRolePermSources.isWildcard ? (
                      <div className="rounded-xl bg-amber-950/35 border border-amber-500/30 px-3.5 py-2.5 text-xs text-amber-300">
                        {l(
                          '该成员当前拥有「超级管理员」角色，具备全量 `*` 权限。如需精细化增删单项权限，请先取消勾选超级管理员并选择其他基础角色。',
                          'This user holds Super Admin (`*`). Uncheck admin and pick another base role to apply granular overrides.'
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            value={drawerPermSearch}
                            onChange={(e) => setDrawerPermSearch(e.target.value)}
                            placeholder={l('搜索要调整的权限…', 'Filter permissions...')}
                            className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100 outline-none"
                          />
                        </div>

                        <div className="space-y-3">
                          {permissionsByPlugin.map((group) => {
                            const q = drawerPermSearch.trim().toLowerCase();
                            const visible = group.perms.filter(
                              (p) =>
                                !q ||
                                `${p.name} ${p.key} ${group.pluginName}`.toLowerCase().includes(q)
                            );
                            if (visible.length === 0) return null;
                            return (
                              <div
                                key={group.pluginId}
                                className="rounded-xl border border-slate-800 bg-slate-950/50 overflow-hidden"
                              >
                                <div className="px-3 py-1.5 bg-slate-900/80 border-b border-slate-800 text-[11px] font-semibold text-indigo-300">
                                  {group.pluginName}
                                </div>
                                <div className="divide-y divide-slate-800/60">
                                  {visible.map((perm) => {
                                    const roleSources = drawerRolePermSources.map.get(perm.key) ?? [];
                                    const inherited = roleSources.length > 0;
                                    const state: 'inherit' | 'grant' | 'deny' = drawerDenies.includes(
                                      perm.key
                                    )
                                      ? 'deny'
                                      : drawerGrants.includes(perm.key)
                                        ? 'grant'
                                        : 'inherit';

                                    return (
                                      <div
                                        key={perm.key}
                                        className="px-3 py-2 flex items-center justify-between gap-2"
                                      >
                                        <div className="min-w-0 flex-1">
                                          <div className="text-xs text-slate-100 font-medium truncate">
                                            {perm.name}
                                          </div>
                                          <div className="text-[10px] text-slate-500 truncate">
                                            {inherited
                                              ? l(
                                                  `角色默认授予（${roleSources.join('、')}）`,
                                                  `Inherited from ${roleSources.join(', ')}`
                                                )
                                              : l('角色默认未授予', 'Not granted by roles')}
                                          </div>
                                        </div>

                                        <div className="inline-flex p-0.5 rounded-lg bg-slate-900 border border-slate-800 shrink-0 text-[10px]">
                                          <button
                                            type="button"
                                            disabled={!caps.canManageRoles}
                                            onClick={() => setDrawerPermOverride(perm.key, 'inherit')}
                                            className={`px-2 py-1 rounded-md transition cursor-pointer ${
                                              state === 'inherit'
                                                ? inherited
                                                  ? 'bg-indigo-500/25 text-indigo-300 font-semibold'
                                                  : 'bg-slate-800 text-slate-200 font-semibold'
                                                : 'text-slate-500 hover:text-slate-300'
                                            }`}
                                          >
                                            {l('跟随角色', 'Role')}
                                          </button>
                                          <button
                                            type="button"
                                            disabled={!caps.canManageRoles}
                                            onClick={() => setDrawerPermOverride(perm.key, 'grant')}
                                            className={`px-2 py-1 rounded-md transition cursor-pointer ${
                                              state === 'grant'
                                                ? 'bg-emerald-500/25 text-emerald-300 font-semibold'
                                                : 'text-slate-500 hover:text-emerald-300'
                                            }`}
                                          >
                                            {l('+授予', '+Grant')}
                                          </button>
                                          <button
                                            type="button"
                                            disabled={!caps.canManageRoles}
                                            onClick={() => setDrawerPermOverride(perm.key, 'deny')}
                                            className={`px-2 py-1 rounded-md transition cursor-pointer ${
                                              state === 'deny'
                                                ? 'bg-rose-500/25 text-rose-300 font-semibold'
                                                : 'text-slate-500 hover:text-rose-300'
                                            }`}
                                          >
                                            {l('-禁用', '-Deny')}
                                          </button>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>

                  {caps.canManageRoles && (
                    <div className="sticky bottom-0 pt-3 pb-1 bg-slate-900/95 border-t border-slate-800 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-400">
                        {l(
                          `已选 ${drawerRoles.length} 角色 · +${drawerGrants.length} 特例 · -${drawerDenies.length} 禁用`,
                          `${drawerRoles.length} roles · +${drawerGrants.length} grants · -${drawerDenies.length} denies`
                        )}
                      </span>
                      <button
                        type="button"
                        disabled={savingDrawer}
                        onClick={() => void handleSaveDrawerPermissions()}
                        className="keep-white px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
                      >
                        {savingDrawer ? l('保存中…', 'Saving...') : l('保存角色与权限', 'Save Permissions')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {drawerTab === 'security' && caps.canManageUsers && (
                <div className="space-y-4">
                  {/* Account Status */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                        {editingUser.status === 'active' ? (
                          <UserCheck className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <UserX className="w-4 h-4 text-rose-400" />
                        )}
                        {editingUser.status === 'active'
                          ? l('账号当前处于启用状态', 'Account is Active')
                          : l('账号已被冻结停用', 'Account is Disabled')}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {l(
                          '停用后将立即吊销所有设备登录态，成员无法再登录或调用任何接口。',
                          'Disabling immediately revokes all active sessions and blocks sign-in.'
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={savingDrawer || editingUser.id === currentUserId}
                      onClick={() => void handleToggleUserStatus(editingUser)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-45 ${
                        editingUser.status === 'active'
                          ? 'bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300'
                          : 'bg-emerald-600 hover:bg-emerald-500 text-white keep-white'
                      }`}
                    >
                      {editingUser.status === 'active' ? l('停用账号', 'Disable') : l('恢复启用', 'Enable')}
                    </button>
                  </div>

                  {/* Active Sessions */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                        <Lock className="w-4 h-4 text-indigo-400" />
                        {l('设备登录会话管控', 'Active Device Sessions')}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {l(
                          `当前有效会话：${editingUser.activeSessionCount ?? 0} 台设备 · 最近登录：${formatDateTime(editingUser.lastLoginAt, '从未登录')}`,
                          `Active sessions: ${editingUser.activeSessionCount ?? 0} · Last login: ${formatDateTime(editingUser.lastLoginAt, 'Never signed in')}`
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={savingDrawer}
                      onClick={() => void handleRevokeSessions(editingUser)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 shrink-0 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      {l('强制全部下线', 'Sign Out All')}
                    </button>
                  </div>

                  {/* Admin Reset Password */}
                  <form
                    onSubmit={handleAdminResetPassword}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3"
                  >
                    <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                      <KeyRound className="w-4 h-4 text-amber-400" />
                      {l('管理员重置密码', 'Reset Member Password')}
                    </div>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={resetPwd}
                      onChange={(e) => setResetPwd(e.target.value)}
                      placeholder={l('输入新密码（至少 6 位）…', 'New password (min 6 chars)...')}
                      className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={resetRevokeSessions}
                          onChange={(e) => setResetRevokeSessions(e.target.checked)}
                          className="accent-indigo-500"
                        />
                        {l('同时强制退出该成员已登录设备', 'Also sign out existing sessions')}
                      </label>
                      <button
                        type="submit"
                        disabled={savingDrawer || resetPwd.length < 6}
                        className="keep-white px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-45 text-xs font-semibold text-white cursor-pointer"
                      >
                        {l('重置密码', 'Reset')}
                      </button>
                    </div>
                  </form>

                  {/* Danger Zone: Permanent Delete */}
                  {editingUser.id !== currentUserId && (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 p-4 space-y-2.5">
                      <div className="text-xs font-semibold text-rose-300 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4" />
                        {l('危险操作：永久删除成员账号', 'Danger Zone: Delete Account')}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {l(
                          '删除后该账号无法恢复。如果是人员离职，更推荐上方「停用账号」以保留历史聊天与审批归属记录。',
                          'Permanent deletion cannot be undone. Consider disabling instead to preserve audit/message history.'
                        )}
                      </p>
                      {!confirmDeleteUser ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteUser(true)}
                          className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-xs font-medium text-rose-300 cursor-pointer"
                        >
                          {l('删除该成员…', 'Delete Member...')}
                        </button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingDrawer}
                            onClick={() => void handleDeleteUser(editingUser)}
                            className="keep-white px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
                          >
                            {l(`确认永久删除「${editingUser.displayName}」`, `Confirm Delete ${editingUser.displayName}`)}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteUser(false)}
                            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                          >
                            {l('取消', 'Cancel')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        </>
      )}

      {/* ==================== CREATE MEMBER MODAL ==================== */}
      {showCreateUserModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
          onClick={() => setShowCreateUserModal(false)}
        >
          <form
            onSubmit={handleCreateUser}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-indigo-400" />
                {l('新增组织成员账号', 'Create Member Account')}
              </div>
              <button
                type="button"
                onClick={() => setShowCreateUserModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5 max-h-[75vh] overflow-y-auto">
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-[11px] text-emerald-200/90 leading-relaxed">
                {l(
                  '组织内命名完全自治：本组织内成员短名可自由使用（如 daxing），系统自动分配组织隔离登录名（如 daxing@本组织标识），绝不与其他组织撞名。如对方已有个人账号，也可前往「跨站联邦接入」复制邀请链接邀请加入。',
                  'Org-autonomous naming: short usernames never collide with other organizations (scoped login handle auto-assigned).'
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">{l('组织内用户名 *', 'Org Username *')}</label>
                  <input
                    required
                    value={newUser.username}
                    onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                    placeholder="e.g. zhangsan"
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">{l('显示姓名 *', 'Display Name *')}</label>
                  <input
                    required
                    value={newUser.displayName}
                    onChange={(e) => setNewUser({ ...newUser, displayName: e.target.value })}
                    placeholder={l('如：张三', 'e.g. Alice')}
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">{l('初始密码 (≥6位) *', 'Password (≥6) *')}</label>
                  <input
                    required
                    type="password"
                    minLength={6}
                    value={newUser.password}
                    onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                    placeholder="••••••"
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">{l('所属部门', 'Department')}</label>
                  <select
                    value={newUser.departmentId}
                    onChange={(e) => setNewUser({ ...newUser, departmentId: e.target.value })}
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  >
                    <option value="">{l('未分配部门', 'Unassigned')}</option>
                    {flatDeptOptions.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">{l('职位 / 头衔', 'Job Title')}</label>
                  <input
                    value={newUser.jobTitle}
                    onChange={(e) => setNewUser({ ...newUser, jobTitle: e.target.value })}
                    placeholder={l('选填，如：产品经理', 'Optional')}
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">{l('员工工号', 'Employee No.')}</label>
                  <input
                    value={newUser.employeeNo}
                    onChange={(e) => setNewUser({ ...newUser, employeeNo: e.target.value })}
                    placeholder={l('选填', 'Optional')}
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">{l('邮箱', 'Email')}</label>
                  <input
                    type="email"
                    value={newUser.email}
                    onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                    placeholder={l('留空自动生成', 'Auto-generated if empty')}
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">{l('手机号', 'Phone')}</label>
                  <input
                    value={newUser.phone}
                    onChange={(e) => setNewUser({ ...newUser, phone: e.target.value })}
                    placeholder={l('选填', 'Optional')}
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] text-slate-400">
                  {l('分配角色（可多选）', 'Assign Roles (Multi-select)')}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {roles.map((r) => {
                    const active = newUser.roles.includes(r.key);
                    return (
                      <button
                        key={r.key}
                        type="button"
                        onClick={() =>
                          setNewUser({
                            ...newUser,
                            roles: active
                              ? newUser.roles.filter((k) => k !== r.key)
                              : [...newUser.roles, r.key],
                          })
                        }
                        className={`px-2.5 py-1 rounded-lg border text-xs transition cursor-pointer ${
                          active
                            ? 'bg-indigo-600/25 border-indigo-500/50 text-indigo-200 font-medium'
                            : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        {r.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateUserModal(false)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={creatingUser}
                className="keep-white px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
              >
                {creatingUser ? l('创建中…', 'Creating...') : l('创建账号', 'Create')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== CREATE / EDIT DEPARTMENT MODAL ==================== */}
      {deptModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
          onClick={() => setDeptModal(null)}
        >
          <form
            onSubmit={handleSaveDepartment}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Building2 className="w-4 h-4 text-indigo-400" />
                {deptModal.mode === 'create' ? l('新建部门', 'Create Department') : l('编辑部门', 'Edit Department')}
              </div>
              <button
                type="button"
                onClick={() => setDeptModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">{l('部门名称 *', 'Department Name *')}</label>
                <input
                  required
                  value={deptModal.name}
                  onChange={(e) => setDeptModal({ ...deptModal, name: e.target.value })}
                  placeholder={l('如：平台研发组', 'e.g. Platform Engineering')}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                />
              </div>
              {deptModal.departmentId !== 'dept_hq' && (
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">{l('上级部门', 'Parent Department')}</label>
                  <select
                    value={deptModal.parentId}
                    onChange={(e) => setDeptModal({ ...deptModal, parentId: e.target.value })}
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                  >
                    <option value="">{l('（顶级部门）', '(Top-level)')}</option>
                    {flatDeptOptions
                      .filter((d) => {
                        if (deptModal.mode !== 'edit' || !deptModal.departmentId) return true;
                        return !getDescendantDeptIds(deptModal.departmentId).has(d.id);
                      })
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.label}
                        </option>
                      ))}
                  </select>
                </div>
              )}
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">{l('部门负责人', 'Department Lead')}</label>
                <select
                  value={deptModal.leaderUserId}
                  onChange={(e) => setDeptModal({ ...deptModal, leaderUserId: e.target.value })}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                >
                  <option value="">{l('暂不指定', 'None')}</option>
                  {users
                    .filter((u) => u.status === 'active')
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.displayName} (@{u.username})
                      </option>
                    ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">{l('部门说明', 'Description')}</label>
                <input
                  value={deptModal.description}
                  onChange={(e) => setDeptModal({ ...deptModal, description: e.target.value })}
                  placeholder={l('选填，职责简述…', 'Optional description...')}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                />
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeptModal(null)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={savingDept}
                className="keep-white px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
              >
                {savingDept ? l('保存中…', 'Saving...') : l('保存', 'Save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== CREATE CUSTOM ROLE MODAL ==================== */}
      {showCreateRoleModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
          onClick={() => setShowCreateRoleModal(false)}
        >
          <form
            onSubmit={handleCreateCustomRole}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Shield className="w-4 h-4 text-emerald-400" />
                {l('新建自定义角色', 'Create Custom Role')}
              </div>
              <button
                type="button"
                onClick={() => setShowCreateRoleModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">
                  {l('角色标识 Key (英文小写/数字/_/-) *', 'Role Key (lowercase a-z0-9_-) *')}
                </label>
                <input
                  required
                  pattern="[a-z0-9_-]{2,32}"
                  value={newRoleForm.key}
                  onChange={(e) => setNewRoleForm({ ...newRoleForm, key: e.target.value })}
                  placeholder="e.g. finance_auditor"
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs font-mono text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">{l('角色显示名称 *', 'Role Name *')}</label>
                <input
                  required
                  value={newRoleForm.name}
                  onChange={(e) => setNewRoleForm({ ...newRoleForm, name: e.target.value })}
                  placeholder={l('如：财务审计员', 'e.g. Finance Auditor')}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">{l('职责说明', 'Description')}</label>
                <input
                  value={newRoleForm.description}
                  onChange={(e) => setNewRoleForm({ ...newRoleForm, description: e.target.value })}
                  placeholder={l('如：可查看与导出审批单据，不可修改插件设置', 'Optional description...')}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">
                  {l('初始权限模板', 'Clone Initial Permissions From')}
                </label>
                <select
                  value={newRoleForm.cloneFrom}
                  onChange={(e) => setNewRoleForm({ ...newRoleForm, cloneFrom: e.target.value })}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-white"
                >
                  <option value="">{l('空白角色（仅通讯录只读）', 'Minimal (directory read only)')}</option>
                  {roles.map((r) => (
                    <option key={r.key} value={r.key}>
                      {l(`复制「${r.name}」的权限`, `Clone "${r.name}"`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateRoleModal(false)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={savingRole}
                className="keep-white px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
              >
                {savingRole ? l('创建中…', 'Creating...') : l('立即创建', 'Create Role')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
