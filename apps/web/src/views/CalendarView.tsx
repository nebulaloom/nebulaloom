import { useEffect, useMemo, useState } from 'react';
import {
  Calendar as CalendarIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileText,
  HelpCircle,
  Link2,
  List,
  MapPin,
  Mic,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Users,
  Video,
  X,
  XCircle,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData } from '../api';
import { useI18n } from '../i18n';

interface CalendarAttendee {
  userId: string;
  displayName: string;
  rsvp: 'accepted' | 'pending' | 'tentative' | 'declined';
}

interface CalendarEvent {
  id: string;
  title: string;
  description: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
  location: string;
  color: string;
  organizerId: string;
  organizerName: string;
  attendees: CalendarAttendee[];
  channelId: string | null;
  meetingProvider: string | null;
  meetingId: string | null;
  meetingRoomId: string | null;
  meetingUrl: string | null;
  docId: string | null;
  docTitle: string | null;
  sourceUri: string | null;
  reminderMinutes: number;
  status: 'confirmed' | 'cancelled';
}

interface LinkedEntity {
  id: string;
  relation: string;
  label?: string;
  preview?: { title: string; subtitle?: string; badge?: string; icon?: string; route?: string };
}

interface OrgMember {
  id: string;
  displayName: string;
  username: string;
}

