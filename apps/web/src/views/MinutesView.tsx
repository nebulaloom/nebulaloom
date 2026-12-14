import { reviewSelection } from '../lib/minuteReview';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  CheckSquare,
  Clock,
  FileText,
  Link2,
  Mic,
  MicOff,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useI18n } from '../i18n';

interface MinuteSegment {
  id: string;
  speaker: string;
  startSec: number;
  text: string;
}

interface MinuteActionItem {
  id: string;
  title: string;
  assigneeName?: string;
  assigneeId?: string;
  dueDate?: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  dispatchedTaskId?: string | null;
  taskStatus?: 'todo'|'in_progress'|'done';
}

interface MinuteChapter {
  title: string;
  startSec: number;
  summary: string;
}

interface MeetingMinute {
  id: string;
  title: string;
  status: string;
  sourceType: string;
  durationSec: number;
  summary: string;
  decisions: string[];
  risks: string[];
  chapters: MinuteChapter[];
  keywords: string[];
  segments: MinuteSegment[];
  actionItems: MinuteActionItem[];
  docId: string | null;
  createdByName: string;
  createdAt: string;
}

interface LinkedEntity {
  id: string;
  relation: string;
  preview?: { title: string; subtitle?: string; route?: string };
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function MinutesView({
  initialMinuteId,
  bootstrap,
  realtimeTick,
  onNavigate,
  onToast,
}: {
  initialMinuteId?: string;
  bootstrap: BootstrapData;
  realtimeTick: number;
  onNavigate: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, isEn, localizeText } = useI18n();
  const [minutes, setMinutes] = useState<MeetingMinute[]>([]);
  const [activeId, setActiveId] = useState<string>(initialMinuteId || '');
  const [activeMinute, setActiveMinute] = useState<MeetingMinute | null>(null);
  const [linkedEntities, setLinkedEntities] = useState<LinkedEntity[]>([]);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 220);
  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const [speakerFilter, setSpeakerFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Inline edit title/summary & delete confirm
  const [editingMeta, setEditingMeta] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [review, setReview] = useState<{minuteId:string;selected:string[]} | null>(null);

  const [channels, setChannels] = useState<Array<{ id: string; name: string }>>([]);
  const [shareChannelId, setShareChannelId] = useState('');

  // Append note bar
  const [appendSpeaker, setAppendSpeaker] = useState(bootstrap.principal?.displayName ?? '');
  const [appendText, setAppendText] = useState('');

  // Create modal + Live mic dictation
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTranscript, setNewTranscript] = useState('');
  const [dictating, setDictating] = useState(false);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const loadList = async (preferId?: string) => {
    const seq = ++listSeqRef.current;
    try {
      const res = await invokePluginAction<{ minutes: MeetingMinute[] }>('official.minutes', 'list_minutes', {
        search: debouncedSearch.trim(),
      });
      if (seq !== listSeqRef.current) return;
      const list = res.result.minutes ?? [];
      setMinutes(list);
      const next = preferId || initialMinuteId || activeId || list[0]?.id || '';
      if (next && next !== activeId) setActiveId(next);
      if (!next) setLoading(false);
    } catch (err) {
      if (seq === listSeqRef.current) {
        onToast(err instanceof Error ? err.message : l('加载会议纪要失败', 'Failed to load minutes'), 'error');
        setLoading(false);
      }
    }
  };

  const loadDetail = async (minuteId: string) => {
    if (!minuteId) return;
    const seq = ++detailSeqRef.current;
    setLoading(true);
    try {
      const res = await invokePluginAction<{ minute: MeetingMinute; linkedEntities?: LinkedEntity[] }>(
        'official.minutes',
        'get_minute',
        { minuteId }
      );
      if (detailSeqRef.current !== seq) return;
      setActiveMinute(res.result.minute);
      setLinkedEntities(res.result.linkedEntities ?? []);
    } catch (err) {
      if (detailSeqRef.current === seq) {
        onToast(err instanceof Error ? err.message : l('加载详情失败', 'Failed to load minute'), 'error');
      }
    } finally {
      if (detailSeqRef.current === seq) setLoading(false);
    }
  };

  useEffect(() => {
    void loadList();
  }, [bootstrap.principal?.workspaceId, debouncedSearch]);

  useEffect(() => {
    if (initialMinuteId) setActiveId(initialMinuteId);
  }, [initialMinuteId]);

