import { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  Copy,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Webhook,
  XCircle,
} from 'lucide-react';
import { invokePluginAction } from '../api';
import { useI18n } from '../i18n';

interface InboundBot {
  id: string;
  name: string;
  description: string;
  channelId: string;
  tokenPreview: string;
  requireHmac: boolean;
  enabled: boolean;
  hitCount: number;
  lastHitAt: string | null;
  createdAt: string;
}

interface OutboundWebhook {
  id: string;
  name: string;
  targetUrl: string;
  topics: string[];
  allowPrivate: boolean;
  enabled: boolean;
  createdAt: string;
}

interface DeliveryLog {
  id: string;
  direction: 'inbound' | 'outbound';
  targetId: string;
  targetName: string;
  eventTopic: string;
  statusCode: number;
  ok: boolean;
  latencyMs: number;
  summary: string;
  createdAt: string;
}

const TOPIC_LABELS: Record<string, string> = {
  '*': '全部事件 (*)',
  'im.message': '群聊/私聊消息',
  'oa.approval': 'OA 审批流变更',
  'tasks.updated': '待办任务更新',
  'docs.updated': '知识库文档更新',
  'rtc.tytalk.started': 'TyTalk 会议发起',
  'kernel.plugin.changed': '插件启停与隔离',
};

