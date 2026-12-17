import type { Principal } from '@nebulaloom/protocol';
import type { PluginContext } from './types.js';

// Trusted, in-process RTC adapters only. The underscore prevents exposing a
// presence lookup over the public capability RPC. No meeting metadata crosses.
export interface RtcBusyProvider {
  _busyUserIds(workspaceId: string, candidates: string[], exceptMeeting?: string): Promise<string[]>;
}

export async function busyRtcUsers(
  ctx: PluginContext, workspaceId: string, candidates: string[], exceptMeeting?: string
): Promise<Set<string>> {
  if (!candidates.length) return new Set();
  const providers = ctx.capabilities.getAll<Partial<RtcBusyProvider>>('cap:rtc/v1')
    .filter(p => p.pluginId === 'official.rtc-tytalk' || p.pluginId === 'official.rtc-p2p');
  const results = await Promise.all(providers.map(({ implementation }) =>
    implementation._busyUserIds?.(workspaceId, candidates, exceptMeeting) ?? []));
  return new Set(results.flat());
}

export async function screenRtcInvites(
  ctx: PluginContext, caller: Principal, ids: string[], callType: 'audio' | 'video', channelId?: string | null
) {
  const targets = [...new Set(ids.map(id => id.trim()).filter(id => id && id !== caller.id))].slice(0, 32);
  const busy = await busyRtcUsers(ctx, caller.workspaceId, targets);
  const busyUserIds = targets.filter(id => busy.has(id));
  for (const calleeId of busyUserIds) {
    // A private inbox item, never a ringing event or urgent push. Do not send
    // room titles, room numbers or details of the existing call to either side.
    ctx.events.publish('rtc.call.busy_missed', {
      calleeId, inviterId: caller.id, inviterName: caller.displayName, callType, channelId,
    }, [calleeId], caller.workspaceId);
  }
  return { available: targets.filter(id => !busy.has(id)), busyUserIds };
}
