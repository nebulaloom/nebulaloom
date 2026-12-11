import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Copy, LogOut, RefreshCw, Server } from 'lucide-react';
import { clearClientCache } from '../lib/client-cache';
import { isDynamicChunkLoadError, tryGuardedChunkReload } from '../lib/lazy-retry';
import { setActiveServerId, setActiveServerToken } from '../lib/server-connection';
import { ClientUpdateStrip } from './ClientUpdateStrip';
import { tl } from '../i18n';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  componentStack: string;
  copied: boolean;
}

/**
 * Top-level React ErrorBoundary preventing uncaught post-login render exceptions
 * from leaving the user on a silent solid-black screen (#020617).
 * Provides exact diagnostics, 1-tap copy, retry, server reset, and in-app auto-update.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = {
    error: null,
    componentStack: '',
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    if (isDynamicChunkLoadError(error) && tryGuardedChunkReload()) {
      return;
    }
    this.setState({
      error,
      componentStack: info.componentStack || '',
    });
    // eslint-disable-next-line no-console
    console.error('[NebulaLoom ErrorBoundary]', error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ error: null, componentStack: '', copied: false });
  };

  private handleResetAndReload = (resetServer: boolean) => {
    try {
      clearClientCache();
      setActiveServerToken(null);
      if (resetServer) {
        setActiveServerId(null);
      }
    } catch {
      // ignore storage failures
    }
    window.location.reload();
  };

  private handleCopyDiagnostics = () => {
    const err = this.state.error;
    const text = [
      `Error: ${err?.name || 'Error'}: ${err?.message || String(err)}`,
      err?.stack ? `\nStack:\n${err.stack}` : '',
      this.state.componentStack ? `\nComponentStack:${this.state.componentStack}` : '',
      `\nUA: ${navigator.userAgent}`,
    ].join('');
    void navigator.clipboard?.writeText(text).catch(() => {});
    this.setState({ copied: true });
    window.setTimeout(() => this.setState({ copied: false }), 2000);
  };

  render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    const msg = this.state.error.message || String(this.state.error);
    const isStaleChunk = isDynamicChunkLoadError(this.state.error);
    const stackPreview = (this.state.error.stack || this.state.componentStack || '').slice(0, 600);

    return (
      <div className="min-h-screen min-h-[100dvh] bg-slate-950 text-slate-100 flex items-center justify-center p-4 safe-pt safe-pb overflow-y-auto">
        <div className="w-full max-w-lg rounded-2xl border border-rose-500/40 bg-slate-900/95 p-5 sm:p-6 shadow-2xl space-y-4">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-bold text-white">
                {isStaleChunk
                  ? tl('服务端已发布新版本，请刷新页面', 'New Version Deployed — Reload Required')
                  : tl('页面渲染出现异常', 'Application Render Error')}
              </h1>
              <p className="text-xs text-slate-400 mt-1">
                {isStaleChunk
                  ? tl(
                      '当前页面加载的资源来自旧版本部署。点击下方「立即刷新」即可加载最新版本，不会丢失任何账号数据。',
                      'This tab referenced assets from an earlier deployment. Click Reload to load the latest build.'
                    )
                  : tl(
                      '应用捕获到了一个前端运行时错误（已拦截黑屏）。您可以重试、清除登录缓存重新进入，或直接检查客户端更新。',
                      'A frontend runtime error was caught safely. You can retry rendering, sign in again, switch servers, or check for client updates.'
                    )}
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 space-y-2">
            <div className="text-xs font-mono text-rose-300 break-all">{msg}</div>
            {stackPreview && (
              <pre className="text-[10px] font-mono text-slate-400 whitespace-pre-wrap break-all max-h-36 overflow-y-auto">
                {stackPreview}
              </pre>
            )}
            <button
              type="button"
              onClick={this.handleCopyDiagnostics}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              {this.state.copied
                ? tl('已复制错误详情', 'Error details copied')
                : tl('复制错误详情反馈开发者', 'Copy error details')}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={isStaleChunk ? () => window.location.reload() : this.handleRetry}
              className="keep-white inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {isStaleChunk ? tl('立即刷新', 'Reload Now') : tl('重试渲染', 'Retry')}
            </button>
            <button
              type="button"
              onClick={() => this.handleResetAndReload(false)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              {tl('重新登录', 'Sign In Again')}
            </button>
            <button
              type="button"
              onClick={() => this.handleResetAndReload(true)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-indigo-300 cursor-pointer"
            >
              <Server className="w-3.5 h-3.5" />
              {tl('切换服务器', 'Switch Server')}
            </button>
          </div>

          <div className="pt-3 border-t border-slate-800">
            <ClientUpdateStrip />
          </div>
        </div>
      </div>
    );
  }
}
