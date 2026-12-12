import { useState } from 'react';
import { useI18n } from '../i18n';
import { filterContacts, type ContactOperation, type ExternalContactItem } from '../lib/addressBook';

interface Props {
  accepted: ExternalContactItem[];
  outgoing: ExternalContactItem[];
  blocked: ExternalContactItem[];
  canManage: boolean;
  query: string;
  onChat: (handle: string) => void;
  onChange: (op: ContactOperation, id: string, remark: string) => Promise<boolean>;
}

const button = 'min-h-11 sm:min-h-8 px-2 rounded-lg text-xs hover:bg-slate-800 disabled:opacity-50 cursor-pointer';

export function ExternalContactList({ accepted, outgoing, blocked, canManage, query, onChat, onChange }: Props) {
  const { l } = useI18n();
  const [expanded, setExpanded] = useState<string>();
  const [operation, setOperation] = useState<ContactOperation>();
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const labels = {
    remark: l('备注', 'Remark'), remove: l('删除好友', 'Remove contact'),
    block: l('拉黑', 'Block'), unblock: l('解除拉黑', 'Unblock'),
  };
  const prompts = {
    remove: l('删除后需重新申请才能成为好友。', 'You will need a new request to reconnect.'),
    block: l('将此人移入黑名单，不再作为好友显示。', 'Move this person to your blocked list and remove them from your contacts.'),
    unblock: l('将此人移出黑名单，允许再次申请好友。', 'Remove this person from the blocked list and allow new requests.'),
  };


  function row(c: ExternalContactItem, kind: 'accepted' | 'outgoing' | 'blocked') {
    const key = `${kind}:${c.id}`;
    const open = expanded === key;
    const actions: ContactOperation[] = kind === 'blocked' ? ['unblock'] : canManage ? ['remark', 'block', 'remove'] : ['remove'];
    return (
      <div key={key} className="rounded-xl px-2 py-1 hover:bg-slate-800/40 text-slate-200">
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium truncate">{c.remark || c.peerDisplayName || c.peerUsername}</div>
            <div className="text-[11px] text-slate-400 truncate">
              {c.remark && `${c.peerDisplayName} · `}{c.isRemote ? c.peerDomain : l('跨组织', 'Cross-org')}
            </div>
            <div className="text-[11px] text-amber-300 break-all">{c.peerHandle}</div>
          </div>
          {kind === 'accepted' && <button type="button" className={`${button} text-amber-300`} onClick={() => onChat(c.peerHandle)}>{l('私聊', 'DM')}</button>}
          {kind !== 'outgoing' && <button type="button" className={button} disabled={saving} aria-expanded={open}
            onClick={() => {
              setExpanded(open ? undefined : key);
              setOperation(kind === 'blocked' ? 'unblock' : undefined);
              setDraft(c.remark ?? '');
            }}>{open ? l('收起', 'Close') : kind === 'blocked' ? labels.unblock : l('管理', 'Manage')}</button>}
        </div>
        {kind === 'outgoing' && c.note && <p className="text-xs break-words text-slate-400">{c.note}</p>}
        {open && !operation && <div className="flex flex-wrap gap-1">
          {actions.map((op) => <button type="button" key={op} className={`${button} ${op === 'remark' ? 'text-indigo-300' : 'text-rose-300'}`}
            onClick={() => setOperation(op)}>{labels[op]}</button>)}
        </div>}
        {open && operation && <form className="mt-1 rounded-lg bg-slate-950/70 p-2 text-xs" onSubmit={async (event) => {
          event.preventDefault();
          if (saving) return;
          setSaving(true);
          try {
            if (await onChange(operation, c.id, draft)) setExpanded(undefined);
          } finally { setSaving(false); }
        }}>
          {operation === 'remark' ? <label>{l('好友备注（留空清除）', 'Remark (leave blank to clear)')}
            <input autoFocus disabled={saving} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-base sm:text-xs"
              value={draft} onChange={(event) => setDraft(event.target.value)} />
          </label> : <p className="break-words">{prompts[operation]}</p>}
          <div className="flex flex-wrap justify-end gap-1 mt-1">
            <button type="button" disabled={saving} className={button} onClick={() => setExpanded(undefined)}>{l('取消', 'Cancel')}</button>
            <button type="submit" disabled={saving} className={`${button} keep-white text-white ${operation === 'remark' || operation === 'unblock' ? 'bg-indigo-600' : 'bg-rose-700'}`}>
              {saving ? l('处理中…', 'Working…') : operation === 'remark' ? l('保存', 'Save') : l(`确认${labels[operation]}`, `Confirm: ${labels[operation]}`)}
            </button>
          </div>
        </form>}
      </div>
    );
  }

  return <>
    {accepted.map((c) => row(c, 'accepted'))}
    {!accepted.length && <p className="px-2 py-2 text-xs text-slate-400">{query.trim() ? l('没有匹配的外部好友', 'No matching external contacts') : l('暂无外部好友', 'No external contacts yet')}</p>}
    {!canManage && <p className="px-2 text-[11px] text-slate-400">{l('升级服务端后可使用备注和黑名单。', 'Update the server to use remarks and blocking.')}</p>}
    {(['outgoing', 'blocked'] as const).map((kind) => {
      if (kind === 'blocked' && !canManage) return null;
      const items = filterContacts(kind === 'blocked' ? blocked : outgoing, query);
      return <details key={`${kind}:${!!query.trim()}`} open={!!query.trim() && items.length > 0}>
        <summary className="cursor-pointer py-3 px-1 text-xs text-slate-300">{kind === 'blocked' ? l('黑名单', 'Blocked contacts') : l('已发出的申请 · 待通过', 'Sent requests · Pending')} ({items.length})</summary>
        {items.map((c) => row(c, kind))}
        {!items.length && <p className="px-2 text-xs text-slate-400">{l('暂无记录', 'No entries')}</p>}
      </details>;
    })}
  </>;
}