const COLOR_STYLES: Record<string, { pill: string; dot: string; border: string }> = {
  indigo: {
    pill: 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40',
    dot: 'bg-indigo-400',
    border: 'border-indigo-500/40',
  },
  emerald: {
    pill: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40',
    dot: 'bg-emerald-400',
    border: 'border-emerald-500/40',
  },
  sky: {
    pill: 'bg-sky-500/20 text-sky-200 border-sky-500/40',
    dot: 'bg-sky-400',
    border: 'border-sky-500/40',
  },
  amber: {
    pill: 'bg-amber-500/20 text-amber-200 border-amber-500/40',
    dot: 'bg-amber-400',
    border: 'border-amber-500/40',
  },
  rose: {
    pill: 'bg-rose-500/20 text-rose-200 border-rose-500/40',
    dot: 'bg-rose-400',
    border: 'border-rose-500/40',
  },
};

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatHm(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function CalendarView({
  bootstrap,
  realtimeTick,
  onNavigate,
  onToast,
}: {
  bootstrap: BootstrapData;
  realtimeTick: number;
  onNavigate: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const currentUserId = bootstrap.principal?.id ?? '';

  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDayKey, setSelectedDayKey] = useState(() => toDateKey(new Date()));
  const [viewMode, setViewMode] = useState<'month' | 'agenda'>('month');
  const [scope, setScope] = useState<'team' | 'mine'>('team');
  const [search, setSearch] = useState('');

  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [selectedLinks, setSelectedLinks] = useState<LinkedEntity[]>([]);

  // Org members & channels for creation modal
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [channels, setChannels] = useState<Array<{ id: string; name: string }>>([]);

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [formTitle, setFormTitle] = useState('');
  const [formDate, setFormDate] = useState(() => toDateKey(new Date()));
  const [formStartTime, setFormStartTime] = useState('10:00');
  const [formEndTime, setFormEndTime] = useState('11:00');
  const [formLocation, setFormLocation] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formColor, setFormColor] = useState('indigo');
  const [formAttendeeIds, setFormAttendeeIds] = useState<string[]>([]);
  const [formChannelId, setFormChannelId] = useState('');
  const [formCreateMeeting, setFormCreateMeeting] = useState(true);
  const [formCreateDoc, setFormCreateDoc] = useState(true);
  const [creating, setCreating] = useState(false);

  // Availability probe
  const [availSlots, setAvailSlots] = useState<Array<{ startAt: string; endAt: string }>>([]);
  const [checkingAvail, setCheckingAvail] = useState(false);

  const loadEvents = async () => {
    setLoading(true);
    try {
      const from = new Date(cursor.getFullYear(), cursor.getMonth(), -7);
      const to = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 14, 23, 59, 59);
      const res = await invokePluginAction<{ events: CalendarEvent[] }>(
        'official.calendar',
        'list_events',
        {
          fromIso: from.toISOString(),
          toIso: to.toISOString(),
          scope,
          search: search.trim() || undefined,
        }
      );
      setEvents(res.result.events ?? []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadEvents();
  }, [cursor, scope, search, realtimeTick]);

  useEffect(() => {
    void Promise.all([
      invokePluginAction<{ users: OrgMember[] }>('official.auth-org', 'list_users').catch(() => null),
      invokePluginAction<{ channels: Array<{ id: string; name: string }> }>(
        'official.im',
        'list_channels'
      ).catch(() => null),
    ]).then(([uRes, chRes]) => {
      if (uRes?.result?.users) setMembers(uRes.result.users);
      if (chRes?.result?.channels) setChannels(chRes.result.channels);
    });
  }, []);

  const selectedEvent = useMemo(
    () => (selectedEventId ? events.find((e) => e.id === selectedEventId) ?? null : null),
    [events, selectedEventId]
  );

  const openEventDetail = async (ev: CalendarEvent) => {
    setSelectedEventId(ev.id);
    setSelectedDayKey(toDateKey(new Date(ev.startAt)));
    try {
      const res = await invokePluginAction<{ event: CalendarEvent; links?: LinkedEntity[] }>(
        'official.calendar',
        'get_event',
        { eventId: ev.id }
      );
      setSelectedLinks(res.result.links ?? []);
    } catch {
      setSelectedLinks([]);
    }
  };

  // Build 42-day month calendar grid
  const monthDays = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const startOffset = (first.getDay() + 6) % 7; // Monday = 0
    const startDate = new Date(cursor.getFullYear(), cursor.getMonth(), 1 - startOffset);
    const list: Date[] = [];
    for (let i = 0; i < 42; i++) {
      list.push(new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i));
    }
    return list;
  }, [cursor]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      const key = toDateKey(new Date(ev.startAt));
      const arr = map.get(key) ?? [];
      arr.push(ev);
      map.set(key, arr);
    }
    return map;
  }, [events]);

  const selectedDayEvents = useMemo(
    () => eventsByDay.get(selectedDayKey) ?? [],
    [eventsByDay, selectedDayKey]
  );

  const todayKey = toDateKey(new Date());

  const handleCheckAvailability = async () => {
    setCheckingAvail(true);
    try {
      const ids = Array.from(new Set([currentUserId, ...formAttendeeIds].filter(Boolean)));
      const res = await invokePluginAction<{
        freeSlots: Array<{ startAt: string; endAt: string }>;
      }>('official.calendar', 'check_availability', {
        userIds: ids,
        date: formDate,
        slotMinutes: 60,
        timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
      });
      setAvailSlots(res.result.freeSlots ?? []);
      if ((res.result.freeSlots ?? []).length === 0) {
        onToast(l('当日所选成员暂无共同 1 小时整块空闲', 'No common 1h free slots found'), 'error');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCheckingAvail(false);
    }
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim()) return;
    setCreating(true);
    try {
      const startIso = new Date(`${formDate}T${formStartTime}:00`).toISOString();
      const endIso = new Date(`${formDate}T${formEndTime}:00`).toISOString();
      const res = await invokePluginAction<{ event: CalendarEvent }>(
        'official.calendar',
        'create_event',
        {
          title: formTitle.trim(),
          startAt: startIso,
          endAt: endIso,
          location: formLocation.trim(),
          description: formDesc.trim(),
          color: formColor,
          attendeeIds: formAttendeeIds,
          channelId: formChannelId || undefined,
          createMeeting: formCreateMeeting,
          createAgendaDoc: formCreateDoc,
        }
      );
      setCreateOpen(false);
      setFormTitle('');
      setFormDesc('');
      setFormLocation('');
      setAvailSlots([]);
      await loadEvents();
      await openEventDetail(res.result.event);
      onToast(l(`已创建日程「${res.result.event.title}」`, `Event "${res.result.event.title}" created`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleRsvp = async (eventId: string, status: 'accepted' | 'tentative' | 'declined') => {
    try {
      await invokePluginAction('official.calendar', 'rsvp', { eventId, status });
      await loadEvents();
      onToast(
        status === 'accepted'
          ? l('已接受日程邀请', 'Accepted invitation')
          : status === 'tentative'
            ? l('已标记为暂定', 'Marked tentative')
            : l('已婉拒邀请', 'Declined invitation')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleStartMeeting = async (ev: CalendarEvent) => {
    if (ev.meetingUrl) {
      onNavigate(ev.meetingUrl);
      return;
    }
    try {
      const res = await invokePluginAction<{ route: string }>(
        'official.calendar',
        'start_event_meeting',
        { eventId: ev.id }
      );
      await loadEvents();
      onToast(l('已创建并绑定音视频会议室', 'Meeting room linked'));
      if (res.result.route) onNavigate(res.result.route);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleAttachDoc = async (ev: CalendarEvent) => {
    if (ev.docId) {
      onNavigate(`/docs?doc=${encodeURIComponent(ev.docId)}`);
      return;
    }
    try {
      const res = await invokePluginAction<{ docId: string; route?: string }>(
        'official.calendar',
        'attach_agenda_doc',
        { eventId: ev.id }
      );
      await loadEvents();
      onToast(l('已生成并关联会议议程文档', 'Agenda document attached'));
      onNavigate(res.result.route || `/docs?doc=${encodeURIComponent(res.result.docId)}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleExportIcs = async (eventId?: string) => {
    try {
      const res = await invokePluginAction<{ filename: string; ics: string }>(
        'official.calendar',
        'export_ics',
        eventId ? { eventId } : {}
      );
      const blob = new Blob([res.result.ics], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.result.filename;
      a.click();
      URL.revokeObjectURL(url);
      onToast(l('已导出 .ics 标准日历文件', 'Exported .ics file'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteEvent = async (ev: CalendarEvent) => {
    try {
      await invokePluginAction('official.calendar', 'delete_event', { eventId: ev.id });
      setSelectedEventId(null);
      await loadEvents();
      onToast(l(`已删除日程「${ev.title}」`, `Deleted "${ev.title}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const weekdays = [
    l('周一', 'Mon'),
    l('周二', 'Tue'),
    l('周三', 'Wed'),
    l('周四', 'Thu'),
    l('周五', 'Fri'),
    l('周六', 'Sat'),
    l('周日', 'Sun'),
  ];

  return (
    <div className="h-full flex flex-col lg:flex-row overflow-hidden bg-slate-950/30">
      {/* Main Calendar Canvas */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Toolbar */}
        <header className="px-4 md:px-6 py-3 border-b border-slate-800/80 bg-slate-950/60 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-sky-400" />
              <h2 className="text-sm font-bold text-white">
                {cursor.getFullYear()} {l('年', '/')} {cursor.getMonth() + 1} {l('月', '')}
              </h2>
            </div>

            <div className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-900 overflow-hidden">
              <button
                type="button"
                onClick={() =>
                  setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))
                }
                className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const now = new Date();
                  setCursor(new Date(now.getFullYear(), now.getMonth(), 1));
                  setSelectedDayKey(toDateKey(now));
                }}
                className="px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
              >
                {l('今天', 'Today')}
              </button>
              <button
                type="button"
                onClick={() =>
                  setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))
                }
                className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('month')}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  viewMode === 'month' ? 'bg-indigo-600 text-white keep-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {l('月视图', 'Month')}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('agenda')}
                className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                  viewMode === 'agenda' ? 'bg-indigo-600 text-white keep-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <List className="w-3 h-3" /> {l('日程流', 'Agenda')}
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setScope('team')}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  scope === 'team' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {l('全部团队', 'Team')}
              </button>
              <button
                type="button"
                onClick={() => setScope('mine')}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  scope === 'mine' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {l('与我相关', 'Mine')}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative hidden sm:block">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={l('搜索日程...', 'Search events...')}
                className="pl-8 pr-2.5 py-1.5 w-44 rounded-lg bg-slate-900 border border-slate-800 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => void handleExportIcs()}
              className="px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 text-xs text-slate-300 inline-flex items-center gap-1 cursor-pointer"
              title={l('导出标准 .ics 日历文件', 'Export .ics')}
            >
              <Download className="w-3.5 h-3.5" /> .ics
            </button>

            <button
              type="button"
              onClick={() => void loadEvents()}
              className="p-1.5 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => {
                setFormDate(selectedDayKey);
                setCreateOpen(true);
              }}
              className="keep-white px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              {l('预约日程', 'New Event')}
            </button>
          </div>
        </header>

        {/* Calendar Grid or Agenda List */}
        {viewMode === 'month' ? (
          <div className="flex-1 flex flex-col overflow-hidden p-3 md:p-4">
            <div className="grid grid-cols-7 gap-1 mb-1.5">
              {weekdays.map((wd) => (
                <div
                  key={wd}
                  className="text-center text-[11px] font-semibold text-slate-400 py-1"
                >
                  {wd}
                </div>
              ))}
            </div>
            <div className="flex-1 grid grid-cols-7 grid-rows-6 gap-1.5 min-h-0">
              {monthDays.map((day) => {
                const key = toDateKey(day);
                const isCurMonth = day.getMonth() === cursor.getMonth();
                const isToday = key === todayKey;
                const isSelected = key === selectedDayKey;
                const dayEvs = eventsByDay.get(key) ?? [];
                return (
                  <div
                    key={key}
                    onClick={() => {
                      setSelectedDayKey(key);
                      setSelectedEventId(dayEvs[0]?.id ?? null);
                    }}
                    className={`rounded-xl border p-1.5 flex flex-col gap-1 overflow-hidden cursor-pointer transition ${
                      isSelected
                        ? 'border-indigo-500 bg-indigo-500/10'
                        : 'border-slate-800/80 bg-slate-900/40 hover:border-slate-700'
                    } ${!isCurMonth ? 'opacity-45' : ''}`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`text-[11px] font-semibold w-5 h-5 rounded-full flex items-center justify-center ${
                          isToday
                            ? 'bg-indigo-600 text-white keep-white'
                            : 'text-slate-300'
                        }`}
                      >
                        {day.getDate()}
                      </span>
                      {dayEvs.length > 0 && (
                        <span className="text-[10px] text-slate-500">{dayEvs.length}</span>
                      )}
                    </div>
                    <div className="space-y-0.5 overflow-hidden">
                      {dayEvs.slice(0, 3).map((ev) => {
                        const style = COLOR_STYLES[ev.color] ?? COLOR_STYLES.indigo!;
                        return (
                          <div
                            key={ev.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              void openEventDetail(ev);
                            }}
                            className={`px-1.5 py-0.5 rounded text-[10px] border truncate ${style.pill}`}
                          >
                            {formatHm(ev.startAt)} {ev.title}
                          </div>
                        );
                      })}
                      {dayEvs.length > 3 && (
                        <div className="text-[10px] text-slate-400 px-1">
                          +{dayEvs.length - 3} {l('更多', 'more')}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-3">
            {events.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-800 p-12 text-center text-xs text-slate-500">
                {l('当前时间段暂无团队日程。点击右上角「预约日程」发起一个会议或提醒吧！', 'No events in this range.')}
              </div>
            ) : (
              events.map((ev) => {
                const style = COLOR_STYLES[ev.color] ?? COLOR_STYLES.indigo!;
                return (
                  <div
                    key={ev.id}
                    onClick={() => void openEventDetail(ev)}
                    className={`rounded-2xl border p-4 bg-slate-900/60 hover:border-indigo-500/50 transition cursor-pointer flex items-center justify-between gap-4 ${
                      selectedEventId === ev.id ? 'border-indigo-500' : 'border-slate-800/90'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <span className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${style.dot}`} />
                      <div className="min-w-0 space-y-1">
                        <div className="text-sm font-semibold text-white truncate">{ev.title}</div>
                        <div className="text-xs text-slate-400 flex items-center gap-3 flex-wrap">
                          <span className="inline-flex items-center gap-1 text-sky-300">
                            <Clock className="w-3.5 h-3.5" />
                            {toDateKey(new Date(ev.startAt))} {formatHm(ev.startAt)} - {formatHm(ev.endAt)}
                          </span>
                          {ev.location && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="w-3.5 h-3.5" /> {ev.location}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1">
                            <Users className="w-3.5 h-3.5" /> {ev.attendees.length || 1}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {ev.meetingId && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          {l('已绑会议', 'Video')}
                        </span>
                      )}
                      {ev.docId && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                          {l('已绑议程', 'Doc')}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Right Side Panel: Selected Day Schedule & Event Detail */}
      <aside className="w-full lg:w-88 xl:w-96 border-t lg:border-t-0 lg:border-l border-slate-800/80 bg-slate-950/70 flex flex-col shrink-0 max-h-[42vh] lg:max-h-none overflow-y-auto p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs font-bold text-white">{selectedDayKey}</div>
            <div className="text-[11px] text-slate-400">
              {selectedDayEvents.length} {l('场日程安排', 'events scheduled')}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setFormDate(selectedDayKey);
              setCreateOpen(true);
            }}
            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600 text-[11px] text-slate-200 hover:text-white inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> {l('当日新建', 'Add')}
          </button>
        </div>

        {/* Events on selected day */}
        {selectedDayEvents.length > 0 && (
          <div className="space-y-1.5">
            {selectedDayEvents.map((ev) => {
              const style = COLOR_STYLES[ev.color] ?? COLOR_STYLES.indigo!;
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => void openEventDetail(ev)}
                  className={`w-full text-left rounded-xl border p-2.5 transition cursor-pointer ${
                    selectedEventId === ev.id
                      ? 'border-indigo-500 bg-indigo-500/15'
                      : 'border-slate-800 bg-slate-900/50 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${style.dot}`} />
                    <span className="text-xs font-semibold text-white truncate">{ev.title}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5 pl-4">
                    {formatHm(ev.startAt)} - {formatHm(ev.endAt)}
                    {ev.location ? ` · ${ev.location}` : ''}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Active Event Detail Card */}
        {selectedEvent ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3.5">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1 min-w-0">
                <h3 className="text-sm font-bold text-white">{selectedEvent.title}</h3>
                <div className="text-xs text-sky-300 inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  {toDateKey(new Date(selectedEvent.startAt))} {formatHm(selectedEvent.startAt)} ~{' '}
                  {formatHm(selectedEvent.endAt)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleDeleteEvent(selectedEvent)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                title={l('删除日程', 'Delete')}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {selectedEvent.location && (
              <div className="text-xs text-slate-300 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{selectedEvent.location}</span>
              </div>
            )}

            {selectedEvent.description && (
              <div className="rounded-xl bg-slate-950/60 border border-slate-800/80 p-3 text-xs text-slate-300 whitespace-pre-wrap">
                {selectedEvent.description}
              </div>
            )}

            {/* Quick Synergy Actions: Video Meeting + Agenda Doc + AI Minutes */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleStartMeeting(selectedEvent)}
                className="keep-white py-2 px-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Video className="w-3.5 h-3.5" />
                {selectedEvent.meetingUrl ? l('进入会议', 'Join Call') : l('一键拉起会议', 'Start Call')}
              </button>
              <button
                type="button"
                onClick={() => void handleAttachDoc(selectedEvent)}
                className="py-2 px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-emerald-400" />
                {selectedEvent.docId ? l('打开议程文档', 'Open Agenda') : l('生成议程文档', 'Create Agenda')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await invokePluginAction<{ minute: { id: string } }>(
                      'official.minutes',
                      'create_minute',
                      {
                        title: selectedEvent.title,
                        calendarEventId: selectedEvent.id,
                        channelId: selectedEvent.channelId ?? undefined,
                        sourceType: 'calendar',
                        transcriptText: selectedEvent.description || undefined,
                      }
                    );
                    onToast(l('已创建关联会议纪要', 'Created linked AI meeting minutes'));
                    onNavigate(`/minutes?id=${res.result.minute.id}`);
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : l('创建纪要失败', 'Failed to create minutes'), 'error');
                  }
                }}
                className="col-span-2 py-2 px-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-xs font-medium text-rose-200 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Mic className="w-3.5 h-3.5 text-rose-400" />
                {l('一键生成 AI 会议纪要', 'Create AI Meeting Minutes')}
              </button>
            </div>

            {/* RSVP Bar */}
            <div className="pt-2 border-t border-slate-800/80 space-y-2">
              <div className="text-[11px] font-medium text-slate-400">
                {l('我的参会状态 (RSVP)', 'Your RSVP')}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleRsvp(selectedEvent.id, 'accepted')}
                  className="py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[11px] text-emerald-300 inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Check className="w-3 h-3" /> {l('接受', 'Accept')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRsvp(selectedEvent.id, 'tentative')}
                  className="py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-[11px] text-amber-300 inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  <HelpCircle className="w-3 h-3" /> {l('暂定', 'Maybe')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRsvp(selectedEvent.id, 'declined')}
                  className="py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-[11px] text-rose-300 inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  <XCircle className="w-3 h-3" /> {l('婉拒', 'Decline')}
                </button>
              </div>
            </div>

            {/* Attendees List */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-slate-400">
                {l('参会人', 'Attendees')} ({selectedEvent.attendees.length || 1})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {selectedEvent.attendees.length === 0 ? (
                  <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-800 text-slate-300">
                    {selectedEvent.organizerName} ({l('组织者', 'Host')})
                  </span>
                ) : (
                  selectedEvent.attendees.map((a) => (
                    <span
                      key={a.userId}
                      className={`px-2 py-0.5 rounded-full text-[11px] border ${
                        a.rsvp === 'accepted'
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : a.rsvp === 'declined'
                            ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                            : a.rsvp === 'tentative'
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                              : 'bg-slate-800 text-slate-300 border-slate-700'
                      }`}
                    >
                      {a.displayName} ·{' '}
                      {a.rsvp === 'accepted'
                        ? l('接受', 'Yes')
                        : a.rsvp === 'declined'
                          ? l('婉拒', 'No')
                          : a.rsvp === 'tentative'
                            ? l('暂定', 'Maybe')
                            : l('待回复', 'Pending')}
                    </span>
                  ))
                )}
              </div>
            </div>

            {/* Protocol v2 Cross-Plugin Links */}
            {selectedLinks.length > 0 && (
              <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400 inline-flex items-center gap-1">
                  <Link2 className="w-3 h-3 text-emerald-400" /> {l('关联协同资产', 'Linked Assets')}
                </div>
                {selectedLinks.map((lk) => (
                  <button
                    key={lk.id}
                    type="button"
                    onClick={() => lk.preview?.route && onNavigate(lk.preview.route)}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg bg-slate-950/70 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-200 flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="truncate">
                      {lk.preview?.icon ? `${lk.preview.icon} ` : ''}
                      {lk.preview?.title || lk.label}
                    </span>
                    <span className="text-[10px] text-slate-500 shrink-0">
                      {({
                        minutes_of: l('会议纪要', 'Minutes'),
                        related: l('关联资产', 'Related'),
                        blocks: l('阻塞项', 'Blocks'),
                        derived_from: l('来源于', 'Derived'),
                        mentions: l('引用', 'Mention'),
                        triggered_by: l('触发来源', 'Triggered'),
                      } as Record<string, string>)[lk.relation] ?? lk.relation}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleExportIcs(selectedEvent.id)}
              className="w-full py-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 text-[11px] text-slate-400 hover:text-white inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <Download className="w-3 h-3" /> {l('导出该日程为 .ics', 'Export Event .ics')}
            </button>
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
            {l('点击左侧日历上的日程查看详情、参会回复或一键拉起音视频会议。', 'Select an event to inspect details, RSVP, or join its meeting.')}
          </div>
        )}
      </aside>

      {/* Create Event Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateEvent}
            className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <CalendarIcon className="w-4 h-4 text-sky-400" />
                {l('预约团队日程', 'Schedule Team Event')}
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3.5 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">{l('日程主题', 'Title')} *</label>
                <input
                  required
                  autoFocus
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder={l('如：Q1 架构评审与插件规划会', 'e.g. Q1 Architecture Review')}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1">{l('日期', 'Date')}</label>
                  <input
                    type="date"
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">{l('开始时间', 'Start')}</label>
                  <input
                    type="time"
                    value={formStartTime}
                    onChange={(e) => setFormStartTime(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">{l('结束时间', 'End')}</label>
                  <input
                    type="time"
                    value={formEndTime}
                    onChange={(e) => setFormEndTime(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
              </div>

              {/* Member Picker + Live Free/Busy Probe */}
              {members.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-slate-400">{l('邀请参会成员', 'Invite Members')}</label>
                    <button
                      type="button"
                      onClick={() => void handleCheckAvailability()}
                      disabled={checkingAvail}
                      className="text-[11px] text-sky-300 hover:text-sky-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      {checkingAvail ? l('探测中...', 'Checking...') : l('查共同空闲时段', 'Find Free Slots')}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {members.map((m) => {
                      const active = formAttendeeIds.includes(m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            setFormAttendeeIds((prev) =>
                              prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]
                            )
                          }
                          className={`px-2 py-1 rounded-lg border text-[11px] cursor-pointer ${
                            active
                              ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                          }`}
                        >
                          {m.displayName}
                        </button>
                      );
                    })}
                  </div>
                  {availSlots.length > 0 && (
                    <div className="rounded-xl bg-slate-950/80 border border-emerald-500/30 p-2.5 space-y-1.5">
                      <div className="text-[10px] text-emerald-300 font-semibold">
                        {l('共同空闲推荐（点击一键填入）：', 'Common Free Slots (click to apply):')}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {availSlots.slice(0, 6).map((slot) => (
                          <button
                            key={slot.startAt}
                            type="button"
                            onClick={() => {
                              setFormStartTime(formatHm(slot.startAt));
                              setFormEndTime(formatHm(slot.endAt));
                            }}
                            className="px-2 py-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/30 text-[11px] text-emerald-200 cursor-pointer"
                          >
                            {formatHm(slot.startAt)} - {formatHm(slot.endAt)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1">{l('会议室 / 地点', 'Location')}</label>
                  <input
                    value={formLocation}
                    onChange={(e) => setFormLocation(e.target.value)}
                    placeholder={l('如：A3 会议室 / 线上', 'Room or online')}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">{l('推送邀请卡片到群聊', 'Send Invite Card')}</label>
                  <select
                    value={formChannelId}
                    onChange={(e) => setFormChannelId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="">{l('不发送群卡片', 'None')}</option>
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        #{ch.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">{l('议程与备注', 'Agenda / Notes')}</label>
                <textarea
                  rows={2}
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder={l('填写本次会议核心目标与背景...', 'Key agenda points...')}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white resize-none"
                />
              </div>

              {/* Auto-bind RTC + Agenda Doc switches */}
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formCreateMeeting}
                    onChange={(e) => setFormCreateMeeting(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span className="text-slate-200">{l('自动绑定免费音视频会议', 'Auto-attach Video Room')}</span>
                </label>
                <label className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formCreateDoc}
                    onChange={(e) => setFormCreateDoc(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span className="text-slate-200">{l('自动生成会议议程文档', 'Auto-create Agenda Doc')}</span>
                </label>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-slate-400">{l('标签色：', 'Color:')}</span>
                {Object.keys(COLOR_STYLES).map((col) => (
                  <button
                    key={col}
                    type="button"
                    onClick={() => setFormColor(col)}
                    className={`w-5 h-5 rounded-full cursor-pointer ${COLOR_STYLES[col]!.dot} ${
                      formColor === col ? 'ring-2 ring-white ring-offset-2 ring-offset-slate-900' : 'opacity-65'
                    }`}
                  />
                ))}
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={creating || !formTitle.trim()}
                className="keep-white px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
              >
                {creating ? l('创建中...', 'Creating...') : l('确认预约', 'Create Event')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
