import { randomBytes, randomUUID } from 'node:crypto';
import { createDocVersionConflictError } from './doc-concurrency.js';
import {
  buildResourceUri,
  formatUserHandle,
  GLOBAL_WORKSPACE_ID,
  parseUserHandle,
  type ContactsCapabilityV1,
  type DirectoryProviderContract,
  type DocsCapabilityV1,
  type FederationCapabilityV1,
  type MessagingCapabilityV1,
  type Principal,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';
import {
  exportCsvString,
  exportDocxBuffer,
  exportExcelBuffer,
  exportStandaloneHtml,
  exportTsvString,
  extractPdfPlainText,
  htmlToMarkdown,
  importDocxBuffer,
  importExcelBuffer,
  markdownToHtml,
  needsMarkdownReRender,
  sanitizeDocHtml,
  workbookToPlainText,
  type SpreadsheetWorkbook,
} from './office-codec.js';

export type DocType = 'richtext' | 'sheet' | 'pdf';
export type DocShareScope = 'org_edit' | 'org_view' | 'restricted' | 'public_view';
export type DocAccessLevel = 'none' | 'view' | 'edit' | 'manage';

interface StorageCapabilityLike {
  putObject(input: {
    filename: string;
    mimeType?: string;
    data: Buffer;
    principal: Principal;
  }): Promise<{ id: string; filename: string; mimeType: string; sizeBytes: number; signedPath: string }>;
  getObject(blobId: string): Promise<{ filename: string; mimeType: string; data: Buffer } | null>;
  signDownloadToken(blobId: string): string;
}

interface SpaceRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  created_by: string;
  created_at: Date | string;
}

interface DocRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  space_id: string;
  parent_id: string | null;
  doc_type: DocType;
  title: string;
  content_md: string;
  content_html: string | null;
  content_json: unknown;
  source_blob_id: string | null;
  source_filename: string | null;
  version: number;
  created_by?: string | null;
  share_scope?: string | null;
  public_share_token?: string | null;
  public_expires_at?: Date | string | null;
  updated_by: string;
  updated_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DocPermissionRow extends Record<string, unknown> {
  doc_id: string;
  workspace_id: string;
  principal_id: string;
  display_name: string;
  username: string;
  access_level: string;
  granted_by: string;
  created_at: Date | string;
}

interface RevisionRow extends Record<string, unknown> {
  id: string;
  doc_id: string;
  version: number;
  title: string;
  content_md: string;
  content_html: string | null;
  content_json: unknown;
  change_summary: string;
  author_id: string;
  author_name: string;
  created_at: Date | string;
}

interface CommentRow extends Record<string, unknown> {
  id: string;
  doc_id: string;
  workspace_id: string;
  anchor: string | null;
  content: string;
  resolved: boolean;
  author_id: string;
  author_name: string;
  created_at: Date | string;
}

interface CollaboratorPresence {
  userId: string;
  username: string;
  displayName: string;
  mode: 'viewing' | 'editing';
  lastSeenMs: number;
}

const PRESENCE_TTL_MS = 35_000;

