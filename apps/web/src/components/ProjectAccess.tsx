import {useState,useEffect} from 'react';
import {invokePluginAction} from '../api';
import {useI18n} from '../i18n';

type Grant={id:string;name:string;handle:string;accessLevel:string;expiresAt:string;docIds:string[]};
export function ProjectAccess({docId,documents,contacts}:{docId:string;documents:{id:string;title:string}[];contacts:{peerHandle:string;isRemote:boolean}[]}){
  const {l}=useI18n();
  const [name,setName]=useState('');
  const [handle,setHandle]=useState('');
  const [hours,setHours]=useState(168);
  const [edit,setEdit]=useState(false);
  const [ids,setIds]=useState([docId]);
  const [grants,setGrants]=useState<Grant[]>([]);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    let live=true;
    void invokePluginAction<{projects:Grant[]}>('official.docs','list_project_access',{docId})
      .then(r=>{if(live)setGrants(r.result.projects)})
      .catch(()=>{if(live)setNotice(l('无法读取授权，请重新打开。','Unable to load grants. Reopen to retry.'))});
    return ()=>{live=false};
  },[docId,revision]);
  async function change(grant?:Grant){
    if(busy)return;
    const message=grant?l(`撤销 ${grant.handle} 的「${grant.name}」项目授权？独立文档授权仍有效。`,`Revoke ${grant.name} for ${grant.handle}? Separate document grants remain.`):
      l(`向 ${handle} 开放 ${ids.length} 份文档，${edit?'可编辑':'只读'}，有效 ${hours/24} 天？`,`Share ${ids.length} documents with ${handle} for ${hours/24} days (${edit?'edit':'view'})?`);
    if(!window.confirm(message))return;
    setBusy(true);setNotice('');
    try{
      if(grant) await invokePluginAction('official.docs','revoke_project_access',{projectId:grant.id});
      else await invokePluginAction('official.docs','grant_project_access',{docId,docIds:ids,projectName:name.trim(),granteeHandle:handle,accessLevel:edit?'edit':'view',expiresInHours:hours});
      setRevision(x=>x+1);setNotice(grant?l('已撤销本项目授权','Project access revoked'):l('项目已共享','Project shared'));
      if(!grant){setHandle('');setName('');setIds([docId]);setEdit(false)}
    }catch(err){setNotice(err instanceof Error?err.message:l('操作失败','Update failed'))}finally{setBusy(false)}
  }
  const style='bg-slate-900 p-2 rounded-lg border border-slate-700 min-w-0';
  return <details className="rounded-xl border border-indigo-500/40 p-3 text-xs text-slate-200">
    <summary className="cursor-pointer text-indigo-300">{l('项目资料授权','Project access')} ({grants.length})</summary>
    <p className="py-2 text-slate-400">{l('本知识空间内，选择要分享给本站外部好友的文档。新增文档、子文档不会自动共享。','Choose documents in this space for an external contact on this site. New documents and children are not automatically included.')}</p>
    <fieldset disabled={busy} className="grid gap-2">
      <input className={style} placeholder={l('项目名称','Project name')} maxLength={80} value={name} onChange={e=>setName(e.target.value)}/>
      <select aria-label={l('项目协作者','Project collaborator')} className={style} value={handle} onChange={e=>setHandle(e.target.value)}>
        <option value="">{l('选择本站外部好友','Choose a local contact')}</option>
        {contacts.filter(c=>!c.isRemote).map(c=><option key={c.peerHandle}>{c.peerHandle}</option>)}
      </select>
      <div className="max-h-40 overflow-auto space-y-2">{documents.map(d=><label className="flex gap-2" key={d.id}>
        <input type="checkbox" disabled={d.id===docId} checked={ids.includes(d.id)} onChange={e=>setIds(e.target.checked?[...ids,d.id]:ids.filter(id=>id!==d.id))}/><span className="break-words">{d.title}</span>
      </label>)}</div>
      <div className="flex gap-2 flex-wrap"><select aria-label={l('有效期','Lifetime')} className={style} value={hours} onChange={e=>setHours(Number(e.target.value))}>
        {[1,7,30].map(n=><option value={n*24} key={n}>{n}{l(' 天',' day(s)')}</option>)}</select>
        <label className="self-center"><input type="checkbox" checked={edit} onChange={e=>setEdit(e.target.checked)}/> {l('允许编辑','Allow edits')}</label>
        <button type="button" className="bg-indigo-600 px-3 py-2 rounded-lg disabled:opacity-40" disabled={!name.trim()||!handle||ids.length>100} onClick={()=>void change()}>{l('确认共享','Share')} ({ids.length}/100)</button>
      </div>
      <div role="status">{notice}</div>
      {grants.map(g=><div key={g.id} className="border-t border-slate-700 pt-2 break-words">
        {g.name} · {g.handle} · {g.accessLevel==='edit'?l('可编辑','Edit'):l('只读','View')} · {new Date(g.expiresAt).toLocaleString()}
        <div>{g.docIds.map(id=>documents.find(d=>d.id===id)?.title || id).join('、')}</div>
        <button type="button" className="text-rose-300 py-2" onClick={()=>void change(g)}>{l('撤销此项目授权','Revoke project access')}</button>
      </div>)}
    </fieldset>
  </details>;
}
