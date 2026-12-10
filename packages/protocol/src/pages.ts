import { z } from 'zod';
import { CardToneSchema } from './cards.js';

/**
 * Shared cross-plugin Global Search (Cmd+K) item contract.
 */
export const SearchResultItemSchema = z.object({
  id: z.string().min(1),
  pluginId: z.string().min(1),
  workspaceId: z.string().optional(),
  entityType: z.string().min(1),
  title: z.string().min(1),
  snippet: z.string().default(''),
  route: z.string().startsWith('/'),
  requiredPermission: z.string().optional(),
  allowedUserIds: z.array(z.string()).optional(),
  updatedAt: z.string().optional(),
});
export type SearchResultItem = z.infer<typeof SearchResultItemSchema>;

/**
 * A2UI Dynamic Page Protocol (`a2ui/page-v1`)
 * Allows ANY plugin (official, Hub marketplace, commercial, or AI Studio sandbox)
 * to render rich native-feeling dashboards, Kanban boards, tables, KPI cards,
 * dynamic forms (with user/channel pickers), and inline row actions in the
 * single NebulaLoom client without rebuilding apps/web.
 */
export const A2UiStatCardSchema = z.object({
  label: z.string().min(1),
  value: z.union([z.string(), z.number()]),
  hint: z.string().optional(),
  tone: CardToneSchema.default('neutral'),
});
export type A2UiStatCard = z.infer<typeof A2UiStatCardSchema>;

export const A2UiPageTabSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  count: z.number().int().optional(),
});
export type A2UiPageTab = z.infer<typeof A2UiPageTabSchema>;

export const A2UiFormFieldSchema = z.object({
  name: z.string().min(1),
  label: z.string().min(1),
  type: z.enum(['text', 'textarea', 'number', 'select', 'date', 'user', 'channel']),
  required: z.boolean().optional(),
  placeholder: z.string().optional(),
  defaultValue: z.string().optional(),
  options: z
    .array(
      z.object({
        label: z.string(),
        value: z.string(),
      })
    )
    .optional(),
});
export type A2UiFormField = z.infer<typeof A2UiFormFieldSchema>;

export const A2UiPageFormSchema = z.object({
  title: z.string().min(1),
  submitLabel: z.string().min(1).default('提交'),
  action: z.string().min(1),
  fields: z.array(A2UiFormFieldSchema).min(1),
});
export type A2UiPageForm = z.infer<typeof A2UiPageFormSchema>;

export const A2UiKanbanColumnSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  tone: CardToneSchema.default('neutral'),
});
export type A2UiKanbanColumn = z.infer<typeof A2UiKanbanColumnSchema>;

export const A2UiPageItemActionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  action: z.string().min(1),
  payload: z.record(z.unknown()).default({}),
  style: z.enum(['primary', 'secondary', 'danger']).default('secondary'),
  confirmText: z.string().optional(),
});
export type A2UiPageItemAction = z.infer<typeof A2UiPageItemActionSchema>;

export const A2UiPageItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  description: z.string().optional(),
  status: z.string().optional(),
  statusLabel: z.string().optional(),
  statusTone: CardToneSchema.default('neutral'),
  progress: z.number().min(0).max(100).optional(),
  meta: z
    .array(
      z.object({
        label: z.string(),
        value: z.string(),
      })
    )
    .optional(),
  tags: z
    .array(
      z.object({
        label: z.string(),
        tone: CardToneSchema.default('neutral'),
      })
    )
    .optional(),
  actions: z.array(A2UiPageItemActionSchema).optional(),
});
export type A2UiPageItem = z.infer<typeof A2UiPageItemSchema>;

export const A2UiPageDocumentSchema = z.object({
  schemaVersion: z.literal('a2ui/page-v1').default('a2ui/page-v1'),
  pluginId: z.string().min(1),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  badge: z.string().optional(),
  stats: z.array(A2UiStatCardSchema).optional(),
  tabs: z.array(A2UiPageTabSchema).optional(),
  activeTab: z.string().optional(),
  searchable: z.boolean().optional(),
  searchPlaceholder: z.string().optional(),
  viewModes: z.array(z.enum(['list', 'kanban', 'table'])).optional(),
  defaultViewMode: z.enum(['list', 'kanban', 'table']).optional(),
  kanbanColumns: z.array(A2UiKanbanColumnSchema).optional(),
  createForm: A2UiPageFormSchema.optional(),
  items: z.array(A2UiPageItemSchema),
  emptyText: z.string().optional(),
});
export type A2UiPageDocument = z.infer<typeof A2UiPageDocumentSchema>;
