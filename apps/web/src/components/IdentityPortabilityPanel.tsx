import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  KeyRound,
  Link2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../api';
import { useI18n } from '../i18n';

interface IdentityOverview {
  ok: boolean;
  self: {
    userId: string;
    username: string;
    displayName: string;
    handle: string;
    domain: string;
    isExternal: boolean;
  };
  recoveryKey: {
    fingerprint: string;
    publicKeyPem: string;
    createdAt: string;
    rotatedAt: string;
  };
  acceptedContactsCount: number;
  linkedAccounts: Array<{
    id: string;
    linkedHandle: string;
    linkedDomain: string;
    linkedDisplayName: string;
    linkedRecoveryFingerprint: string;
    proofType: string;
    verifiedAt: string;
  }>;
  migrationNotices: Array<{
    id: string;
    oldHandle: string;
    oldDomain: string;
    newHandle: string;
    newDomain: string;
    newDisplayName: string;
    recoveryFingerprint: string;
    reason: string;
    note: string;
    signatureVerified: boolean;
    status: string;
    createdAt: string;
  }>;
}

export function IdentityPortabilityPanel({
  onToast,
}: {
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const [data, setData] = useState<IdentityOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Proof-of-control account linking
  const [challengeToken, setChallengeToken] = useState('');
  const [challengeExpiry, setChallengeExpiry] = useState('');
  const [verifyTokenInput, setVerifyTokenInput] = useState('');
  const [copied, setCopied] = useState(false);

  // Offline recovery import
  const [recoverOpen, setRecoverOpen] = useState(false);
  const [recoverJson, setRecoverJson] = useState('');
  const [recoverReason, setRecoverReason] = useState<'departure' | 'site_shutdown' | 'migration'>('departure');
  const [recoverNote, setRecoverNote] = useState('');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<IdentityOverview>('/api/identity/portability/overview');
      setData(res);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleCreateChallenge = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ portableToken: string; expiresAt: string }>(
        '/api/identity/link/challenge',
        { method: 'POST' }
      );
      setChallengeToken(res.portableToken);
      setChallengeExpiry(res.expiresAt);
      onToast(l('已生成 10 分钟有效的账号关联凭证，请粘贴到要关联的另一个账号中验证', 'Link token created (10 min TTL)'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyTokenInput.trim()) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ link: { linkedHandle: string } }>('/api/identity/link/verify', {
        method: 'POST',
        body: { token: verifyTokenInput.trim() },
      });
      setVerifyTokenInput('');
      await loadOverview();
      onToast(l(`已完成双向验证并关联账号 ${res.link.linkedHandle}`, `Linked account ${res.link.linkedHandle}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleExportBundle = async (includeOfflineKey: boolean) => {
    setBusy(true);
    try {
      const res = await apiRequest<{
        bundle: unknown;
        offlineRecoveryPrivateKeyPem?: string;
      }>('/api/identity/portability/export', {
        method: 'POST',
        body: { includeOfflineKey },
      });
      const out = includeOfflineKey
        ? { bundle: res.bundle, offlineRecoveryPrivateKeyPem: res.offlineRecoveryPrivateKeyPem }
        : { bundle: res.bundle };
      const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nebulaloom-personal-recovery-${data?.self.username || 'me'}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onToast(
        includeOfflineKey
          ? l('已导出含离线恢复私钥的个人迁移包（请妥善保管，不含任何企业数据）', 'Exported personal recovery kit (keep private; zero enterprise data)')
          : l('已导出签名个人联系人迁移包（不含企业内部数据）', 'Exported signed personal contacts bundle')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleImportRecover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recoverJson.trim()) return;
    setBusy(true);
    try {
      const parsed = JSON.parse(recoverJson) as {
        bundle?: unknown;
        offlineRecoveryPrivateKeyPem?: string;
      };
      const res = await apiRequest<{
        deliveries: Array<{ peerHandle: string; delivered: boolean }>;
      }>('/api/identity/portability/import-recover', {
        method: 'POST',
        body: {
          bundle: parsed.bundle ?? parsed,
          offlineRecoveryPrivateKeyPem: parsed.offlineRecoveryPrivateKeyPem,
          reason: recoverReason,
          note: recoverNote.trim() || undefined,
          notifyContacts: true,
        },
      });
      const okCnt = res.deliveries.filter((d) => d.delivered).length;
      setRecoverOpen(false);
      setRecoverJson('');
      setRecoverNote('');
      await loadOverview();
      onToast(
        l(
          `联系人索引已校验恢复，并已向 ${okCnt}/${res.deliveries.length} 位原好友投递签名迁移确认通知（需对方同意后重建好友关系，不绕过拉黑且不含企业数据）`,
          `Contact index restored and signed migration notices sent to ${okCnt}/${res.deliveries.length} contacts (peer approval required; respects blocks, zero enterprise data)`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRespondNotice = async (id: string, action: 'accept' | 'dismiss') => {
    setBusy(true);
    try {
      await apiRequest(`/api/identity/migration-notices/${encodeURIComponent(id)}/respond`, {
        method: 'POST',
        body: { action },
      });
      await loadOverview();
      onToast(
        action === 'accept'
          ? l('已核实并向对方新账号发起好友重连', 'Verified & sent reconnect request to new account')
          : l('已忽略该迁移通知', 'Migration notice dismissed')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading || !data) return null;
  const pendingNotices = data.migrationNotices.filter((n) => n.status === 'pending');

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-emerald-400" />
            {l('个人身份关联与关系恢复', 'Personal Identity Linking & Recovery')}
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            {l(
              '不凭邮箱自动合并账号；支持确认关联多站账号，并导出纯个人恢复密钥包——即便离职或原站点停服，仍可恢复个人联系人索引并向未拉黑的原好友发送签名重连请求（需对方同意，绝不继承企业权限或数据）。',
              'Never auto-merges by email. Export an offline personal recovery kit (zero enterprise data) to restore your contact index and send signed reconnect requests that require peer approval and respect blocks.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
          title={l('刷新', 'Refresh')}
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Pending Incoming Contact Migration Notices */}
      {pendingNotices.length > 0 && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-3.5 space-y-2.5">
          <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
            <UserCheck className="w-4 h-4" />
            {l(`收到 ${pendingNotices.length} 条已验签的好友账号迁移通知`, `${pendingNotices.length} Verified Friend Migration Notices`)}
          </div>
          {pendingNotices.map((n) => (
            <div
              key={n.id}
              className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <div className="space-y-0.5 min-w-0">
                <div className="text-white font-medium">
                  <span className="text-slate-400 font-mono">{n.oldHandle}</span> →{' '}
                  <span className="text-emerald-300 font-mono">{n.newHandle}</span> ({n.newDisplayName})
                </div>
                <div className="text-[11px] text-slate-400">
                  {l('原因', 'Reason')}: {n.reason === 'site_shutdown' ? l('原站点停服/迁出', 'Old site shutdown') : n.reason === 'departure' ? l('离职切换个人账号', 'Departure') : l('账号迁移', 'Migration')} ·{' '}
                  {l('恢复密钥指纹', 'Key FP')}: <code className="text-slate-300">{n.recoveryFingerprint.slice(0, 19)}…</code>
                  {n.note ? ` · ${n.note}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRespondNotice(n.id, 'accept')}
                  className="keep-white px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium cursor-pointer"
                >
                  {l('核实并重连好友', 'Verify & Reconnect')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRespondNotice(n.id, 'dismiss')}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  {l('忽略', 'Dismiss')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Personal Recovery Key Fingerprint + Export/Import */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-slate-300 font-medium flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-400" />
              {l('当前个人身份恢复密钥指纹', 'Personal Recovery Key Fingerprint')}
            </div>
            <div className="font-mono text-[11px] text-emerald-300 mt-1 break-all">
              {data.recoveryKey.fingerprint}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {l(
                `当前归属账号：${data.self.handle} · 可迁移个人好友：${data.acceptedContactsCount} 人`,
                `Account: ${data.self.handle} · Portable personal contacts: ${data.acceptedContactsCount}`
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || data.self.isExternal}
              onClick={() => void handleExportBundle(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white keep-white font-medium cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              {l('导出个人恢复密钥包', 'Export Recovery Kit')}
            </button>
            <button
              type="button"
              disabled={busy || data.self.isExternal}
              onClick={() => setRecoverOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/30 hover:bg-emerald-950/50 text-emerald-300 font-medium cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              {l('离职/停服后导入恢复', 'Import & Recover')}
            </button>
          </div>
        </div>

        {recoverOpen && (
          <form onSubmit={(e) => void handleImportRecover(e)} className="pt-3 border-t border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-emerald-300">
                {l('导入离线包：恢复个人索引并发起好友重连通知', 'Import Kit: Restore Personal Index & Send Reconnect Notices')}
              </span>
              <button type="button" onClick={() => setRecoverOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                value={recoverReason}
                onChange={(e) => setRecoverReason(e.target.value as 'departure' | 'site_shutdown' | 'migration')}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
              >
                <option value="departure">{l('离职切换个人账号', 'Left organization / Departure')}</option>
                <option value="site_shutdown">{l('原公司或自建站点已停服', 'Previous server shut down')}</option>
                <option value="migration">{l('主动跨站迁移', 'Planned migration')}</option>
              </select>
              <input
                value={recoverNote}
                onChange={(e) => setRecoverNote(e.target.value)}
                placeholder={l('附言（选填，如：已换到个人站点继续联系）', 'Optional note to contacts...')}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
              />
            </div>
            <textarea
              rows={4}
              value={recoverJson}
              onChange={(e) => setRecoverJson(e.target.value)}
              placeholder={l('粘贴先前导出的 nebulaloom-personal-recovery-*.json 完整内容...', 'Paste exported nebulaloom-personal-recovery-*.json contents...')}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-[11px] text-white"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !recoverJson.trim()}
                className="keep-white px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {l('验签并通知原好友重连', 'Verify & Notify Contacts')}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Mutual Proof-of-Control Account Linking */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3 text-xs">
        <div className="font-medium text-slate-200 flex items-center gap-1.5">
          <Link2 className="w-3.5 h-3.5 text-indigo-400" />
          {l('跨站 / 多账号双向关联（需证明双端控制权）', 'Mutual Proof-of-Control Account Linking')}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-2">
            <button
              type="button"
              disabled={busy || data.self.isExternal}
              onClick={() => void handleCreateChallenge()}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium cursor-pointer disabled:opacity-50"
            >
              {l('步骤 1：生成 10 分钟一次性关联凭证', 'Step 1: Generate 10-min Link Token')}
            </button>
            {challengeToken && (
              <div className="flex items-center gap-2 rounded-lg border border-indigo-500/35 bg-indigo-950/25 px-2.5 py-1.5">
                <code className="flex-1 font-mono text-[11px] text-indigo-200 truncate">{challengeToken}</code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(challengeToken);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1500);
                  }}
                  className="text-indigo-300 hover:text-white cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            )}
            {challengeExpiry && (
              <div className="text-[10px] text-slate-500">
                {l('有效期至', 'Expires')}: {new Date(challengeExpiry).toLocaleTimeString()}
              </div>
            )}
          </div>
          <form onSubmit={(e) => void handleVerifyLink(e)} className="flex items-center gap-2 self-start">
            <input
              value={verifyTokenInput}
              onChange={(e) => setVerifyTokenInput(e.target.value)}
              placeholder={l('步骤 2：粘贴另一账号的 IDLINK-XXXX-XXXX@域名', 'Step 2: Paste IDLINK-XXXX-XXXX@domain')}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-white"
            />
            <button
              type="submit"
              disabled={busy || !verifyTokenInput.trim()}
              className="keep-white px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-50 shrink-0"
            >
              {l('验证关联', 'Verify & Link')}
            </button>
          </form>
        </div>

        {data.linkedAccounts.length > 0 && (
          <div className="pt-2 border-t border-slate-800 space-y-1.5">
            <div className="text-[11px] text-slate-400">{l('已验证关联的个人账号', 'Verified Linked Accounts')}</div>
            {data.linkedAccounts.map((lk) => (
              <div
                key={lk.id}
                className="flex items-center justify-between gap-2 rounded-lg bg-slate-900/90 border border-slate-800 px-3 py-2"
              >
                <div className="min-w-0">
                  <span className="font-mono text-emerald-300">{lk.linkedHandle}</span>
                  <span className="ml-2 text-slate-400">({lk.linkedDisplayName})</span>
                  <span className="ml-2 px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-400">
                    {lk.proofType === 'recovery_key' ? l('恢复密钥验签', 'Recovery Key') : l('双向控制权验证', 'Mutual Proof')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await apiRequest(`/api/identity/links/${encodeURIComponent(lk.id)}`, { method: 'DELETE' });
                    await loadOverview();
                    onToast(l('已解除账号关联', 'Account unlinked'));
                  }}
                  className="p-1 text-slate-400 hover:text-rose-300 cursor-pointer"
                  title={l('解除关联', 'Unlink')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
