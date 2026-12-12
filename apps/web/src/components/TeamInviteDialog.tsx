import { useEffect, useRef, useState } from 'react';
import { Building2 } from 'lucide-react';
import { acceptUniversalOrgInviteApi, openFederatedOrgSeamless, previewTeamInvite, type TeamPreview, type Principal } from '../api';
import { useI18n } from '../i18n';

export function TeamInviteDialog({invite, principal, home, onCancel, onEntered, onJoined}: {
  invite: string;
  principal: Principal;
  home?: string;
  onCancel: () => void;
  onEntered: (id: string, message: string) => void;
  onJoined: () => void;
}) {
  const {l} = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [team,setTeam] = useState<TeamPreview>();
  const [attempt,setAttempt] = useState(0);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(false);
  const [joined,setJoined] = useState<string>();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    let active = true;
    setError(false);
    previewTeamInvite(invite).then(result => { if (active) setTeam(result); }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [invite, attempt]);

  const enter = async () => {
    if (busy) return;
    if (!team) { setAttempt(x => x + 1); return; }
    setBusy(true);
    setError(false);
    try {
      let id = joined;
      if (!id) {
        const result = await acceptUniversalOrgInviteApi(invite);
        if (result.kind === 'local' && result.workspace) {
          onEntered(result.workspace.id, l(`已进入「${result.workspace.name}」`, `Entered ${result.workspace.name}`));
          return;
        }
        id = result.joinedOrg?.id;
        if (!id) throw new Error('Missing team');
        setJoined(id);
        onJoined();
      }
      const launch = await openFederatedOrgSeamless(id);
      if (launch.mode === 'in_app') window.location.reload();
    } catch {
      setError(true);
    } finally { setBusy(false); }
  };

  return <dialog ref={dialog} aria-labelledby="team-preview-title" onCancel={e => {e.preventDefault(); if (!busy) onCancel();}}
    className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 p-5 shadow-xl backdrop:bg-slate-950/80">
    <div className="flex items-center gap-2 text-sm text-emerald-300"><Building2 size={18}/>{l('团队邀请','Team invitation')}</div>
    <h2 id="team-preview-title" className="mt-4 text-xl font-semibold break-words" dir="auto">{team?.name || (error ? l('无法核实邀请','Cannot verify invite') : l('正在核实邀请…','Checking invitation…'))}</h2>
    {team && <>
      <div className="text-sm text-slate-400 break-all">{team.domain || home || l('当前站点','Current site')}</div>
      <div className="my-4 rounded-xl bg-slate-800 p-3 text-sm break-words">
        <div className="text-xs text-slate-400 mb-1">{l('使用以下账号加入','Joining as')}</div>
        <bdi>{principal.displayName}</bdi> · <bdi>@{principal.username}{home && `@${home}`}</bdi>
      </div>
      <p className="text-sm text-slate-300">{team.kind === 'federated' ? l('这是外部团队。加入时会共享你的显示名、用户名和来源站点。','This external team will receive your display name, username and home site.') : l('加入后，团队成员可以看到你的团队身份。','Your team profile will be visible to members.')}</p>
    </>}
    {error && <p role="alert" className="mt-3 text-sm text-amber-300">{joined ? l('已加入，但暂时无法进入。也可以稍后从「我的团队」进入。','Joined, but unable to open. You can also enter later from My Teams.') : team ? l('未能确认加入结果，请检查网络和邀请状态。','Could not confirm membership. Check the connection and invitation.') : l('请检查邀请是否有效、站点是否在线并支持邀请预览。','Check the invitation and whether the site is online and supports previews.')}</p>}
    <div className="mt-6 flex justify-end gap-2 flex-wrap text-sm">
      <button type="button" className="rounded-xl px-4 py-2.5 bg-slate-800" disabled={busy} onClick={onCancel}>{joined ? l('稍后进入','Later') : l('取消','Cancel')}</button>
      <button type="button" className="rounded-xl px-4 py-2.5 font-medium bg-emerald-600 text-white disabled:opacity-50" disabled={busy || (!team && !error)} onClick={enter}>
        {busy ? l('处理中…','Working…') : joined ? l('重新进入','Retry entry') : !team && error ? l('重试','Retry') : l('确认加入并进入','Join and enter')}
      </button>
    </div>
  </dialog>;
}
