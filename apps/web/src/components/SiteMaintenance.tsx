import { useState } from 'react';
import { apiRequest } from '../api';
import { useI18n } from '../i18n';

interface Report {
  version:string; target:string; mirrorVersion:string|null; db:string; storage:string;
  protocolVersion:number; minClientVersion:string; incompatible:string[];
  canApply:boolean; queued:boolean; majorChange:boolean; upgradeAvailable:boolean;
  backup:{kind:string; verifiedAt:string; fresh:boolean; bytes:number}|null;
}
export function SiteMaintenance() {
  const {l}=useI18n();
  const [target,setTarget]=useState('');
  const [report,setReport]=useState<Report>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [notice,setNotice]=useState('');
  async function apply(){
    if(!report?.canApply || busy)return;
    const confirm=window.prompt(l(`升级时服务会短暂中断。输入 ${report.target} 确认升级。`,`Service will briefly disconnect. Type ${report.target} to confirm.`));
    if(confirm!==report.target)return;
    setBusy(true);setNotice('');setError(false);
    try {
      const response=await apiRequest<{queued:boolean}>('/api/admin/server-update/apply',{method:'POST',body:{target:report.target,confirm}});
      if(!response.queued)throw new Error();
      setReport({...report,canApply:false,queued:true});
      setNotice(l('已提交，尚未确认完成。重连后请核对实际版本。','Requested, not yet verified. Check the server version after reconnecting.'));
    } catch {setNotice(l('结果未知，请先重新检查版本和队列，不要重复提交。','Result unknown. Check version and queue before retrying.'));setReport(undefined)}
    finally {setBusy(false)}
  }
  async function check(){
    setNotice('');
    setBusy(true);setError(false);setReport(undefined);
    try {
      const result=await apiRequest<Report>('/api/admin/server-update/check'+(target.trim()?'?target='+encodeURIComponent(target.trim()):''));
      if(!Array.isArray(result.incompatible))throw new Error();
      setReport(result);
    } catch {setError(true)} finally {setBusy(false)}
  }
  return <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs text-slate-300">
    <h3 className="text-sm font-semibold text-white">{l('站点维护 · 升级前检查','Site maintenance · Preflight')}</h3>
    <p>{l('留空时按本站客户端镜像版本推演。检查不会下载镜像或更改服务器。','Leave blank to compare with the local client mirror. No downloads or server changes.')}</p>
    <div className="flex flex-wrap items-center gap-2">
      <input className="bg-slate-950 rounded-lg px-3 py-2" aria-label={l('目标版本','Target version')} placeholder="1.4.0" value={target} disabled={busy} onChange={e=>{setTarget(e.target.value);setReport(undefined)}}/>
      <button type="button" disabled={busy} className="rounded-lg bg-indigo-600 text-white px-4 py-2" onClick={check}>{busy?'…':l('检查兼容性与备份','Check compatibility and backup')}</button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{l('检查失败，请核对版本号、管理员权限及服务端版本。','Check the target version, admin access and server version.')}</p>}
    {report && <div className="space-y-2" role="status">
      <p>{report.version} → {report.target} · {report.db} / {report.storage} · {l('当前协议','Current protocol')} {report.protocolVersion} · {l('最低客户端','Minimum client')} {report.minClientVersion}</p>
      {!report.mirrorVersion && <p>{l('没有可用的本地镜像版本。','Local mirror version unavailable.')}</p>}
      {!report.upgradeAvailable && <p>{l('目标版本不高于当前版本。','Target is not newer than this server.')}</p>}
      {report.majorChange && <p className="text-amber-300">{l('跨主版本，请先演练数据迁移。','Major version change: rehearse migrations first.')}</p>}
      <p>{report.incompatible.length ? l('插件声明不兼容：','Plugin conflicts: ')+report.incompatible.join(', ') : l('未发现已启用插件的核心版本约束冲突。','No declared core version conflicts among active plugins.')}</p>
      <p className={report.backup?.fresh?'text-emerald-300':'text-amber-300'}>{report.backup ? `${report.backup.kind} · ${new Date(report.backup.verifiedAt).toLocaleString()} · ${report.backup.fresh?l('24 小时内已检查归档','Archive checked within 24h'):l('备份已超过 24 小时','Backup older than 24h')}` : l('无可核实的备份记录。请先在主机上备份。','No verified backup receipt. Back up on the host first.')}</p>
      {report.canApply ? <button type="button" disabled={busy} className="rounded-lg bg-amber-600 px-3 py-2 text-white" onClick={apply}>{l('确认执行主机预授权升级','Apply host-approved upgrade')}</button> : report.queued ? <p>{l('请求已排队','Request queued')}</p> : <p>{l('仅显示检查结果；执行升级需要主机预授权和近期备份。','Read-only check. Applying requires host approval and a recent backup.')}</p>}
      <p>{l('归档检查不等于恢复演练。请核实存储、密钥和自定义代码备份，由主机维护者执行升级。','An archive check is not a restore test. Verify storage, keys and custom code before upgrading on the host.')}</p>
    </div>}
  </section>;
}
