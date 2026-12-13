export type InboxFilter = 'all' | 'unread' | 'mentions' | 'apps';

export function notificationTarget(route: string, channelId: unknown) {
  return route === '/im' && typeof channelId === 'string' && channelId.trim()
    ? `/im?channel=${encodeURIComponent(channelId)}` : route;
}

export function filterInbox<T extends {read: boolean; topic: string; mentioned?: boolean}>(items: T[], filter: InboxFilter) {
  return items.filter(item => {
    switch (filter) {
      case 'unread': return !item.read;
      case 'mentions': return item.mentioned === true;
      case 'apps': return !item.topic.startsWith('im.');
      default: return true;
    }
  });
}

export function mentionsMe(values: unknown, self: {id: string; username: string; displayName: string}) {
  if (!Array.isArray(values)) return false;
  const names = new Set([self.id, self.username, self.displayName].filter(Boolean).map(name => name.toLowerCase()));
  return values.some(value => typeof value === 'string' && names.has(value.toLowerCase()));
}

export interface TeamUnread {
  workspaceId: string;
  workspaceName: string;
  channelId: string;
  name: string;
  type: 'direct' | 'group';
  unreadCount: number;
  latest: string;
}

export function visibleUnread<T extends Pick<TeamUnread, 'workspaceId'|'channelId'|'unreadCount'>>(
  response: { userId: string; items: T[] }, userId: string, memberships: string[]
): T[] {
  if (!userId || response.userId !== userId || !Array.isArray(response.items)) return [];
  const allowed = new Set(memberships);
  return response.items.filter(item => allowed.has(item.workspaceId) && item.channelId && item.unreadCount > 0);
}

type Profile = import('./server-connection').ServerProfile;
export interface OtherSite {
  id:string; origin:string; userId:string;
  watch?:boolean; state:'online'|'expired'|'offline'; items:TeamUnread[]; partial:boolean;
}
export function profileOrigin(profile:Profile) {
  try {
    const url=new URL(profile.url);
    if(!profile.token || url.origin!==profile.url.replace(/\/$/,'') || url.protocol!=='https:') return '';
    return url.origin;
  } catch {return '';}
}
function siteRequest(token:string):RequestInit {
  return {headers:{Authorization:`Bearer ${token}`},credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)};
}
export async function readOtherSites(profiles:Profile[], activeId:string, request:typeof fetch=fetch, watch=false, cancel?:AbortSignal):Promise<OtherSite[]> {
  const others=profiles.filter(p=>p.id!==activeId && profileOrigin(p));
  return Promise.all(others.map(async(p):Promise<OtherSite>=>{
    const origin=profileOrigin(p);
    const site:OtherSite={id:p.id,origin,userId:'',state:'offline',items:[],partial:false};
    try {
      const options=siteRequest(p.token!);
      const timeout=new AbortController();
      const abort=()=>timeout.abort();
      const timer=setTimeout(abort,watch?27000:8000);
      cancel?.addEventListener('abort',abort,{once:true});
      try {
      const res=await request(origin+'/api/inbox/unread'+(watch?'?waitMs=20000':''),{...options,signal:timeout.signal});
      if(res.status===401) return {...site,state:'expired'};
      if(!res.ok) return site;
      const data=await res.json();
      if(typeof data?.userId!=='string'||!data.userId||!Array.isArray(data.items)) return site;
      const items:TeamUnread[]=[];
      for(const row of data.items){
        const {workspaceId,workspaceName,channelId,name,type,unreadCount,latest}=row;
        if(![workspaceId,workspaceName,channelId,name,latest].every(x=>typeof x==='string') || !workspaceId || !channelId ||
            !Number.isSafeInteger(unreadCount)||unreadCount<1||!['group','direct'].includes(type)) continue;
        items.push({workspaceId,workspaceName,channelId,name,type,unreadCount,latest});
      }
      return {...site,userId:data.userId,state:'online',partial:!!data.partial,items,watch:data.watch===true};
      } finally {clearTimeout(timer);cancel?.removeEventListener('abort',abort)}
    } catch {return site;}
  }));
}
export async function enterOtherSite(profiles:Profile[],site:Pick<OtherSite,'id'|'origin'|'userId'>,workspaceId:string,request:typeof fetch=fetch){
  const p=profiles.find(x=>x.id===site.id);
  if(!p||!site.origin||profileOrigin(p)!==site.origin||!site.userId)throw new Error('Site changed');
  const check=await request(site.origin+'/api/inbox/unread',siteRequest(p.token!));
  if(!check.ok || (await check.json()).userId!==site.userId)throw new Error('Session changed');
  const res=await request(site.origin+'/api/workspaces/'+encodeURIComponent(workspaceId)+'/switch',{
    ...siteRequest(p.token!),method:'POST',
  });
  const data=await res.json();
  if(!res.ok||data?.principal?.id!==site.userId||data.principal.workspaceId!==workspaceId)throw new Error('Access changed');
  return p;
}

export function backgroundCount(sites: Array<Pick<OtherSite,'id'|'state'> & {items: Pick<TeamUnread,'unreadCount'>[]}>,activeId:string|null) {
  return sites.reduce((total,site)=>site.id===activeId || site.state!=='online' ? total :
    total+site.items.reduce((n,row)=>n+row.unreadCount,0),0);
}

export async function watchSite(profile:Profile,signal:AbortSignal,update:(site:OtherSite)=>void,request:typeof fetch=fetch) {
  let wait=false, failures=0, previousUser='';
  while(!signal.aborted){
    const start=Date.now();
    const [site]=await readOtherSites([profile],'',request,wait,signal);
    if(signal.aborted || !site)return;
    if(previousUser && site.userId && previousUser!==site.userId){
      update({...site,state:'expired',items:[]});return;
    }
    update(site);
    if(site.state==='expired')return;
    if(site.userId)previousUser=site.userId;
    failures=site.state==='offline'?failures+1:0;
    const delay=failures?Math.min(60000,2000*2**Math.min(5,failures)):
      !site.watch?30000:wait?Math.max(0,1000-(Date.now()-start)):0;
    wait=!!site.watch;
    if(delay && !signal.aborted)await new Promise<void>(resolve=>{
      const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve()};
      const timer=setTimeout(done,delay);signal.addEventListener('abort',done,{once:true});
    });
  }
}
