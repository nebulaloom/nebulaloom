import { describe, expect, it, vi } from 'vitest';
import { createRtcEventGuard, matchesRtcEnd } from '../apps/web/src/lib/realtime-sync.js';

const event = (topic: string, meetingId: string, emittedAtMs: number) => ({
  topic,
  payload: { meetingId, eventId: `${topic}:${meetingId}`, emittedAtMs },
});

describe.each(['rtc.tytalk.ended', 'rtc.p2p.ended'])('%s after cache eviction', (topic) => {
  const t = Date.now();
  function fillCache() {
    const guard = createRtcEventGuard({
      maxTracked: 16,
      storage: null,
      isMeetingActiveAuthoritative: (id) => id === 'still-open',
    });
    for (let i = 0; i <= 16; i++) {
      expect(guard.accept(event(topic, `other-${i}`, t + 100 + i))).toBe(true);
    }
    return guard;
  }

  it.each([50, 100])('delivers a different call’s first end exactly once (offset %i)', (offset) => {
    const guard = fillCache();
    const firstEnd = event(topic, 'still-open', t + offset);
    expect(guard.accept(firstEnd)).toBe(true);
    expect(guard.isMeetingEnded('still-open')).toBe(true);
    expect(guard.accept(firstEnd)).toBe(false);
    expect(guard.accept(event('rtc.call.answered', 'still-open', t + offset - 1))).toBe(false);
  });

  it('does not require an active panel for a delayed first end or a concurrent incoming call', () => {
    const guard = fillCache();
    expect(guard.accept(event('rtc.call.incoming', 'new', t + 50))).toBe(true);
    expect(guard.accept(event(topic, 'new', t + 60))).toBe(true);
  });

  it('keeps exact tombstones after capacity, TTL and reload without trusting a stale UI ref', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(t);
    try {
      const records = new Map<string, string>();
      const make = () => createRtcEventGuard({
        maxTracked: 16, retentionMs: 60_000,
        storage: { getItem: key => records.get(key) ?? null, setItem: (key, value) => { records.set(key, value); } },
        isMeetingActiveAuthoritative: () => true,
      });
      const first = make();
      for (let i = 0; i < 40; i++) expect(first.accept(event(topic, `m${i}`, t))).toBe(true);
      clock.mockReturnValue(t + 60_001);
      const reboot = make();
      for (const id of ['m0', 'm39']) {
        expect(reboot.accept(event('rtc.call.answered', id, t - 1))).toBe(false);
        expect(reboot.accept(event(topic, id, t))).toBe(false);
      }
      expect(reboot.accept(event(topic, 'different', t))).toBe(true);
    } finally { clock.mockRestore(); }
  });

  it('retains independent terminal records across two stale tabs, replay and reload', () => {
    const records = new Map<string, string>();
    const storage = { getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => { records.set(key, value); } };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(t);
    try {
      const a = createRtcEventGuard({storage});
      const b = createRtcEventGuard({storage});
      expect(a.accept(event(topic, 'one', t))).toBe(true);
      expect(b.accept(event(topic, 'two', t))).toBe(true);
      clock.mockReturnValue(t + 31_000);
      const reload = createRtcEventGuard({storage});
      for (const guard of [a, b, reload]) {
        for (const id of ['one', 'two']) {
          expect(guard.accept(event(topic, id, t))).toBe(false);
          expect(guard.accept(event('rtc.call.answered', id, t - 1))).toBe(false);
        }
      }
      expect(reload.accept(event(topic, 'first-late', t - 100))).toBe(true);
    } finally { clock.mockRestore(); }
  });

  it('never evicts a live retry marker when both former cache limits overflow', () => {
    const guard = createRtcEventGuard({storage: null});
    for (let i = 0; i < 20_481; i++) {
      if (!guard.accept(event(topic, `high-${i}`, t))) throw new Error(`first delivery lost: ${i}`);
    }
    expect(guard.accept(event(topic, 'high-0', t))).toBe(false);
    expect(guard.accept(event('rtc.call.answered', 'high-0', t - 1))).toBe(false);
    expect(guard.accept(event(topic, 'first-late', t - 1))).toBe(true);
  });

  it('rejects an actual replay after publish-before-ack and lets a redial through', () => {
    const guard = fillCache();
    expect(guard.accept(event(topic, 'other-0', t + 100))).toBe(false);
    expect(guard.accept(event('rtc.call.answered', 'other-0', t + 99))).toBe(false);
    expect(guard.accept(event('rtc.call.incoming', 'redial', t + 120))).toBe(true);
  });
});

it('does not let a previous meeting end a redial in a reused room', () => {
  const current = { meetingId: 'redial', roomId: 'same-room' };
  expect(matchesRtcEnd(current, { meetingId: 'old', roomId: 'same-room' })).toBe(false);
  expect(matchesRtcEnd(current, { id: 'old', roomId: 'same-room' })).toBe(false);
  expect(matchesRtcEnd(current, { meetingId: 'redial' })).toBe(true);
  expect(matchesRtcEnd(current, { roomId: 'same-room' })).toBe(true);
  expect(matchesRtcEnd(current, {})).toBe(false);
});
