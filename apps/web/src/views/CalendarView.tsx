import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Calendar as CalendarIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns,
  Download,
  Edit3,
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
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useDebouncedValue } from '../hooks/useDebouncedValue';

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

const COLOR_STYLES: Record<string, { pill: string; dot: string; border: string; block: string }> = {
  indigo: {
    pill: 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40',
    dot: 'bg-indigo-400',
    border: 'border-indigo-500/40',
    block: 'bg-indigo-600/30 border-indigo-400/60 text-indigo-100',
  },
  emerald: {
    pill: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40',
    dot: 'bg-emerald-400',
    border: 'border-emerald-500/40',
    block: 'bg-emerald-600/30 border-emerald-400/60 text-emerald-100',
  },
  sky: {
    pill: 'bg-sky-500/20 text-sky-200 border-sky-500/40',
    dot: 'bg-sky-400',
    border: 'border-sky-500/40',
    block: 'bg-sky-600/30 border-sky-400/60 text-sky-100',
  },
  amber: {
    pill: 'bg-amber-500/20 text-amber-200 border-amber-500/40',
    dot: 'bg-amber-400',
    border: 'border-amber-500/40',
    block: 'bg-amber-600/30 border-amber-400/60 text-amber-100',
  },
  rose: {
    pill: 'bg-rose-500/20 text-rose-200 border-rose-500/40',
    dot: 'bg-rose-400',
    border: 'border-rose-500/40',
    block: 'bg-rose-600/30 border-rose-400/60 text-rose-100',
  },
};