export function IntegrationsView({
  onToast,
}: {
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const [tab, setTab] = useState<'bots' | 'webhooks' | 'logs'>('bots');
  const [bots, setBots] = useState<InboundBot[]>([]);
  const [webhooks, setWebhooks] = useState<OutboundWebhook[]>([]);
  const [logs, setLogs] = useState<DeliveryLog[]>([]);
  const [availableTopics, setAvailableTopics] = useState<string[]>(['*']);
  const [channels, setChannels] = useState<Array<{ id: string; name: string }>>([]);

  // Create Inbound Bot form
  const [botName, setBotName] = useState('');
  const [botDesc, setBotDesc] = useState('');
  const [botChannel, setBotChannel] = useState('chn_general');
  const [botRequireHmac, setBotRequireHmac] = useState(false);
  const [newlyCreatedBot, setNewlyCreatedBot] = useState<{
    name: string;
    webhookUrl: string;
    hmacSecret?: string;
  } | null>(null);

  // Create Outbound Webhook form
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whTopics, setWhTopics] = useState<string[]>(['oa.approval', 'tasks.updated']);
  const [whAllowPrivate, setWhAllowPrivate] = useState(false);
  const [newlyCreatedSecret, setNewlyCreatedSecret] = useState<{ name: string; secret: string } | null>(
    null
  );
  const [busy, setBusy] = useState(false);

  const loadAll = async () => {
    try {
      const [ovRes, chRes] = await Promise.all([
        invokePluginAction<{
          bots: InboundBot[];
          webhooks: OutboundWebhook[];
          logs: DeliveryLog[];
          availableTopics: string[];
        }>('official.integrations', 'list_overview'),
        invokePluginAction<{ channels: Array<{ id: string; name: string }> }>(
          'official.im',
          'list_channels'
        ).catch(() => null),
      ]);
      setBots(ovRes.result.bots);
      setWebhooks(ovRes.result.webhooks);
      setLogs(ovRes.result.logs);
      setAvailableTopics(ovRes.result.availableTopics);
      if (chRes?.result.channels?.length) {
        setChannels(chRes.result.channels);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const copyText = (txt: string, label: string) => {
    void navigator.clipboard?.writeText(txt).catch(() => {});
    onToast(`已复制 ${label}`);
  };

  const handleCreateBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!botName.trim()) return;
    setBusy(true);
    try {
      const res = await invokePluginAction<{
        bot: InboundBot;
        webhookToken: string;
        webhookPath: string;
        hmacSecret?: string;
      }>('official.integrations', 'create_inbound_bot', {
        name: botName.trim(),
        description: botDesc.trim(),
        channelId: botChannel,
        requireHmac: botRequireHmac,
      });
      const fullUrl = `${window.location.origin}${res.result.webhookPath}`;
      setNewlyCreatedBot({
        name: res.result.bot.name,
        webhookUrl: fullUrl,
        hmacSecret: res.result.hmacSecret,
      });
      setBotName('');
      setBotDesc('');
      await loadAll();
      onToast(`自定义群机器人「${res.result.bot.name}」已创建，请立即保存 Webhook URL`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBot = async (botId: string) => {
    if (!window.confirm('确认删除该自定义机器人？其 Webhook 地址将立即失效。')) return;
    try {
      await invokePluginAction('official.integrations', 'delete_inbound_bot', { botId });
      await loadAll();
      onToast('群机器人已删除');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleToggleBot = async (bot: InboundBot) => {
    try {
      await invokePluginAction('official.integrations', 'toggle_inbound_bot', {
        botId: bot.id,
        enabled: !bot.enabled,
      });
      await loadAll();
      onToast(bot.enabled ? '机器人已暂停接收' : '机器人已重新启用');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whName.trim() || !whUrl.trim()) return;
    setBusy(true);
    try {
      const res = await invokePluginAction<{
        webhook: OutboundWebhook;
        signingSecret: string;
      }>('official.integrations', 'create_outbound_webhook', {
        name: whName.trim(),
        targetUrl: whUrl.trim(),
        topics: whTopics.length > 0 ? whTopics : ['*'],
        allowPrivate: whAllowPrivate,
      });
      setNewlyCreatedSecret({ name: res.result.webhook.name, secret: res.result.signingSecret });
      setWhName('');
      setWhUrl('');
      await loadAll();
      onToast(`出站事件 Webhook「${res.result.webhook.name}」已创建`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleTestWebhook = async (webhookId: string) => {
    setBusy(true);
    try {
      const res = await invokePluginAction<{
        ok: boolean;
        statusCode: number;
        latencyMs: number;
        summary: string;
      }>('official.integrations', 'test_outbound_webhook', { webhookId });
      await loadAll();
      onToast(
        res.result.ok
          ? `Ping 成功 (${res.result.latencyMs}ms): ${res.result.summary}`
          : `Ping 失败: ${res.result.summary}`,
        res.result.ok ? 'info' : 'error'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteWebhook = async (webhookId: string) => {
    if (!window.confirm('确认删除该出站 Webhook？')) return;
    try {
      await invokePluginAction('official.integrations', 'delete_outbound_webhook', { webhookId });
      await loadAll();
      onToast('出站 Webhook 已删除');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const toggleTopic = (topic: string) => {
    setWhTopics((prev) =>
      prev.includes(topic) ? prev.filter((t) => t !== topic) : [...prev, topic]
    );
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 overflow-y-auto h-full">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Webhook className="w-5 h-5 text-indigo-400" />
            <h2 className="text-xl font-bold text-white">
              {l('开放机器人与 Webhook 集成引擎', 'Open Bots & Webhook Integration Engine')}
            </h2>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
              cap:integrations/v1
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            {l(
              '外部 CI/CD、告警平台、CRM/ERP 可通过自定义群机器人向任意频道推送消息或 A2UI 卡片；组织内部审批/任务/文档事件亦可经由 HMAC-SHA256 签名与 SSRF 防火墙安全推送到外部系统。',
              'External CI/CD, alerting, and ERP tools can post text or A2UI cards into any channel via custom bots; internal events fan out securely with HMAC-SHA256 signatures and SSRF guard.'
            )}
          </p>
        </div>

        <button
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-300 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" /> {l('刷新', 'Refresh')}
        </button>
      </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
        <button
          onClick={() => setTab('bots')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer transition ${
            tab === 'bots'
              ? 'bg-indigo-600 text-white'
              : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
          }`}
        >
          <Bot className="w-4 h-4" /> {l('自定义群机器人', 'Inbound Bots')} ({bots.length})
        </button>
        <button
          onClick={() => setTab('webhooks')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer transition ${
            tab === 'webhooks'
              ? 'bg-indigo-600 text-white'
              : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
          }`}
        >
          <Send className="w-4 h-4" /> {l('出站事件订阅', 'Outbound Webhooks')} ({webhooks.length})
        </button>
        <button
          onClick={() => setTab('logs')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer transition ${
            tab === 'logs'
              ? 'bg-indigo-600 text-white'
              : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
          }`}
        >
          <Activity className="w-4 h-4" /> {l('投递日志', 'Delivery Logs')} ({logs.length})
        </button>
      </div>

      {/* ==================== TAB 1: INBOUND CUSTOM GROUP BOTS ==================== */}
      {tab === 'bots' && (
        <div className="space-y-5">
          <form
            onSubmit={handleCreateBot}
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3.5"
          >
            <div className="text-sm font-semibold text-white">创建入站自定义群机器人（Webhook 推送）</div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                required
                value={botName}
                onChange={(e) => setBotName(e.target.value)}
                placeholder="机器人名称（如：GitHub CI 发布机器人）"
                className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
              <select
                value={botChannel}
                onChange={(e) => setBotChannel(e.target.value)}
                className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-200"
              >
                {channels.length === 0 && <option value="chn_general"># 全员协同大厅</option>}
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    目标群聊：{c.name}
                  </option>
                ))}
              </select>
              <input
                value={botDesc}
                onChange={(e) => setBotDesc(e.target.value)}
                placeholder="用途备注（可选）"
                className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={botRequireHmac}
                  onChange={(e) => setBotRequireHmac(e.target.checked)}
                  className="rounded"
                />
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                强制要求 HMAC-SHA256 加签校验（`X-NebulaLoom-Signature-256`，密钥托管于 Secret Vault）
              </label>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" /> 生成 Webhook 机器人
              </button>
            </div>
          </form>

          {newlyCreatedBot && (
            <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/20 p-4 space-y-2.5 text-xs">
              <div className="font-semibold text-emerald-300">
                ✅ 机器人「{newlyCreatedBot.name}」创建成功！Token 与密钥仅展示这一次，请立即复制保存：
              </div>
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <code className="flex-1 min-w-0 rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 font-mono text-indigo-300 overflow-x-auto break-all">
                  {newlyCreatedBot.webhookUrl}
                </code>
                <button
                  onClick={() => copyText(newlyCreatedBot.webhookUrl, 'Webhook URL')}
                  className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" /> 复制 URL
                </button>
              </div>
              {newlyCreatedBot.hmacSecret && (
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <code className="flex-1 min-w-0 rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 font-mono text-amber-300 overflow-x-auto break-all">
                    HMAC Secret: {newlyCreatedBot.hmacSecret}
                  </code>
                  <button
                    onClick={() => copyText(newlyCreatedBot.hmacSecret!, 'HMAC Secret')}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <Copy className="w-3.5 h-3.5" /> 复制密钥
                  </button>
                </div>
              )}
              <div className="space-y-1">
                <div className="text-[11px] text-slate-400">快速 curl 推送 A2UI 卡片示例：</div>
                <pre className="rounded-lg bg-slate-950 border border-slate-800 p-3 font-mono text-[11px] text-slate-300 overflow-x-auto">
{`curl -X POST "${newlyCreatedBot.webhookUrl}" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"生产环境构建完成","badge":"CI/CD","tone":"success","text":"v1.2.0 镜像已发布并通过 28 项安全测试","fields":[{"label":"分支","value":"main"},{"label":"耗时","value":"42s"}]}'`}
                </pre>
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            {bots.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
                暂无自定义群机器人。创建一个后即可让 GitHub、监控告警或内部业务脚本直接发消息/卡片到群聊。
              </div>
            ) : (
              bots.map((b) => (
                <div
                  key={b.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-white">{b.name}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] ${
                          b.enabled
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {b.enabled ? '运行中' : '已停用'}
                      </span>
                      {b.requireHmac && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                          HMAC-SHA256
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      目标群：{b.channelId} · Token：{b.tokenPreview} · 累计推送：{b.hitCount} 次
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => void handleToggleBot(b)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                    >
                      {b.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      onClick={() => void handleDeleteBot(b.id)}
                      className="p-2 rounded-lg bg-rose-600/15 hover:bg-rose-600/30 border border-rose-500/30 text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 2: OUTBOUND EVENT WEBHOOKS ==================== */}
      {tab === 'webhooks' && (
        <div className="space-y-5">
          <form
            onSubmit={handleCreateWebhook}
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
          >
            <div className="text-sm font-semibold text-white">创建出站事件订阅 Webhook（HMAC-SHA256 签名 + SSRF 出站防护）</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                required
                value={whName}
                onChange={(e) => setWhName(e.target.value)}
                placeholder="订阅名称（如：ERP 审批同步回调）"
                className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
              />
              <input
                required
                value={whUrl}
                onChange={(e) => setWhUrl(e.target.value)}
                placeholder="目标回调 URL（https://api.yourcompany.com/hooks/nebulaloom）"
                className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-400">订阅事件主题：</div>
              <div className="flex flex-wrap gap-1.5">
                {availableTopics.map((topic) => (
                  <button
                    key={topic}
                    type="button"
                    onClick={() => toggleTopic(topic)}
                    className={`px-2.5 py-1 rounded-lg text-xs cursor-pointer border transition ${
                      whTopics.includes(topic)
                        ? 'bg-indigo-600 border-indigo-500 text-white'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {TOPIC_LABELS[topic] ?? topic}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={whAllowPrivate}
                  onChange={(e) => setWhAllowPrivate(e.target.checked)}
                />
                允许内网回调地址（默认被 SSRF 防火墙阻断；云元数据 169.254.169.254 永不放行）
              </label>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" /> 创建出站 Webhook
              </button>
            </div>
          </form>

          {newlyCreatedSecret && (
            <div className="rounded-2xl border border-amber-500/40 bg-amber-950/20 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-semibold text-amber-300">
                  「{newlyCreatedSecret.name}」签名密钥（已 AES-256 存入 Vault，仅展示一次）：
                </div>
                <code className="font-mono text-white mt-1 block">{newlyCreatedSecret.secret}</code>
              </div>
              <button
                onClick={() => copyText(newlyCreatedSecret.secret, 'Signing Secret')}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" /> 复制签名密钥
              </button>
            </div>
          )}

          <div className="space-y-2.5">
            {webhooks.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
                暂无出站事件订阅。
              </div>
            ) : (
              webhooks.map((w) => (
                <div
                  key={w.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="text-sm font-semibold text-white">{w.name}</div>
                    <div className="text-xs font-mono text-indigo-300 truncate">{w.targetUrl}</div>
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {w.topics.map((t) => (
                        <span
                          key={t}
                          className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px] text-slate-400 font-mono"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      disabled={busy}
                      onClick={() => void handleTestWebhook(w.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5 text-emerald-400" /> 发送测试 Ping
                    </button>
                    <button
                      onClick={() => void handleDeleteWebhook(w.id)}
                      className="p-2 rounded-lg bg-rose-600/15 hover:bg-rose-600/30 border border-rose-500/30 text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 3: DELIVERY AUDIT LOGS ==================== */}
      {tab === 'logs' && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
              <tr>
                <th className="px-4 py-3 font-medium">方向 / 状态</th>
                <th className="px-4 py-3 font-medium">机器人 / 订阅名</th>
                <th className="px-4 py-3 font-medium">事件主题</th>
                <th className="px-4 py-3 font-medium">详情摘要</th>
                <th className="px-4 py-3 font-medium text-right">耗时 / 时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {logs.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                    暂无投递记录
                  </td>
                </tr>
              )}
              {logs.map((l) => (
                <tr key={l.id} className="hover:bg-slate-800/30">
                  <td className="px-4 py-3 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5">
                      {l.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-rose-400" />
                      )}
                      <span className="font-mono text-[11px] text-slate-300">
                        {l.direction === 'inbound' ? '入站' : '出站'} {l.statusCode || 'ERR'}
                      </span>
                    </span>
                  </td>
                  <td className="px-4 py-3 font-medium text-white">{l.targetName}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-indigo-300">{l.eventTopic}</td>
                  <td className="px-4 py-3 text-slate-300 max-w-md truncate">{l.summary}</td>
                  <td className="px-4 py-3 text-right font-mono text-[11px] text-slate-400 whitespace-nowrap">
                    {l.latencyMs}ms · {new Date(l.createdAt).toLocaleTimeString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
