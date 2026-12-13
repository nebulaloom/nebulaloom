import {it,expect,vi} from 'vitest';
import * as inbox from '../apps/web/src/lib/inbox';
const profiles=['home','a','b','offline'].map(id=>({id,name:id,url:`https://${id}.test`,token:`secret-${id}`}));
it('aggregates independent sessions, never sends cookies, never forwards a token or returns message bodies',async()=>{
 const request=vi.fn(async(url:string,init:RequestInit)=>{
  const id=new URL(url).hostname.split('.')[0];
  expect(init.credentials).toBe('omit');expect(init.redirect).toBe('error');expect(init.headers).toEqual({Authorization:`Bearer secret-${id}`});
  if(id==='offline')return new Response('',{status:401});
  return Response.json({userId:'same',items:[{workspaceId:'same',channelId:'c',workspaceName:'W',name:'General',type:'group',latest:'2026-12-01',unreadCount:3,body:'do-not-store'}]});
 });
 const result=await inbox.readOtherSites([...profiles,{...profiles[1],id:'bad',url:'http://bad.test'},{...profiles[2],id:'none',token:''}],'home',request);
 expect(request).toHaveBeenCalledTimes(3);expect(result.map(s=>s.id)).toEqual(['a','b','offline']);
 expect(result[0].items[0].unreadCount).toBe(3);expect(result[2].state).toBe('expired');
 expect(JSON.stringify(result)).not.toMatch(/secret-|do-not-store/);
});
it('does not enter a replaced session or switch to an unconfirmed workspace',async()=>{
 const request=vi.fn(async()=>Response.json({principal:{id:'different',workspaceId:'w'}}));
 const target={id:'a',origin:'https://a.test',userId:'same'};
 await expect(inbox.enterOtherSite(profiles,{...target,origin:'https://other.test'},'w',request)).rejects.toThrow();
 expect(request).not.toHaveBeenCalled();
 await expect(inbox.enterOtherSite(profiles,target,'w',request)).rejects.toThrow();
});
it('counts watched sessions only, isolates expired accounts and excludes the active server',()=>{
 const a={id:'a',userId:'u',origin:'https://a.test',state:'online' as const,partial:false,items:[{unreadCount:3}]};
 expect(inbox.backgroundCount([a,{...a,id:'b',state:'expired'},{...a,id:'home'}],'home')).toBe(3);
});
it('uses bounded authenticated long polling and cancels it when the user disables a site',async()=>{
 const controller=new AbortController();let calls=0;
 const request=vi.fn(async(url:string,init:RequestInit)=>{
   calls++;expect(init.credentials).toBe('omit');expect(init.redirect).toBe('error');
   if(calls===1)return Response.json({userId:'u',watch:true,items:[]});
   expect(url).toBe('https://a.test/api/inbox/unread?waitMs=20000');
   return new Promise<Response>((_,reject)=>init.signal!.addEventListener('abort',()=>reject(new Error('abort'))));
 });
 const update=vi.fn();const done=inbox.watchSite(profiles[1],controller.signal,update,request);
 await vi.waitFor(()=>expect(calls).toBe(2));controller.abort();await done;expect(update).toHaveBeenCalledTimes(1);
});
it('stops on unauthorized responses without touching the active login',async()=>{
 const update=vi.fn();const request=vi.fn(async()=>new Response('',{status:401}));
 await inbox.watchSite(profiles[1],new AbortController().signal,update,request);
 expect(update).toHaveBeenCalledWith(expect.objectContaining({state:'expired',items:[]}));expect(request).toHaveBeenCalledTimes(1);
});
