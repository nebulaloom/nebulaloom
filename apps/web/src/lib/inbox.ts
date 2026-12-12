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
  state:'online'|'expired'|'offline'; items:TeamUnread[]; partial:boolean;
}
function profileOrigin(profile:Profile) {
  try {
    const url=new URL(profile.url);
    if(!profile.token || url.origin!==profile.url.replace(/\/$/,'') || url.protocol!=='https:') return '';
    return url.origin;
  } catch {return '';}
}
function siteRequest(token:string):RequestInit {
  return {headers:{Authorization:`Bearer ${token}`},credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)};
}
export async function readOtherSites(profiles:Profile[], activeId:string, request:typeof fetch=fetch):Promise<OtherSite[]> {
  const others=profiles.filter(p=>p.id!==activeId && profileOrigin(p));
  return Promise.all(others.map(async(p):Promise<OtherSite>=>{
    const origin=profileOrigin(p);
    const site:OtherSite={id:p.id,origin,userId:'',state:'offline',items:[],partial:false};
    try {
      const res=await request(origin+'/api/inbox/unread',siteRequest(p.token!));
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
      return {...site,userId:data.userId,state:'online',partial:!!data.partial,items};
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