const WEEK_HOURS = Array.from({ length: 16 }, (_, i) => i + 7); // 07:00 .. 22:00
const HOUR_HEIGHT_PX = 48;

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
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
  const { l, locale, localizeText } = useI18n();
  const currentUserId = bootstrap.principal?.id ?? '';

  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDayKey, setSelectedDayKey] = useState(() => toDateKey(new Date()));
  const [viewMode, setViewMode] = useState<'month' | 'week' | 'agenda'>('month');
  const [scope, setScope] = useState<'team' | 'mine'>('team');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 220);

  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [selectedLinks, setSelectedLinks] = useState<LinkedEntity[]>([]);
  const loadSeqRef = useRef(0);

  // Org members & channels for creation/edit modal
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [channels, setChannels] = useState<Array<{ id: string; name: string }>>([]);

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formDate, setFormDate] = useState(() => toDateKey(new Date()));
  const [formEndDate, setFormEndDate] = useState(() => toDateKey(new Date()));
  const [formAllDay, setFormAllDay] = useState(false);
  const [formStartTime, setFormStartTime] = useState('10:00');
  const [formEndTime, setFormEndTime] = useState('11:00');
  const [formReminderMinutes, setFormReminderMinutes] = useState(15);
  const [formLocation, setFormLocation] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formColor, setFormColor] = useState('indigo');
  const [formAttendeeIds, setFormAttendeeIds] = useState<string[]>([]);
  const [formChannelId, setFormChannelId] = useState('');
  const [formCreateMeeting, setFormCreateMeeting] = useState(true);
  const [formCreateDoc, setFormCreateDoc] = useState(true);
  const [saving, setSaving] = useState(false);

  // Confirm delete / cancel dialogs
  const [confirmDeleteEv, setConfirmDeleteEv] = useState<CalendarEvent | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirmCancelEv, setConfirmCancelEv] = useState<CalendarEvent | null>(null);
  const [cancelling, setCancelling] = useState(false);

  // Availability probe
  const [availSlots, setAvailSlots] = useState<Array<{ startAt: string; endAt: string }>>([]);
  const [checkingAvail, setCheckingAvail] = useState(false);

  // Current time indicator (updates every minute for Week View)
  const [nowDate, setNowDate] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNowDate(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) setModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen, saving]);

  const loadEvents = async (silent = false) => {
    const seq = ++loadSeqRef.current;
    if (!silent) setLoading(true);
    try {
      const from = new Date(cursor.getFullYear(), cursor.getMonth(), -14);
      const to = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 21, 23, 59, 59);
      const res = await invokePluginAction<{ events: CalendarEvent[] }>(
        'official.calendar',
        'list_events',
        {
          fromIso: from.toISOString(),
          toIso: to.toISOString(),
          scope,
          search: debouncedSearch.trim() || undefined,
        }
      );
      if (loadSeqRef.current !== seq) return;
      setEvents(res.result.events ?? []);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (loadSeqRef.current === seq) setLoading(false);
    }
  };

  useEffect(() => {
    void loadEvents(events.length > 0 && Boolean(debouncedSearch));
  }, [cursor, scope, debouncedSearch, realtimeTick]);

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
  }, [bootstrap.principal?.workspaceId]);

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

  const openCreateModal = (dateKey: string, startHm = '10:00', endHm = '11:00') => {
    setEditingEventId(null);
    setFormTitle('');
    setFormDate(dateKey);
    setFormEndDate(dateKey);
    setFormAllDay(false);
    setFormStartTime(startHm);
    setFormEndTime(endHm);
    setFormReminderMinutes(15);
    setFormLocation('');
    setFormDesc('');
    setFormColor('indigo');
    setFormAttendeeIds([]);
    setFormChannelId('');
    setFormCreateMeeting(true);
    setFormCreateDoc(true);
    setAvailSlots([]);
    setModalOpen(true);
  };

  const openEditModal = (ev: CalendarEvent) => {
    const startD = new Date(ev.startAt);
    const endD = new Date(ev.endAt);
    setEditingEventId(ev.id);
    setFormTitle(ev.title);
    setFormDate(toDateKey(startD));
    setFormEndDate(toDateKey(endD));
    setFormAllDay(Boolean(ev.allDay));
    setFormStartTime(formatHm(ev.startAt));
    setFormEndTime(formatHm(ev.endAt));
    setFormReminderMinutes(ev.reminderMinutes ?? 15);
    setFormLocation(ev.location || '');
    setFormDesc(ev.description || '');
    setFormColor(ev.color || 'indigo');
    setFormAttendeeIds(ev.attendees.map((a) => a.userId).filter((uid) => uid !== currentUserId));
    setFormChannelId(ev.channelId || '');
    setAvailSlots([]);
    setModalOpen(true);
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

  // Build 7-day week grid anchored on selectedDayKey
  const weekDays = useMemo(() => {
    const anchor = parseDateKey(selectedDayKey);
    const mondayOffset = (anchor.getDay() + 6) % 7;
    const monday = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - mondayOffset);
    return Array.from({ length: 7 }, (_, i) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
  }, [selectedDayKey]);

  // Multi-day aware bucketing: an event spanning Mon–Wed appears on Mon, Tue, and Wed
  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      const startD = new Date(ev.startAt);
      const endD = new Date(ev.endAt);
      const curDay = new Date(startD.getFullYear(), startD.getMonth(), startD.getDate());
      const lastDay = new Date(endD.getFullYear(), endD.getMonth(), endD.getDate());
      let guard = 0;
      while (curDay <= lastDay && guard < 31) {
        const key = toDateKey(curDay);
        const arr = map.get(key) ?? [];
        arr.push(ev);
        map.set(key, arr);
        curDay.setDate(curDay.getDate() + 1);
        guard++;
      }
    }
    return map;
  }, [events]);

  const selectedDayEvents = useMemo(
    () => eventsByDay.get(selectedDayKey) ?? [],
    [eventsByDay, selectedDayKey]
  );

  const todayKey = toDateKey(nowDate);

  const headerTitle = useMemo(() => {
    if (viewMode === 'week' && weekDays.length === 7) {
      const first = weekDays[0]!;
      const last = weekDays[6]!;
      return `${pad2(first.getMonth() + 1)}/${pad2(first.getDate())} – ${pad2(last.getMonth() + 1)}/${pad2(last.getDate())}, ${first.getFullYear()}`;
    }
    try {
      return new Intl.DateTimeFormat(locale === 'zh-CN' || locale === 'zh-TW' ? locale : 'en-US', {
        year: 'numeric',
        month: 'long',
      }).format(cursor);
    } catch {
      return `${cursor.getFullYear()}-${pad2(cursor.getMonth() + 1)}`;
    }
  }, [cursor, locale, viewMode, weekDays]);

  const shiftPeriod = (dir: -1 | 1) => {
    if (viewMode === 'week') {
      const anchor = parseDateKey(selectedDayKey);
      anchor.setDate(anchor.getDate() + dir * 7);
      setSelectedDayKey(toDateKey(anchor));
      if (anchor.getMonth() !== cursor.getMonth() || anchor.getFullYear() !== cursor.getFullYear()) {
        setCursor(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
      }
    } else {
      setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + dir, 1));
    }
  };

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

  const handleSaveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim() || saving) return;
    const effectiveEndDate = formEndDate && formEndDate >= formDate ? formEndDate : formDate;
    const startDateObj = formAllDay
      ? new Date(`${formDate}T00:00:00`)
      : new Date(`${formDate}T${formStartTime}:00`);
    const endDateObj = formAllDay
      ? new Date(`${effectiveEndDate}T23:59:00`)
      : new Date(`${effectiveEndDate}T${formEndTime}:00`);
    if (endDateObj.getTime() <= startDateObj.getTime()) {
      onToast(l('结束时间必须晚于开始时间', 'End time must be after start time'), 'error');
      return;
    }

    setSaving(true);
    try {
      if (editingEventId) {
        const res = await invokePluginAction<{ event: CalendarEvent }>('official.calendar', 'update_event', {
          eventId: editingEventId,
          title: formTitle.trim(),
          startAt: startDateObj.toISOString(),
          endAt: endDateObj.toISOString(),
          allDay: formAllDay,
          reminderMinutes: formReminderMinutes,
          location: formLocation.trim(),
          description: formDesc.trim(),
          color: formColor,
          attendeeIds: formAttendeeIds,
        });
        setModalOpen(false);
        await loadEvents(true);
        await openEventDetail(res.result.event);
        onToast(l(`已更新日程「${res.result.event.title}」`, `Updated "${res.result.event.title}"`));
      } else {
        const res = await invokePluginAction<{ event: CalendarEvent }>('official.calendar', 'create_event', {
          title: formTitle.trim(),
          startAt: startDateObj.toISOString(),
          endAt: endDateObj.toISOString(),
          allDay: formAllDay,
          reminderMinutes: formReminderMinutes,
          location: formLocation.trim(),
          description: formDesc.trim(),
          color: formColor,
          attendeeIds: formAttendeeIds,
          channelId: formChannelId || undefined,
          createMeeting: formCreateMeeting,
          createAgendaDoc: formCreateDoc,
        });
        setModalOpen(false);
        await loadEvents(true);
        await openEventDetail(res.result.event);
        onToast(l(`已创建日程「${res.result.event.title}」`, `Event "${res.result.event.title}" created`));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRsvp = async (eventId: string, status: 'accepted' | 'tentative' | 'declined') => {
    try {
      await invokePluginAction('official.calendar', 'rsvp', { eventId, status });
      await loadEvents(true);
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
      await loadEvents(true);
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
      await loadEvents(true);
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

  const handleConfirmCancel = async () => {
    if (!confirmCancelEv) return;
    setCancelling(true);
    try {
      await invokePluginAction('official.calendar', 'cancel_event', { eventId: confirmCancelEv.id });
      setConfirmCancelEv(null);
      await loadEvents(true);
      onToast(l('已取消该日程并同步群卡片与提醒', 'Event cancelled and synced'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCancelling(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteEv) return;
    setDeleting(true);
    try {
      await invokePluginAction('official.calendar', 'delete_event', { eventId: confirmDeleteEv.id });
      const title = confirmDeleteEv.title;
      setConfirmDeleteEv(null);
      setSelectedEventId(null);
      await loadEvents(true);
      onToast(l(`已删除日程「${title}」`, `Deleted "${title}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setDeleting(false);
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

  const myRsvpStatus = useMemo(() => {
    if (!selectedEvent) return null;
    return selectedEvent.attendees.find((a) => a.userId === currentUserId)?.rsvp ?? null;
  }, [selectedEvent, currentUserId]);

  const nowMinutesOffset = (nowDate.getHours() - 7) * 60 + nowDate.getMinutes();
  const showNowLine = nowMinutesOffset >= 0 && nowMinutesOffset <= WEEK_HOURS.length * 60;
  const nowLineTopPx = (nowMinutesOffset / 60) * HOUR_HEIGHT_PX;

  return (
    <div className="h-full flex flex-col lg:flex-row overflow-hidden bg-slate-950/30">
      {/* Main Calendar Canvas */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Toolbar */}
        <header className="px-4 md:px-6 py-3 border-b border-slate-800/80 bg-slate-950/60 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-sky-400" />
              <h2 className="text-sm font-bold text-white whitespace-nowrap">{headerTitle}</h2>
            </div>

            <div className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-900 overflow-hidden">
              <button
                type="button"
                aria-label={l('上一周期', 'Previous')}
                onClick={() => shiftPeriod(-1)}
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
                aria-label={l('下一周期', 'Next')}
                onClick={() => shiftPeriod(1)}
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
                onClick={() => setViewMode('week')}
                className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                  viewMode === 'week' ? 'bg-indigo-600 text-white keep-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Columns className="w-3 h-3" /> {l('周视图', 'Week')}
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

          <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-none min-w-[140px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={l('搜索日程...', 'Search events...')}
                className="pl-8 pr-6 py-1.5 w-full sm:w-44 rounded-lg bg-slate-900 border border-slate-800 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label={l('清空搜索', 'Clear search')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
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
              aria-label={l('刷新日程', 'Refresh')}
              onClick={() => void loadEvents()}
              className="p-1.5 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => openCreateModal(selectedDayKey)}
              className="keep-white px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              {l('预约日程', 'New Event')}
            </button>
          </div>
        </header>

        {/* Calendar Grid / Week Time-Grid / Agenda List */}
        {viewMode === 'month' ? (
          <div className="flex-1 flex flex-col overflow-hidden p-3 md:p-4">
            <div className="grid grid-cols-7 gap-1 mb-1.5">
              {weekdays.map((wd) => (
                <div key={wd} className="text-center text-[11px] font-semibold text-slate-400 py-1">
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
                          isToday ? 'bg-indigo-600 text-white keep-white' : 'text-slate-300'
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
                            key={`${ev.id}-${key}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void openEventDetail(ev);
                            }}
                            className={`px-1.5 py-0.5 rounded text-[10px] border truncate ${
                              ev.status === 'cancelled'
                                ? 'bg-slate-800/70 text-slate-500 border-slate-700 line-through'
                                : style.pill
                            }`}
                          >
                            {ev.allDay ? l('全天', 'All') : formatHm(ev.startAt)} {localizeText(ev.title)}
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
        ) : viewMode === 'week' ? (
          <div className="flex-1 flex flex-col overflow-hidden">
            {/* Week day header row */}
            <div className="grid grid-cols-[54px_repeat(7,minmax(0,1fr))] border-b border-slate-800 bg-slate-950/80 shrink-0">
              <div className="text-[10px] text-slate-500 flex items-center justify-center py-2">
                {l('时段', 'Time')}
              </div>
              {weekDays.map((day, i) => {
                const key = toDateKey(day);
                const isToday = key === todayKey;
                const isSelected = key === selectedDayKey;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSelectedDayKey(key)}
                    className={`py-2 px-1 text-center border-l border-slate-800/70 cursor-pointer transition ${
                      isSelected ? 'bg-indigo-500/10' : 'hover:bg-slate-900/60'
                    }`}
                  >
                    <div className="text-[10px] text-slate-400">{weekdays[i]}</div>
                    <div
                      className={`mt-0.5 inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold ${
                        isToday ? 'bg-indigo-600 text-white keep-white' : 'text-slate-200'
                      }`}
                    >
                      {day.getDate()}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* All-day strip */}
            {weekDays.some((d) => (eventsByDay.get(toDateKey(d)) ?? []).some((e) => e.allDay)) && (
              <div className="grid grid-cols-[54px_repeat(7,minmax(0,1fr))] border-b border-slate-800 bg-slate-900/40 shrink-0">
                <div className="text-[10px] text-slate-500 flex items-center justify-center py-1.5">
                  {l('全天', 'All day')}
                </div>
                {weekDays.map((day) => {
                  const key = toDateKey(day);
                  const allDayEvs = (eventsByDay.get(key) ?? []).filter((e) => e.allDay);
                  return (
                    <div key={key} className="border-l border-slate-800/70 p-1 space-y-0.5">
                      {allDayEvs.map((ev) => {
                        const style = COLOR_STYLES[ev.color] ?? COLOR_STYLES.indigo!;
                        return (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={() => void openEventDetail(ev)}
                            className={`w-full text-left px-1.5 py-0.5 rounded text-[10px] border truncate cursor-pointer ${style.pill}`}
                          >
                            {localizeText(ev.title)}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Hourly grid */}
            <div className="flex-1 overflow-y-auto relative">
              <div className="grid grid-cols-[54px_repeat(7,minmax(0,1fr))] relative">
                {/* Hour labels column */}
                <div style={{ height: `${WEEK_HOURS.length * HOUR_HEIGHT_PX}px` }}>
                  {WEEK_HOURS.map((hr) => (
                    <div
                      key={hr}
                      style={{ height: `${HOUR_HEIGHT_PX}px` }}
                      className="text-[10px] text-slate-500 pr-2 pt-0.5 leading-none text-right select-none border-b border-transparent"
                    >
                      {pad2(hr)}:00
                    </div>
                  ))}
                </div>

                {/* 7 Day columns */}
                {weekDays.map((day) => {
                  const key = toDateKey(day);
                  const isToday = key === todayKey;
                  const timedEvs = (eventsByDay.get(key) ?? []).filter((ev) => !ev.allDay);
                  return (
                    <div
                      key={key}
                      className="relative border-l border-slate-800/70"
                      style={{ height: `${WEEK_HOURS.length * HOUR_HEIGHT_PX}px` }}
                    >
                      {/* Clickable hour slots */}
                      {WEEK_HOURS.map((hr) => (
                        <div
                          key={hr}
                          onClick={() => openCreateModal(key, `${pad2(hr)}:00`, `${pad2(Math.min(23, hr + 1))}:00`)}
                          style={{ height: `${HOUR_HEIGHT_PX}px` }}
                          className="border-b border-slate-800/40 hover:bg-indigo-500/10 cursor-pointer transition-colors"
                          title={l(`点击在 ${key} ${pad2(hr)}:00 新建日程`, `Click to create event at ${pad2(hr)}:00`)}
                        />
                      ))}

                      {/* Current time red line */}
                      {isToday && showNowLine && (
                        <div
                          style={{ top: `${nowLineTopPx}px` }}
                          className="absolute left-0 right-0 z-20 pointer-events-none flex items-center"
                        >
                          <span className="w-2 h-2 rounded-full bg-rose-500 -ml-1 shadow-sm shadow-rose-500" />
                          <div className="flex-1 h-[1.5px] bg-rose-500" />
                        </div>
                      )}

                      {/* Timed event blocks */}
                      {timedEvs.map((ev) => {
                        const s = new Date(ev.startAt);
                        const e = new Date(ev.endAt);
                        const startMin = Math.max(0, (s.getHours() - 7) * 60 + s.getMinutes());
                        const endMin = Math.min(WEEK_HOURS.length * 60, (e.getHours() - 7) * 60 + e.getMinutes());
                        const durMin = Math.max(25, endMin - startMin);
                        const top = (startMin / 60) * HOUR_HEIGHT_PX;
                        const height = Math.max(22, (durMin / 60) * HOUR_HEIGHT_PX);
                        const style = COLOR_STYLES[ev.color] ?? COLOR_STYLES.indigo!;
                        return (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={(clickEv) => {
                              clickEv.stopPropagation();
                              void openEventDetail(ev);
                            }}
                            style={{ top: `${top}px`, height: `${height}px` }}
                            className={`absolute left-1 right-1 z-10 rounded-lg border px-1.5 py-1 text-left overflow-hidden cursor-pointer transition ${
                              ev.status === 'cancelled'
                                ? 'bg-slate-800/80 border-slate-700 text-slate-500 line-through'
                                : style.block
                            } ${selectedEventId === ev.id ? 'ring-2 ring-white/80' : ''}`}
                          >
                            <div className="text-[10px] font-semibold truncate">{localizeText(ev.title)}</div>
                            <div className="text-[9px] opacity-80 truncate">
                              {formatHm(ev.startAt)}–{formatHm(ev.endAt)}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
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
                        <div className={`text-sm font-semibold truncate ${ev.status === 'cancelled' ? 'line-through text-slate-500' : 'text-white'}`}>
                          {localizeText(ev.title)}
                        </div>
                        <div className="text-xs text-slate-400 flex items-center gap-3 flex-wrap">
                          <span className="inline-flex items-center gap-1 text-sky-300">
                            <Clock className="w-3.5 h-3.5" />
                            {toDateKey(new Date(ev.startAt))}{' '}
                            {ev.allDay ? l('全天', 'All day') : `${formatHm(ev.startAt)} - ${formatHm(ev.endAt)}`}
                          </span>
                          {ev.location && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="w-3.5 h-3.5" /> {localizeText(ev.location)}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1">
                            <Users className="w-3.5 h-3.5" /> {ev.attendees.length || 1}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {ev.status === 'cancelled' && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-rose-500/15 text-rose-300 border border-rose-500/30">
                          {l('已取消', 'Cancelled')}
                        </span>
                      )}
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
            onClick={() => openCreateModal(selectedDayKey)}
            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600 text-[11px] text-slate-200 hover:text-white inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> {l('当日新建', 'Add')}
          </button>
        </div>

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
                    <span className={`text-xs font-semibold truncate ${ev.status === 'cancelled' ? 'line-through text-slate-500' : 'text-white'}`}>
                      {localizeText(ev.title)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5 pl-4">
                    {ev.allDay ? l('全天', 'All day') : `${formatHm(ev.startAt)} - ${formatHm(ev.endAt)}`}
                    {ev.location ? ` · ${localizeText(ev.location)}` : ''}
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
                <div className="flex items-center gap-1.5 flex-wrap">
                  <h3 className={`text-sm font-bold ${selectedEvent.status === 'cancelled' ? 'line-through text-slate-400' : 'text-white'}`}>
                    {localizeText(selectedEvent.title)}
                  </h3>
                  {selectedEvent.status === 'cancelled' && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px]">
                      {l('已取消', 'Cancelled')}
                    </span>
                  )}
                </div>
                <div className="text-xs text-sky-300 inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  {toDateKey(new Date(selectedEvent.startAt))}{' '}
                  {selectedEvent.allDay
                    ? l('全天', 'All day')
                    : `${formatHm(selectedEvent.startAt)} ~ ${formatHm(selectedEvent.endAt)}`}
                </div>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => openEditModal(selectedEvent)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-300 hover:bg-indigo-500/10 cursor-pointer"
                  title={l('编辑日程', 'Edit Event')}
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                {selectedEvent.status !== 'cancelled' && (
                  <button
                    type="button"
                    onClick={() => setConfirmCancelEv(selectedEvent)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-amber-300 hover:bg-amber-500/10 cursor-pointer"
                    title={l('取消日程', 'Cancel Event')}
                  >
                    <Ban className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setConfirmDeleteEv(selectedEvent)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                  title={l('删除日程', 'Delete Event')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {selectedEvent.location && (
              <div className="text-xs text-slate-300 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{localizeText(selectedEvent.location)}</span>
              </div>
            )}

            {selectedEvent.description && (
              <div className="rounded-xl bg-slate-950/60 border border-slate-800/80 p-3 text-xs text-slate-300 whitespace-pre-wrap">
                {localizeText(selectedEvent.description)}
              </div>
            )}

            {/* Quick Synergy Actions */}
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
                    onNavigate(`/minutes?id=${encodeURIComponent(res.result.minute.id)}`);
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

            {/* Active RSVP Bar */}
            <div className="pt-2 border-t border-slate-800/80 space-y-2">
              <div className="text-[11px] font-medium text-slate-400">
                {l('我的参会状态 (RSVP)', 'Your RSVP')}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleRsvp(selectedEvent.id, 'accepted')}
                  className={`py-1.5 rounded-lg border text-[11px] inline-flex items-center justify-center gap-1 cursor-pointer transition ${
                    myRsvpStatus === 'accepted'
                      ? 'bg-emerald-600 border-emerald-400 text-white keep-white font-semibold ring-2 ring-emerald-400/40'
                      : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/30 text-emerald-300'
                  }`}
                >
                  <Check className="w-3 h-3" /> {l('接受', 'Accept')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRsvp(selectedEvent.id, 'tentative')}
                  className={`py-1.5 rounded-lg border text-[11px] inline-flex items-center justify-center gap-1 cursor-pointer transition ${
                    myRsvpStatus === 'tentative'
                      ? 'bg-amber-500 border-amber-300 text-slate-950 font-semibold ring-2 ring-amber-400/40'
                      : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/30 text-amber-300'
                  }`}
                >
                  <HelpCircle className="w-3 h-3" /> {l('暂定', 'Maybe')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRsvp(selectedEvent.id, 'declined')}
                  className={`py-1.5 rounded-lg border text-[11px] inline-flex items-center justify-center gap-1 cursor-pointer transition ${
                    myRsvpStatus === 'declined'
                      ? 'bg-rose-600 border-rose-400 text-white keep-white font-semibold ring-2 ring-rose-400/40'
                      : 'bg-rose-500/15 hover:bg-rose-500/25 border-rose-500/30 text-rose-300'
                  }`}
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
                    {localizeText(selectedEvent.organizerName)} ({l('组织者', 'Host')})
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
                      {localizeText(a.displayName)} ·{' '}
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
                      {localizeText(lk.preview?.title || lk.label || '')}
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

      {/* Create / Edit Event Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !saving && setModalOpen(false)}
        >
          <form
            onSubmit={handleSaveEvent}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <CalendarIcon className="w-4 h-4 text-sky-400" />
                {editingEventId ? l('编辑团队日程', 'Edit Team Event') : l('预约团队日程', 'Schedule Team Event')}
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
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

              <div className="flex items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formAllDay}
                    onChange={(e) => setFormAllDay(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span>{l('全天日程', 'All-day event')}</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">{l('会前提醒：', 'Reminder:')}</span>
                  <select
                    value={formReminderMinutes}
                    onChange={(e) => setFormReminderMinutes(Number(e.target.value))}
                    className="rounded-lg bg-slate-950 border border-slate-800 px-2 py-1 text-xs text-white"
                  >
                    <option value={0}>{l('不提醒', 'None')}</option>
                    <option value={5}>{l('提前 5 分钟', '5 min before')}</option>
                    <option value={15}>{l('提前 15 分钟', '15 min before')}</option>
                    <option value={30}>{l('提前 30 分钟', '30 min before')}</option>
                    <option value={60}>{l('提前 1 小时', '1 hour before')}</option>
                    <option value={1440}>{l('提前 1 天', '1 day before')}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1">{l('开始日期', 'Start Date')}</label>
                  <input
                    type="date"
                    value={formDate}
                    onChange={(e) => {
                      setFormDate(e.target.value);
                      if (!formEndDate || formEndDate < e.target.value) setFormEndDate(e.target.value);
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">{l('结束日期', 'End Date')}</label>
                  <input
                    type="date"
                    min={formDate}
                    value={formEndDate}
                    onChange={(e) => setFormEndDate(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
              </div>

              {!formAllDay && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-400 mb-1">{l('开始时间', 'Start Time')}</label>
                    <input
                      type="time"
                      value={formStartTime}
                      onChange={(e) => setFormStartTime(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">{l('结束时间', 'End Time')}</label>
                    <input
                      type="time"
                      value={formEndTime}
                      onChange={(e) => setFormEndTime(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                    />
                  </div>
                </div>
              )}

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
                          {localizeText(m.displayName)}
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
                              setFormAllDay(false);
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
                {!editingEventId && (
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
                          #{localizeText(ch.name)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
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

              {!editingEventId && (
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
              )}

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
                onClick={() => setModalOpen(false)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={saving || !formTitle.trim()}
                className="keep-white px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
              >
                {saving
                  ? l('保存中...', 'Saving...')
                  : editingEventId
                    ? l('保存修改', 'Save Changes')
                    : l('确认预约', 'Create Event')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmCancelEv)}
        title={l('确认取消该日程？', 'Cancel this event?')}
        description={
          confirmCancelEv
            ? l(
                `取消「${localizeText(confirmCancelEv.title)}」后将保留记录并标记为已取消，同时同步更新群邀请卡片并撤销提醒。`,
                `Cancelling "${localizeText(confirmCancelEv.title)}" marks it cancelled, updates any chat invite card, and cancels reminders.`
              )
            : ''
        }
        confirmLabel={l('确认取消日程', 'Cancel Event')}
        tone="warning"
        busy={cancelling}
        onConfirm={handleConfirmCancel}
        onCancel={() => setConfirmCancelEv(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteEv)}
        title={l('确认永久删除该日程？', 'Permanently delete event?')}
        description={
          confirmDeleteEv
            ? l(
                `删除「${localizeText(confirmDeleteEv.title)}」后不可恢复。`,
                `Deleting "${localizeText(confirmDeleteEv.title)}" cannot be undone.`
              )
            : ''
        }
        confirmLabel={l('确认删除', 'Delete')}
        tone="danger"
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setConfirmDeleteEv(null)}
      />
    </div>
  );
}
