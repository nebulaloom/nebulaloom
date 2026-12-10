import { z } from 'zod';

/**
 * NebulaLoom Plugin Collaboration Protocol v2
 *
 * Five orthogonal primitives that let any plugins collaborate with zero hardcoded coupling:
 *   1. Canonical Resource URI (`nl://<workspaceId>/<pluginId>/<entityType>/<entityId>`)
 *   2. Bidirectional Cross-Plugin Entity Link Graph (`EntityLink`)
 *   3. Uniform Entity Preview Resolver (`EntityPreview`)
 *   4. Structured Domain Event Envelope (`DomainEventEnvelope`) with wildcard subscriptions
 *   5. Persistent Workspace-Scoped Scheduler (`ScheduledJob`) + Cross-Plugin UI Intents
 */

export const RESOURCE_URI_PREFIX = 'nl://';

export interface ParsedResourceUri {
  uri: string;
  workspaceId: string;
  pluginId: string;
  entityType: string;
  entityId: string;
}

const URI_SEG_RE = /^[a-zA-Z0-9._:-]{1,120}$/;

/** Build a canonical NebulaLoom Resource URI: nl://<workspaceId>/<pluginId>/<entityType>/<entityId> */
export function buildResourceUri(parts: {
  workspaceId: string;
  pluginId: string;
  entityType: string;
  entityId: string;
}): string {
  const ws = parts.workspaceId.trim();
  const plugin = parts.pluginId.trim();
  const type = parts.entityType.trim();
  const id = parts.entityId.trim();
  if (!URI_SEG_RE.test(ws) || !URI_SEG_RE.test(plugin) || !URI_SEG_RE.test(type) || !URI_SEG_RE.test(id)) {
    throw new Error(
      `Invalid Resource URI segment: ws="${ws}" plugin="${plugin}" type="${type}" id="${id}"`
    );
  }
  return `${RESOURCE_URI_PREFIX}${ws}/${plugin}/${type}/${id}`;
}

/** Parse a canonical NebulaLoom Resource URI; returns null if malformed */
export function parseResourceUri(uri: string): ParsedResourceUri | null {
  if (typeof uri !== 'string' || !uri.startsWith(RESOURCE_URI_PREFIX)) return null;
  const rest = uri.slice(RESOURCE_URI_PREFIX.length);
  const segs = rest.split('/');
  if (segs.length !== 4) return null;
  const [workspaceId, pluginId, entityType, entityId] = segs as [string, string, string, string];
  if (
    !URI_SEG_RE.test(workspaceId) ||
    !URI_SEG_RE.test(pluginId) ||
    !URI_SEG_RE.test(entityType) ||
    !URI_SEG_RE.test(entityId)
  ) {
    return null;
  }
  return { uri, workspaceId, pluginId, entityType, entityId };
}

export function isValidResourceUri(uri: string): boolean {
  return parseResourceUri(uri) !== null;
}

/** Well-known semantic relation verbs between cross-plugin resources (open-ended string allowed) */
export type StandardLinkRelation =
  | 'related'
  | 'references'
  | 'generated_from'
  | 'minutes_of'
  | 'attachment_of'
  | 'blocks'
  | 'parent_of'
  | 'triggered_by'
  | 'reply_to';

export interface EntityPreview {
  uri: string;
  workspaceId: string;
  pluginId: string;
  entityType: string;
  entityId: string;
  title: string;
  subtitle?: string;
  badge?: string;
  icon?: string;
  route?: string;
  updatedAt?: string;
  metadata?: Record<string, unknown>;
}

export interface EntityLink {
  id: string;
  workspaceId: string;
  fromUri: string;
  toUri: string;
  relation: string;
  label?: string;
  createdBy: string;
  createdByPlugin: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  /** Optional hydrated previews attached when requested with includePreviews=true */
  fromPreview?: EntityPreview | null;
  toPreview?: EntityPreview | null;
}

export interface DomainEventEnvelope<TData = Record<string, unknown>> {
  eventId: string;
  /** Hierarchical domain event name, e.g. "docs.document.created", "rtc.meeting.ended" */
  type: string;
  version: string;
  workspaceId: string;
  sourcePluginId: string;
  actorId?: string;
  resourceUri?: string;
  timestamp: string;
  data: TData;
}

/** Matches exact event type ("docs.document.created"), prefix wildcard ("docs.*"), or "*" */
export function domainEventMatches(pattern: string, eventType: string): boolean {
  if (pattern === '*' || pattern === eventType) return true;
  if (pattern.endsWith('.*')) {
    const prefix = pattern.slice(0, -1); // keeps trailing '.'
    return eventType.startsWith(prefix);
  }
  return false;
}

export type ScheduledJobKind = 'once' | 'interval' | 'cron';
export type ScheduledJobStatus = 'active' | 'paused' | 'completed' | 'failed';

export interface ScheduledJobRecord {
  id: string;
  workspaceId: string;
  pluginId: string;
  jobKey: string;
  scheduleKind: ScheduledJobKind;
  cronExpr?: string | null;
  intervalMs?: number | null;
  nextRunAt: string | null;
  payload: Record<string, unknown>;
  status: ScheduledJobStatus;
  lastRunAt?: string | null;
  lastError?: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Standard cross-plugin UI extension mount points */
export const STANDARD_UI_SLOTS = {
  HOME_WIDGETS: 'home.widgets',
  IM_HEADER_ACTIONS: 'im.header.actions',
  IM_COMPOSER_TOOLS: 'im.composer.tools',
  IM_SIDEBAR_TABS: 'im.sidebar.tabs',
  DOCS_TOOLBAR_ACTIONS: 'docs.toolbar.actions',
  DOCS_SIDEBAR_TABS: 'docs.sidebar.tabs',
  ENTITY_DETAIL_PANELS: 'entity.detail.panels',
  PROFILE_ACTIONS: 'profile.actions',
} as const;

export const IntentContributionSchema = z.object({
  id: z.string().min(1),
  /** Human-readable menu label, e.g. "转为团队待办" or "保存到知识库" */
  label: z.string().min(1),
  description: z.string().optional(),
  icon: z.string().optional(),
  /** Entity types or MIME types accepted by this intent, e.g. ["im.message", "docs.document", "text/plain"] */
  acceptsTypes: z.array(z.string().min(1)).min(1),
  /** Target plugin action name invoked when the user triggers this intent */
  action: z.string().min(1),
  requiredPermission: z.string().optional(),
});
export type IntentContribution = z.infer<typeof IntentContributionSchema>;

export interface CapabilityProviderDescriptor {
  capability: string;
  pluginId: string;
  providerKey: string;
  priority: number;
}