function makeSnippet(md: string, maxLen = 140): string {
  const plain = md
    .replace(/^#+\s*/gm, '')
    .replace(/[*`>#]/g, ' ')
    .replace(/(^|\s)_+|_+(\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > maxLen ? `${plain.slice(0, maxLen)}…` : plain;
}

function createEmptyWorkbook(): SpreadsheetWorkbook {
  const rows: string[][] = [];
  for (let r = 0; r < 15; r++) {
    rows.push(new Array<string>(8).fill(''));
  }
  rows[0] = ['事项名称', '负责人', '数量', '单价', '小计(公式)', '状态', '备注', ''];
  rows[1] = ['示例条目 1', '', '2', '500', '=C2*D2', '进行中', '', ''];
  rows[2] = ['示例条目 2', '', '3', '300', '=C3*D3', '待开始', '', ''];
  rows[3] = ['合计', '', '=SUM(C2:C3)', '', '=SUM(E2:E3)', '', '', ''];
  return {
    sheets: [{ name: 'Sheet1', rows }],
    activeSheet: 0,
  };
}

function createStarterBudgetWorkbook(): SpreadsheetWorkbook {
  const detailRows: string[][] = [
    ['预算类目', '责任部门', '数量', '单价(元)', '小计(自动公式)', '审批状态', '备注'],
    ['云服务器与带宽扩容', '研发中心', '4', '1800', '=C2*D2', '已通过', 'TyTalk + NebulaLoom 生产节点'],
    ['AI 模型 Token 配额', '研发中心', '1', '3500', '=C3*D3', '已通过', 'DeepSeek V4 Pro / Flash'],
    ['办公设备与外设采购', '行政与财务部', '5', '1200', '=C4*D4', '审批中', '新入职员工工作站'],
    ['团队建设与季度复盘', '总经办', '1', '4200', '=C5*D5', '待发起', 'Q4 组织目标复盘会'],
    ['总计', '', '=SUM(C2:C5)', '', '=SUM(E2:E5)', '', '平均单项 =AVERAGE(E2:E5)'],
  ];
  while (detailRows.length < 14) detailRows.push(['', '', '', '', '', '', '']);

  const summaryRows: string[][] = [
    ['部门', '项目数', '季度预算上限(元)', '备注'],
    ['研发中心', '2', '15000', '基础设施与大模型网关'],
    ['行政与财务部', '1', '8000', '办公采购与日常运营'],
    ['总经办', '1', '5000', '组织协同活动'],
    ['合计', '=SUM(B2:B4)', '=SUM(C2:C4)', '支持多工作表切换与 .xlsx 导出'],
  ];
  while (summaryRows.length < 12) summaryRows.push(['', '', '', '']);

  return {
    sheets: [
      { name: 'Q4 费用明细', rows: detailRows },
      { name: '部门预算汇总', rows: summaryRows },
    ],
    activeSheet: 0,
  };
}

function docTypeBadge(dt: DocType): { icon: string; label: string } {
  if (dt === 'sheet') return { icon: '📗', label: '在线表格' };
  if (dt === 'pdf') return { icon: '📕', label: 'PDF 文档' };
  return { icon: '📘', label: '协同文档' };
}

export const docsPlugin = definePlugin({
  manifest: {
    id: 'official.docs',
    name: '团队知识库与协同文档',
    version: '2.0.0',
    description:
      '企业多格式协同知识库：支持多级目录树、富文本/Markdown 在线协同文档（Word .docx 双向导入导出）、在线公式 Excel 表格（.xlsx/.csv 双向导入导出）、PDF 原生在线阅读与页码批注、实时在线协同编辑与历史版本回滚。',
    author: 'NebulaLoom Official',
    category: 'oa',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '官方开源免费' },
    provides: [
      { capability: 'cap:docs/v1', description: '企业多格式协同知识库（富文本/Word/Excel/PDF）与实时协同能力' },
    ],
    consumes: [
      { capability: 'cap:messaging/v1', required: false },
      { capability: 'cap:directory/v1', required: false },
      { capability: 'cap:storage/v1', required: false },
    ],
    permissions: {
      declare: [
        {
          key: 'docs.read',
          name: '阅读团队知识库（文档/表格/PDF）',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
        {
          key: 'docs.write',
          name: '新建、编辑、导入与评论协同文档',
          defaultRoles: ['owner', 'admin', 'manager', 'member'],
          riskLevel: 'write',
        },
        {
          key: 'docs.manage',
          name: '管理知识空间与删除文档',
          defaultRoles: ['owner', 'admin', 'manager'],
          riskLevel: 'critical',
        },
      ],
      request: ['im.message.send'],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'docs-wiki',
          label: '知识库文档',
          icon: 'book-open',
          route: '/docs',
          order: 24,
          requiredPermission: 'docs.read',
        },
      ],
      exposeSlots: ['docs.toolbar.actions', 'docs.sidebar.tabs'],
      injectSlots: [],
      intents: [
        {
          id: 'save_to_docs',
          label: '保存到知识库文档',
          description: '将选中的聊天消息、会议纪要或文本保存为团队知识库文档',
          icon: 'book-open',
          acceptsTypes: ['im.message', 'rtc.meeting', 'mail.message', 'text/plain'],
          action: 'create_doc',
          requiredPermission: 'docs.write',
        },
      ],
    },
    hooks: {
      expose: ['docs.afterSave'],
      subscribe: [],
    },
    ai: {
      tools: [
        {
          name: 'search_docs',
          description: '在组织知识库中按关键字检索相关文档、Excel 表格与 PDF 摘要（用于企业知识问答）',
          riskLevel: 'read',
          requiredPermission: 'docs.read',
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '搜索关键字' },
              spaceId: { type: 'string', description: '可选知识空间 ID' },
            },
          },
        },
        {
          name: 'read_doc',
          description: '读取指定文档、在线表格或 PDF 的正文内容与版本信息',
          riskLevel: 'read',
          requiredPermission: 'docs.read',
          inputSchema: {
            type: 'object',
            properties: {
              docId: { type: 'string', description: '文档 ID（如 doc_xxx）' },
            },
            required: ['docId'],
          },
        },
        {
          name: 'create_doc',
          description: '在指定知识空间下创建一篇新的协同文档或在线表格',
          riskLevel: 'write',
          requiredPermission: 'docs.write',
          inputSchema: {
            type: 'object',
            properties: {
              spaceId: { type: 'string', description: '知识空间 ID（默认 spc_eng）' },
              docType: { type: 'string', enum: ['richtext', 'sheet'], description: '文档类型（默认 richtext）' },
              title: { type: 'string', description: '文档标题' },
              contentMd: { type: 'string', description: 'Markdown 正文内容' },
            },
            required: ['title'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS spaces (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        parent_id TEXT,
        doc_type TEXT NOT NULL DEFAULT 'richtext',
        title TEXT NOT NULL,
        content_md TEXT NOT NULL DEFAULT '',
        content_html TEXT,
        content_json JSONB,
        source_blob_id TEXT,
        source_filename TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT NOT NULL,
        updated_by_name TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS doc_revisions (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        content_md TEXT NOT NULL,
        content_html TEXT,
        content_json JSONB,
        change_summary TEXT NOT NULL DEFAULT '',
        author_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS doc_comments (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        anchor TEXT,
        content TEXT NOT NULL,
        resolved BOOLEAN NOT NULL DEFAULT FALSE,
        author_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS doc_permissions (
        doc_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        username TEXT NOT NULL DEFAULT '',
        access_level TEXT NOT NULL DEFAULT 'view',
        granted_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (doc_id, principal_id)
      );

      CREATE TABLE IF NOT EXISTS user_doc_stars (
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (workspace_id, user_id, doc_id)
      );

      CREATE TABLE IF NOT EXISTS doc_project_grants (
        id TEXT PRIMARY KEY, origin_workspace_id TEXT NOT NULL, space_id TEXT NOT NULL,
        project_name TEXT NOT NULL, doc_ids JSONB NOT NULL, grantee_user_id TEXT NOT NULL,
        grantee_handle TEXT NOT NULL, access_level TEXT NOT NULL, granted_by TEXT NOT NULL,
        granted_by_name TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, revoked BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_doc_project_recipient ON doc_project_grants(grantee_user_id,expires_at);
      CREATE INDEX IF NOT EXISTS idx_doc_project_owner ON doc_project_grants(origin_workspace_id,space_id);
      CREATE TABLE IF NOT EXISTS doc_external_grants (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        origin_workspace_id TEXT NOT NULL,
        grantee_user_id TEXT,
        grantee_handle TEXT NOT NULL,
        grantee_display_name TEXT NOT NULL DEFAULT '',
        grantee_domain TEXT NOT NULL DEFAULT 'local',
        access_level TEXT NOT NULL DEFAULT 'view',
        granted_by TEXT NOT NULL,
        granted_by_name TEXT NOT NULL DEFAULT '',
        revoked BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (doc_id, grantee_handle)
      );
      CREATE INDEX IF NOT EXISTS idx_doc_external_grants_user
        ON doc_external_grants (grantee_user_id, revoked);
      CREATE INDEX IF NOT EXISTS idx_doc_external_grants_handle
        ON doc_external_grants (grantee_handle, revoked);
    `);

    // Zero-downtime idempotent schema migration for pre-existing deployments
    await ctx.db.exec(`
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS parent_id TEXT;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS doc_type TEXT NOT NULL DEFAULT 'richtext';
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_html TEXT;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_json JSONB;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS source_blob_id TEXT;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS source_filename TEXT;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS created_by TEXT;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS share_scope TEXT NOT NULL DEFAULT 'org_edit';
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS public_share_token TEXT;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS public_expires_at TIMESTAMPTZ;
      ALTER TABLE doc_external_grants ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
      ALTER TABLE doc_revisions ADD COLUMN IF NOT EXISTS content_html TEXT;
      ALTER TABLE doc_revisions ADD COLUMN IF NOT EXISTS content_json JSONB;
      UPDATE documents SET created_by = updated_by WHERE created_by IS NULL;
    `);

    // Seed starter spaces & docs on fresh DB
    const spaceCount = await ctx.db.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM spaces');
    if (Number(spaceCount[0]?.c ?? 0) === 0) {
      await ctx.db.query(
        `INSERT INTO spaces (id, workspace_id, name, description, created_by)
         VALUES
           ('spc_eng', 'ws_default', '研发与架构规范', '技术 RFC、接口协议、插件开发指南与发布 SOP', 'system'),
           ('spc_admin', 'ws_default', '企业行政与财务', '员工手册、报销规范、季度预算协同表与合同资料', 'system'),
           ('spc_notes', 'ws_default', '会议纪要沉淀', '周会纪要、TyTalk 语音会议结论与行动项追踪', 'system')
         ON CONFLICT DO NOTHING`
      );

      const welcomeDoc1 = `# NebulaLoom 多格式协同知识库

欢迎使用 **NebulaLoom 团队知识库 v2.0**！全面支持 **富文本/Word、在线公式 Excel 表格、PDF 原生阅读与实时多人协同**：

## 核心能力
- **Word（.docx）双向互通**：一键导入本地 Word 文档直接在线协同编辑，编辑完随时一键导出标准 \`.docx\` 文件。
- **在线 Excel（.xlsx / .csv）**：支持多工作表、实时公式引擎（\`=SUM\` / \`=AVERAGE\` / \`=MIN\` / \`=MAX\` / \`=IF\`）、单元格实时同步与一键导出标准 \`.xlsx\`。
- **PDF 原生阅读与协作批注**：上传 PDF 经由内核 HMAC 签名存储托管，内置原生 PDF 阅览器与页码级协作评论。
- **多级目录树与实时在线协同**：支持父子层级目录、多人同时打开显示实时在线头像与内容热同步、完整不可变历史版本一键回滚。
`;
      const welcomeDoc2 = `# 行政审批与请假报销规范（2026 版）

## 1. 请假审批流程
- **1-2 天以内**：直属部门主管（\`manager\`）在群聊卡片或审批中心直接批准即可。
- **3 天及以上**：需要抄送行政与财务部备案。

## 2. 差旅与采购报销
- 发起审批时请附上电子发票附件（通过内核 \`cap:storage/v1\` 签名归档）。
- 所有审批动作均自动写入 SHA-256 哈希链审计日志，确保合规可追溯。
`;

      await ctx.db.query(
        `INSERT INTO documents (id, workspace_id, space_id, doc_type, title, content_md, content_html, version, updated_by, updated_by_name)
         VALUES
           ('doc_guide', 'ws_default', 'spc_eng', 'richtext', 'NebulaLoom 多格式协同知识库', $1, $2, 1, 'system', 'NebulaLoom 系统'),
           ('doc_policy', 'ws_default', 'spc_admin', 'richtext', '行政审批与请假报销规范（2026 版）', $3, $4, 1, 'system', 'NebulaLoom 系统')
         ON CONFLICT DO NOTHING`,
        [
          welcomeDoc1,
          markdownToHtml(welcomeDoc1),
          welcomeDoc2,
          markdownToHtml(welcomeDoc2),
        ]
      );

      await ctx.db.query(
        `INSERT INTO doc_revisions (id, doc_id, version, title, content_md, content_html, change_summary, author_id, author_name)
         VALUES
           ('rev_guide_1', 'doc_guide', 1, 'NebulaLoom 多格式协同知识库', $1, $2, '初始版本', 'system', 'NebulaLoom 系统'),
           ('rev_policy_1', 'doc_policy', 1, '行政审批与请假报销规范（2026 版）', $3, $4, '初始版本', 'system', 'NebulaLoom 系统')
         ON CONFLICT DO NOTHING`,
        [
          welcomeDoc1,
          markdownToHtml(welcomeDoc1),
          welcomeDoc2,
          markdownToHtml(welcomeDoc2),
        ]
      );
    }

    // Migrate unmodified starter welcome doc title cleanly on existing instances
    await ctx.db.query(
      `UPDATE documents
       SET title = 'NebulaLoom 多格式协同知识库',
           content_md = REPLACE(content_md, 'NebulaLoom 类语雀多格式协同知识库', 'NebulaLoom 多格式协同知识库'),
           content_html = REPLACE(content_html, 'NebulaLoom 类语雀多格式协同知识库', 'NebulaLoom 多格式协同知识库')
       WHERE id = 'doc_guide' AND updated_by = 'system' AND title LIKE '%类语雀%'`
    );

    // Ensure at least one starter interactive Excel spreadsheet exists so users can try online Excel immediately
    const sheetCount = await ctx.db.query<{ c: string }>(
      "SELECT COUNT(*)::text AS c FROM documents WHERE doc_type = 'sheet'"
    );
    if (Number(sheetCount[0]?.c ?? 0) === 0) {
      const starterWb = createStarterBudgetWorkbook();
      const starterText = workbookToPlainText(starterWb);
      await ctx.db.query(
        `INSERT INTO documents (id, workspace_id, space_id, doc_type, title, content_md, content_json, version, updated_by, updated_by_name)
         VALUES ('doc_budget_sheet', 'ws_default', 'spc_admin', 'sheet', 'Q4 研发与行政预算协同表', $1, $2::jsonb, 1, 'system', 'NebulaLoom 系统')
         ON CONFLICT DO NOTHING`,
        [starterText, JSON.stringify(starterWb)]
      );
      await ctx.db.query(
        `INSERT INTO doc_revisions (id, doc_id, version, title, content_md, content_json, change_summary, author_id, author_name)
         VALUES ('rev_budget_1', 'doc_budget_sheet', 1, 'Q4 研发与行政预算协同表', $1, $2::jsonb, '初始在线表格模板', 'system', 'NebulaLoom 系统')
         ON CONFLICT DO NOTHING`,
        [starterText, JSON.stringify(starterWb)]
      );
    }

    // Real-time collaborator presence store: uses shared ctx.ephemeral (Redis in HA mode) with local Map fallback
    const presenceByDoc = new Map<string, Map<string, CollaboratorPresence>>();

    const getActiveCollaborators = async (docId: string) => {
      if (ctx.ephemeral) {
        const entries = await ctx.ephemeral.hgetall<CollaboratorPresence>(`presence:${docId}`);
        const now = Date.now();
        return Object.values(entries)
          .filter((p) => now - p.lastSeenMs <= PRESENCE_TTL_MS)
          .map((p) => ({
            userId: p.userId,
            username: p.username,
            displayName: p.displayName,
            mode: p.mode,
          }));
      }
      const map = presenceByDoc.get(docId);
      if (!map) return [];
      const now = Date.now();
      const active: Array<{ userId: string; username: string; displayName: string; mode: string }> = [];
      for (const [uid, p] of map.entries()) {
        if (now - p.lastSeenMs > PRESENCE_TTL_MS) {
          map.delete(uid);
        } else {
          active.push({
            userId: p.userId,
            username: p.username,
            displayName: p.displayName,
            mode: p.mode,
          });
        }
      }
      return active;
    };

    const mintBlobPreviewUrl = (blobId: string | null): string | null => {
      if (!blobId) return null;
      const storage = ctx.capabilities.get<StorageCapabilityLike>('cap:storage/v1');
      if (!storage) return null;
      const sig = storage.signDownloadToken(blobId);
      return `/api/storage/files/${encodeURIComponent(blobId)}?sig=${encodeURIComponent(sig)}`;
    };

    const formatSpace = (s: SpaceRow) => ({
      id: s.id,
      workspaceId: s.workspace_id,
      name: s.name,
      description: s.description,
      createdBy: s.created_by,
      createdAt: typeof s.created_at === 'string' ? s.created_at : s.created_at.toISOString(),
    });

    const normalizeShareScope = (raw: unknown): DocShareScope => {
      const s = String(raw ?? 'org_edit').trim().toLowerCase();
      if (s === 'private' || s === 'restricted') return 'restricted';
      if (s === 'org_view' || s === 'public_view') return s;
      return 'org_edit';
    };

    const normalizeAccessLevel = (raw: unknown): Exclude<DocAccessLevel, 'none'> => {
      const s = String(raw ?? 'view').trim();
      if (s === 'manage' || s === 'edit') return s;
      return 'view';
    };

    const accessRank: Record<DocAccessLevel, number> = {
      none: 0,
      view: 1,
      edit: 2,
      manage: 3,
    };

    const maxAccess = (a: DocAccessLevel, b: DocAccessLevel): DocAccessLevel =>
      accessRank[a] >= accessRank[b] ? a : b;

    const resolveDocAccess = (
      doc: DocRow,
      principal: Principal,
      explicitGrant?: string | null
    ): DocAccessLevel => {
      const hasManagePerm = ctx.security.checkPermission(principal, 'docs.manage').allowed;
      const hasWritePerm = ctx.security.checkPermission(principal, 'docs.write').allowed;
      if (hasManagePerm || (doc.created_by && doc.created_by === principal.id)) {
        return 'manage';
      }
      const explicit: DocAccessLevel =
        explicitGrant === 'manage' || explicitGrant === 'edit' || explicitGrant === 'view'
          ? explicitGrant
          : 'none';
      // v2.0.0 Hard Privacy Boundary: external federated collaborators NEVER inherit internal org_view / org_edit access!
      if (principal.isExternal) {
        return explicit;
      }
      const scope = normalizeShareScope(doc.share_scope);
      if (scope === 'restricted') {
        return explicit;
      }
      if (scope === 'org_view') {
        return maxAccess(explicit, 'view');
      }
      // org_edit or public_view
      const baseline: DocAccessLevel = hasWritePerm ? 'edit' : 'view';
      return maxAccess(explicit, baseline);
    };

    const getUserGrantsMap = async (
      workspaceId: string,
      principalId: string
    ): Promise<Map<string, string>> => {
      const rows = await ctx.db.query<Pick<DocPermissionRow, 'doc_id' | 'access_level'>>(
        'SELECT doc_id, access_level FROM doc_permissions WHERE workspace_id = $1 AND principal_id = $2',
        [workspaceId, principalId]
      );
      return new Map(rows.map((r) => [r.doc_id, r.access_level]));
    };

    const getSingleDocGrant = async (docId: string, principalId: string): Promise<string | null> => {
      const rows = await ctx.db.query<Pick<DocPermissionRow, 'access_level'>>(
        'SELECT access_level FROM doc_permissions WHERE doc_id = $1 AND principal_id = $2',
        [docId, principalId]
      );
      return rows[0]?.access_level ?? null;
    };

    const formatPermission = (p: DocPermissionRow) => ({
      docId: p.doc_id,
      principalId: p.principal_id,
      displayName: p.display_name || p.principal_id,
      username: p.username || '',
      accessLevel: normalizeAccessLevel(p.access_level),
      grantedBy: p.granted_by,
      createdAt: typeof p.created_at === 'string' ? p.created_at : p.created_at.toISOString(),
    });

    const expiryFor = (hours: unknown) => {
      if (hours === undefined || hours === 0) return null;
      if (typeof hours !== 'number' || ![1,24,168,720].includes(hours)) throw new Error('无效的授权时长');
      return new Date(Date.now() + hours * 3600000).toISOString();
    };
    const currentPublicToken = (doc: DocRow) => doc.share_scope === 'public_view' &&
      (!doc.public_expires_at || new Date(doc.public_expires_at).getTime() > Date.now())
      ? doc.public_share_token ?? null : null;

    const formatDoc = (d: DocRow, accessLevel?: DocAccessLevel) => {
      const docType: DocType =
        d.doc_type === 'sheet' || d.doc_type === 'pdf' ? d.doc_type : 'richtext';
      const contentHtml =
        docType === 'richtext'
          ? !d.content_html || needsMarkdownReRender(d.content_md, d.content_html)
            ? markdownToHtml(d.content_md)
            : d.content_html
          : d.content_html;
      const shareScope = normalizeShareScope(d.share_scope);
      return {
        id: d.id,
        workspaceId: d.workspace_id,
        spaceId: d.space_id,
        parentId: d.parent_id ?? null,
        docType,
        title: d.title,
        contentMd: d.content_md,
        contentHtml,
        contentJson: d.content_json ?? null,
        sourceBlobId: d.source_blob_id ?? null,
        sourceFilename: d.source_filename ?? null,
        previewUrl: mintBlobPreviewUrl(d.source_blob_id ?? null),
        snippet: makeSnippet(d.content_md),
        version: Number(d.version),
        createdBy: d.created_by ?? d.updated_by,
        shareScope,
        publicShareToken:
          accessLevel === 'manage' ? currentPublicToken(d) : null,
        ...(accessLevel
          ? {
              accessLevel,
              canEdit: accessLevel === 'edit' || accessLevel === 'manage',
              canManageShare: accessLevel === 'manage',
            }
          : {}),
        updatedBy: d.updated_by,
        updatedByName: d.updated_by_name,
        createdAt: typeof d.created_at === 'string' ? d.created_at : d.created_at.toISOString(),
        updatedAt: typeof d.updated_at === 'string' ? d.updated_at : d.updated_at.toISOString(),
      };
    };

    const formatRevision = (r: RevisionRow) => ({
      id: r.id,
      docId: r.doc_id,
      version: Number(r.version),
      title: r.title,
      contentMd: r.content_md,
      contentHtml: r.content_html ?? null,
      contentJson: r.content_json ?? null,
      changeSummary: r.change_summary,
      authorId: r.author_id,
      authorName: r.author_name,
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
    });

    const formatComment = (c: CommentRow) => ({
      id: c.id,
      docId: c.doc_id,
      anchor: c.anchor ?? null,
      content: c.content,
      resolved: Boolean(c.resolved),
      authorId: c.author_id,
      authorName: c.author_name,
      createdAt: typeof c.created_at === 'string' ? c.created_at : c.created_at.toISOString(),
    });

    const createDocCore = async (payload: Record<string, unknown>, principal: Principal) => {
      ctx.security.assertPermission(principal, 'docs.write');
      let spaceId = String(payload.spaceId ?? 'spc_eng').trim() || 'spc_eng';
      const parentId = payload.parentId ? String(payload.parentId).trim() : null;
      if (parentId) {
        const [parentDoc] = await ctx.db.query<DocRow>(
          'SELECT id, space_id FROM documents WHERE id = $1 AND workspace_id = $2',
          [parentId, principal.workspaceId]
        );
        if (!parentDoc) throw new Error(`父文档 "${parentId}" 不存在`);
        // Child document always inherits its parent document's knowledge space
        spaceId = parentDoc.space_id;
      }
      const rawType = String(payload.docType ?? 'richtext').toLowerCase();
      const docType: DocType =
        rawType === 'sheet' || rawType === 'pdf' ? rawType : 'richtext';
      const title = String(payload.title ?? '').trim();
      if (!title) throw new Error('文档标题不能为空');

      let contentMd = '';
      let contentHtml: string | null = null;
      let contentJson: unknown = null;

      if (docType === 'sheet') {
        const wb =
          payload.contentJson && typeof payload.contentJson === 'object'
            ? (payload.contentJson as SpreadsheetWorkbook)
            : createEmptyWorkbook();
        contentJson = wb;
        contentMd = workbookToPlainText(wb);
      } else if (docType === 'pdf') {
        contentMd = String(payload.contentMd ?? `PDF 文档：${title}`);
        contentJson = payload.contentJson ?? null;
      } else {
        const preferredSource =
          payload.preferredSource === 'markdown' || payload.preferredSource === 'html'
            ? payload.preferredSource
            : undefined;
        if (preferredSource === 'markdown' && payload.contentMd !== undefined) {
          contentMd = String(payload.contentMd);
          contentHtml = markdownToHtml(contentMd);
        } else if (payload.contentHtml) {
          contentHtml = sanitizeDocHtml(String(payload.contentHtml));
          contentMd = payload.contentMd ? String(payload.contentMd) : htmlToMarkdown(contentHtml);
        } else {
          contentMd = String(payload.contentMd ?? `# ${title}\n\n`);
          contentHtml = markdownToHtml(contentMd);
        }
      }

      const sourceBlobId = payload.sourceBlobId ? String(payload.sourceBlobId) : null;
      const sourceFilename = payload.sourceFilename ? String(payload.sourceFilename) : null;
      const changeSummary = String(payload.changeSummary ?? '创建文档').trim() || '创建文档';

      const id = `doc_${randomUUID().slice(0, 8)}`;
      const revId = `rev_${randomUUID().slice(0, 8)}`;
      const initialScope = normalizeShareScope(payload.shareScope ?? 'org_edit');
      await ctx.db.query(
        `INSERT INTO documents
          (id, workspace_id, space_id, parent_id, doc_type, title, content_md, content_html, content_json, source_blob_id, source_filename, version, created_by, share_scope, updated_by, updated_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,1,$12,$13,$14,$15)`,
        [
          id,
          principal.workspaceId,
          spaceId,
          parentId,
          docType,
          title,
          contentMd,
          contentHtml,
          contentJson ? JSON.stringify(contentJson) : null,
          sourceBlobId,
          sourceFilename,
          principal.id,
          initialScope,
          principal.id,
          principal.displayName,
        ]
      );
      await ctx.db.query(
        `INSERT INTO doc_revisions
          (id, doc_id, version, title, content_md, content_html, content_json, change_summary, author_id, author_name)
         VALUES ($1,$2,1,$3,$4,$5,$6::jsonb,$7,$8,$9)`,
        [
          revId,
          id,
          title,
          contentMd,
          contentHtml,
          contentJson ? JSON.stringify(contentJson) : null,
          changeSummary,
          principal.id,
          principal.displayName,
        ]
      );

      const [doc] = await ctx.db.query<DocRow>('SELECT * FROM documents WHERE id = $1', [id]);
      await ctx.hooks.emit('docs.afterSave', { docId: id, version: 1, title, docType }, principal);
      await ctx.security.audit({
        principal,
        action: 'docs.create',
        resource: id,
        decision: 'allow',
        metadata: { spaceId, docType, title },
      });
      ctx.events.publish('docs.updated', { action: 'create', docId: id, spaceId, docType, actorId: principal.id });
      const docUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.docs',
        entityType: 'document',
        entityId: id,
      });
      if (typeof payload.sourceUri === 'string' && payload.sourceUri.startsWith('nl://')) {
        await ctx.links
          .link({
            fromUri: docUri,
            toUri: payload.sourceUri,
            relation: 'generated_from',
            label: title,
            principal,
          })
          .catch(() => {});
      }
      void ctx.domainEvents
        .emit({
          type: 'docs.document.created',
          resourceUri: docUri,
          principal,
          data: { docId: id, spaceId, title, docType },
        })
        .catch(() => {});
      return { doc: formatDoc(doc!, 'manage') };
    };

    const computeDocStats = (doc: DocRow) => {
      const dt: DocType =
        doc.doc_type === 'sheet' || doc.doc_type === 'pdf' ? doc.doc_type : 'richtext';
      if (dt === 'sheet') {
        const wb = doc.content_json as SpreadsheetWorkbook | null;
        const sheets = wb?.sheets ?? [];
        let filledCells = 0;
        for (const sh of sheets) {
          for (const row of sh.rows ?? []) {
            for (const cell of row ?? []) {
              if (cell && String(cell).trim() !== '') filledCells++;
            }
          }
        }
        return {
          docType: dt,
          charCount: 0,
          readMinutes: 0,
          sheetCount: sheets.length || 1,
          filledCells,
        };
      }
      const plain = (doc.content_md ?? '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[#>*_`~[\]()!-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const cjkCount = (plain.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g) ?? []).length;
      const latinWords = (plain.replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g, ' ').match(/[A-Za-z0-9_]+/g) ?? []).length;
      const charCount = cjkCount + latinWords;
      return {
        docType: dt,
        charCount,
        readMinutes: charCount > 0 ? Math.max(1, Math.ceil(charCount / 350)) : 1,
        sheetCount: 0,
        filledCells: 0,
      };
    };

    interface ContributorAggRow extends Record<string, unknown> {
      author_id: string;
      author_name: string;
      edit_count: number | string;
      latest_version: number | string;
      first_edited_at: Date | string;
      last_edited_at: Date | string;
    }

    const getDocProvenance = async (doc: DocRow) => {
      const [aggRows, firstRevRows] = await Promise.all([
        ctx.db.query<ContributorAggRow>(
          `SELECT
             author_id,
             MAX(author_name) AS author_name,
             COUNT(*)::int AS edit_count,
             MAX(version)::int AS latest_version,
             MIN(created_at) AS first_edited_at,
             MAX(created_at) AS last_edited_at
           FROM doc_revisions
           WHERE doc_id = $1
           GROUP BY author_id
           ORDER BY MAX(created_at) DESC`,
          [doc.id]
        ),
        ctx.db.query<Pick<RevisionRow, 'author_id' | 'author_name' | 'created_at'>>(
          'SELECT author_id, author_name, created_at FROM doc_revisions WHERE doc_id = $1 ORDER BY version ASC LIMIT 1',
          [doc.id]
        ),
      ]);

      const contributors = aggRows.map((r) => ({
        authorId: r.author_id,
        authorName: r.author_name || r.author_id,
        editCount: Number(r.edit_count),
        latestVersion: Number(r.latest_version),
        firstEditedAt:
          typeof r.first_edited_at === 'string'
            ? r.first_edited_at
            : r.first_edited_at.toISOString(),
        lastEditedAt:
          typeof r.last_edited_at === 'string'
            ? r.last_edited_at
            : r.last_edited_at.toISOString(),
      }));

      const totalRevisions =
        contributors.reduce((sum, c) => sum + c.editCount, 0) || Number(doc.version);
      const firstRev = firstRevRows[0];
      const creatorId = firstRev?.author_id ?? doc.created_by ?? doc.updated_by;
      let creatorName = firstRev?.author_name ?? '';
      if (!creatorName) {
        const dir = ctx.capabilities.get<DirectoryProviderContract>('cap:directory/v1');
        const u = dir ? await dir.getUserById(creatorId) : null;
        creatorName = u?.displayName ?? doc.updated_by_name;
      }

      if (contributors.length === 0) {
        const ts =
          typeof doc.updated_at === 'string' ? doc.updated_at : doc.updated_at.toISOString();
        contributors.push({
          authorId: doc.updated_by,
          authorName: doc.updated_by_name,
          editCount: Number(doc.version) || 1,
          latestVersion: Number(doc.version) || 1,
          firstEditedAt:
            typeof doc.created_at === 'string' ? doc.created_at : doc.created_at.toISOString(),
          lastEditedAt: ts,
        });
      }

      return {
        creator: {
          id: creatorId,
          name: creatorName,
          createdAt:
            typeof doc.created_at === 'string' ? doc.created_at : doc.created_at.toISOString(),
        },
        contributors,
        totalRevisions,
        stats: computeDocStats(doc),
      };
    };

    const getPublicSharedDoc = async (token: string) => {
      const cleanToken = String(token ?? '').trim();
      if (!cleanToken) return null;
      const [doc] = await ctx.db.query<DocRow>(
        `SELECT * FROM documents
         WHERE public_share_token = $1 AND share_scope = 'public_view' AND (public_expires_at IS NULL OR public_expires_at > NOW())
         LIMIT 1`,
        [cleanToken]
      );
      if (!doc) return null;
      const formatted = formatDoc(doc, 'view');
      const provenance = await getDocProvenance(doc);
      return {
        id: formatted.id,
        title: formatted.title,
        docType: formatted.docType,
        contentMd: formatted.contentMd,
        contentHtml: formatted.contentHtml,
        contentJson: formatted.contentJson,
        sourceFilename: formatted.sourceFilename,
        previewUrl: formatted.previewUrl,
        version: formatted.version,
        createdAt: formatted.createdAt,
        updatedByName: formatted.updatedByName,
        updatedAt: formatted.updatedAt,
        creator: provenance.creator,
        contributors: provenance.contributors,
        totalRevisions: provenance.totalRevisions,
        stats: provenance.stats,
      };
    };

    const docsCapability: DocsCapabilityV1 & {
      createDoc: typeof createDocCore;
      getPublicSharedDoc: typeof getPublicSharedDoc;
    } = {
      createDoc: createDocCore,
      getPublicSharedDoc,
      listSpaces: async (workspaceId: string) => {
        const rows = await ctx.db.query<SpaceRow>(
          'SELECT * FROM spaces WHERE workspace_id = $1 ORDER BY created_at ASC',
          [workspaceId]
        );
        return rows.map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description ?? undefined,
        }));
      },
      createDocument: async (input) => {
        const syntheticPrincipal: Principal = {
          id: input.authorId,
          workspaceId: input.workspaceId,
          type: 'user',
          username: input.authorId,
          displayName: input.authorName || input.authorId,
          roles: ['member'],
          permissions: ['docs.read', 'docs.write'],
        };
        const res = await createDocCore(
          {
            spaceId: input.spaceId,
            parentId: input.parentId ?? null,
            title: input.title,
            docType: input.docType === 'sheet' || input.docType === 'pdf' ? input.docType : 'richtext',
            contentMd: input.contentMarkdown ?? '',
            contentHtml: input.contentHtml ?? '',
          },
          syntheticPrincipal
        );
        const uri = buildResourceUri({
          workspaceId: input.workspaceId,
          pluginId: 'official.docs',
          entityType: 'document',
          entityId: res.doc.id,
        });
        return {
          id: res.doc.id,
          spaceId: res.doc.spaceId,
          title: res.doc.title,
          docType: res.doc.docType,
          uri,
          route: `/docs?doc=${encodeURIComponent(res.doc.id)}`,
        };
      },
      getDocument: async ({ workspaceId, docId, principal }) => {
        if (principal && principal.workspaceId !== workspaceId) {
          return null;
        }
        const [r] = await ctx.db.query<DocRow>(
          'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
          [docId, workspaceId]
        );
        if (!r) return null;
        if (principal) {
          if (!ctx.security.checkPermission(principal, 'docs.read').allowed) return null;
          const grant = await getSingleDocGrant(r.id, principal.id);
          if (resolveDocAccess(r, principal, grant) === 'none') return null;
        } else if (normalizeShareScope(r.share_scope) === 'restricted') {
          // Fail-closed: never expose restricted documents to callers that omit principal context
          return null;
        }
        return {
          id: r.id,
          spaceId: r.space_id,
          title: r.title,
          docType: r.doc_type,
          summaryText: makeSnippet(r.content_md),
          uri: buildResourceUri({
            workspaceId,
            pluginId: 'official.docs',
            entityType: 'document',
            entityId: r.id,
          }),
          route: `/docs?doc=${encodeURIComponent(r.id)}`,
          updatedAt: typeof r.updated_at === 'string' ? r.updated_at : r.updated_at.toISOString(),
        };
      },
      appendContent: async ({ workspaceId, docId, markdown, authorId, principal }) => {
        if (principal && principal.workspaceId !== workspaceId) {
          const err = new Error('不允许跨工作空间直接追加文档内容');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        // Atomic CAS retry loop + writable CTE: prevents concurrent lost updates AND keeps doc_revisions consistent
        const maxRetries = 6;
        for (let attempt = 0; attempt < maxRetries; attempt += 1) {
          const [r] = await ctx.db.query<DocRow>(
            'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
            [docId, workspaceId]
          );
          if (!r) throw new Error(`Document "${docId}" not found`);
          if (principal) {
            ctx.security.assertPermission(principal, 'docs.write');
            const grant = await getSingleDocGrant(r.id, principal.id);
            const access = resolveDocAccess(r, principal, grant);
            if (access !== 'edit' && access !== 'manage') {
              const err = new Error('无权向该文档追加内容');
              err.name = 'PermissionDeniedError';
              throw err;
            }
          } else if (normalizeShareScope(r.share_scope) === 'restricted') {
            const err = new Error('受限文档必须提供有效用户上下文方可追加内容');
            err.name = 'PermissionDeniedError';
            throw err;
          }
          const currentVer = Number(r.version ?? 1);
          const nextMd = `${r.content_md || ''}\n\n${markdown}`.trim();
          const nextHtml = markdownToHtml(nextMd);
          const revId = `rev_${randomUUID().slice(0, 8)}`;
          const authorName = principal?.displayName || authorId;
          const rows = await ctx.db.query<DocRow>(
            `WITH updated AS (
               UPDATE documents
               SET content_md = $1, content_html = $2, version = version + 1,
                   updated_by = $3, updated_by_name = $4, updated_at = NOW()
               WHERE id = $5 AND workspace_id = $6 AND version = $7
               RETURNING *
             ),
             rev AS (
               INSERT INTO doc_revisions
                 (id, doc_id, version, title, content_md, content_html, content_json, change_summary, author_id, author_name)
               SELECT $8, u.id, u.version, u.title, u.content_md, u.content_html, u.content_json, '追加内容', $3, $4
               FROM updated u
             )
             SELECT * FROM updated`,
            [nextMd, nextHtml, authorId, authorName, docId, workspaceId, currentVer, revId]
          );
          if (rows[0]) {
            return { ok: true, version: Number(rows[0].version) };
          }
        }
        throw new Error(`文档 "${docId}" 并发写入冲突过多，追加内容失败，请重试`);
      },
      searchDocuments: async ({ workspaceId, query, limit, principal }) => {
        const q = query.trim().toLowerCase();
        if (principal && principal.workspaceId !== workspaceId) {
          return [];
        }
        if (principal && !ctx.security.checkPermission(principal, 'docs.read').allowed) {
          return [];
        }
        const [rows, grants] = await Promise.all([
          ctx.db.query<DocRow>(
            'SELECT * FROM documents WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 120',
            [workspaceId]
          ),
          principal ? getUserGrantsMap(workspaceId, principal.id) : Promise.resolve(new Map()),
        ]);
        return rows
          .filter((r) =>
            principal
              ? resolveDocAccess(r, principal, grants.get(r.id)) !== 'none'
              : normalizeShareScope(r.share_scope) !== 'restricted'
          )
          .filter((r) => !q || r.title.toLowerCase().includes(q) || r.content_md.toLowerCase().includes(q))
          .slice(0, Math.min(50, limit ?? 20))
          .map((r) => ({
            id: r.id,
            spaceId: r.space_id,
            title: r.title,
            docType: r.doc_type,
            snippet: makeSnippet(r.content_md),
            uri: buildResourceUri({
              workspaceId,
              pluginId: 'official.docs',
              entityType: 'document',
              entityId: r.id,
            }),
            route: `/docs?doc=${encodeURIComponent(r.id)}`,
          }));
      },
    };

    ctx.capabilities.register('cap:docs/v1', docsCapability, {
      priority: 100,
      providerKey: 'official.docs',
    });

    ctx.entities.registerPreviewResolver('document', async (docId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'docs.read').allowed) return null;
      const [r] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, workspaceId]
      );
      if (!r) return null;
      const grant = await getSingleDocGrant(r.id, principal.id);
      if (resolveDocAccess(r, principal, grant) === 'none') return null;
      const dt: DocType = r.doc_type === 'sheet' || r.doc_type === 'pdf' ? r.doc_type : 'richtext';
      const badge = docTypeBadge(dt);
      return {
        title: r.title,
        subtitle: makeSnippet(r.content_md) || r.source_filename || badge.label,
        badge: `${badge.label} · v${r.version}`,
        icon: badge.icon,
        route: `/docs?doc=${encodeURIComponent(r.id)}`,
        updatedAt: typeof r.updated_at === 'string' ? r.updated_at : r.updated_at.toISOString(),
        metadata: { docType: dt, spaceId: r.space_id, version: r.version },
      };
    });

    // Cmd+K Global Search live provider across RichText, Excel Sheets, and PDFs (fail-closed ACL-enforced by docs.read + per-doc ACL)
    ctx.search.registerProvider(async (q, principal) => {
      try {
        if (!ctx.security.checkPermission(principal, 'docs.read').allowed) return [];
        const [rows, grants] = await Promise.all([
          ctx.db.query<DocRow>(
            'SELECT * FROM documents WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 120',
            [principal.workspaceId]
          ),
          getUserGrantsMap(principal.workspaceId, principal.id),
        ]);
        return rows
          .filter((r) => resolveDocAccess(r, principal, grants.get(r.id)) !== 'none')
          .filter(
            (r) =>
              !q ||
              r.title.toLowerCase().includes(q) ||
              r.content_md.toLowerCase().includes(q) ||
              (r.source_filename ?? '').toLowerCase().includes(q)
          )
          .map((r) => {
            const dt: DocType =
              r.doc_type === 'sheet' || r.doc_type === 'pdf' ? r.doc_type : 'richtext';
            const badge = docTypeBadge(dt);
            return {
              id: `doc:${r.id}`,
              pluginId: 'official.docs',
              entityType: dt === 'sheet' ? 'excel_sheet' : dt === 'pdf' ? 'pdf_doc' : 'doc',
              title: `${badge.icon} ${r.title} (v${r.version})`,
              snippet: makeSnippet(r.content_md) || `${badge.label} · ${r.source_filename ?? ''}`,
              route: `/docs?doc=${encodeURIComponent(r.id)}`,
              requiredPermission: 'docs.read',
            };
          });
      } catch {
        // Fail-closed: if ACL/grant query fails, NEVER return unverified documents
        return [];
      }
    });

    // ==================== Space & Document Actions ====================

    ctx.actions.register('list_spaces', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      let rows = await ctx.db.query<SpaceRow>(
        'SELECT * FROM spaces WHERE workspace_id = $1 ORDER BY created_at ASC',
        [principal.workspaceId]
      );
      if (rows.length === 0 && principal.workspaceId && principal.workspaceId !== 'ws_default') {
        const spcId = `spc_default_${principal.workspaceId}`;
        await ctx.db.query(
          `INSERT INTO spaces (id, workspace_id, name, description, created_by)
           VALUES ($1, $2, '团队知识库', '当前团队的默认协同知识空间（支持富文本、Word、表格与 PDF）', 'system')
           ON CONFLICT (id) DO NOTHING`,
          [spcId, principal.workspaceId]
        );
        const welcomeDocId = `doc_welcome_${principal.workspaceId}`;
        const welcomeHtml =
          '<h1>欢迎来到团队知识库</h1><p>这是当前团队独立的协同知识空间，所有文档、表格与权限均与其他团队严格隔离。</p>';
        const welcomeMd =
          '# 欢迎来到团队知识库\n\n这是当前团队独立的协同知识空间，所有文档、表格与权限均与其他团队严格隔离。';
        await ctx.db.query(
          `INSERT INTO documents (id, workspace_id, space_id, doc_type, title, content_html, content_md, version, created_by, updated_by, updated_by_name)
           VALUES ($1, $2, $3, 'richtext', '团队知识库使用指南', $4, $5, 1, 'system', 'system', 'NebulaLoom 系统')
           ON CONFLICT (id) DO NOTHING`,
          [welcomeDocId, principal.workspaceId, spcId, welcomeHtml, welcomeMd]
        );
        rows = await ctx.db.query<SpaceRow>(
          'SELECT * FROM spaces WHERE workspace_id = $1 ORDER BY created_at ASC',
          [principal.workspaceId]
        );
      }
      return { spaces: rows.map(formatSpace) };
    });

    ctx.actions.register('create_space', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.manage');
      const name = String(payload.name ?? '').trim();
      if (!name) throw new Error('知识空间名称不能为空');
      const description = String(payload.description ?? '').trim();
      const id = `spc_${randomUUID().slice(0, 8)}`;
      await ctx.db.query(
        `INSERT INTO spaces (id, workspace_id, name, description, created_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [id, principal.workspaceId, name, description, principal.id]
      );
      const [row] = await ctx.db.query<SpaceRow>('SELECT * FROM spaces WHERE id = $1', [id]);
      ctx.events.publish('docs.updated', { action: 'create_space', spaceId: id, actorId: principal.id });
      return { space: formatSpace(row!) };
    });

    ctx.actions.register('list_docs', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const spaceId = payload.spaceId ? String(payload.spaceId).trim() : '';
      const starredOnly = Boolean(payload.starredOnly);
      const q = String(payload.query ?? payload.search ?? '').trim().toLowerCase();
      const [rows, grants, starRows] = await Promise.all([
        spaceId
          ? ctx.db.query<DocRow>(
              'SELECT * FROM documents WHERE workspace_id = $1 AND space_id = $2 ORDER BY created_at ASC LIMIT 200',
              [principal.workspaceId, spaceId]
            )
          : ctx.db.query<DocRow>(
              'SELECT * FROM documents WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 200',
              [principal.workspaceId]
            ),
        getUserGrantsMap(principal.workspaceId, principal.id),
        ctx.db.query<{ doc_id: string }>(
          'SELECT doc_id FROM user_doc_stars WHERE workspace_id = $1 AND user_id = $2',
          [principal.workspaceId, principal.id]
        ),
      ]);
      const starredSet = new Set(starRows.map((s) => s.doc_id));
      const accessible = rows
        .map((r) => ({ row: r, access: resolveDocAccess(r, principal, grants.get(r.id)) }))
        .filter((x) => x.access !== 'none')
        .filter((x) => !starredOnly || starredSet.has(x.row.id));
      const filtered = q
        ? accessible.filter(
            ({ row: r }) =>
              r.title.toLowerCase().includes(q) ||
              r.content_md.toLowerCase().includes(q) ||
              (r.source_filename ?? '').toLowerCase().includes(q)
          )
        : accessible;
      return {
        docs: filtered.map(({ row, access }) => ({
          ...formatDoc(row, access),
          starred: starredSet.has(row.id),
        })),
      };
    });

    ctx.actions.register('toggle_star', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      if (!docId) throw new Error('缺少文档 ID');
      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error('文档不存在');
      const grants = await getUserGrantsMap(principal.workspaceId, principal.id);
      if (resolveDocAccess(doc, principal, grants.get(doc.id)) === 'none') {
        const err = new Error('无权访问该文档');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const existing = await ctx.db.query<{ doc_id: string }>(
        'SELECT doc_id FROM user_doc_stars WHERE workspace_id = $1 AND user_id = $2 AND doc_id = $3',
        [principal.workspaceId, principal.id, docId]
      );
      if (existing.length > 0) {
        await ctx.db.query(
          'DELETE FROM user_doc_stars WHERE workspace_id = $1 AND user_id = $2 AND doc_id = $3',
          [principal.workspaceId, principal.id, docId]
        );
        return { docId, starred: false };
      }
      await ctx.db.query(
        'INSERT INTO user_doc_stars (workspace_id, user_id, doc_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [principal.workspaceId, principal.id, docId]
      );
      return { docId, starred: true };
    });

    interface DocExternalGrantRow extends Record<string, unknown> {
      id: string;
      doc_id: string;
      origin_workspace_id: string;
      grantee_user_id: string | null;
      grantee_handle: string;
      grantee_display_name: string;
      grantee_domain: string;
      access_level: 'view' | 'edit';
      granted_by: string;
      granted_by_name: string;
      revoked: boolean;
      expires_at?: Date | string | null;
      created_at: Date | string;
      updated_at: Date | string;
    }

    type ProjectGrant = Record<string, unknown> & {id:string; project_name:string; grantee_handle:string;
      grantee_user_id:string; access_level:string; expires_at:string|Date; doc_ids:string[]};
    const projectInfo=(row:ProjectGrant)=>({id:row.id,name:row.project_name,handle:row.grantee_handle,
      accessLevel:row.access_level,expiresAt:row.expires_at,docIds:row.doc_ids});
    ctx.actions.register('grant_project_access',async (payload,{principal})=>{
      ctx.security.assertPermission(principal,'docs.manage');
      const name=String(payload.projectName??'').trim();
      const ids=Array.isArray(payload.docIds)?[...new Set(payload.docIds.map(String))]:[];
      const expiry=expiryFor(payload.expiresInHours);
      if(!name || name.length>80 || !expiry || !ids.includes(String(payload.docId)) || ids.length>100 ||
        !['view','edit'].includes(String(payload.accessLevel))) throw new Error('请确认项目名称、文档和授权时长');
      const contacts=ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
      const contact=await contacts?.getContactByPeer(principal.id,String(payload.granteeHandle??''));
      if(contact?.status!=='accepted' || !contact.peerUserId || contact.isRemote) throw new Error('请选择本站已通过的外部好友');
      const [saved]=await ctx.db.query<ProjectGrant>(
        `INSERT INTO doc_project_grants (id,origin_workspace_id,space_id,project_name,doc_ids,grantee_user_id,
          grantee_handle,access_level,granted_by,granted_by_name,expires_at)
         SELECT $1,$2,MIN(space_id),$3,$4::jsonb,$5,$6,$7,$8,$9,$10 FROM documents
         WHERE workspace_id=$2 AND id IN (SELECT jsonb_array_elements_text($4::jsonb))
         HAVING COUNT(*)=jsonb_array_length($4::jsonb) AND COUNT(DISTINCT space_id)=1 RETURNING *`,
        [`project_${randomUUID()}`,principal.workspaceId,name,JSON.stringify(ids),contact.peerUserId,
         contact.peerHandle,payload.accessLevel,principal.id,principal.displayName,expiry]);
      if(!saved) throw new Error('只能选择当前团队同一知识空间内的文档');
      await ctx.security.audit({principal,action:'docs.project.grant',resource:saved.id,decision:'allow',metadata:{count:ids.length,access:payload.accessLevel,expiry}});
      ctx.events.publish('docs.external_share.granted',{projectId:saved.id},[contact.peerUserId],GLOBAL_WORKSPACE_ID);
      return {project:projectInfo(saved)};
    });
    ctx.actions.register('list_project_access',async (payload,{principal})=>{
      ctx.security.assertPermission(principal,'docs.manage');
      const rows=await ctx.db.query<ProjectGrant>(`SELECT * FROM doc_project_grants WHERE origin_workspace_id=$1
        AND NOT revoked AND expires_at>NOW() AND space_id=(SELECT space_id FROM documents WHERE id=$2 AND workspace_id=$1)
        ORDER BY updated_at DESC`,[principal.workspaceId,String(payload.docId)]);
      return {projects:rows.map(projectInfo)};
    });
    ctx.actions.register('revoke_project_access',async (payload,{principal})=>{
      ctx.security.assertPermission(principal,'docs.manage');
      const [row]=await ctx.db.query<ProjectGrant>(`UPDATE doc_project_grants SET revoked=TRUE,updated_at=NOW()
        WHERE id=$1 AND origin_workspace_id=$2 AND NOT revoked RETURNING *`,[String(payload.projectId),principal.workspaceId]);
      if(!row) throw new Error('项目授权不存在或已撤销');
      await ctx.security.audit({principal,action:'docs.project.revoke',resource:row.id,decision:'allow'});
      ctx.events.publish('docs.external_share.revoked',{projectId:row.id},[row.grantee_user_id],GLOBAL_WORKSPACE_ID);
      return {ok:true};
    });

    const getExternalDocGrant = async (
      docId: string,
      principal: Principal
    ): Promise<Pick<DocExternalGrantRow,'access_level'> | null> => {
      const contactsCap = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
      const localDomain = contactsCap?.getLocalDomain() || 'local';
      const handle = (
        principal.federatedHandle || formatUserHandle(principal.username, localDomain)
      ).toLowerCase();
      const rows = await ctx.db.query<DocExternalGrantRow>(
        `SELECT * FROM doc_external_grants
         WHERE doc_id = $1 AND revoked = FALSE AND (expires_at IS NULL OR expires_at > NOW())
           AND (grantee_user_id = $2 OR LOWER(grantee_handle) = LOWER($3))
         LIMIT 1`,
        [docId, principal.id, handle]
      );
      if(rows[0]?.access_level==='edit')return rows[0];
      const [project]=await ctx.db.query<{access_level:'view'|'edit'}>(`SELECT g.access_level FROM doc_project_grants g
        JOIN documents d ON d.workspace_id=g.origin_workspace_id AND d.space_id=g.space_id AND d.id=$1
        WHERE g.grantee_user_id=$2 AND g.doc_ids @> jsonb_build_array($1::text) AND NOT g.revoked AND g.expires_at>NOW()
        ORDER BY (g.access_level='edit') DESC LIMIT 1`,[docId,principal.id]);
      return project ?? rows[0] ?? null;
    };

    const formatExternalGrant = (r: DocExternalGrantRow) => ({
      id: r.id,
      docId: r.doc_id,
      originWorkspaceId: r.origin_workspace_id,
      granteeUserId: r.grantee_user_id ?? null,
      granteeHandle: r.grantee_handle,
      granteeDisplayName: r.grantee_display_name || r.grantee_handle,
      granteeDomain: r.grantee_domain || 'local',
      accessLevel: r.access_level === 'edit' ? ('edit' as const) : ('view' as const),
      grantedBy: r.granted_by,
      grantedByName: r.granted_by_name || r.granted_by,
      revoked: Boolean(r.revoked),
      expiresAt: r.expires_at ?? null,
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
    });

    ctx.actions.register('get_doc', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      let isExternalShare = false;
      let access: DocAccessLevel = 'none';
      const wsRows = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      let doc = wsRows[0];
      if (doc) {
        const grant = await getSingleDocGrant(docId, principal.id);
        access = resolveDocAccess(doc, principal, grant);
      } else {
        // Check controlled cross-org external grant (origin doc never leaves its workspace DB!)
        const extGrant = await getExternalDocGrant(docId, principal);
        if (extGrant) {
          const extRows = await ctx.db.query<DocRow>('SELECT * FROM documents WHERE id = $1', [docId]);
          doc = extRows[0];
          if (doc) {
            isExternalShare = true;
            access = extGrant.access_level === 'edit' ? 'edit' : 'view';
          }
        }
      }
      if (!doc) {
        const err = new Error(`文档 "${docId}" 不存在或外部共享权限已被撤销`);
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (access === 'none') {
        const err = new Error('无权访问该受限文档，请联系文档作者或管理员授予协作者权限');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const docUri = buildResourceUri({
        workspaceId: doc.workspace_id,
        pluginId: 'official.docs',
        entityType: 'document',
        entityId: docId,
      });
      const [revisions, comments, permRows, provenance, collaborators, linkedEntities] = await Promise.all([
        ctx.db.query<RevisionRow>(
          'SELECT * FROM doc_revisions WHERE doc_id = $1 ORDER BY version DESC LIMIT 30',
          [docId]
        ),
        ctx.db.query<CommentRow>(
          'SELECT * FROM doc_comments WHERE doc_id = $1 ORDER BY created_at ASC LIMIT 200',
          [docId]
        ),
        ctx.db.query<DocPermissionRow>(
          'SELECT * FROM doc_permissions WHERE doc_id = $1 ORDER BY created_at ASC',
          [docId]
        ),
        getDocProvenance(doc),
        getActiveCollaborators(docId),
        ctx.links
          .listFor(docUri, principal, { direction: 'both', includePreviews: true })
          .then((list) =>
            list.map((lk) => ({
              ...lk,
              preview: (lk.fromUri === docUri ? lk.toPreview : lk.fromPreview) ?? undefined,
            }))
          )
          .catch(() => []),
      ]);
      const formattedDoc = {
        ...formatDoc(doc, access),
        isExternalShare,
        originWorkspaceId: doc.workspace_id,
        canEdit: access === 'edit' || access === 'manage',
        canManageShare: !isExternalShare && access === 'manage',
      };
      return {
        doc: formattedDoc,
        docUri,
        linkedEntities: isExternalShare ? [] : linkedEntities,
        accessLevel: access,
        isExternalShare,
        originWorkspaceId: doc.workspace_id,
        canEdit: access === 'edit' || access === 'manage',
        canManageShare: !isExternalShare && access === 'manage',
        permissions: isExternalShare ? [] : permRows.map(formatPermission),
        revisions: isExternalShare ? [] : revisions.map(formatRevision),
        comments: isExternalShare ? [] : comments.map(formatComment),
        collaborators: isExternalShare ? [] : collaborators,
        creator: provenance.creator,
        contributors: provenance.contributors,
        totalRevisions: provenance.totalRevisions,
        stats: provenance.stats,
      };
    });

    const DOC_TEMPLATES = [
      {
        id: 'tpl_meeting_minutes',
        name: '会议纪要与行动项',
        nameEn: 'Meeting Minutes & Actions',
        category: '会议协同',
        description: '标准会议记录框架：背景、核心决议、待办负责人与截止日期。',
        titlePrefix: '会议纪要 · ',
        contentMd: `# 会议纪要\n\n- **日期**：${new Date().toISOString().slice(0, 10)}\n- **参会人**：\n- **主持人**：\n\n## 一、讨论议题与核心结论\n1. \n2. \n\n## 二、后续行动项（Action Items）\n- [ ] 任务 1（负责人：@，截止：）\n- [ ] 任务 2（负责人：@，截止：）\n`,
      },
      {
        id: 'tpl_prd',
        name: '产品需求文档 (PRD)',
        nameEn: 'Product Requirement Doc (PRD)',
        category: '产品研发',
        description: '包含背景目标、用户故事、交互流程、非功能需求与上线验收标准。',
        titlePrefix: 'PRD · ',
        contentMd: `# 产品需求文档（PRD）\n\n## 1. 背景与目标\n- **解决痛点**：\n- **核心衡量指标**：\n\n## 2. 目标用户与场景\n- \n\n## 3. 功能清单与优先级\n| 模块 | 需求描述 | 优先级 | 验收标准 |\n| --- | --- | --- | --- |\n| 核心功能 | 待补充 | P0 | 待补充 |\n\n## 4. 风险与依赖\n- \n`,
      },
      {
        id: 'tpl_weekly_report',
        name: '团队工作周报',
        nameEn: 'Weekly Progress Report',
        category: '团队汇报',
        description: '按本周产出、核心指标、下周计划与阻塞求助结构化汇总。',
        titlePrefix: '工作周报 · ',
        contentMd: `# 团队工作周报（${new Date().toISOString().slice(0, 10)}）\n\n## 本周核心产出\n- \n\n## 关键数据与进展\n- \n\n## 下周重点计划\n- \n\n## 风险与需要协调事项\n- \n`,
      },
      {
        id: 'tpl_tech_rfc',
        name: '技术架构设计 RFC',
        nameEn: 'Technical Design RFC',
        category: '产品研发',
        description: '系统设计规范模板：问题陈述、方案对比、数据模型、安全与回滚计划。',
        titlePrefix: 'RFC · ',
        contentMd: `# 技术设计文档（RFC）\n\n## 1. 问题陈述与非目标\n- \n\n## 2. 总体架构与模块职责\n- \n\n## 3. 数据模型与接口契约\n- \n\n## 4. 安全性、性能与降级回滚方案\n- \n`,
      },
      {
        id: 'tpl_postmortem',
        name: '故障复盘 (Postmortem)',
        nameEn: 'Incident Postmortem',
        category: '运维治理',
        description: '无指责复盘模板：故障时间线、根因分析（5-Why）与长期整改项。',
        titlePrefix: '复盘报告 · ',
        contentMd: `# 故障复盘报告\n\n- **影响范围与时长**：\n- **严重级别**：P1\n\n## 1. 时间线（Timeline）\n- HH:MM 告警触发\n- HH:MM 定位根因并止血\n\n## 2. 根因分析（Root Cause）\n- \n\n## 3. 长期改进与预防措施\n- [ ] 改进项 1\n`,
      },
      {
        id: 'tpl_onboarding',
        name: '团队新人入职手册',
        nameEn: 'Team Onboarding Guide',
        category: '组织文化',
        description: '第一周环境搭建、常用文档导航、团队规范与联系人清单。',
        titlePrefix: '入职指南 · ',
        contentMd: `# 欢迎加入团队！\n\n## 第一周 Checklist\n- [ ] 配置本地开发环境与代码仓库权限\n- [ ] 熟悉团队知识库与日常沟通群\n- [ ] 完成首个入门任务 PR\n\n## 核心文档与联系人\n- \n`,
      },
    ];

    ctx.actions.register('list_doc_templates', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      return { templates: DOC_TEMPLATES };
    });

    ctx.actions.register('create_from_template', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.write');
      const templateId = String(payload.templateId ?? '').trim();
      const tpl = DOC_TEMPLATES.find((t) => t.id === templateId);
      if (!tpl) throw new Error('模板不存在');
      const title = String(payload.title ?? '').trim() || `${tpl.titlePrefix}${new Date().toISOString().slice(0, 10)}`;
      return createDocCore(
        {
          spaceId: payload.spaceId,
          parentId: payload.parentId ?? null,
          title,
          docType: 'richtext',
          contentMd: tpl.contentMd,
        },
        principal
      );
    });

    ctx.actions.register('create_doc', async (payload, { principal }) => {
      const res = await createDocCore(payload, principal);
      if (typeof payload.sourceUri === 'string' && payload.sourceUri.startsWith('nl://')) {
        const docUri = buildResourceUri({
          workspaceId: principal.workspaceId,
          pluginId: 'official.docs',
          entityType: 'document',
          entityId: res.doc.id,
        });
        await ctx.links
          .link({
            fromUri: docUri,
            toUri: payload.sourceUri,
            relation: 'generated_from',
            label: res.doc.title,
            principal,
          })
          .catch(() => {});
      }
      return res;
    });

    ctx.actions.register('update_doc', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.write');
      const docId = String(payload.docId ?? '').trim();
      const wsRows = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      let existing = wsRows[0];
      let access: DocAccessLevel = 'none';
      if (existing) {
        const grant = await getSingleDocGrant(docId, principal.id);
        access = resolveDocAccess(existing, principal, grant);
      } else {
        const extGrant = await getExternalDocGrant(docId, principal);
        if (extGrant) {
          const extRows = await ctx.db.query<DocRow>('SELECT * FROM documents WHERE id = $1', [docId]);
          existing = extRows[0];
          if (existing) {
            access = extGrant.access_level === 'edit' ? 'edit' : 'view';
          }
        }
      }
      if (!existing) {
        const err = new Error(`文档 "${docId}" 不存在或外部共享权限已被撤销`);
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (access !== 'edit' && access !== 'manage') {
        const err = new Error('当前文档对你为只读权限，无法编辑保存，请联系作者开启编辑权限');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const docType: DocType =
        existing.doc_type === 'sheet' || existing.doc_type === 'pdf'
          ? existing.doc_type
          : 'richtext';
      const title = String(payload.title ?? existing.title).trim() || existing.title;
      const parentId =
        payload.parentId !== undefined
          ? payload.parentId
            ? String(payload.parentId)
            : null
          : existing.parent_id;

      let contentMd = existing.content_md;
      let contentHtml = existing.content_html;
      let contentJson = existing.content_json;

      if (docType === 'sheet' && payload.contentJson && typeof payload.contentJson === 'object') {
        contentJson = payload.contentJson;
        contentMd = workbookToPlainText(payload.contentJson as SpreadsheetWorkbook);
      } else if (docType === 'richtext') {
        const preferredSource =
          payload.preferredSource === 'markdown' || payload.preferredSource === 'html'
            ? payload.preferredSource
            : undefined;
        if (preferredSource === 'markdown' && payload.contentMd !== undefined) {
          contentMd = String(payload.contentMd);
          contentHtml = markdownToHtml(contentMd);
        } else if (preferredSource === 'html' && payload.contentHtml !== undefined) {
          contentHtml = sanitizeDocHtml(String(payload.contentHtml));
          contentMd = htmlToMarkdown(contentHtml);
        } else if (payload.contentHtml !== undefined) {
          contentHtml = sanitizeDocHtml(String(payload.contentHtml));
          contentMd =
            payload.contentMd !== undefined
              ? String(payload.contentMd)
              : htmlToMarkdown(contentHtml);
        } else if (payload.contentMd !== undefined) {
          contentMd = String(payload.contentMd);
          contentHtml = markdownToHtml(contentMd);
        }
      } else if (payload.contentMd !== undefined) {
        contentMd = String(payload.contentMd);
      }

      const changeSummary = String(payload.changeSummary ?? '协同编辑保存').trim() || '协同编辑保存';
      const expectedVersionRaw = payload.expectedVersion;
      const expectedVersion =
        expectedVersionRaw !== undefined && expectedVersionRaw !== null && Number.isFinite(Number(expectedVersionRaw))
          ? Number(expectedVersionRaw)
          : undefined;
      const forceOverwrite = Boolean(payload.forceOverwrite);
      if (forceOverwrite && access !== 'manage') {
        await ctx.security.audit({
          principal,
          action: 'docs.update.force_overwrite_denied',
          resource: docId,
          decision: 'deny',
          metadata: { expectedVersion, currentVersion: Number(existing.version), access },
        });
        const err = new Error('仅文档作者或管理员可执行强制覆盖保存，普通协作者请先复制修改并加载最新版本');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const revId = `rev_${randomUUID().slice(0, 8)}`;

      // Unified atomic CAS + revision history writable CTE:
      // 1. ALL non-forceOverwrite saves enforce `WHERE id = $8 AND version = $9` (defaulting to existing.version
      //    for legacy callers that omit expectedVersion, so even concurrent legacy writes NEVER silently overwrite!).
      // 2. Content UPDATE + `doc_revisions` INSERT execute in a single atomic SQL statement/transaction.
      const effectiveExpectedVersion = expectedVersion ?? Number(existing.version);
      const effectiveChangeSummary = forceOverwrite
        ? `${changeSummary}（管理员强制覆盖）`
        : changeSummary;
      let updated: DocRow | undefined;
      if (!forceOverwrite) {
        const updatedRows = await ctx.db.query<DocRow>(
          `WITH updated AS (
             UPDATE documents
             SET title = $1, parent_id = $2, content_md = $3, content_html = $4, content_json = $5::jsonb,
                 version = version + 1, updated_by = $6, updated_by_name = $7, updated_at = NOW()
             WHERE id = $8 AND version = $9
             RETURNING *
           ),
           rev AS (
             INSERT INTO doc_revisions
               (id, doc_id, version, title, content_md, content_html, content_json, change_summary, author_id, author_name)
             SELECT $10, u.id, u.version, u.title, u.content_md, u.content_html, u.content_json, $11, $6, $7
             FROM updated u
           )
           SELECT * FROM updated`,
          [
            title,
            parentId,
            contentMd,
            contentHtml,
            contentJson ? JSON.stringify(contentJson) : null,
            principal.id,
            principal.displayName,
            docId,
            effectiveExpectedVersion,
            revId,
            effectiveChangeSummary,
          ]
        );
        updated = updatedRows[0];
        if (!updated) {
          const [latest] = await ctx.db.query<DocRow>('SELECT * FROM documents WHERE id = $1', [docId]);
          if (!latest) {
            const err = new Error(`文档 "${docId}" 不存在或已被删除`);
            err.name = 'NotFoundError';
            throw err;
          }
          await ctx.security.audit({
            principal,
            action: 'docs.update.version_conflict',
            resource: docId,
            decision: 'deny',
            metadata: { expectedVersion: effectiveExpectedVersion, currentVersion: Number(latest.version) },
          });
          throw createDocVersionConflictError(latest, effectiveExpectedVersion);
        }
      } else {
        const updatedRows = await ctx.db.query<DocRow>(
          `WITH updated AS (
             UPDATE documents
             SET title = $1, parent_id = $2, content_md = $3, content_html = $4, content_json = $5::jsonb,
                 version = version + 1, updated_by = $6, updated_by_name = $7, updated_at = NOW()
             WHERE id = $8
             RETURNING *
           ),
           rev AS (
             INSERT INTO doc_revisions
               (id, doc_id, version, title, content_md, content_html, content_json, change_summary, author_id, author_name)
             SELECT $9, u.id, u.version, u.title, u.content_md, u.content_html, u.content_json, $10, $6, $7
             FROM updated u
           )
           SELECT * FROM updated`,
          [
            title,
            parentId,
            contentMd,
            contentHtml,
            contentJson ? JSON.stringify(contentJson) : null,
            principal.id,
            principal.displayName,
            docId,
            revId,
            effectiveChangeSummary,
          ]
        );
        updated = updatedRows[0];
      }
      if (!updated) {
        const err = new Error(`文档 "${docId}" 保存失败，文档可能已被删除`);
        err.name = 'NotFoundError';
        throw err;
      }
      const nextVersion = Number(updated.version);
      const overwrittenVersion = Math.max(1, nextVersion - 1);

      const [revisions, provenance] = await Promise.all([
        ctx.db.query<RevisionRow>(
          'SELECT * FROM doc_revisions WHERE doc_id = $1 ORDER BY version DESC LIMIT 30',
          [docId]
        ),
        getDocProvenance(updated),
      ]);

      await ctx.hooks.emit('docs.afterSave', { docId, version: nextVersion, title, docType }, principal);
      await ctx.security.audit({
        principal,
        action: forceOverwrite ? 'docs.update.force_overwrite' : 'docs.update',
        resource: docId,
        decision: 'allow',
        metadata: {
          version: nextVersion,
          docType,
          changeSummary: effectiveChangeSummary,
          ...(forceOverwrite
            ? { forceOverwrite: true, expectedVersion, overwrittenVersion }
            : {}),
        },
      });
      ctx.events.publish('docs.updated', {
        action: 'update',
        docId,
        version: nextVersion,
        updatedBy: principal.id,
      });
      return {
        doc: formatDoc(updated!, access),
        revisions: revisions.map(formatRevision),
        creator: provenance.creator,
        contributors: provenance.contributors,
        totalRevisions: provenance.totalRevisions,
        stats: provenance.stats,
      };
    });

    ctx.actions.register('restore_revision', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.write');
      const docId = String(payload.docId ?? '').trim();
      const revisionId = String(payload.revisionId ?? '').trim();
      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);
      const grant = await getSingleDocGrant(doc.id, principal.id);
      const access = resolveDocAccess(doc, principal, grant);
      if (access !== 'edit' && access !== 'manage') {
        const err = new Error('无权恢复该文档的历史版本');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const [rev] = await ctx.db.query<RevisionRow>(
        'SELECT * FROM doc_revisions WHERE id = $1 AND doc_id = $2',
        [revisionId, docId]
      );
      if (!rev) throw new Error(`历史版本 "${revisionId}" 不存在`);

      return ctx.actions.invoke(
        ctx.pluginId,
        'update_doc',
        {
          docId,
          title: rev.title,
          contentMd: rev.content_md,
          contentHtml: rev.content_html ?? undefined,
          contentJson: rev.content_json ?? undefined,
          expectedVersion:
            payload.expectedVersion !== undefined ? Number(payload.expectedVersion) : Number(doc.version),
          changeSummary: `回滚恢复至 v${rev.version}`,
        },
        principal
      );
    });

    ctx.actions.register('move_doc', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.write');
      const docId = String(payload.docId ?? '').trim();
      if (!docId) throw new Error('docId 不能为空');
      const [existing] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!existing) throw new Error(`文档 "${docId}" 不存在`);

      const nextParentId =
        payload.parentId === null || payload.parentId === '' || payload.parentId === undefined
          ? null
          : String(payload.parentId).trim();

      if (nextParentId === docId) {
        throw new Error('不能将文档移动到自身下方');
      }

      const allDocs = await ctx.db.query<Pick<DocRow, 'id' | 'parent_id' | 'space_id'>>(
        'SELECT id, parent_id, space_id FROM documents WHERE workspace_id = $1',
        [principal.workspaceId]
      );
      const byId = new Map(allDocs.map((d) => [d.id, d]));

      let nextSpaceId = payload.spaceId ? String(payload.spaceId).trim() : existing.space_id;
      if (nextParentId) {
        const targetParent = byId.get(nextParentId);
        if (!targetParent) throw new Error(`目标父文档 "${nextParentId}" 不存在`);
        // Cycle detection: walk up from targetParent to root
        let cursor: string | null = nextParentId;
        const seen = new Set<string>();
        while (cursor) {
          if (cursor === docId) {
            throw new Error('不能将父文档移动到其子文档下方（会形成循环目录）');
          }
          if (seen.has(cursor)) break;
          seen.add(cursor);
          cursor = byId.get(cursor)?.parent_id ?? null;
        }
        nextSpaceId = targetParent.space_id;
      }

      await ctx.db.query(
        'UPDATE documents SET parent_id = $1, space_id = $2, updated_at = NOW() WHERE id = $3',
        [nextParentId, nextSpaceId, docId]
      );

      // If moved across spaces, propagate new space_id down to all descendants
      if (nextSpaceId !== existing.space_id) {
        const childrenByParent = new Map<string, string[]>();
        for (const d of allDocs) {
          if (d.parent_id) {
            const arr = childrenByParent.get(d.parent_id) ?? [];
            arr.push(d.id);
            childrenByParent.set(d.parent_id, arr);
          }
        }
        const queue = [...(childrenByParent.get(docId) ?? [])];
        const descendants: string[] = [];
        while (queue.length > 0) {
          const cur = queue.shift()!;
          descendants.push(cur);
          for (const child of childrenByParent.get(cur) ?? []) queue.push(child);
        }
        for (const descId of descendants) {
          await ctx.db.query('UPDATE documents SET space_id = $1 WHERE id = $2', [
            nextSpaceId,
            descId,
          ]);
        }
      }

      await ctx.security.audit({
        principal,
        action: 'docs.move',
        resource: docId,
        decision: 'allow',
        metadata: { fromParentId: existing.parent_id, toParentId: nextParentId, spaceId: nextSpaceId },
      });

      const [updated] = await ctx.db.query<DocRow>('SELECT * FROM documents WHERE id = $1', [docId]);
      const formatted = formatDoc(updated!);
      ctx.events.publish('docs.updated', { action: 'move', docId, parentId: nextParentId, spaceId: nextSpaceId, actorId: principal.id });
      return { doc: formatted };
    });

    ctx.actions.register('delete_doc', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.manage');
      const docId = String(payload.docId ?? '').trim();
      const [existing] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!existing) throw new Error(`文档 "${docId}" 不存在`);
      // Promote direct children to the deleted document's parent so subtree structure stays intact
      await ctx.db.query('UPDATE documents SET parent_id = $1 WHERE parent_id = $2', [
        existing.parent_id ?? null,
        docId,
      ]);
      await ctx.db.query('DELETE FROM doc_permissions WHERE doc_id = $1', [docId]);
      await ctx.db.query('DELETE FROM doc_comments WHERE doc_id = $1', [docId]);
      await ctx.db.query('DELETE FROM doc_revisions WHERE doc_id = $1', [docId]);
      await ctx.db.query('DELETE FROM user_doc_stars WHERE doc_id = $1', [docId]);
      await ctx.db.query('DELETE FROM documents WHERE id = $1', [docId]);
      await ctx.security.audit({
        principal,
        action: 'docs.delete',
        resource: docId,
        decision: 'allow',
        metadata: { title: existing.title },
      });
      ctx.events.publish('docs.updated', { action: 'delete', docId, actorId: principal.id });
      return { deleted: true, docId };
    });

    // ==================== Office Import / Export (Word, Excel, PDF, Markdown) ====================

    ctx.actions.register('import_file', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.write');
      const spaceId = String(payload.spaceId ?? 'spc_eng').trim() || 'spc_eng';
      const parentId = payload.parentId ? String(payload.parentId).trim() : null;
      const filename = String(payload.filename ?? '').trim();
      const mimeType = String(payload.mimeType ?? 'application/octet-stream').trim();
      const dataBase64 = String(payload.dataBase64 ?? '').trim();
      if (!filename || !dataBase64) {
        throw new Error('请选择要导入的文件（支持 Word .docx、Excel .xlsx/.csv、PDF .pdf、Markdown .md）');
      }

      const buf = Buffer.from(dataBase64, 'base64');
      if (buf.length === 0) throw new Error('导入的文件内容为空');
      const lower = filename.toLowerCase();
      const baseTitle = filename.replace(/\.[^.]+$/, '').trim() || filename;

      const storage = ctx.capabilities.get<StorageCapabilityLike>('cap:storage/v1');

      if (lower.endsWith('.docx')) {
        const parsed = await importDocxBuffer(buf);
        let blobId: string | undefined;
        if (storage) {
          const savedBlob = await storage.putObject({
            filename,
            mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            data: buf,
            principal,
          });
          blobId = savedBlob.id;
        }
        return createDocCore(
          {
            spaceId,
            parentId,
            docType: 'richtext',
            title: baseTitle,
            contentHtml: parsed.html,
            contentMd: parsed.markdown,
            sourceBlobId: blobId,
            sourceFilename: filename,
            changeSummary: `从 Word 文档导入（${filename}）`,
          },
          principal
        );
      }

      if (lower.endsWith('.xlsx') || lower.endsWith('.csv') || lower.endsWith('.tsv')) {
        const parsed = await importExcelBuffer(buf, filename);
        return createDocCore(
          {
            spaceId,
            parentId,
            docType: 'sheet',
            title: baseTitle,
            contentJson: parsed.workbook,
            contentMd: parsed.plainText,
            sourceFilename: filename,
            changeSummary: `从表格文件导入（${filename}）`,
          },
          principal
        );
      }

      if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
        if (!storage) throw new Error('内核对象存储 cap:storage/v1 不可用，无法托管 PDF 文件');
        const savedBlob = await storage.putObject({
          filename,
          mimeType: 'application/pdf',
          data: buf,
          principal,
        });
        const extractedText = extractPdfPlainText(buf);
        return createDocCore(
          {
            spaceId,
            parentId,
            docType: 'pdf',
            title: baseTitle,
            contentMd: extractedText || `PDF 文档：${filename} (${Math.round(buf.length / 1024)} KB)`,
            contentJson: {
              filename: savedBlob.filename,
              mimeType: savedBlob.mimeType,
              sizeBytes: savedBlob.sizeBytes,
            },
            sourceBlobId: savedBlob.id,
            sourceFilename: savedBlob.filename,
            changeSummary: `上传 PDF 文档（${filename}）`,
          },
          principal
        );
      }

      // Markdown / Plain Text / HTML fallback
      const text = buf.toString('utf8').replace(/^\uFEFF/, '');
      const isHtml = lower.endsWith('.html') || lower.endsWith('.htm');
      const bodyHtml = isHtml
        ? sanitizeDocHtml(/<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(text)?.[1] ?? text)
        : undefined;
      return createDocCore(
        {
          spaceId,
          parentId,
          docType: 'richtext',
          title: baseTitle,
          preferredSource: isHtml ? 'html' : 'markdown',
          contentHtml: bodyHtml,
          contentMd: isHtml ? htmlToMarkdown(bodyHtml ?? '') : text,
          sourceFilename: filename,
          changeSummary: `从文本导入（${filename}）`,
        },
        principal
      );
    });

    ctx.actions.register('export_file', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const format = String(payload.format ?? 'docx').toLowerCase();
      const wsRows = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      let doc = wsRows[0];
      if (doc) {
        const grant = await getSingleDocGrant(docId, principal.id);
        const access = resolveDocAccess(doc, principal, grant);
        if (access === 'none') {
          const err = new Error('无权导出该受限文档');
          err.name = 'PermissionDeniedError';
          throw err;
        }
      } else {
        const extGrant = await getExternalDocGrant(docId, principal);
        if (extGrant) {
          const extRows = await ctx.db.query<DocRow>('SELECT * FROM documents WHERE id = $1', [docId]);
          doc = extRows[0];
        }
      }
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);

      const safeBase = doc.title.replace(/[/\\:*?"<>|]/g, '_').slice(0, 60) || 'document';

      if (format === 'docx') {
        const buf = await exportDocxBuffer({
          title: doc.title,
          html: doc.content_html ?? undefined,
          markdown: doc.content_md,
        });
        return {
          filename: `${safeBase}.docx`,
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          dataBase64: buf.toString('base64'),
        };
      }

      if (format === 'html') {
        const htmlDoc = exportStandaloneHtml({
          title: doc.title,
          html: doc.content_html ?? undefined,
          markdown: doc.content_md,
        });
        return {
          filename: `${safeBase}.html`,
          mimeType: 'text/html; charset=utf-8',
          dataBase64: Buffer.from(htmlDoc, 'utf8').toString('base64'),
        };
      }

      if (format === 'xlsx') {
        const wb: SpreadsheetWorkbook =
          doc.doc_type === 'sheet' && doc.content_json && typeof doc.content_json === 'object'
            ? (doc.content_json as SpreadsheetWorkbook)
            : {
                sheets: [
                  {
                    name: '内容',
                    rows: doc.content_md.split('\n').map((line) => [line]),
                  },
                ],
              };
        const buf = await exportExcelBuffer(wb);
        return {
          filename: `${safeBase}.xlsx`,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          dataBase64: buf.toString('base64'),
        };
      }

      if (format === 'csv') {
        const wb: SpreadsheetWorkbook =
          doc.doc_type === 'sheet' && doc.content_json && typeof doc.content_json === 'object'
            ? (doc.content_json as SpreadsheetWorkbook)
            : { sheets: [{ name: 'Sheet1', rows: [[doc.title], [doc.content_md]] }] };
        const csv = exportCsvString(wb);
        return {
          filename: `${safeBase}.csv`,
          mimeType: 'text/csv; charset=utf-8',
          dataBase64: Buffer.from(csv, 'utf8').toString('base64'),
        };
      }

      if (format === 'tsv') {
        const wb: SpreadsheetWorkbook =
          doc.doc_type === 'sheet' && doc.content_json && typeof doc.content_json === 'object'
            ? (doc.content_json as SpreadsheetWorkbook)
            : { sheets: [{ name: 'Sheet1', rows: [[doc.title], [doc.content_md]] }] };
        const tsv = exportTsvString(wb);
        return {
          filename: `${safeBase}.tsv`,
          mimeType: 'text/tab-separated-values; charset=utf-8',
          dataBase64: Buffer.from(tsv, 'utf8').toString('base64'),
        };
      }

      if (format === 'pdf_source') {
        if (!doc.source_blob_id) throw new Error('该文档无关联 PDF 源文件');
        const storage = ctx.capabilities.get<StorageCapabilityLike>('cap:storage/v1');
        const blob = storage ? await storage.getObject(doc.source_blob_id) : null;
        if (!blob) throw new Error('源文件不存在');
        return {
          filename: blob.filename,
          mimeType: blob.mimeType,
          dataBase64: blob.data.toString('base64'),
        };
      }

      // Default: Markdown
      return {
        filename: `${safeBase}.md`,
        mimeType: 'text/markdown; charset=utf-8',
        dataBase64: Buffer.from(doc.content_md, 'utf8').toString('base64'),
      };
    });

    // ==================== Real-Time Collaboration & Presence ====================

    ctx.actions.register('presence_heartbeat', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const mode = payload.mode === 'editing' ? 'editing' : 'viewing';
      if (!docId) return { collaborators: [] };

      const presenceRecord: CollaboratorPresence = {
        userId: principal.id,
        username: principal.username,
        displayName: principal.displayName,
        mode,
        lastSeenMs: Date.now(),
      };
      if (ctx.ephemeral) {
        await ctx.ephemeral.hset(`presence:${docId}`, principal.id, presenceRecord, PRESENCE_TTL_MS);
      } else {
        let map = presenceByDoc.get(docId);
        if (!map) {
          map = new Map();
          presenceByDoc.set(docId, map);
        }
        map.set(principal.id, presenceRecord);
      }
      const collaborators = await getActiveCollaborators(docId);
      ctx.events.publish('docs.presence', { docId, collaborators });
      return { collaborators };
    });

    ctx.actions.register('presence_leave', async (payload, { principal }) => {
      const docId = String(payload.docId ?? '').trim();
      if (docId) {
        if (ctx.ephemeral) {
          await ctx.ephemeral.hdel(`presence:${docId}`, principal.id);
        } else {
          presenceByDoc.get(docId)?.delete(principal.id);
        }
        const collaborators = await getActiveCollaborators(docId);
        ctx.events.publish('docs.presence', { docId, collaborators });
      }
      return { ok: true };
    });

    ctx.actions.register('broadcast_live_patch', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.write');
      const docId = String(payload.docId ?? '').trim();
      if (!docId) throw new Error('docId 不能为空');
      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (doc) {
        const grant = await getSingleDocGrant(docId, principal.id);
        const access = resolveDocAccess(doc, principal, grant);
        if (access !== 'edit' && access !== 'manage') {
          throw new Error('当前为只读权限，无法同步编辑文档');
        }
      }
      const patch = {
        docId,
        senderId: principal.id,
        senderName: principal.displayName,
        patchType: String(payload.patchType ?? 'richtext'),
        title: payload.title !== undefined ? String(payload.title) : undefined,
        contentHtml:
          payload.contentHtml !== undefined ? sanitizeDocHtml(String(payload.contentHtml)) : undefined,
        contentMd: payload.contentMd !== undefined ? String(payload.contentMd) : undefined,
        sheetIndex: payload.sheetIndex !== undefined ? Number(payload.sheetIndex) : undefined,
        row: payload.row !== undefined ? Number(payload.row) : undefined,
        col: payload.col !== undefined ? Number(payload.col) : undefined,
        value: payload.value !== undefined ? String(payload.value) : undefined,
        workbook: payload.workbook,
        ts: Date.now(),
      };
      ctx.events.publish('docs.live_patch', patch);
      return { ok: true };
    });

    // ==================== Collaborative Comments & Page Annotations ====================

    ctx.actions.register('list_comments', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const rows = await ctx.db.query<CommentRow>(
        'SELECT * FROM doc_comments WHERE doc_id = $1 AND workspace_id = $2 ORDER BY created_at ASC LIMIT 200',
        [docId, principal.workspaceId]
      );
      return { comments: rows.map(formatComment) };
    });

    ctx.actions.register('add_comment', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.write');
      const docId = String(payload.docId ?? '').trim();
      const content = String(payload.content ?? '').trim();
      const anchor = payload.anchor ? String(payload.anchor).trim().slice(0, 80) : null;
      if (!docId || !content) throw new Error('评论内容不能为空');

      const id = `cmt_${randomUUID().slice(0, 8)}`;
      await ctx.db.query(
        `INSERT INTO doc_comments (id, doc_id, workspace_id, anchor, content, resolved, author_id, author_name)
         VALUES ($1,$2,$3,$4,$5,FALSE,$6,$7)`,
        [id, docId, principal.workspaceId, anchor, content, principal.id, principal.displayName]
      );
      const [row] = await ctx.db.query<CommentRow>('SELECT * FROM doc_comments WHERE id = $1', [id]);
      const comment = formatComment(row!);
      ctx.events.publish('docs.comment', { action: 'add', docId, comment });
      return { comment };
    });

    ctx.actions.register('toggle_resolve_comment', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.write');
      const commentId = String(payload.commentId ?? '').trim();
      const resolved = Boolean(payload.resolved);
      const [row] = await ctx.db.query<CommentRow>(
        'UPDATE doc_comments SET resolved = $1 WHERE id = $2 AND workspace_id = $3 RETURNING *',
        [resolved, commentId, principal.workspaceId]
      );
      if (!row) throw new Error('评论不存在');
      const comment = formatComment(row);
      ctx.events.publish('docs.comment', { action: 'resolve', docId: row.doc_id, comment });
      return { comment };
    });

    ctx.actions.register('delete_comment', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.write');
      const commentId = String(payload.commentId ?? '').trim();
      const [existing] = await ctx.db.query<CommentRow>(
        'SELECT * FROM doc_comments WHERE id = $1 AND workspace_id = $2',
        [commentId, principal.workspaceId]
      );
      if (!existing) throw new Error('评论不存在');
      if (
        existing.author_id !== principal.id &&
        !ctx.security.checkPermission(principal, 'docs.manage').allowed
      ) {
        throw new Error('仅评论作者或知识库管理员可删除该评论');
      }
      await ctx.db.query('DELETE FROM doc_comments WHERE id = $1', [commentId]);
      ctx.events.publish('docs.comment', { action: 'delete', docId: existing.doc_id, commentId });
      return { deleted: true, commentId };
    });

    // ==================== Enterprise Document Sharing, Link ACL & Multi-Target Delivery ====================

    const buildDocShareCard = (doc: DocRow, principal: Principal, note?: string) => {
      const dt: DocType =
        doc.doc_type === 'sheet' || doc.doc_type === 'pdf' ? doc.doc_type : 'richtext';
      const badge = docTypeBadge(dt);
      const cardId = `card_doc_${doc.id}_${Date.now().toString(36)}_${randomBytes(2).toString('hex')}`;
      const scope = normalizeShareScope(doc.share_scope);
      const scopeLabel =
        scope === 'public_view'
          ? '公开只读可分享'
          : scope === 'restricted'
            ? '仅指定协作者'
            : scope === 'org_view'
              ? '组织内只读'
              : '组织内协同编辑';

      const blocks: Array<
        | { type: 'text'; content: string }
        | { type: 'divider' }
        | {
            type: 'actions';
            actions: Array<{
              id: string;
              label: string;
              style: 'primary';
              pluginId: string;
              action: string;
              payload: Record<string, unknown>;
            }>;
          }
      > = [];

      if (note && note.trim()) {
        blocks.push({ type: 'text', content: `💬 附言：${note.trim()}` });
      }
      blocks.push({
        type: 'text',
        content: makeSnippet(doc.content_md, 180) || '点击下方按钮在线协同查看',
      });
      blocks.push({ type: 'divider' });
      blocks.push({
        type: 'actions',
        actions: [
          {
            id: 'open_doc',
            label:
              dt === 'sheet'
                ? '打开在线协同表格'
                : dt === 'pdf'
                  ? '打开 PDF 阅读与批注'
                  : '打开在线协同文档',
            style: 'primary',
            pluginId: 'official.docs',
            action: 'open_doc_link',
            payload: { docId: doc.id },
          },
        ],
      });

      return {
        cardId,
        card: {
          schemaVersion: 'a2ui/v1' as const,
          cardId,
          sourcePluginId: 'official.docs',
          header: {
            title: `${badge.icon} ${badge.label}：${doc.title}`,
            subtitle: `${principal.displayName} 分享 · v${doc.version} · ${scopeLabel}`,
            badge: badge.label,
            tone: (dt === 'sheet' ? 'success' : dt === 'pdf' ? 'warning' : 'info') as
              | 'success'
              | 'warning'
              | 'info',
          },
          blocks,
        },
      };
    };

    ctx.actions.register('open_doc_link', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      return { openRoute: `/docs?doc=${encodeURIComponent(docId)}` };
    });

    ctx.actions.register('get_share_settings', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);
      const grant = await getSingleDocGrant(docId, principal.id);
      const access = resolveDocAccess(doc, principal, grant);
      if (access === 'none') {
        throw new Error('无权查看该文档的分享设置');
      }

      const [permRows, directoryUsers, channels] = await Promise.all([
        ctx.db.query<DocPermissionRow>(
          'SELECT * FROM doc_permissions WHERE doc_id = $1 ORDER BY created_at ASC',
          [docId]
        ),
        (async () => {
          const dir = ctx.capabilities.get<DirectoryProviderContract>('cap:directory/v1');
          if (!dir) return [];
          const users = await dir.listUsers(principal.workspaceId);
          return users
            .filter((u) => u.status === 'active')
            .map((u) => ({
              id: u.id,
              username: u.username,
              displayName: u.displayName,
              roles: u.roles,
            }));
        })(),
        (async () => {
          const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
          if (!messaging) return [];
          try {
            return await messaging.listChannelsForUser(principal.id);
          } catch {
            return [];
          }
        })(),
      ]);

      const shareScope = normalizeShareScope(doc.share_scope);
      const publicShareToken =
        access === 'manage' ? currentPublicToken(doc) : null;

      return {
        docId: doc.id,
        title: doc.title,
        docType: doc.doc_type,
        version: Number(doc.version),
        createdBy: doc.created_by ?? doc.updated_by,
        accessLevel: access,
        canManageShare: access === 'manage',
        canManageProjects: ctx.security.checkPermission(principal,'docs.manage').allowed,
        shareScope,
        publicShareToken,
        publicExpiresAt: doc.public_expires_at ?? null,
        internalPath: `/docs?doc=${encodeURIComponent(doc.id)}`,
        publicPath: publicShareToken ? `/share/doc/${encodeURIComponent(publicShareToken)}` : null,
        members: permRows.map(formatPermission),
        directoryUsers,
        channels,
      };
    });

    ctx.actions.register('update_share_settings', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);
      const grant = await getSingleDocGrant(docId, principal.id);
      const access = resolveDocAccess(doc, principal, grant);
      if (access !== 'manage') {
        throw new Error('仅文档作者、协作者管理员或知识库管理员可修改分享权限');
      }

      const nextScope =
        payload.shareScope !== undefined
          ? normalizeShareScope(payload.shareScope)
          : normalizeShareScope(doc.share_scope);
      const regeneratePublicToken = Boolean(payload.regeneratePublicToken);
      const revokePublicToken = Boolean(payload.revokePublicToken);

      const expiresAt = nextScope !== 'public_view' || revokePublicToken ? null :
        payload.expiresInHours === undefined ? doc.public_expires_at ?? null : expiryFor(payload.expiresInHours);
      let nextToken = currentPublicToken(doc);
      if (revokePublicToken || nextScope !== 'public_view') {
        nextToken = null;
      } else if (!nextToken || regeneratePublicToken || payload.expiresInHours !== undefined) {
        nextToken = `docpub_${randomBytes(16).toString('hex')}`;
      }

      await ctx.db.query(
        'UPDATE documents SET share_scope = $1, public_share_token = $2, public_expires_at = $4 WHERE id = $3',
        [nextScope, nextToken, docId, expiresAt]
      );

      await ctx.security.audit({
        principal,
        action: 'docs.share.update',
        resource: docId,
        decision: 'allow',
        metadata: {
          shareScope: nextScope,
          publicLinkEnabled: Boolean(nextToken),
          regenerated: regeneratePublicToken,
        },
      });
      ctx.search.removeDocument(`doc:${docId}`);
      ctx.events.publish('docs.acl.revoked', { docId, shareScope: nextScope, reason: 'share_settings_updated' });
      ctx.events.publish('docs.updated', { action: 'share_settings', docId, shareScope: nextScope, actorId: principal.id });

      return {
        docId,
        shareScope: nextScope,
        publicShareToken: nextToken,
        publicExpiresAt: expiresAt,
        internalPath: `/docs?doc=${encodeURIComponent(docId)}`,
        publicPath: nextToken ? `/share/doc/${encodeURIComponent(nextToken)}` : null,
      };
    });

    ctx.actions.register('upsert_doc_collaborator', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const targetUserId = String(payload.principalId ?? payload.userId ?? '').trim();
      if (!docId || !targetUserId) throw new Error('请选择要授权的协作者');
      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);
      const grant = await getSingleDocGrant(docId, principal.id);
      if (resolveDocAccess(doc, principal, grant) !== 'manage') {
        throw new Error('仅文档作者或管理员可管理协作者权限');
      }

      const accessLevel = normalizeAccessLevel(payload.accessLevel ?? 'view');
      const dir = ctx.capabilities.get<DirectoryProviderContract>('cap:directory/v1');
      const user = dir ? await dir.getUserById(targetUserId) : null;
      const displayName = user?.displayName ?? String(payload.displayName ?? targetUserId);
      const username = user?.username ?? String(payload.username ?? '');

      await ctx.db.query(
        `INSERT INTO doc_permissions (doc_id, workspace_id, principal_id, display_name, username, access_level, granted_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (doc_id, principal_id) DO UPDATE
         SET display_name = EXCLUDED.display_name,
             username = EXCLUDED.username,
             access_level = EXCLUDED.access_level,
             granted_by = EXCLUDED.granted_by`,
        [docId, principal.workspaceId, targetUserId, displayName, username, accessLevel, principal.id]
      );

      await ctx.security.audit({
        principal,
        action: 'docs.share.acl',
        resource: docId,
        decision: 'allow',
        metadata: { targetUserId, accessLevel },
      });

      const permRows = await ctx.db.query<DocPermissionRow>(
        'SELECT * FROM doc_permissions WHERE doc_id = $1 ORDER BY created_at ASC',
        [docId]
      );
      return { members: permRows.map(formatPermission) };
    });

    ctx.actions.register('remove_doc_collaborator', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const targetUserId = String(payload.principalId ?? payload.userId ?? '').trim();
      if (!docId || !targetUserId) throw new Error('参数不完整');
      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);
      const grant = await getSingleDocGrant(docId, principal.id);
      if (resolveDocAccess(doc, principal, grant) !== 'manage') {
        throw new Error('仅文档作者或管理员可移除协作者权限');
      }

      await ctx.db.query(
        'DELETE FROM doc_permissions WHERE doc_id = $1 AND principal_id = $2',
        [docId, targetUserId]
      );
      ctx.search.removeDocument(`doc:${docId}`);
      ctx.events.publish('docs.acl.revoked', { docId, targetUserId, reason: 'collaborator_removed' });
      await ctx.security.audit({
        principal,
        action: 'docs.share.acl_remove',
        resource: docId,
        decision: 'allow',
        metadata: { targetUserId },
      });
      const permRows = await ctx.db.query<DocPermissionRow>(
        'SELECT * FROM doc_permissions WHERE doc_id = $1 ORDER BY created_at ASC',
        [docId]
      );
      return { members: permRows.map(formatPermission) };
    });

    // ==================== Controlled Cross-Org & Federated External Doc Sharing ====================

    ctx.actions.register('grant_external_access', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const rawGrantee = String(payload.granteeHandle ?? payload.granteeUserId ?? '').trim();
      const accessLevel: 'view' | 'edit' = payload.accessLevel === 'edit' ? 'edit' : 'view';
      if (!docId || !rawGrantee) throw new Error('缺少文档 ID 或外部协作者账号');

      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);
      const ownGrant = await getSingleDocGrant(docId, principal.id);
      if (resolveDocAccess(doc, principal, ownGrant) !== 'manage') {
        const err = new Error('仅文档作者或管理员可授予跨组织外部访问权限');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const contactsCap = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
      if (!contactsCap) throw new Error('联系人能力 cap:contacts/v1 未启用');
      const localDomain = contactsCap.getLocalDomain();
      const contact = await contactsCap.getContactByPeer(principal.id, rawGrantee);
      let granteeUserId: string | null = null;
      let granteeHandle = '';
      let granteeDisplayName = '';
      let granteeDomain = localDomain;
      let isRemote = false;

      if (contact && contact.status === 'accepted') {
        granteeUserId = contact.peerUserId ?? null;
        granteeHandle = contact.peerHandle;
        granteeDisplayName = contact.peerDisplayName;
        granteeDomain = contact.peerDomain;
        isRemote = contact.isRemote;
      } else {
        const parsed = parseUserHandle(rawGrantee, localDomain);
        if (!parsed) throw new Error('请输入有效的外部协作者账号（如 @bob 或 @bob@partner.com）');
        const byHandle = await contactsCap.getContactByPeer(principal.id, parsed.handle);
        if (!byHandle || byHandle.status !== 'accepted') {
          const err = new Error(`外部账号 "${parsed.handle}" 尚未建立好友关系，请先添加好友后再授控分享`);
          err.name = 'PermissionDeniedError';
          throw err;
        }
        granteeUserId = byHandle.peerUserId ?? null;
        granteeHandle = byHandle.peerHandle;
        granteeDisplayName = byHandle.peerDisplayName;
        granteeDomain = byHandle.peerDomain;
        isRemote = byHandle.isRemote;
      }

      const grantId = `dxg_${randomUUID().slice(0, 12)}`;
      const rows = await ctx.db.query<DocExternalGrantRow>(
        `INSERT INTO doc_external_grants
         (id, doc_id, origin_workspace_id, grantee_user_id, grantee_handle, grantee_display_name, grantee_domain, access_level, granted_by, granted_by_name, revoked, created_at, updated_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE, NOW(), NOW(), $11)
         ON CONFLICT (doc_id, grantee_handle) DO UPDATE SET
           grantee_user_id = COALESCE(EXCLUDED.grantee_user_id, doc_external_grants.grantee_user_id),
           grantee_display_name = EXCLUDED.grantee_display_name,
           access_level = EXCLUDED.access_level,
           granted_by = EXCLUDED.granted_by,
           granted_by_name = EXCLUDED.granted_by_name,
           expires_at = EXCLUDED.expires_at,
           revoked = FALSE,
           updated_at = NOW()
         RETURNING *`,
        [
          grantId,
          docId,
          principal.workspaceId,
          granteeUserId,
          granteeHandle.toLowerCase(),
          granteeDisplayName,
          granteeDomain.toLowerCase(),
          accessLevel,
          principal.id,
          principal.displayName,
          expiryFor(payload.expiresInHours),
        ]
      );
      const saved = formatExternalGrant(rows[0]!);
      await ctx.security.audit({
        principal,
        action: 'docs.external_share.grant',
        resource: docId,
        decision: 'allow',
        metadata: { granteeHandle, accessLevel, isRemote },
      });

      if (granteeUserId) {
        ctx.events.publish(
          'docs.external_share.granted',
          { docId, docTitle: doc.title, grant: saved },
          [granteeUserId],
          GLOBAL_WORKSPACE_ID
        );
      } else if (isRemote) {
        const fedCap = ctx.capabilities.get<FederationCapabilityV1>('cap:federation/v1');
        if (fedCap && fedCap.isEnabled()) {
          const parsed = parseUserHandle(granteeHandle, localDomain);
          if (parsed) {
            await fedCap
              .deliverSignedEvent(parsed.domain, 'doc.share', {
                docId,
                docTitle: doc.title,
                originDomain: localDomain,
                fromHandle: formatUserHandle(principal.username, localDomain),
                fromDisplayName: principal.displayName,
                targetUsername: parsed.username,
                accessLevel,
              })
              .catch(() => {});
          }
        }
      }

      const allGrants = await ctx.db.query<DocExternalGrantRow>(
        'SELECT * FROM doc_external_grants WHERE doc_id = $1 AND revoked = FALSE AND (expires_at IS NULL OR expires_at > NOW()) ORDER BY created_at DESC',
        [docId]
      );
      return { grant: saved, externalGrants: allGrants.map(formatExternalGrant) };
    });

    ctx.actions.register('revoke_external_access', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const grantId = String(payload.grantId ?? '').trim();
      const granteeHandle = String(payload.granteeHandle ?? '').trim().toLowerCase();
      if (!docId || (!grantId && !granteeHandle)) throw new Error('缺少 docId 与撤销对象');

      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);
      const ownGrant = await getSingleDocGrant(docId, principal.id);
      if (resolveDocAccess(doc, principal, ownGrant) !== 'manage') {
        const err = new Error('仅文档作者或管理员可撤销外部访问权限');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const revokedRows = grantId
        ? await ctx.db.query<DocExternalGrantRow>(
            'UPDATE doc_external_grants SET revoked = TRUE, updated_at = NOW() WHERE doc_id = $1 AND id = $2 RETURNING *',
            [docId, grantId]
          )
        : await ctx.db.query<DocExternalGrantRow>(
            'UPDATE doc_external_grants SET revoked = TRUE, updated_at = NOW() WHERE doc_id = $1 AND LOWER(grantee_handle) = $2 RETURNING *',
            [docId, granteeHandle]
          );

      for (const r of revokedRows) {
        if (r.grantee_user_id) {
          ctx.events.publish(
            'docs.external_share.revoked',
            { docId, grantId: r.id },
            [r.grantee_user_id],
            GLOBAL_WORKSPACE_ID
          );
        }
      }

      ctx.search.removeDocument(`doc:${docId}`);
      ctx.events.publish('docs.acl.revoked', {
        docId,
        grantId: grantId || undefined,
        granteeHandle: granteeHandle || undefined,
        reason: 'external_grant_revoked',
      });

      await ctx.security.audit({
        principal,
        action: 'docs.external_share.revoke',
        resource: docId,
        decision: 'allow',
        metadata: { grantId: grantId || undefined, granteeHandle: granteeHandle || undefined },
      });

      const remaining = await ctx.db.query<DocExternalGrantRow>(
        'SELECT * FROM doc_external_grants WHERE doc_id = $1 AND revoked = FALSE AND (expires_at IS NULL OR expires_at > NOW()) ORDER BY created_at DESC',
        [docId]
      );
      return { ok: true, externalGrants: remaining.map(formatExternalGrant) };
    });

    ctx.actions.register('list_external_grants', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);
      const ownGrant = await getSingleDocGrant(docId, principal.id);
      if (resolveDocAccess(doc, principal, ownGrant) !== 'manage') {
        return { externalGrants: [] };
      }
      const rows = await ctx.db.query<DocExternalGrantRow>(
        'SELECT * FROM doc_external_grants WHERE doc_id = $1 AND revoked = FALSE AND (expires_at IS NULL OR expires_at > NOW()) ORDER BY created_at DESC',
        [docId]
      );
      return { externalGrants: rows.map(formatExternalGrant) };
    });

    ctx.actions.register('list_shared_with_me_external', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const contactsCap = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
      const localDomain = contactsCap?.getLocalDomain() || 'local';
      const handle = (
        principal.federatedHandle || formatUserHandle(principal.username, localDomain)
      ).toLowerCase();
      const rows = await ctx.db.query<
        DocExternalGrantRow & { doc_title: string; doc_type: DocType; doc_updated_at: Date | string }
      >(
        `WITH permissions AS (
          SELECT doc_id,origin_workspace_id,access_level,granted_by_name,granted_by,updated_at,NULL::text AS project_name
          FROM doc_external_grants WHERE NOT revoked AND (expires_at IS NULL OR expires_at>NOW())
          AND (grantee_user_id=$1 OR LOWER(grantee_handle)=LOWER($2))
          UNION ALL
          SELECT d.id,g.origin_workspace_id,g.access_level,g.granted_by_name,g.granted_by,g.updated_at,g.project_name
          FROM doc_project_grants g JOIN documents d ON d.workspace_id=g.origin_workspace_id AND d.space_id=g.space_id
          AND g.doc_ids @> jsonb_build_array(d.id) WHERE g.grantee_user_id=$1 AND NOT g.revoked AND g.expires_at>NOW()
        ) SELECT * FROM (SELECT DISTINCT ON (g.doc_id) g.*,d.title AS doc_title,d.doc_type,d.updated_at AS doc_updated_at
          FROM permissions g JOIN documents d ON d.id=g.doc_id AND d.workspace_id=g.origin_workspace_id
          ORDER BY g.doc_id,(g.access_level='edit') DESC,g.updated_at DESC) shares ORDER BY updated_at DESC`,
        [principal.id, handle]
      );
      return {
        docs: rows.map((r) => ({
          id: r.doc_id,
          title: r.doc_title,
          projectName: r.project_name ?? null,
          docType: r.doc_type,
          originWorkspaceId: r.origin_workspace_id,
          accessLevel: r.access_level,
          grantedByName: r.granted_by_name || r.granted_by,
          updatedAt:
            typeof r.doc_updated_at === 'string' ? r.doc_updated_at : r.doc_updated_at.toISOString(),
        })),
      };
    });

    ctx.actions.register('share_to_targets', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'docs.read');
      const docId = String(payload.docId ?? '').trim();
      const channelIds = Array.isArray(payload.channelIds)
        ? Array.from(new Set(payload.channelIds.map((x) => String(x).trim()).filter(Boolean)))
        : [];
      const userIds = Array.isArray(payload.userIds)
        ? Array.from(new Set(payload.userIds.map((x) => String(x).trim()).filter(Boolean)))
        : [];
      const note = payload.note ? String(payload.note).trim().slice(0, 300) : '';
      const grantAccessRaw = String(payload.grantAccess ?? 'none').trim();
      const grantAccess: 'none' | 'view' | 'edit' =
        grantAccessRaw === 'edit' ? 'edit' : grantAccessRaw === 'view' ? 'view' : 'none';

      if (channelIds.length === 0 && userIds.length === 0) {
        throw new Error('请至少选择一个群聊或同事作为分享对象');
      }

      const [doc] = await ctx.db.query<DocRow>(
        'SELECT * FROM documents WHERE id = $1 AND workspace_id = $2',
        [docId, principal.workspaceId]
      );
      if (!doc) throw new Error(`文档 "${docId}" 不存在`);
      const grant = await getSingleDocGrant(docId, principal.id);
      const access = resolveDocAccess(doc, principal, grant);
      if (access === 'none') {
        throw new Error('无权分享该受限文档');
      }

      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging) throw new Error('IM 聊天插件未启用，无法分享文档卡片');
      ctx.security.assertPermission(principal, 'im.message.send');

      const dir = ctx.capabilities.get<DirectoryProviderContract>('cap:directory/v1');
      const deliveries: Array<{ channelId: string; targetType: 'channel' | 'user'; targetId: string; cardId: string }> = [];
      const sentChannels = new Set<string>();

      // 1. Deliver to selected IM group / existing channels
      for (const chId of channelIds) {
        if (sentChannels.has(chId)) continue;
        sentChannels.add(chId);
        const { cardId, card } = buildDocShareCard(doc, principal, note);
        await messaging.sendInteractiveCard({
          channelId: chId,
          senderId: principal.id,
          senderName: principal.displayName,
          card,
        });
        deliveries.push({ channelId: chId, targetType: 'channel', targetId: chId, cardId });
      }

      // 2. Deliver to selected individual colleagues via 1-on-1 DM (auto-creating DM if needed)
      for (const uid of userIds) {
        if (uid === principal.id) continue;
        if (grantAccess !== 'none' && access === 'manage') {
          const u = dir ? await dir.getUserById(uid) : null;
          await ctx.db.query(
            `INSERT INTO doc_permissions (doc_id, workspace_id, principal_id, display_name, username, access_level, granted_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (doc_id, principal_id) DO UPDATE
             SET access_level = CASE
               WHEN doc_permissions.access_level = 'manage' THEN 'manage'
               WHEN EXCLUDED.access_level = 'edit' THEN 'edit'
               ELSE doc_permissions.access_level
             END`,
            [
              docId,
              principal.workspaceId,
              uid,
              u?.displayName ?? uid,
              u?.username ?? '',
              grantAccess,
              principal.id,
            ]
          );
        }

        if (!messaging.createDirectChannel) {
          throw new Error('当前 IM 插件版本不支持自动发起单聊分享');
        }
        const dm = await messaging.createDirectChannel({
          userAId: principal.id,
          userBId: uid,
          workspaceId: principal.workspaceId,
        });
        if (sentChannels.has(dm.id)) continue;
        sentChannels.add(dm.id);
        const { cardId, card } = buildDocShareCard(doc, principal, note);
        await messaging.sendInteractiveCard({
          channelId: dm.id,
          senderId: principal.id,
          senderName: principal.displayName,
          card,
        });
        deliveries.push({ channelId: dm.id, targetType: 'user', targetId: uid, cardId });
      }

      await ctx.security.audit({
        principal,
        action: 'docs.share.send',
        resource: docId,
        decision: 'allow',
        metadata: {
          channelIds,
          userIds,
          grantAccess,
          sentCount: deliveries.length,
        },
      });

      return {
        shared: true,
        sentCount: deliveries.length,
        deliveries,
      };
    });

    // Backward-compatible single-channel share action
    ctx.actions.register('share_to_channel', async (payload, { principal }) => {
      const docId = String(payload.docId ?? '').trim();
      const defaultChannel =
        principal.workspaceId === 'ws_default'
          ? 'chn_general'
          : `chn_general_${principal.workspaceId}`;
      const channelId = String(payload.channelId ?? defaultChannel).trim();
      const note = payload.note ? String(payload.note) : undefined;
      const res = (await ctx.actions.invoke(
        ctx.pluginId,
        'share_to_targets',
        { docId, channelIds: [channelId], note },
        principal
      )) as { shared: boolean; deliveries: Array<{ channelId: string; cardId: string }> };
      return {
        shared: res.shared,
        cardId: res.deliveries[0]?.cardId ?? '',
        channelId,
      };
    });

    // ==================== AI Harness Tools ====================

    ctx.tools.register('search_docs', async (args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'list_docs', args, principal)
    );

    ctx.tools.register('read_doc', async (args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'get_doc', { docId: args.docId }, principal)
    );

    ctx.tools.register('create_doc', async (args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'create_doc', args, principal)
    );
  },

  async exportData(ctx) {
    const [spaces, documents, revisions, comments, permissions] = await Promise.all([
      ctx.db.query('SELECT * FROM spaces ORDER BY created_at ASC'),
      ctx.db.query('SELECT * FROM documents ORDER BY created_at ASC'),
      ctx.db.query('SELECT * FROM doc_revisions ORDER BY created_at ASC'),
      ctx.db.query('SELECT * FROM doc_comments ORDER BY created_at ASC'),
      ctx.db.query('SELECT * FROM doc_permissions ORDER BY created_at ASC'),
    ]);
    return { spaces, documents, revisions, comments, permissions };
  },
});
