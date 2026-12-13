import {useEffect,useRef,useState} from 'react';
import {backgroundCount, profileOrigin, watchSite, type OtherSite} from './inbox';
import {getActiveServerId,listServerProfiles} from './server-connection';

type Mode='off'|'badge'|'alert';
type Policy={id:string;origin:string;mode:Mode;token:string};
export function useSiteAlerts(user:string|undefined,notify:()=>void){
  const active=getActiveServerId();
  const scope=user && active ? JSON.stringify([active,user]):'';
  const [policies,setPolicies]=useState<{scope:string;values:Policy[]}>({scope:'',values:[]});
  const [snapshots,setSnapshots]=useState<OtherSite[]>([]);
  const callback=useRef(notify);callback.current=notify;
  const previous=useRef(new Map<string,number>());
  const values=scope && policies.scope===scope ? policies.values:[];
  const options=listServerProfiles().filter(p=>scope && p.id!==active && profileOrigin(p)).map(p=>({
    id:p.id,origin:profileOrigin(p),mode:values.find(x=>x.id===p.id && x.origin===profileOrigin(p)&&x.token===p.token)?.mode ?? 'off',
  }));
  function reset(){setPolicies({scope:'',values:[]});setSnapshots([]);previous.current.clear()}
  function setMode(id:string,mode:Mode){
    const p=listServerProfiles().find(x=>x.id===id);
    if(!p?.token || !profileOrigin(p) || p.id===active)return;
    const next=values.filter(v=>v.id!==id);
    if(mode!=='off')next.push({id,origin:profileOrigin(p),token:p.token,mode});
    previous.current.delete(id);
    setSnapshots(old=>old.filter(x=>x.id!==id));
    setPolicies({scope,values:next});
  }
  useEffect(()=>{
    if(!scope || scope!==policies.scope){if(policies.values.length)reset();return;}
    const ctrl=new AbortController();
    const changed=()=>{ctrl.abort();reset()};
    const storage=(e:StorageEvent)=>{if(!e.key||e.key.startsWith('nebulaloom_server_profiles')||e.key.startsWith('nebulaloom_active_server'))changed()};
    window.addEventListener('storage',storage);
    for(const p of policies.values){
      const current=()=>getActiveServerId()===active && listServerProfiles().some(x=>x.id===p.id && x.token===p.token && profileOrigin(x)===p.origin);
      if(!current())continue;
      void watchSite({id:p.id,name:p.origin,url:p.origin,token:p.token},ctrl.signal,site=>{
        if(ctrl.signal.aborted)return;
        if(!current()){changed();return;}
        setSnapshots(old=>[...old.filter(x=>x.id!==site.id),site]);
        const count=backgroundCount([site],active);
        const before=previous.current.get(site.id);
        if(site.state==='online'){
          previous.current.set(site.id,count);
          if(p.mode==='alert' && before!==undefined && count>before)callback.current();
        }
      });
    }
    return ()=>{ctrl.abort();window.removeEventListener('storage',storage)};
  },[policies,scope,active]);
  const sites=snapshots.filter(s=>options.some(p=>p.mode!=='off'&&p.id===s.id&&p.origin===s.origin));
  return {options,sites,setMode,reset,count:backgroundCount(sites,active)};
}
