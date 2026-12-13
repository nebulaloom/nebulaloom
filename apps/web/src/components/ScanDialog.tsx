import { useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, QrCode, X } from 'lucide-react';
import { invokePluginAction, type Principal } from '../api';
import { useI18n } from '../i18n';
import { parseScan, verifiedUser, type ContactLookup } from '../lib/scan';
import {
  describeIntentForUser,
  resolveIntentFromInput,
  type UserIntent,
} from '../lib/intent-router';
import { ScanQr } from './ScanQr';

const button =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 px-3 py-2.5 disabled:opacity-50';
const primary = 'w-full rounded-xl bg-indigo-600 px-3 py-3 text-white disabled:opacity-50';

export function ScanDialog({
  principal,
  home,
  initialIntent = null,
  onClose,
  onTeam,
  onProject,
  onMeeting,
  onOpenDoc,
  onConnectSite,
  onSuccess,
}: {
  principal: Principal;
  home?: string;
  initialIntent?: UserIntent | null;
  onClose: () => void;
  onTeam: (invite: string) => void;
  onProject?: (invite: string) => void;
  onMeeting?: (path: string) => void;
  onOpenDoc?: (path: string, mode: 'public' | 'workspace') => void;
  onConnectSite?: (serverUrl: string, domain: string) => void;
  onSuccess: (message: string) => void;
}) {
  const { l } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const stream = useRef<MediaStream | null>(null);
  const [camera, setCamera] = useState(false);
  const [text, setText] = useState('');
  const [card, setCard] = useState('');
  const [target, setTarget] = useState<UserIntent | null>(initialIntent);
  const [lookup, setLookup] = useState<ContactLookup>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function stop() {
    generation.current++;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setCamera(false);
  }
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const hide = () => {
      if (document.hidden && video.current?.srcObject) stop();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      stop();
      el.close();
    };
  }, []);

  function review(value: string) {
    stop();
    const parsed = resolveIntentFromInput(
      value,
      typeof window !== 'undefined' ? window.location.origin : undefined
    );
    setError(
      parsed
        ? ''
        : l(
            '未识别到支持的邀请、名片、会议、文档或站点链接，未打开任何外部地址。',
            'Unsupported code. Only team/project invites, contact cards, meeting/doc links, and site links are accepted. No external link was opened.',
          ),
    );
    setTarget(parsed);
    setLookup(undefined);
  }

  async function startCamera() {
    stop();
    const id = generation.current;
    setCamera(true);
    setError('');
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (id !== generation.current || !video.current || document.hidden) {
        media.getTracks().forEach((track) => track.stop());
        if (id === generation.current) stop();
        return;
      }
      stream.current = media;
      const element = video.current;
      element.srcObject = media;
      await element.play();
      const { decodeFrame } = await import('../lib/scanImage');
      const canvas = document.createElement('canvas');
      while (generation.current === id) {
        if (!media.active) throw new Error('Camera stopped');
        const result = decodeFrame(element, canvas);
        if (result) {
          review(result);
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 220));
      }
    } catch {
      if (id !== generation.current) return;
      stop();
      setError(
        l(
          '摄像头不可用，请检查权限或改用图片、粘贴。',
          'Camera unavailable. Check permissions or use an image or pasted text.',
        ),
      );
    }
  }

  async function readImage(image: File) {
    stop();
    const id = generation.current;
    setBusy(true);
    setError('');
    try {
      if (!/^image\/(png|jpeg|webp|gif|bmp)$/.test(image.type) || image.size > 15 * 1024 * 1024)
        throw new Error('Unsupported image');
      const bitmap = await createImageBitmap(image);
      try {
        const { decodeFrame } = await import('../lib/scanImage');
        if (generation.current !== id) return;
        const result = decodeFrame(bitmap, document.createElement('canvas'));
        if (!result) throw new Error('No QR');
        review(result);
      } finally {
        bitmap.close();
      }
    } catch {
      if (generation.current === id)
        setError(
          l(
            '没有识别到二维码，请用清晰截图（15 MB 以内）。',
            'No QR detected. Try a clear screenshot under 15 MB.',
          ),
        );
    } finally {
      setBusy(false);
    }
  }

  async function showCard() {
    stop();
    setBusy(true);
    setError('');
    try {
      const { result } = await invokePluginAction<{ cardCode: string }>(
        'official.auth-org',
        'my_contact_card',
      );
      if (parseScan(result.cardCode)?.kind !== 'contact') throw new Error('Invalid card');
      setCard(result.cardCode);
    } catch {
      setError(l('无法读取名片。', 'Could not load your card.'));
    } finally {
      setBusy(false);
    }
  }

  async function contact(handle: string) {
    setBusy(true);
    setError('');
    const id = generation.current;
    try {
      if (!lookup) {
        const { result } = await invokePluginAction<ContactLookup>('official.auth-org', 'lookup_handle', {
          handle,
        });
        if (!verifiedUser(result, handle, principal.id, home)) {
          setError(
            l('未找到匹配账号，或这是你自己的名片。', 'No matching account, or this is your own card.'),
          );
          return;
        }
        setLookup(result);
        return;
      }
      const user = verifiedUser(lookup, handle, principal.id, home);
      if (!user) return;
      const { result } = await invokePluginAction<{
        alreadyConnected?: boolean;
        autoAccepted?: boolean;
        delivered?: boolean;
        contact?: { status: string };
      }>('official.auth-org', 'request_contact', { handle: user.handle });
      if (generation.current === id)
        onSuccess(
          result.alreadyConnected || result.autoAccepted || result.contact?.status === 'accepted'
            ? l('已成为好友', 'Connected')
            : result.delivered === false
              ? l('申请已排队，等待送达', 'Request queued for delivery')
              : l('好友申请已发送', 'Contact request sent'),
        );
    } catch {
      if (lookup) setLookup(undefined);
      setError(
        lookup
          ? l('无法确认申请结果，请查看通讯录。', 'Request status unknown. Check Contacts.')
          : l(
              '暂无法核实该账号，请确认对方账号无误或稍后重试。',
              'Could not verify this account. Check the handle and try again.',
            ),
      );
    } finally {
      setBusy(false);
    }
  }

  const accepted = lookup?.contactStatus === 'accepted';
  const pending = lookup?.contactStatus === 'pending_outgoing';
  const blocked = lookup?.contactStatus === 'blocked';
  const incoming = lookup?.contactStatus === 'pending_incoming';
  return (
    <dialog
      ref={dialog}
      aria-labelledby="scan-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPaste={(event) => {
        if (busy || card || target) return;
        const image = event.clipboardData.files[0];
        if (image) {
          event.preventDefault();
          void readImage(image);
        }
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-sm max-h-[90dvh] overflow-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 text-sm text-slate-100 shadow-xl backdrop:bg-slate-950/80"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 id="scan-title" className="text-lg font-semibold">
          {card ? l('我的名片', 'My card') : l('扫一扫', 'Scan QR')}
        </h2>
        <button className="p-2" aria-label={l('关闭', 'Close')} onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      {card ? (
        <div className="text-center break-all">
          <bdi>{principal.displayName}</bdi>
          <ScanQr value={card} label={l('个人名片二维码', 'Personal QR code')} />
          <p className="select-all font-mono">{card.slice(4)}</p>
          <p className="mt-2 text-slate-400">
            {l(
              '对方可用扫一扫核实账号并申请好友。',
              'Others can scan to verify your account and request contact.',
            )}
          </p>
        </div>
      ) : target ? (() => {
        const desc = describeIntentForUser(target, l);
        return (
        <div className="space-y-3 break-all">
          <p className="text-xs font-medium text-indigo-300">{desc.badge}</p>
          {target.kind === 'join_team' ? (
            <>
              <p className="text-base font-semibold text-white">{desc.title}</p>
              <p className="text-slate-400">{target.domain || home || l('当前团队空间', 'Current site')}</p>
              <button className={primary} onClick={() => onTeam(target.invite)}>
                {desc.actionLabel}
              </button>
            </>
          ) : target.kind === 'join_project' ? (
            <>
              <p className="text-base font-semibold text-white">{desc.title}</p>
              <p className="text-slate-400">{target.domain || home || l('当前团队空间', 'Current site')}</p>
              <p className="font-mono text-xs text-emerald-300">{target.invite}</p>
              <button
                className={primary}
                onClick={() => (onProject ? onProject(target.invite) : onTeam(target.invite))}
              >
                {desc.actionLabel}
              </button>
            </>
          ) : target.kind === 'join_meeting' ? (
            <>
              <p className="text-base font-semibold text-white">{desc.title}</p>
              <p className="text-slate-400">{desc.subtitle}</p>
              <button
                className={primary}
                onClick={() => {
                  if (onMeeting) onMeeting(target.path);
                  else window.location.assign(target.path);
                }}
              >
                {desc.actionLabel}
              </button>
            </>
          ) : target.kind === 'open_doc' ? (
            <>
              <p className="text-base font-semibold text-white">{desc.title}</p>
              <p className="text-slate-400">{desc.subtitle}</p>
              <button
                className={primary}
                onClick={() => {
                  if (onOpenDoc) onOpenDoc(target.path, target.mode);
                  else window.location.assign(target.path);
                }}
              >
                {desc.actionLabel}
              </button>
            </>
          ) : target.kind === 'connect_site' ? (
            <>
              <p className="text-base font-semibold text-white">{desc.title}</p>
              <p className="font-mono text-xs text-emerald-300">{target.serverUrl}</p>
              <p className="text-slate-400">{desc.subtitle}</p>
              <button
                className={primary}
                onClick={() => onConnectSite?.(target.serverUrl, target.domain)}
              >
                {desc.actionLabel}
              </button>
            </>
          ) : (
            <>
              {lookup?.user && (
                <p className="text-lg">
                  <bdi>{lookup.user.displayName}</bdi>
                </p>
              )}
              <p className="font-mono">{lookup?.user?.handle || target.handle}</p>
              {lookup && (
                <p className="text-slate-400">
                  {l('当前账号：', 'Using: ')}
                  <bdi>
                    @{principal.username}@{home || 'local'}
                  </bdi>
                </p>
              )}
              {lookup && !accepted && !pending && !blocked && (
                <p>
                  {l(
                    '对方将看到你的名片。若已有对方申请，确认后将直接成为好友。',
                    'Your profile will be shared. If they already requested contact, confirming connects you immediately.',
                  )}
                </p>
              )}
              <button
                className={primary}
                disabled={busy || pending || accepted || blocked}
                onClick={() => void contact(target.handle)}
              >
                {!lookup
                  ? l('核实账号', 'Verify account')
                  : blocked
                    ? l('已加入黑名单', 'Blocked')
                    : accepted
                      ? l('已是好友', 'Connected')
                      : pending
                        ? l('已申请', 'Request pending')
                        : incoming
                          ? l('确认接受好友申请', 'Accept contact request')
                          : l('确认申请好友', 'Send contact request')}
              </button>
            </>
          )}
        </div>
        );
      })() : (
        <div className="space-y-3">
          <p className="text-slate-400">
            {l(
              '支持团队邀请、项目邀请、个人名片、会议/文档链接与站点连接。图片仅在本机识别。',
              'Supports team/project invites, contact cards, meeting/doc links, and site links. Images stay on this device.',
            )}
          </p>
          <video
            hidden={!camera}
            className="w-full max-h-[35dvh] rounded-xl bg-black"
            ref={video}
            muted
            playsInline
          />
          <div className="grid grid-cols-2 gap-2">
            <button className={button} disabled={busy} onClick={camera ? stop : startCamera}>
              <Camera size={16} />
              {camera ? l('停止', 'Stop') : l('摄像头', 'Camera')}
            </button>
            <button
              className={button}
              disabled={busy}
              onClick={() => {
                stop();
                file.current?.click();
              }}
            >
              <ImagePlus size={16} />
              {l('选择图片', 'Image')}
            </button>
            <input
              hidden
              ref={file}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
              onChange={(e) => {
                const image = e.target.files?.[0];
                e.target.value = '';
                if (image) void readImage(image);
              }}
            />
          </div>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              review(text);
            }}
          >
            <input
              className="w-full rounded-xl bg-slate-950 p-3 text-base"
              value={text}
              disabled={busy}
              maxLength={2048}
              aria-label={l('粘贴内容', 'Paste content')}
              placeholder={l('粘贴邀请码、链接或名片', 'Paste invitation or card')}
              onChange={(e) => {
                stop();
                setText(e.target.value);
                setError('');
              }}
            />
            <button disabled={busy || !text.trim()} className={primary}>
              {l('识别', 'Review')}
            </button>
          </form>
          <button className={`${button} w-full`} disabled={busy} onClick={showCard}>
            <QrCode size={16} />
            {l('我的名片', 'My QR card')}
          </button>
        </div>
      )}
      {busy && (
        <p className="mt-3" role="status">
          {l('处理中…', 'Working…')}
        </p>
      )}
      {error && (
        <p className="mt-3 text-amber-300" role="alert">
          {error}
        </p>
      )}
      {(target || card) && (
        <button
          className={`${button} mt-3 w-full`}
          disabled={busy}
          onClick={() => {
            setCard('');
            setTarget(null);
            setLookup(undefined);
            setError('');
            setText('');
          }}
        >
          {l('返回扫一扫', 'Back to scan')}
        </button>
      )}
    </dialog>
  );
}
