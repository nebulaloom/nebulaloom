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
