import { useState } from 'react';
import { KeyRound, Loader2, LogOut, ShieldAlert, ShieldCheck } from 'lucide-react';
import { apiRequest, type Principal } from '../api';
import { NebulaLoomLogo } from './NebulaLoomLogo';
import { handleTitlebarDoubleClick, isMacDesktop } from '../lib/desktop-shell';
import { useI18n } from '../i18n';

/**
 * Blocking security gate shown immediately after signing in with a password
 * that was reset through the server-local recovery CLI or one-shot env switch.
 */
export function ForcePasswordChangeGate({
  principal,
  onCompleted,
  onLogout,
}: {
  principal: Principal;
  onCompleted: () => void;
  onLogout: () => void;
}) {
  const { l } = useI18n();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const macDesktop = isMacDesktop();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < 6) {
      setError(l('新密码长度至少为 6 位（推荐 10 位以上）', 'New password must be at least 6 characters.'));
      return;
    }
    if (newPassword === currentPassword) {
      setError(
        l(
          '新密码不能与临时重置密码相同，请设置一个全新的密码',
          'New password cannot match the temporary recovery password.'
        )
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(l('两次输入的新密码不一致', 'New passwords do not match.'));
      return;
    }

    setBusy(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`min-h-[100dvh] bg-slate-950 flex items-center justify-center p-4 sm:p-6 safe-pt safe-pb ${
        macDesktop ? 'pt-12' : ''
      }`}
    >
      {macDesktop && (
        <div
          data-tauri-drag-region
          onDoubleClick={(e) => void handleTitlebarDoubleClick(e)}
          className="fixed top-0 inset-x-0 h-10 z-30"
        />
      )}
      <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-slate-900/95 p-6 sm:p-7 shadow-2xl space-y-5">
        <div className="flex items-start gap-3">
          <NebulaLoomLogo size={42} className="shadow-lg rounded-xl shrink-0" />
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-300 mb-1">
              <ShieldAlert className="w-3.5 h-3.5" />
              {l('账号安全恢复 · 必须修改密码', 'Account Recovery · Password Change Required')}
            </div>
            <h1 className="text-lg font-bold text-white">
              {l('请立即设置新的登录密码', 'Set Your New Password')}
            </h1>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed">
              {l(
                `账号 @${principal.username} 的密码已由服务端本地恢复通道重置。为确保安全，请设置全新密码后再进入工作台。`,
                `The password for @${principal.username} was reset via local server recovery. Set a new password before continuing.`
              )}
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              {l('当前临时重置密码', 'Current Temporary Password')}
            </label>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={l('输入刚才用于登录的重置密码', 'Enter the temporary recovery password')}
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              {l('设置新密码（至少 6 位，推荐含字母与数字）', 'New Password (min 6 chars)')}
            </label>
            <input
              type="password"
              required
              minLength={6}
              maxLength={128}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={l('输入新的安全密码', 'Enter a new strong password')}
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              {l('再次确认新密码', 'Confirm New Password')}
            </label>
            <input
              type="password"
              required
              minLength={6}
              maxLength={128}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={l('再次输入新密码', 'Re-enter your new password')}
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          {error && (
            <div className="rounded-xl bg-rose-950/60 border border-rose-500/40 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="keep-white w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white cursor-pointer disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
            {busy
              ? l('正在加密保存新密码...', 'Saving New Password...')
              : l('保存新密码并进入工作台', 'Save New Password & Continue')}
          </button>
        </form>

        <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-2 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            {l('scrypt 加密存储 · 操作写入防篡改审计链', 'scrypt hashed · tamper-evident audit log')}
          </span>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1 text-slate-300 hover:text-white cursor-pointer shrink-0"
          >
            <LogOut className="w-3 h-3" />
            {l('退出登录', 'Sign out')}
          </button>
        </div>
      </div>
    </div>
  );
}