  useEffect(() => {
    void invokePluginAction<{ channels: Array<{ id: string; name: string }> }>('official.im', 'list_channels', {})
      .then((res) => {
        setChannels(res.result.channels ?? []);
        if (res.result.channels?.[0]) setShareChannelId(res.result.channels[0].id);
      })
      .catch(() => {});
  }, [bootstrap.principal?.workspaceId]);

  useEffect(() => {
    setEditingMeta(false);
    if (activeId) void loadDetail(activeId);
  }, [activeId, realtimeTick]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (createOpen) setCreateOpen(false);
      else if (review) setReview(null);
      else if (editingMeta) setEditingMeta(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [createOpen, review, editingMeta]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const toggleLiveDictation = () => {
    if (dictating) {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      setDictating(false);
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
    };
    const Rec = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Rec) {
      onToast(
        l('当前浏览器/WebView 不支持实时语音识别，请直接粘贴或输入逐字稿', 'Browser speech recognition not supported; paste or type transcript instead'),
        'error'
      );
      return;
    }
    const rec = new Rec();
    rec.lang = isEn ? 'en-US' : 'zh-CN';
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (ev) => {
      const speaker = bootstrap.principal?.displayName || l('发言人', 'Speaker');
      for (let i = 0; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res && res.isFinal && res[0]?.transcript) {
          const line = `${speaker}: ${res[0].transcript.trim()}`;
          setNewTranscript((prev) => (prev ? `${prev}\n${line}` : line));
        }
      }
    };
    rec.onerror = () => setDictating(false);
    rec.onend = () => setDictating(false);
    rec.start();
    recognitionRef.current = rec;
    setDictating(true);
  };

