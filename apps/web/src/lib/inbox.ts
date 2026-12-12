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
