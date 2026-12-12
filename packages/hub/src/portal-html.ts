export function renderHubPortalHtml(
  hubId: string,
  publicKeyPem: string,
  turnstileSiteKey?: string | null
): string {
  const escapedKey = publicKeyPem.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cleanSiteKey = (turnstileSiteKey ?? '').trim();
  const escapedSiteKey = cleanSiteKey.replace(/["'<>]/g, '');
  const turnstileHeadScript = escapedSiteKey
    ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>'
    : '';
  const turnstileWidgetHtml = escapedSiteKey
    ? `<div class="cf-turnstile" data-sitekey="${escapedSiteKey}" data-theme="dark" data-callback="onHubTurnstile" data-expired-callback="onHubTurnstileExpired" style="margin-bottom:10px;"></div>`
    : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>NebulaLoom Hub — 中心开发者平台与插件生态市场</title>
  ${turnstileHeadScript}
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect x='2' y='2' width='60' height='60' rx='15' fill='%234338CA'/%3E%3Cg transform='translate(32 32) rotate(-45)'%3E%3Crect x='-17' y='-7.5' width='34' height='15' rx='5' fill='none' stroke='%23C4B5FD' stroke-width='4.5'/%3E%3C/g%3E%3Cg transform='translate(32 32) rotate(45)'%3E%3Crect x='-17' y='-7.5' width='34' height='15' rx='5' fill='none' stroke='%237DD3FC' stroke-width='4.5'/%3E%3C/g%3E%3Ccircle cx='32' cy='32' r='2.5' fill='%237DD3FC'/%3E%3C/svg%3E" />
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; background: #020617; color: #e2e8f0; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 16px 28px; border-bottom: 1px solid #1e293b; background: #0f172a; }
    .brand { font-weight: 800; font-size: 18px; color: #fff; display: flex; align-items: center; gap: 10px; }
    .badge { font-size: 11px; padding: 3px 8px; border-radius: 999px; background: rgba(99,102,241,0.2); color: #a5b4fc; border: 1px solid rgba(99,102,241,0.4); }
    main { max-width: 1160px; margin: 28px auto; padding: 0 20px; display: grid; gap: 20px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 16px; }
    .card { background: #0f172a; border: 1px solid #1e293b; border-radius: 14px; padding: 18px; }
    h2 { margin: 0 0 12px; font-size: 15px; color: #fff; }
    input, select, textarea { width: 100%; background: #020617; color: #fff; border: 1px solid #334155; border-radius: 8px; padding: 8px 10px; font-size: 12px; margin-bottom: 8px; }
    textarea { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    button { background: #4f46e5; color: #fff; border: 0; border-radius: 8px; padding: 8px 14px; font-size: 12px; font-weight: 600; cursor: pointer; }
    button:hover { background: #6366f1; }
    button.sec { background: #1e293b; color: #cbd5e1; }
    button.green { background: #059669; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .meta { font-size: 11px; color: #94a3b8; }
    pre { background: #020617; border: 1px solid #1e293b; padding: 10px; border-radius: 8px; font-size: 11px; overflow-x: auto; color: #86efac; }
    .pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; }
    .pill-free { background: rgba(16,185,129,0.2); color: #6ee7b7; }
    .pill-comm { background: rgba(245,158,11,0.2); color: #fcd34d; }
    .pill-priv { background: rgba(139,92,246,0.2); color: #c4b5fd; }
    #toast { position: fixed; bottom: 20px; right: 20px; background: #1e293b; border: 1px solid #6366f1; padding: 10px 16px; border-radius: 10px; font-size: 12px; display: none; max-width: 440px; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="30" height="30" fill="none">
        <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#hbg)"/>
        <defs>
          <linearGradient id="hbg" x1="4" y1="4" x2="60" y2="60" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#1E1B4B"/><stop offset="52%" stop-color="#4338CA"/><stop offset="100%" stop-color="#6D28D9"/>
          </linearGradient>
        </defs>
        <g transform="translate(32 32) rotate(-45)"><rect x="-17" y="-7.5" width="34" height="15" rx="5" stroke="#DDD6FE" stroke-width="4.5"/></g>
        <g transform="translate(32 32) rotate(45)"><rect x="-17" y="-7.5" width="34" height="15" rx="5" stroke="#BAE6FD" stroke-width="4.5"/></g>
        <circle cx="32" cy="32" r="2.2" fill="#7DD3FC"/>
      </svg>
      <span>NebulaLoom Hub</span>
      <span class="badge">${hubId}</span>
    </div>
    <div id="userStatus" class="meta">未登录</div>
  </header>

  <main>
    <div class="grid-2">
      <div class="card">
        <h2>开发者账号（注册 / 登录 / 收入分成）</h2>
        <div class="row">
          <input id="authUser" placeholder="用户名 (如 alice)" style="flex:1" />
          <input id="authPass" type="password" placeholder="密码 (≥6位)" style="flex:1" />
        </div>
        ${turnstileWidgetHtml}
        <div class="row">
          <button onclick="doRegister()">注册新开发者</button>
          <button class="sec" onclick="doLogin()">登录</button>
          <button class="sec" onclick="createOrg()">创建私有组织源</button>
        </div>
        <div id="devTokenBox" class="meta" style="margin-top:10px; word-break:break-all;"></div>
      </div>

      <div class="card">
        <h2>Hub Ed25519 信任公钥（自部署离线验签根证书）</h2>
        <pre style="max-height:110px">${escapedKey}</pre>
      </div>
    </div>

    <div class="card">
      <h2>上传并发布插件（自动执行 VM 沙箱校验 + 静态安全扫描 + Ed25519 签名）</h2>
      <div class="row">
        <select id="pubVisibility" style="max-width:220px">
          <option value="public-free">公开发布（免费开源）</option>
          <option value="commercial">公开发布（商业收费 · Ed25519离线授权）</option>
          <option value="private">组织私有管理（仅限授权实例下载）</option>
        </select>
        <input id="pubPrice" type="number" value="9900" placeholder="价格（分，商业版有效）" style="max-width:180px" />
        <input id="pubNotes" placeholder="版本发布说明" style="flex:1" />
        <button class="green" onclick="publishPlugin()">扫描、签名并发布</button>
      </div>
      <textarea id="pubCode" rows="8">// 在此粘贴 NebulaLoom SDK 插件源码（或从自部署端 Plugin Studio 一键推送）
module.exports = definePlugin({
  manifest: {
    id: 'community.hello-hub',
    name: '社区示例打卡插件',
    version: '1.0.0',
    description: '由开发者通过中心平台上传并经过 Ed25519 签名的业务插件。',
    pricing: { model: 'free', licenseCheck: 'none' },
    permissions: { declare: [{ key: 'checkin.use', name: '使用打卡', defaultRoles: ['owner','admin','member'], riskLevel: 'write' }], request: [] },
    ui: { navItems: [{ id: 'checkin_nav', label: '每日打卡', icon: 'sparkles', route: '/custom/community.hello-hub', order: 70 }], exposeSlots: [], injectSlots: [] }
  },
  async setup(ctx) {
    await ctx.db.exec('CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, title TEXT NOT NULL, details TEXT NOT NULL DEFAULT \\'\\', status TEXT NOT NULL DEFAULT \\'ok\\', created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());');
    ctx.actions.register('get_schema', async () => ({ pluginId: ctx.pluginId, name: ctx.manifest.name, description: ctx.manifest.description }));
    ctx.actions.register('list_records', async (_p, { principal }) => ({ records: await ctx.db.query('SELECT * FROM records WHERE workspace_id = $1 ORDER BY created_at DESC', [principal.workspaceId]) }));
    ctx.actions.register('create_record', async (p, { principal }) => {
      const id = 'chk_' + crypto.randomUUID().slice(0, 8);
      await ctx.db.query('INSERT INTO records (id, workspace_id, title, details, created_by) VALUES ($1,$2,$3,$4,$5)', [id, principal.workspaceId, String(p.title || '每日打卡'), String(p.details || ''), principal.id]);
      return { id };
    });
  }
});</textarea>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between; margin-bottom:12px">
        <h2 style="margin:0">中心插件市场目录</h2>
        <button class="sec" onclick="loadCatalog()">刷新列表</button>
      </div>
      <div id="catalogGrid" class="grid-2"></div>
    </div>

    <div id="licenseModal" class="card" style="display:none; border-color:#f59e0b">
      <h2>已签发商业 Ed25519 离线许可证（可复制到任意内网自部署实例验签启用）</h2>
      <pre id="licenseOutput"></pre>
    </div>
  </main>

  <div id="toast"></div>

  <script>
    let currentToken = localStorage.getItem('ol_hub_token') || '';
    function toast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      setTimeout(() => el.style.display = 'none', 4500);
    }
    async function api(path, opts = {}) {
      const headers = { 'Content-Type': 'application/json' };
      if (currentToken) headers.Authorization = 'Bearer ' + currentToken;
      const res = await fetch(path, { ...opts, headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Request failed');
      return data;
    }
    async function refreshMe() {
      try {
        const data = await api('/hub/api/auth/me');
        if (data.developer) {
          document.getElementById('userStatus').textContent =
            '已登录：' + data.developer.displayName + ' (@' + data.developer.username + ') · 开发者分成余额：¥' + (data.developer.balanceCents / 100).toFixed(2);
          document.getElementById('devTokenBox').textContent = currentToken ? '当前 API Token（用于 CLI 或自部署端）：' + currentToken : '';
        }
      } catch {}
    }
    let hubTurnstileToken = '';
    window.onHubTurnstile = function (tok) { hubTurnstileToken = tok || ''; };
    window.onHubTurnstileExpired = function () { hubTurnstileToken = ''; };
    async function doRegister() {
      try {
        const username = document.getElementById('authUser').value;
        const password = document.getElementById('authPass').value;
        const payload = { username, displayName: username, password };
        if (hubTurnstileToken) payload.turnstileToken = hubTurnstileToken;
        const res = await api('/hub/api/auth/register', { method: 'POST', body: JSON.stringify(payload) });
        currentToken = res.apiToken;
        localStorage.setItem('ol_hub_token', currentToken);
        toast('开发者账号注册成功！');
        await refreshMe(); await loadCatalog();
      } catch (e) {
        hubTurnstileToken = '';
        if (window.turnstile && window.turnstile.reset) { try { window.turnstile.reset(); } catch {} }
        toast('❌ ' + e.message);
      }
    }
    async function doLogin() {
      try {
        const username = document.getElementById('authUser').value;
        const password = document.getElementById('authPass').value;
        const res = await api('/hub/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
        currentToken = res.apiToken;
        localStorage.setItem('ol_hub_token', currentToken);
        toast('登录成功！');
        await refreshMe(); await loadCatalog();
      } catch (e) { toast('❌ ' + e.message); }
    }
    async function createOrg() {
      const slug = prompt('请输入企业私有组织标识（如 acme-corp）：');
      if (!slug) return;
      try {
        const res = await api('/hub/api/orgs', { method: 'POST', body: JSON.stringify({ slug, name: slug }) });
        document.getElementById('devTokenBox').textContent = '组织私有拉取 Token（请妥善保存，配置到自部署实例）：' + res.orgAccessToken;
        toast('组织 ' + slug + ' 创建成功！');
      } catch (e) { toast('❌ ' + e.message); }
    }
    async function publishPlugin() {
      try {
        const visibility = document.getElementById('pubVisibility').value;
        const priceCents = Number(document.getElementById('pubPrice').value || 0);
        const releaseNotes = document.getElementById('pubNotes').value;
        const sourceCode = document.getElementById('pubCode').value;
        const res = await api('/hub/api/plugins/publish', {
          method: 'POST',
          body: JSON.stringify({ visibility, priceCents, releaseNotes, sourceCode })
        });
        toast('✅ 插件 ' + res.plugin.id + ' v' + res.release.version + ' 已通过安全扫描（' + res.release.securityScore + '分）并完成 Ed25519 签名上架！');
        await loadCatalog();
      } catch (e) { toast('❌ ' + e.message); }
    }
    async function buyPlugin(pluginId) {
      const fp = prompt('可选：绑定你的自部署实例指纹（留空则签发通用组织离线 License）：') || '';
      try {
        const res = await api('/hub/api/plugins/' + encodeURIComponent(pluginId) + '/purchase', {
          method: 'POST',
          body: JSON.stringify({ instanceFingerprint: fp, maxSeats: 200 })
        });
        document.getElementById('licenseModal').style.display = 'block';
        document.getElementById('licenseOutput').textContent = res.licenseToken;
        toast('🎉 商业授权购买成功！开发者获得 85% 分成，离线许可证已生成。');
        await refreshMe();
      } catch (e) { toast('❌ ' + e.message); }
    }
    async function loadCatalog() {
      const data = await api('/hub/api/catalog');
      const grid = document.getElementById('catalogGrid');
      grid.innerHTML = data.plugins.map(p => {
        const pillClass = p.visibility === 'commercial' ? 'pill-comm' : p.visibility === 'private' ? 'pill-priv' : 'pill-free';
        const priceText = p.visibility === 'commercial' ? '¥' + (p.priceCents/100).toFixed(2) + '/年' : p.visibility === 'private' ? '组织私有' : '免费开源';
        return '<div class="card" style="background:#020617">' +
          '<div class="row" style="justify-content:space-between"><strong>' + p.name + '</strong><span class="pill ' + pillClass + '">' + priceText + '</span></div>' +
          '<div class="meta" style="margin:4px 0 8px">' + p.id + ' · v' + p.latestVersion + ' · 安全分 ' + p.securityScore + '/100 · 下载 ' + p.downloads + '</div>' +
          '<p class="meta" style="color:#cbd5e1;line-height:1.5">' + p.description + '</p>' +
          '<div class="row" style="margin-top:10px">' +
          (p.visibility === 'commercial' ? '<button onclick="buyPlugin(\\'' + p.id + '\\')">购买离线商业授权</button>' : '<span class="meta">可在任意 NebulaLoom 自部署端一键验签安装</span>') +
          '</div></div>';
      }).join('');
    }
    refreshMe(); loadCatalog();
  </script>
</body>
</html>`;
}
