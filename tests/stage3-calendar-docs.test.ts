import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('Stage 3: Team Calendar (official.calendar) & Enhanced Knowledge Base Templates/Links', () => {
  const bundles: ServerBundle[] = [];

  afterEach(async () => {
    while (bundles.length > 0) {
      await bundles.pop()?.kernel.close();
    }
  });

  it('creates events with auto-linked RTC meeting & Agenda Doc, checks availability, handles RSVP, exports .ics, and links Docs templates & tasks', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.docs',
        'official.tasks',
        'official.rtc-p2p',
        'official.calendar',
      ],
      useWorkerThreadsForUntrusted: false,
    });
    bundles.push(bundle);
    const { kernel } = bundle;

    const localOwner = (await kernel.resolvePrincipal())!;
    const adminSetup = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: 'Admin', password: 'AdminPassword123!' },
      localOwner
    );
    const admin = (await kernel.resolvePrincipal(adminSetup.token))!;

    const aliceCreated = await kernel.invokeAction<{ user: { id: string } }>(
      'official.auth-org',
      'create_user',
      { username: 'alice', displayName: 'Alice', password: 'AlicePassword123!', roles: ['member'] },
      admin
    );
    const aliceLogin = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'alice', password: 'AlicePassword123!' },
      localOwner
    );
    const alice = (await kernel.resolvePrincipal(aliceLogin.token))!;

    // 1. Create event with auto-linked RTC meeting + Agenda Doc + IM invite card
    const dateStr = '2027-03-15';
    const created = await kernel.invokeAction<{
      event: {
        id: string;
        title: string;
        meetingId: string | null;
        docId: string | null;
        attendees: Array<{ userId: string; rsvp: string }>;
      };
    }>(
      'official.calendar',
      'create_event',
      {
        title: '季度产品架构评审会',
        startAt: `${dateStr}T02:00:00.000Z`, // 10:00 CST
        endAt: `${dateStr}T03:00:00.000Z`,   // 11:00 CST
        location: 'A3 会议室',
        description: '评审 Stage 3 与 Stage 4 插件协同能力',
        attendeeIds: [aliceCreated.user.id],
        channelId: 'chn_general',
        createMeeting: true,
        createAgendaDoc: true,
      },
      admin
    );
    expect(created.event.id).toMatch(/^evt_/);
    expect(created.event.meetingId).toBeTruthy();
    expect(created.event.docId).toBeTruthy();
    expect(created.event.attendees.length).toBe(2);

    // 2. Alice responds RSVP = accepted
    const rsvpRes = await kernel.invokeAction<{
      event: { attendees: Array<{ userId: string; rsvp: string }> };
    }>(
      'official.calendar',
      'rsvp',
      { eventId: created.event.id, status: 'accepted' },
      alice
    );
    expect(
      rsvpRes.event.attendees.find((a) => a.userId === alice.id)?.rsvp
    ).toBe('accepted');

    // 3. Team availability check detects busy 10:00-11:00 CST slot & suggests open slots
    const avail = await kernel.invokeAction<{
      busyByUser: Record<string, Array<{ eventId: string }>>;
      freeSlots: Array<{ startAt: string; endAt: string }>;
    }>(
      'official.calendar',
      'check_availability',
      {
        userIds: [admin.id, alice.id],
        date: dateStr,
        slotMinutes: 60,
        timezoneOffsetMinutes: 480,
      },
      admin
    );
    expect(avail.busyByUser[admin.id]?.some((b) => b.eventId === created.event.id)).toBe(true);
    expect(avail.busyByUser[alice.id]?.some((b) => b.eventId === created.event.id)).toBe(true);
    expect(avail.freeSlots.length).toBeGreaterThan(0);
    // None of the suggested free slots may overlap 02:00Z..03:00Z
    expect(
      avail.freeSlots.some(
        (s) =>
          new Date(s.startAt).getTime() < new Date(`${dateStr}T03:00:00.000Z`).getTime() &&
          new Date(s.endAt).getTime() > new Date(`${dateStr}T02:00:00.000Z`).getTime()
      )
    ).toBe(false);

    // 4. Event detail returns Protocol v2 linked agenda doc & meeting previews
    const detail = await kernel.invokeAction<{
      links: Array<{ relation: string; preview?: { title: string } }>;
    }>('official.calendar', 'get_event', { eventId: created.event.id }, admin);
    expect(detail.links.some((lk) => lk.relation === 'minutes_of')).toBe(true);

    // 5. Standard RFC 5545 .ics export
    const icsRes = await kernel.invokeAction<{ filename: string; ics: string; count: number }>(
      'official.calendar',
      'export_ics',
      { eventId: created.event.id },
      admin
    );
    expect(icsRes.count).toBe(1);
    expect(icsRes.ics).toContain('BEGIN:VCALENDAR');
    expect(icsRes.ics).toContain('BEGIN:VEVENT');
    expect(icsRes.ics).toContain('季度产品架构评审会');

    // 6. Knowledge Base Templates + Linked Entities bidirectional graph
    const tplRes = await kernel.invokeAction<{ templates: Array<{ id: string; name: string }> }>(
      'official.docs',
      'list_doc_templates',
      {},
      admin
    );
    expect(tplRes.templates.length).toBeGreaterThanOrEqual(6);

    const fromTpl = await kernel.invokeAction<{ doc: { id: string; title: string } }>(
      'official.docs',
      'create_from_template',
      { templateId: 'tpl_prd', title: 'PRD · 团队协同日历 2.0' },
      admin
    );
    expect(fromTpl.doc.title).toBe('PRD · 团队协同日历 2.0');

    const docDetail1 = await kernel.invokeAction<{ docUri: string }>(
      'official.docs',
      'get_doc',
      { docId: fromTpl.doc.id },
      admin
    );
    expect(docDetail1.docUri).toContain('/official.docs/document/');

    // Spawn linked task from the doc -> verify doc's linkedEntities returns the task preview!
    await kernel.invokeAction(
      'official.tasks',
      'create_task',
      { title: '实现日历周视图拖拽', sourceUri: docDetail1.docUri },
      admin
    );
    const docDetail2 = await kernel.invokeAction<{
      linkedEntities: Array<{ preview?: { title: string } }>;
    }>('official.docs', 'get_doc', { docId: fromTpl.doc.id }, admin);
    expect(docDetail2.linkedEntities.some((l) => l.preview?.title === '实现日历周视图拖拽')).toBe(true);
  });
});