  const handleCreateMinute = async () => {
    if (!newTitle.trim()) {
      onToast(l('请输入会议主题', 'Please enter a meeting title'), 'error');
      return;
    }
    setBusyAction('create');
    try {
      const res = await invokePluginAction<{ minute: MeetingMinute }>('official.minutes', 'create_minute', {
        title: newTitle.trim(),
        transcriptText: newTranscript,
        sourceType: dictating ? 'live_mic' : 'transcript',
        autoSummarize: true,
      });
      recognitionRef.current?.stop();
      setDictating(false);
      setCreateOpen(false);
      setNewTitle('');
      setNewTranscript('');
      await loadList(res.result.minute.id);
      setActiveId(res.result.minute.id);
      onToast(l('已生成 AI 结构化会议纪要', 'AI meeting minutes created'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('创建失败', 'Create failed'), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAppendSegment = async () => {
    if (!activeMinute || !appendText.trim()) return;
    try {
      const res = await invokePluginAction<{ minute: MeetingMinute }>('official.minutes', 'append_segment', {
        minuteId: activeMinute.id,
        speaker: appendSpeaker.trim() || bootstrap.principal?.displayName || l('参会人', 'Participant'),
        text: appendText.trim(),
      });
      setActiveMinute(res.result.minute);
      setAppendText('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('追加发言失败', 'Append failed'), 'error');
    }
  };

  const handleResummarize = async () => {
    if (!activeMinute) return;
    setBusyAction('summarize');
    try {
      const res = await invokePluginAction<{ minute: MeetingMinute }>('official.minutes', 'ai_summarize_minute', {
        minuteId: activeMinute.id,
      });
      setActiveMinute(res.result.minute);
      onToast(l('AI 纪要与行动项已更新', 'AI summary & action items refreshed'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('AI 提炼失败', 'AI summarize failed'), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const [owners,setOwners]=useState<Record<string,string>>({});
  const [members,setMembers]=useState<Array<{id:string;displayName:string;username:string;isBot?:boolean}>>([]);
  useEffect(()=>{
    setOwners({});setMembers([]);
    if(!review?.minuteId) return;
    let live=true;
    void invokePluginAction<{users:typeof members}>('official.im','list_candidates',{}).then(res=>{
      if(live) setMembers(res.result.users.filter(u=>!u.isBot));
    }).catch(()=>{});
    return ()=>{live=false};
  },[review?.minuteId,bootstrap.principal?.workspaceId]);
  const pending = activeMinute?.actionItems.filter(item=>!item.dispatchedTaskId) ?? [];
  const selected = review && activeMinute?.id === review.minuteId ? reviewSelection(pending,review.selected) : [];
  const handleDispatchTasks = async () => {
    if (!activeMinute || !selected.length || busyAction) return;
    setBusyAction('dispatch');
    try {
      const res = await invokePluginAction<{ dispatchedCount: number; minute: MeetingMinute }>(
        'official.minutes',
        'dispatch_action_items',
        {
          minuteId: activeMinute.id,
          actionItemIds: selected,
          owners:Object.fromEntries(selected.filter(id=>owners[id]).map(id=>[id,owners[id]])),
        }
      );
      setReview(null);
      setActiveMinute(res.result.minute);
      await loadDetail(activeMinute.id);
      onToast(
        res.result.dispatchedCount > 0
          ? l(`已将 ${res.result.dispatchedCount} 项行动项派发到团队待办`, `Dispatched ${res.result.dispatchedCount} action item(s) to Tasks`)
          : l('所有行动项均已派发完成', 'All action items were already dispatched')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('派发待办失败', 'Dispatch failed'), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportDoc = async () => {
    if (!activeMinute) return;
    setBusyAction('doc');
    try {
      const res = await invokePluginAction<{ doc: { id: string; title: string } }>(
        'official.minutes',
        'export_to_doc',
        { minuteId: activeMinute.id }
      );
      await loadDetail(activeMinute.id);
      onToast(l(`已归档至知识库文档「${res.result.doc.title}」`, `Archived to Docs: "${res.result.doc.title}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('归档文档失败', 'Export to Docs failed'), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleShareChat = async () => {
    if (!activeMinute || !shareChannelId) return;
    setBusyAction('share');
    try {
      await invokePluginAction('official.minutes', 'share_to_chat', {
        minuteId: activeMinute.id,
        channelId: shareChannelId,
      });
      onToast(l('已将纪要摘要卡片发送至群聊', 'Shared meeting summary card to chat'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('分享失败', 'Share failed'), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveMeta = async () => {
    if (!activeMinute || !editTitle.trim()) return;
    setBusyAction('save_meta');
    try {
      const res = await invokePluginAction<{ minute: MeetingMinute }>('official.minutes', 'update_minute', {
        minuteId: activeMinute.id,
        title: editTitle.trim(),
        summary: editSummary,
      });
      if (res.result.minute) {
        setActiveMinute(res.result.minute);
        setMinutes((prev) => prev.map((m) => (m.id === res.result.minute.id ? res.result.minute : m)));
      }
      setEditingMeta(false);
      onToast(l('已更新纪要标题与摘要', 'Updated minute title & summary'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('保存失败', 'Save failed'), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyAction('delete');
    try {
      await invokePluginAction('official.minutes', 'delete_minute', { minuteId: id });
      setConfirmDeleteId(null);
      setActiveId('');
      setActiveMinute(null);
      await loadList();
      onToast(l('已删除会议纪要', 'Minute deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('删除失败', 'Delete failed'), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const speakers = useMemo(() => {
    if (!activeMinute) return [];
    return Array.from(new Set(activeMinute.segments.map((s) => s.speaker)));
  }, [activeMinute]);

  const visibleSegments = useMemo(() => {
    if (!activeMinute) return [];
    if (!speakerFilter) return activeMinute.segments;
    return activeMinute.segments.filter((s) => s.speaker === speakerFilter);
  }, [activeMinute, speakerFilter]);

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row bg-slate-950 text-slate-100">
      {/* Left minutes list */}
      <aside className="w-full md:w-72 shrink-0 border-b md:border-b-0 md:border-r border-slate-800/80 bg-slate-900/50 flex flex-col">
        <div className="flex items-center justify-between px-3.5 py-3 border-b border-slate-800/70">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Mic className="h-4 w-4 text-rose-400" />
            <span>{l('智能会议纪要', 'AI Minutes')}</span>
          </div>
          <button
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" />
            {l('新建', 'New')}
          </button>
        </div>

        <div className="p-2.5 border-b border-slate-800/60">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={l('搜索会议主题或关键词...', 'Search minutes...')}
              className="w-full rounded-lg border border-slate-800 bg-slate-950 pl-8 pr-7 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={l('清空搜索', 'Clear search')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1.5 max-h-48 md:max-h-none">
          {minutes.length === 0 ? (
            <div className="py-8 px-3 text-center text-xs text-slate-500">
              {search.trim()
                ? l('未找到匹配的会议纪要', 'No matching minutes')
                : l('暂无会议纪要，点击「新建」开始记录', 'No minutes yet. Click New to start.')}
            </div>
          ) : (
            minutes.map((m) => (
            <button
              key={m.id}
              onClick={() => {
                setActiveId(m.id);
                setSpeakerFilter('');
              }}
              className={`w-full text-left rounded-xl p-2.5 border transition ${
                activeId === m.id
                  ? 'border-indigo-500/50 bg-indigo-600/20'
                  : 'border-slate-800/70 bg-slate-900/40 hover:bg-slate-800/60'
              }`}
            >
              <div className="text-xs font-semibold text-slate-100 truncate">{localizeText(m.title)}</div>
              <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-400">
                <span className="inline-flex items-center gap-0.5">
                  <Clock className="h-2.5 w-2.5" />
                  {fmtSec(m.durationSec)}
                </span>
                <span>·</span>
                <span>{m.actionItems.length} {l('项待办', 'actions')}</span>
              </div>
              {m.summary && (
                <div className="mt-1 text-[11px] text-slate-400 line-clamp-2 leading-snug">{m.summary}</div>
              )}
            </button>
          ))
          )}
        </div>
      </aside>

      {/* Main detail pane */}
      <main className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {loading ? (
          <div className="flex-1 flex items-center justify-center text-xs text-slate-400 gap-2">
            <RefreshCw className="h-4 w-4 animate-spin" />
            {l('正在加载会议纪要...', 'Loading meeting minutes...')}
          </div>
        ) : !activeMinute ? (
          <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
            {l('选择左侧纪要或点击「新建」开始记录会议', 'Select a minute or click New to start recording')}
          </div>
        ) : (
          <>
            {review?.minuteId === activeMinute.id && (
              <div className="fixed inset-0 z-[90] bg-slate-950/80 flex items-center justify-center p-4">
                <section role="dialog" aria-modal="true" aria-labelledby="review-title" className="w-full max-w-md max-h-[85dvh] overflow-y-auto p-5 rounded-2xl bg-slate-900 border border-slate-700 space-y-4">
                  <h2 id="review-title" className="font-semibold">{l('核对会议行动项','Review meeting actions')}</h2>
                  <p className="text-xs text-amber-200">{l('选中项将进入团队任务，成员可看到任务内容和会议标题。建议负责人不是实际指派。','Team members can see selected tasks and the meeting title. Suggested owners are not automatically assigned.')}</p>
                  {pending.map(item=><div key={item.id} className="space-y-1"><label className="flex gap-3 text-sm items-start cursor-pointer">
                    <input type="checkbox" disabled={!!busyAction} checked={selected.includes(item.id)} onChange={e=>setReview({minuteId:activeMinute.id,selected:e.target.checked?[...selected,item.id]:selected.filter(id=>id!==item.id)})}/>
                    <span className="min-w-0 break-words">{item.title}<small className="block text-slate-400">{[item.assigneeName,item.dueDate,item.priority].filter(Boolean).join(' · ')}</small></span>
                  </label>
                    <select aria-label={l('确认负责人','Assign owner')} disabled={!!busyAction || !selected.includes(item.id)} value={owners[item.id]||''}
                      onChange={e=>setOwners({...owners,[item.id]:e.target.value})} className="text-xs bg-slate-800 text-white rounded-lg p-2 w-full">
                      <option value="">{l('暂不指派','Unassigned')}</option>
                      {members.map(m=><option key={m.id} value={m.id}>{m.displayName} (@{m.username})</option>)}
                    </select>
                  </div>)}
                  <div className="flex gap-3 justify-end text-sm">
                    <button type="button" disabled={!!busyAction} onClick={()=>setReview(null)}>{l('取消','Cancel')}</button>
                    <button type="button" className="bg-indigo-600 rounded-xl px-4 py-2 disabled:opacity-50" disabled={!selected.length || !!busyAction} onClick={()=>void handleDispatchTasks()}>{l('确认派发','Create tasks')} ({selected.length})</button>
                  </div>
                </section>
              </div>
            )}
            {/* Top action bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-800/80 bg-slate-900/35">
              <div className="min-w-0 flex-1">
                {editingMeta ? (
                  <div className="flex items-center gap-2">
                    <input
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="flex-1 max-w-md rounded-lg border border-indigo-500/60 bg-slate-950 px-2.5 py-1 text-sm font-semibold text-white focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={busyAction === 'save_meta' || !editTitle.trim()}
                      onClick={() => void handleSaveMeta()}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1 text-xs text-white cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" /> {l('保存', 'Save')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingMeta(false)}
                      className="rounded-lg border border-slate-700 px-2 py-1 text-xs text-slate-300 cursor-pointer"
                    >
                      {l('取消', 'Cancel')}
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 min-w-0">
                    <h1 className="text-sm font-semibold text-white truncate">{localizeText(activeMinute.title)}</h1>
                    <button
                      type="button"
                      onClick={() => {
                        setEditTitle(activeMinute.title);
                        setEditSummary(activeMinute.summary);
                        setEditingMeta(true);
                      }}
                      title={l('编辑标题与摘要', 'Edit title & summary')}
                      className="p-1 rounded-md text-slate-400 hover:text-indigo-300 hover:bg-slate-800 cursor-pointer shrink-0"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-1.5 mt-1">
                  <span className="text-[11px] text-slate-400">
                    {localizeText(activeMinute.createdByName)} · {new Date(activeMinute.createdAt).toLocaleString()}
                  </span>
                  {activeMinute.keywords.map((kw) => (
                    <span
                      key={kw}
                      className="rounded-full bg-indigo-500/15 border border-indigo-500/30 px-2 py-0.5 text-[10px] text-indigo-300"
                    >
                      #{kw}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  onClick={() => void handleResummarize()}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-600/20 px-2.5 py-1.5 text-xs text-violet-200 hover:bg-violet-600/30"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {busyAction === 'summarize' ? l('提炼中...', 'Summarizing...') : l('AI 重提炼', 'AI Refresh')}
                </button>
                <button
                  onClick={() => setReview({minuteId:activeMinute.id,selected:pending.map(item=>item.id)})}
                  disabled={busyAction !== null || !pending.length}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                  {l('审核并派发', 'Review tasks')} ({pending.length})
                </button>
                <button
                  onClick={() => void handleExportDoc()}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  <FileText className="h-3.5 w-3.5 text-sky-400" />
                  {l('存为文档', 'Save Doc')}
                </button>
                {channels.length > 0 && (
                  <div className="flex items-center gap-1">
                    <select
                      value={shareChannelId}
                      onChange={(e) => setShareChannelId(e.target.value)}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200 max-w-[120px]"
                    >
                      {channels.map((c) => (
                        <option key={c.id} value={c.id}>
                          #{localizeText(c.name)}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => void handleShareChat()}
                      disabled={busyAction !== null}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs text-white hover:bg-indigo-500"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {l('发群', 'Share')}
                    </button>
                  </div>
                )}
                <button
                  onClick={() => setConfirmDeleteId(activeMinute.id)}
                  className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                  title={l('删除纪要', 'Delete')}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Split body: Left AI Summary + Action Items | Right Speaker Transcript */}
            <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
              {/* Left 7 cols: Structured AI Summary */}
              <div className="lg:col-span-7 overflow-y-auto p-4 space-y-4 border-b lg:border-b-0 lg:border-r border-slate-800/80">
                {/* Summary */}
                <section className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-300">
                      <Sparkles className="h-3.5 w-3.5" />
                      {l('AI 核心摘要', 'Executive Summary')}
                    </div>
                    {!editingMeta && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditTitle(activeMinute.title);
                          setEditSummary(activeMinute.summary);
                          setEditingMeta(true);
                        }}
                        className="text-[11px] text-indigo-300/80 hover:text-indigo-200 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Pencil className="h-3 w-3" /> {l('编辑', 'Edit')}
                      </button>
                    )}
                  </div>
                  {editingMeta ? (
                    <textarea
                      rows={3}
                      value={editSummary}
                      onChange={(e) => setEditSummary(e.target.value)}
                      className="w-full rounded-lg border border-indigo-500/40 bg-slate-950 p-2.5 text-xs leading-relaxed text-slate-100 focus:outline-none"
                    />
                  ) : (
                    <p className="text-xs leading-relaxed text-slate-200 whitespace-pre-wrap">{activeMinute.summary || '—'}</p>
                  )}
                </section>

                {/* Chapters Timeline */}
                {activeMinute.chapters.length > 0 && (
                  <section className="rounded-xl border border-slate-800 bg-slate-900/45 p-3.5 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-300">
                      <Bookmark className="h-3.5 w-3.5" />
                      {l('议题章节时间轴', 'Chapters Timeline')} ({activeMinute.chapters.length})
                    </div>
                    <div className="space-y-1.5">
                      {activeMinute.chapters.map((ch, idx) => (
                        <div
                          key={`${ch.startSec}-${idx}`}
                          className="flex items-start gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2"
                        >
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 shrink-0 mt-0.5">
                            {fmtSec(ch.startSec)}
                          </span>
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-slate-100">{ch.title}</div>
                            {ch.summary && (
                              <div className="text-[11px] text-slate-400 leading-snug mt-0.5">{ch.summary}</div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Decisions & Risks */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <section className="rounded-xl border border-emerald-500/25 bg-emerald-950/15 p-3.5 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {l('关键决议', 'Key Decisions')} ({activeMinute.decisions.length})
                    </div>
                    {activeMinute.decisions.length === 0 ? (
                      <div className="text-[11px] text-slate-500">{l('暂无显式决议', 'No explicit decisions')}</div>
                    ) : (
                      <ul className="space-y-1.5 text-xs text-slate-200">
                        {activeMinute.decisions.map((d, i) => (
                          <li key={i} className="leading-snug">• {d}</li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section className="rounded-xl border border-amber-500/25 bg-amber-950/15 p-3.5 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {l('风险与阻塞', 'Risks & Blockers')} ({activeMinute.risks.length})
                    </div>
                    {activeMinute.risks.length === 0 ? (
                      <div className="text-[11px] text-slate-500">{l('暂无明显风险', 'No blockers detected')}</div>
                    ) : (
                      <ul className="space-y-1.5 text-xs text-slate-200">
                        {activeMinute.risks.map((r, i) => (
                          <li key={i} className="leading-snug">• {r}</li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>

                {/* Action Items */}
                <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                      <CheckSquare className="h-3.5 w-3.5 text-emerald-400" />
                      {l('提取行动项', 'Action Items')} ({activeMinute.actionItems.length})
                    </div>
                  </div>
                  {activeMinute.actionItems.length === 0 ? (
                    <div className="text-xs text-slate-500">{l('暂未识别到行动项', 'No action items extracted')}</div>
                  ) : (
                    <div className="space-y-2">
                      {activeMinute.actionItems.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/75 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-slate-100">{item.title}</div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {item.assigneeName ? `${item.assigneeId ? l('负责人','Owner') : l('建议负责人','Suggested owner')}: ${item.assigneeName}` : ''}
                              {item.dueDate ? ` · ${item.dueDate}` : ''}
                            </div>
                          </div>
                          {item.dispatchedTaskId ? (
                            <button
                              onClick={() => onNavigate(`/tasks?task=${encodeURIComponent(item.dispatchedTaskId!)}`)}
                              className="shrink-0 rounded-md bg-emerald-500/20 border border-emerald-500/35 px-2 py-1 text-[11px] text-emerald-300"
                            >
                              {item.taskStatus === 'done' ? l('✓ 已完成','✓ Done') : item.taskStatus === 'in_progress' ? l('进行中','In progress') : item.taskStatus === 'todo' ? l('待处理','To do') : l('查看任务','Open task')}
                            </button>
                          ) : (
                            <button
                              disabled={!!busyAction} onClick={() => setReview({minuteId:activeMinute.id,selected:[item.id]})}
                              className="shrink-0 rounded-md bg-indigo-600/80 hover:bg-indigo-500 px-2.5 py-1 text-[11px] text-white"
                            >
                              {l('派发待办', 'Send Task')}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Protocol v2 Linked Entities */}
                <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-3.5 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                    <Link2 className="h-3.5 w-3.5 text-indigo-400" />
                    {l('关联任务 / 文档 / 日程', 'Linked Workspace Assets')} ({linkedEntities.length})
                  </div>
                  {linkedEntities.length === 0 ? (
                    <div className="text-[11px] text-slate-500">
                      {l('点击上方「审核并派发」或「存为文档」自动建立跨插件溯源链接', 'Review & dispatch tasks or save to Docs to build Protocol v2 links')}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {linkedEntities.map((lk) => (
                        <button
                          key={lk.id}
                          onClick={() => lk.preview?.route && onNavigate(lk.preview.route)}
                          className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-left text-xs text-indigo-200 hover:border-indigo-400"
                        >
                          {lk.preview?.title ? localizeText(lk.preview.title) : lk.relation}
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              {/* Right 5 cols: Speaker Transcript Timeline */}
              <div className="lg:col-span-5 flex flex-col min-h-0 overflow-hidden bg-slate-900/25">
                <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-800/70">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                    <Users className="h-3.5 w-3.5 text-sky-400" />
                    {l('发言逐字稿', 'Transcript')} ({visibleSegments.length})
                  </div>
                  <select
                    value={speakerFilter}
                    onChange={(e) => setSpeakerFilter(e.target.value)}
                    className="rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-300"
                  >
                    <option value="">{l('全部发言人', 'All Speakers')}</option>
                    {speakers.map((sp) => (
                      <option key={sp} value={sp}>
                        {sp}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
                  {visibleSegments.map((seg) => (
                    <div
                      key={seg.id}
                      className="rounded-xl border border-slate-800/80 bg-slate-950/70 p-2.5 space-y-1"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-sky-300">{seg.speaker}</span>
                        <span className="font-mono text-slate-500">{fmtSec(seg.startSec)}</span>
                      </div>
                      <p className="text-xs text-slate-200 leading-relaxed">{seg.text}</p>
                    </div>
                  ))}
                </div>

                {/* Live append speaker segment */}
                <div className="p-3 border-t border-slate-800 bg-slate-900/70 space-y-2">
                  <div className="flex gap-2">
                    <input
                      value={appendSpeaker}
                      onChange={(e) => setAppendSpeaker(e.target.value)}
                      placeholder={l('发言人', 'Speaker')}
                      className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100"
                    />
                    <input
                      value={appendText}
                      onChange={(e) => setAppendText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleAppendSegment();
                      }}
                      placeholder={l('补充一句发言记录，回车写入...', 'Append transcript note...')}
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                    <button
                      onClick={() => void handleAppendSegment()}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                    >
                      {l('追加', 'Add')}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </main>

      {/* Create Minute Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
          <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{l('新建智能会议纪要', 'New AI Meeting Minute')}</h3>
              <button onClick={() => setCreateOpen(false)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder={l('会议主题，例如：v0.1.8 版本评审会', 'Meeting title...')}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-300">
                  {l('逐字稿内容（支持“发言人: 内容”格式，或点击右侧实时语音听写）', 'Transcript (Speaker: text per line, or live mic)')}
                </span>
                <button
                  onClick={toggleLiveDictation}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium ${
                    dictating
                      ? 'bg-rose-600 text-white animate-pulse'
                      : 'border border-slate-700 bg-slate-950 text-slate-200 hover:border-rose-400'
                  }`}
                >
                  {dictating ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5 text-rose-400" />}
                  {dictating ? l('停止听写', 'Stop Mic') : l('实时语音听写', 'Live Dictation')}
                </button>
              </div>
              <textarea
                rows={8}
                value={newTranscript}
                onChange={(e) => setNewTranscript(e.target.value)}
                placeholder={l(
                  '00:10 张三: 确认本周五发布新版本。\n00:45 李四: 风险是接口兼容性，我负责明天前完成回归测试。',
                  '00:10 Alice: We agreed to launch on Friday.\n00:45 Bob: I will follow up on regression tests tomorrow.'
                )}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs text-slate-100 leading-relaxed"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setCreateOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                onClick={() => void handleCreateMinute()}
                disabled={busyAction === 'create'}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                {busyAction === 'create' ? l('AI 提炼中...', 'Generating...') : l('生成 AI 纪要', 'Generate Minutes')}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteId)}
        title={l('删除这份会议纪要？', 'Delete this meeting minute?')}
        description={
          activeMinute
            ? l(
                `纪要「${localizeText(activeMinute.title)}」删除后无法恢复（已派发至待办的任务不会被删除）。`,
                `"${localizeText(activeMinute.title)}" will be permanently deleted (tasks already dispatched will be preserved).`
              )
            : ''
        }
        confirmLabel={l('确认删除', 'Delete')}
        tone="danger"
        busy={busyAction === 'delete'}
        onCancel={() => setConfirmDeleteId(null)}
        onConfirm={() => {
          if (confirmDeleteId) void handleDelete(confirmDeleteId);
        }}
      />
    </div>
  );
}
