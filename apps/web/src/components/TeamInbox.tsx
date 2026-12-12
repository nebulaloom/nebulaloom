import { useEffect, useState } from 'react';
import { apiRequest, switchWorkspaceApi, type BootstrapData } from '../api';
import { useI18n } from '../i18n';
import { notificationTarget, visibleUnread, type TeamUnread } from '../lib/inbox';

interface Props {
  bootstrap: BootstrapData;
  inCall: boolean;
  enter: (route: string, newWorkspace?: string) => void;
}

export function TeamInbox({bootstrap, inCall, enter}: Props) {
  const {l} = useI18n();
  const actor = bootstrap.principal!;
  const teams = bootstrap.workspaces;
  const [selection,setSelection] = useState('');
  const [result,setResult] = useState<{ userId: string; items: TeamUnread[]; partial: boolean }>();
  const [failed,setFailed] = useState(false);
  const [refresh,setRefresh] = useState(0);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const read = async () => {
      try {
        const data = await apiRequest<NonNullable<typeof result>>('/api/inbox/unread');
        if (!active) return;
        if (data?.userId !== actor.id || !Array.isArray(data.items)) throw new Error();
        setResult(data);
        setFailed(false);
      } catch {
        if (active) { setFailed(true); setResult(undefined); }
      } finally {
        if (active) timer = window.setTimeout(read, 30000);
      }
    };
    void read();
    return () => { active = false; window.clearTimeout(timer); };
  }, [actor.id, refresh]);
  const rows = result ? visibleUnread(result, actor.id, teams.map(t => t.id)) : [];
  const filtered = rows.filter(r => !selection || r.workspaceId === selection);
  async function open(row: TeamUnread) {
    const route = notificationTarget('/im',row.channelId);
    if (row.workspaceId === actor.workspaceId) return enter(route);
    if (inCall) return setError(l('通话结束后再切换团队。','Finish the call before switching teams.'));
    setBusy(true);
    setError('');
    try {
      const {principal} = await switchWorkspaceApi(row.workspaceId);
      if (principal.id !== actor.id || principal.workspaceId !== row.workspaceId) throw new Error();
      enter(route, row.workspaceId);
    } catch { setError(l('无法进入，请刷新或检查团队权限。','Unable to enter. Refresh or check team access.')); }
    finally { setBusy(false); }
  }
  return <section className="space-y-2 border-b border-slate-700 pb-3">
    <div className="flex items-center gap-2 text-xs">
      <select aria-label={l('按团队筛选','Filter teams')} value={selection} onChange={e=>setSelection(e.target.value)}
        className="min-w-0 flex-1 rounded-lg bg-slate-800 p-2 text-white">
        <option value="">{l('本站所有团队','All teams on this site')}</option>
        {teams.map(team=><option key={team.id} value={team.id}>{team.name}</option>)}
      </select>
      <button type="button" className="px-2 py-2 text-indigo-300" onClick={()=>setRefresh(x=>x+1)}>{l('刷新','Refresh')}</button>
    </div>
    <div aria-live="polite" className="text-xs text-slate-400">
      {failed ? l('无法获取团队未读，请检查网络和服务器版本。','Team inbox unavailable. Check connection and server version.') : !result ? l('正在读取…','Loading…') : result.partial ? l('部分团队暂不可用。','Some teams are unavailable.') : !filtered.length ? l('没有未读会话','No unread chats') : l('选择会话将进入对应团队','Opening a chat switches to its team')}
    </div>
    {error && <p role="alert" className="text-xs text-amber-300">{error}</p>}
    {filtered.map(row=><button type="button" key={JSON.stringify([row.workspaceId,row.channelId])} disabled={busy} onClick={()=>void open(row)}
      className="flex w-full items-center gap-2 p-3 rounded-xl bg-indigo-950/40 text-left hover:bg-indigo-900/50 disabled:opacity-50">
      <span className="min-w-0 flex-1"><span className="block truncate text-xs text-indigo-300">{row.workspaceName}</span>
        <span className="block truncate text-sm text-white">{row.name || l('私聊','Direct message')}</span></span>
      <span className="rounded-full bg-rose-500 px-2 text-xs text-white">{row.unreadCount}</span>
    </button>)}
  </section>;
}
