import { describe, expect, it, vi } from 'vitest';
import type { Principal, RealtimeEvent } from '@nebulaloom/protocol';
import { createNebulaLoomServer } from '@nebulaloom/server';
import { incomingDisposition } from '../apps/web/src/lib/call-availability.js';

const p2p = 'official.rtc-p2p';
const ty = 'official.rtc-tytalk';

describe('call interruption policy', () => {
  it('keeps the first incoming, connecting or active call, even across providers', () => {
    expect(incomingDisposition('new', [])).toBe('ring');
    expect(incomingDisposition('new', [undefined, 'p2p'])).toBe('busy');
    expect(incomingDisposition('new', ['tytalk', undefined])).toBe('busy');
    expect(incomingDisposition('new', [], 'ringing')).toBe('busy');
    expect(incomingDisposition('same', ['same'])).toBe('ignore');
  });

  it('screens both directions before room creation, skips only busy recipients and rechecks native accepts', async () => {
    const { kernel } = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', p2p, ty] });
    const events: RealtimeEvent[] = [];
    const off = kernel.onRealtimeEvent(e => events.push(e));
    try {
      const local = (await kernel.resolvePrincipal())!;
      const login = async (username: string, admin?: Principal): Promise<Principal> => {
        const input = { username, password: 'Password123!', displayName: username };
        if (admin) await kernel.invokeAction('official.auth-org', 'create_user', { ...input, roles: ['member'] }, admin);
        const session = await kernel.invokeAction<{token: string}>('official.auth-org', admin ? 'login' : 'setup_admin', input, local);
        return (await kernel.resolvePrincipal(session.token))!;
      };
      const owner = await login('alice');
      const bob = await login('bob', owner);
      const carol = await login('carol', owner);
      const calls = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/rooms')) return Response.json({ room: { id: 'rm-busy', slot_count: 8, room_name: 'busy' } });
        if (url.endsWith('/token')) return Response.json({ room_token: 'test', uid: 'bob', role: 'moderator', ice_servers: [] });
        return Response.json({ ok: true });
      });
      vi.stubGlobal('fetch', calls);
      await kernel.invokeAction(ty, 'save_config', { baseUrl: 'https://rtc.example.org', appId: 'app', appSecret: 'test' }, owner);
      type Started = {meeting: {id: string}; invites: Array<{inviteId: string; calleeId: string}>; busyUserIds: string[]};
      const start = (provider: string, targets = [bob.id]) => kernel.invokeAction<Started>(provider, 'start_call',
        { calleeIds: targets, callType: 'video', channelId: 'chn_general' }, owner);
      const room = await kernel.invokeAction<Started>(p2p, 'start_meeting', { roomName: 'private' }, bob);
      const before = calls.mock.calls.length;
      for (const provider of [ty, p2p]) {
        const busy = await start(provider);
        expect(busy).toEqual({busy: true, busyUserIds: [bob.id], invites: []});
      }
      expect(calls.mock.calls.length).toBe(before);
      expect(events.filter(e => e.topic === 'rtc.call.incoming')).toHaveLength(0);
      const missed = events.filter(e => e.topic === 'rtc.call.busy_missed');
      expect(missed).toHaveLength(2);
      for (const e of missed) {
        expect(e.targetUserIds).toEqual([bob.id]);
        expect(e.payload).toMatchObject({inviterId: owner.id, calleeId: bob.id});
        expect(JSON.stringify(e.payload)).not.toContain(room.meeting.id);
      }
      const mixed = await start(p2p, [bob.id, bob.id, carol.id]);
      expect(mixed.busyUserIds).toEqual([bob.id]);
      expect(mixed.invites.map(i => i.calleeId)).toEqual([carol.id]);
      const again = await kernel.invokeAction(p2p, 'invite_call', { meetingId: mixed.meeting.id, calleeIds: [bob.id] }, owner);
      expect(again).toMatchObject({ busyUserIds: [bob.id], invites: [] });
      expect(await kernel.invokeAction(p2p, 'heartbeat', { meetingId: room.meeting.id }, bob)).toMatchObject({ended: false});
      await kernel.invokeAction(p2p, 'end_meeting', {meetingId: mixed.meeting.id}, owner);
      await kernel.invokeAction(p2p, 'end_meeting', {meetingId: room.meeting.id}, bob);
      const ringing = await start(p2p);
      expect(ringing.invites).toHaveLength(1);
      const tyRoom = await kernel.invokeAction<Started>(ty, 'start_meeting', {channelId: null}, bob);
      expect(await start(p2p)).toMatchObject({busy: true, invites: []});
      const answer = await kernel.invokeAction(p2p, 'respond_call', {
        inviteId: ringing.invites[0]!.inviteId, decision: 'accept',
      }, bob);
      expect(answer).toMatchObject({accepted: false, status: 'busy'});
      expect(await kernel.invokeAction(ty, 'meeting_heartbeat', { meetingId: tyRoom.meeting.id }, bob)).toMatchObject({ended: false});
      expect(await kernel.invokeAction(p2p, 'list_pending_incoming_calls', {}, bob)).toMatchObject({ invites: [] });
      await kernel.invokeAction(ty, 'end_meeting', {meetingId: tyRoom.meeting.id}, bob);
      const redial = await start(ty);
      expect(redial.invites).toHaveLength(1);
      expect(await kernel.invokeAction(ty, 'respond_call', {inviteId: redial.invites[0]!.inviteId, decision: 'busy'}, bob))
        .toMatchObject({ status: 'busy', accepted: false });
      expect(await kernel.invokeAction(ty, 'meeting_heartbeat', { meetingId: redial.meeting.id }, owner))
        .toMatchObject({ ended: true, endReason: 'call_busy' });

      // A manual participant can have a valid SQL lease while a single cache
      // write failed. The last ringing invite must not terminate that live call.
      for (const decision of ['decline', 'busy']) {
        const active = await start(ty, [bob.id]);
        const meetingId = active.meeting.id;
        const cache = kernel.ephemeral;
        const original = cache.hset.bind(cache);
        const missed = vi.spyOn(cache, 'hset').mockImplementation(async (bucket, user, value, ttl) => {
          if (bucket === `${ty}:participants:${meetingId}` && user === carol.id) throw new Error('missing presence');
          return original(bucket, user, value, ttl);
        });
        try {
          expect(await kernel.invokeAction(ty, 'join_meeting', { meetingId }, carol))
            .toMatchObject({ session: { meetingId } });
        } finally { missed.mockRestore(); }
        expect(Object.keys(await cache.hgetall(`${ty}:participants:${meetingId}`))).toEqual([owner.id]);
        expect(await kernel.invokeAction(ty, 'respond_call', { inviteId: active.invites[0]!.inviteId, decision }, bob))
          .toMatchObject({ accepted: false, autoEnded: false });
        for (const user of [owner, carol]) {
          expect(await kernel.invokeAction(ty, 'meeting_heartbeat', { meetingId }, user)).toMatchObject({ ended: false });
        }
        await kernel.invokeAction(ty, 'end_meeting', { meetingId }, owner);
      }
    } finally { off(); await kernel.close(); vi.unstubAllGlobals(); }
  }, 60_000);
});
