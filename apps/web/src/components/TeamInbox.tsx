import { readOtherSites, enterOtherSite, type OtherSite } from '../lib/inbox';
import { getActiveServerId, listServerProfiles, setActiveServerId } from '../lib/server-connection';
import { useEffect, useState, useRef } from 'react';
import { apiRequest, switchWorkspaceApi, type BootstrapData } from '../api';
import { useI18n } from '../i18n';
import { notificationTarget, visibleUnread, type TeamUnread } from '../lib/inbox';

interface Props {
  alerts: ReturnType<typeof import('../lib/useSiteAlerts').useSiteAlerts>;
  bootstrap: BootstrapData;
  inCall: boolean;
  enter: (route: string, newWorkspace?: string, siteChanged?: boolean) => void;
}

export function TeamInbox({bootstrap, inCall, enter, alerts}: Props) {
  const {l} = useI18n();
  const actor = bootstrap.principal!;
  const teams = bootstrap.workspaces;
  const [otherSites,setOtherSites] = useState<OtherSite[]>([]);
  const [includeOthers,setIncludeOthers] = useState(false);
  const activeId=getActiveServerId();
  const watched = JSON.stringify(alerts.options.filter(p=>p.mode!=='off').map(p=>p.id));
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[]);
  useEffect(()=>{
    if(!includeOthers || !activeId) {setOtherSites([]);return;}
    let live=true;
    let timer:number|undefined;
    async function read(){
      const results=await readOtherSites(listServerProfiles().filter(p=>!JSON.parse(watched).includes(p.id)),activeId!);
      if(!live || activeId!==getActiveServerId()) return;
      setOtherSites(results);
      timer=window.setTimeout(read,30000);
    }
    void read();
    return ()=>{live=false;window.clearTimeout(timer)};
  },[activeId,includeOthers,watched]);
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
  async function remote(site:OtherSite,row:TeamUnread){
    if(inCall) return setError(l('请先结束通话。','Finish your call first.'));
    if(!window.confirm(l(`切换到 ${site.origin} 的「${row.workspaceName}」？`, `Switch to ${row.workspaceName} on ${site.origin}?`)))return;
    setBusy(true);setError('');
    try {
      const profile=await enterOtherSite(listServerProfiles(),site,row.workspaceId);
      if(!mounted.current || getActiveServerId()!==activeId) return;
      if(!listServerProfiles().some(p=>p.id===profile.id && p.token===profile.token && p.url===profile.url)) throw new Error();
      setActiveServerId(profile.id);
      if(getActiveServerId()!==profile.id) throw new Error();
      enter(notificationTarget('/im',row.channelId),row.workspaceId,true);
    } catch { setError(l('站点或账号发生变化，请重新登录。','Site or account changed. Sign in again.')); }
    finally {setBusy(false)}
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
    {activeId && listServerProfiles().some(p=>p.id!==activeId && p.token && p.url.startsWith('https://')) &&
      <label className="flex items-center gap-2 text-xs text-slate-300 py-1">
        <input type="checkbox" checked={includeOthers} disabled={busy} onChange={e=>setIncludeOthers(e.target.checked)}/>
        {l('同时查看其他已登录站点（仅本次打开）','Include other signed-in sites for this view')}
      </label>}
    {alerts.options.length>0 && <details className="rounded-lg border border-slate-700 p-2 text-xs text-slate-300">
      <summary className="cursor-pointer">{l('其他站点提醒','Other site alerts')} · {alerts.count}</summary>
      <p className="my-2 text-slate-400">{l('仅限当前登录期间。面板关闭后仍接收未读数；切换站点、刷新或退出后重置。','While signed in, counts update even with Inbox closed. Resets on reload, switching sites or logout.')}</p>
      {alerts.options.map(p=><label key={p.id} className="flex items-center justify-between gap-1 py-1">
        <span className="truncate">{new URL(p.origin).host}</span>
        <select disabled={busy} className="bg-slate-800 p-2 rounded-lg" value={p.mode} onChange={e=>alerts.setMode(p.id,e.target.value as typeof p.mode)}>
          <option value="off">{l('关闭','Off')}</option><option value="badge">{l('仅角标','Badge only')}</option>
          <option value="alert">{l('角标和应用内提示','Badge and in-app alert')}</option>
        </select>
      </label>)}
    </details>}
    {[...alerts.sites,...(includeOthers?otherSites.filter(s=>!alerts.sites.some(a=>a.id===s.id)):[])].map(site=><div key={site.id} className="rounded-lg border border-slate-700 p-2 text-xs space-y-2">
      <div className="text-indigo-300 break-all">{site.origin}</div>
      <p className="text-slate-400">{site.state==='expired'?l('登录已过期','Session expired'):site.state==='offline'?l('暂不可用或版本过旧','Unavailable or outdated'):site.partial?l('部分团队不可用','Some teams unavailable'):!site.items.length?l('没有未读会话','No unread chats'):''}</p>
      {site.items.map(row=><button type="button" key={JSON.stringify([row.workspaceId,row.channelId])} disabled={busy} onClick={()=>void remote(site,row)} className="flex gap-2 w-full p-2 bg-slate-800 rounded-lg text-left">
        <span className="truncate flex-1 text-slate-200">{row.workspaceName} · {row.name}</span><span className="text-rose-300">{row.unreadCount}</span>
      </button>)}
    </div>)}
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
