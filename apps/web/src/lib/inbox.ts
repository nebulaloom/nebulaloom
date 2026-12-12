export type InboxFilter = 'all' | 'unread' | 'mentions' | 'apps';

export function notificationTarget(route: string, channelId: unknown) {
  return route === '/im' && typeof channelId === 'string' && channelId.trim()
    ? `/im?channel=${encodeURIComponent(channelId)}` : route;
}

export function filterInbox<T extends {read: boolean; topic: string; mentioned?: boolean}>(items: T[], filter: InboxFilter) {
  return items.filter(item => {
    switch (filter) {
      case 'unread': return !item.read;
      case 'mentions': return item.mentioned === true;
      case 'apps': return !item.topic.startsWith('im.');
      default: return true;
    }
  });
}

export function mentionsMe(values: unknown, self: {id: string; username: string; displayName: string}) {
  if (!Array.isArray(values)) return false;
  const names = new Set([self.id, self.username, self.displayName].filter(Boolean).map(name => name.toLowerCase()));
  return values.some(value => typeof value === 'string' && names.has(value.toLowerCase()));
}

export interface TeamUnread {
  workspaceId: string;
  workspaceName: string;
  channelId: string;
  name: string;
  type: 'direct' | 'group';
  unreadCount: number;
  latest: string;
}

export function visibleUnread<T extends Pick<TeamUnread, 'workspaceId'|'channelId'|'unreadCount'>>(
  response: { userId: string; items: T[] }, userId: string, memberships: string[]
): T[] {
  if (!userId || response.userId !== userId || !Array.isArray(response.items)) return [];
  const allowed = new Set(memberships);
  return response.items.filter(item => allowed.has(item.workspaceId) && item.channelId && item.unreadCount > 0);
}
