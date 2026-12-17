import { tl } from '../i18n';

export function incomingDisposition(
  meetingId: string, activeIds: Array<string | undefined>, pendingId?: string
): 'ignore' | 'busy' | 'ring' {
  if (!meetingId || activeIds.includes(meetingId)) return 'ignore';
  if (activeIds.some(Boolean) || (pendingId && pendingId !== meetingId)) return 'busy';
  return 'ring';
}

export function busyCallLabel(count = 1): string {
  return count === 1
    ? tl('对方忙线中，请稍后再拨', 'The person is busy. Try again later.')
    : tl(`${count} 人忙线中，请稍后再拨`, `${count} people are busy. Try again later.`);
}

export function ringingLabel(names: string[], busyCount = 0) {
  if (!names.length) return busyCount ? busyCallLabel(busyCount) : tl('通话已开启', 'Call started');
  const ringing = tl(`正在呼叫：${names.join('、')}`, `Ringing: ${names.join(', ')}`);
  return busyCount ? ringing + tl(`（另有 ${busyCount} 人忙线中）`, ` (${busyCount} busy)`) : ringing;
}
