import { isTauriDesktop } from './desktop-updater';
import { showAndroidLocalNotification } from './mobile-push';

export function isMacDesktop(): boolean {
  if (!isTauriDesktop() || typeof navigator === 'undefined') return false;
  return /Mac|Darwin/i.test(navigator.userAgent || '');
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.closest('[contenteditable="true"], .nebulaloom-doc-editor, .nebulaloom-univer-host'));
}

let shellInitialized = false;

/**
 * Transforms the Tauri v2 WebView container into a true native desktop app experience:
 *  - Suppresses default browser context menus outside editable fields / active selections
 *  - Blocks browser-leak shortcuts (Cmd/Ctrl+R, F5, Cmd/Ctrl+P, Cmd/Ctrl+S, Cmd/Ctrl+U)
 *  - Routes external http(s) links to the OS default browser via `tauri-plugin-opener`
 *  - Prevents accidental file-drop WebView navigation outside dropzones
 *  - Applies `native-desktop` / `native-macos` root CSS classes for crisp native chrome
 */
export function initNativeDesktopShell(): () => void {
  if (typeof window === 'undefined' || !isTauriDesktop()) {
    return () => {};
  }

  const root = document.documentElement;
  root.classList.add('native-desktop');
  if (isMacDesktop()) {
    root.classList.add('native-macos');
  }

  if (shellInitialized) {
    return () => {};
  }
  shellInitialized = true;

  const onContextMenu = (e: MouseEvent) => {
    if (e.defaultPrevented || e.shiftKey) return;
    if (isEditableElement(e.target)) return;
    const selection = window.getSelection?.()?.toString().trim() ?? '';
    if (selection.length > 0) return;
    e.preventDefault();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    // Block F5 & Cmd/Ctrl+R (allow Shift+Cmd/Ctrl+R for developer hard reload)
    if (e.key === 'F5' || (mod && key === 'r' && !e.shiftKey)) {
      e.preventDefault();
      return;
    }
    // Block browser print / save-html / view-source dialogs
    if (mod && (key === 'p' || key === 's' || key === 'u')) {
      if (key === 's' && isEditableElement(e.target)) {
        // Still suppress browser save-page popup; editors handle their own Ctrl/Cmd+S
        e.preventDefault();
        return;
      }
      e.preventDefault();
      return;
    }
    // Block Alt+Left / Alt+Right browser history navigation
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
    }
  };

  const onClickCapture = (e: MouseEvent) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a[href]');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(href)) return;
    // Open external links & target="_blank" links in the user's native system browser
    const isBlank = anchor.getAttribute('target') === '_blank';
    const isExternal = (() => {
      try {
        return new URL(href).origin !== window.location.origin;
      } catch {
        return true;
      }
    })();
    if (isBlank || isExternal) {
      e.preventDefault();
      e.stopPropagation();
      void openExternalUrl(href);
    }
  };

  const preventFileNavDragOver = (e: DragEvent) => {
    if (e.defaultPrevented) return;
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
    }
  };

  const preventFileNavDrop = (e: DragEvent) => {
    if (e.defaultPrevented) return;
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
    }
  };

  window.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('click', onClickCapture, true);
  window.addEventListener('dragover', preventFileNavDragOver);
  window.addEventListener('drop', preventFileNavDrop);

  return () => {
    shellInitialized = false;
    window.removeEventListener('contextmenu', onContextMenu);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('click', onClickCapture, true);
    window.removeEventListener('dragover', preventFileNavDragOver);
    window.removeEventListener('drop', preventFileNavDrop);
  };
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!url) return;
  if (isTauriDesktop()) {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(url);
      return;
    } catch {
      // fall through to window.open
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export async function syncDesktopWindowTheme(effectiveTheme: string): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const isLight = effectiveTheme === 'light' || effectiveTheme === 'warm';
    await getCurrentWindow().setTheme(isLight ? 'light' : 'dark');
  } catch {
    // ignore if unsupported on host OS
  }
}

export async function syncDesktopWindowBadgeAndTitle(params: {
  sectionTitle: string;
  unreadCount: number;
}): Promise<void> {
  const count = Math.max(0, Math.floor(params.unreadCount || 0));
  const titleText =
    count > 0
      ? `(${count > 99 ? '99+' : count}) ${params.sectionTitle} — NebulaLoom`
      : `${params.sectionTitle} — NebulaLoom`;

  if (typeof document !== 'undefined') {
    document.title = titleText;
  }

  if (!isTauriDesktop()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    await win.setTitle(titleText).catch(() => {});
    await win.setBadgeCount(count > 0 ? count : undefined).catch(() => {});
  } catch {
    // ignore platform differences
  }
}

export async function handleTitlebarDoubleClick(e: React.MouseEvent): Promise<void> {
  if (!isTauriDesktop()) return;
  const target = e.target;
  if (
    target instanceof Element &&
    target.closest('button, a, input, textarea, select, [role="button"]')
  ) {
    return;
  }
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().toggleMaximize();
  } catch {
    // ignore
  }
}

export async function notifyDesktopActivity(params: {
  title: string;
  body?: string;
  route?: string;
  channelId?: string;
  urgent?: boolean;
  allowForeground?: boolean;
}): Promise<void> {
  if (typeof document === 'undefined') return;
  const isBackgroundOrUnfocused = document.hidden || !document.hasFocus();

  // On Android native app, Web `new Notification()` is unsupported — route directly to native OS NotificationManager!
  if (isBackgroundOrUnfocused || params.allowForeground) {
    const sentNativeAndroid = showAndroidLocalNotification({
      title: params.title,
      body: params.body,
      route: params.route,
      channelId: params.channelId,
    });
    if (sentNativeAndroid) {
      return;
    }
  }

  if (!isBackgroundOrUnfocused && !params.allowForeground) return;

  if (isTauriDesktop()) {
    if (isBackgroundOrUnfocused) {
      try {
        const { getCurrentWindow, UserAttentionType } = await import('@tauri-apps/api/window');
        await getCurrentWindow().requestUserAttention(
          params.urgent ? UserAttentionType.Critical : UserAttentionType.Informational
        );
      } catch {
        // ignore
      }
    }
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const sentNativeDesktop = await invoke<boolean>('show_desktop_notification', {
        title: params.title,
        body: params.body || '',
      });
      if (sentNativeDesktop) {
        return;
      }
    } catch {
      // fall through to Web Notification API (e.g. Windows WebView2)
    }
  }

  try {
    if (typeof Notification !== 'undefined') {
      if (Notification.permission === 'granted') {
        new Notification(params.title, { body: params.body || undefined, silent: false });
      } else if (Notification.permission === 'default') {
        void Notification.requestPermission();
      }
    }
  } catch {
    // ignore notification API errors
  }
}
