<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-wordmark-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-wordmark-light.svg" />
  <img alt="NebulaLoom — Modular Organization OS" src="./docs/assets/logo-wordmark-light.svg" width="440" />
</picture>

<br />

**AI-Native, Security-First, Infinitely Extensible Modular Organization OS**

*One unified client for your entire organization — add or extend business plugins anytime, never obsolete.*

**English** | [简体中文](./README.zh-CN.md) | [Official Website](https://nebulaloom.com) | [Live Demo](https://test.nebulaloom.com) | [Plugin Hub](https://hub.nebulaloom.com) | [Clients](./docs/CLIENTS.md) | [Self-Hosting](./docs/SELF_HOSTING.md) | [Commercial License](./COMMERCIAL-LICENSE.md)

</div>

---

## Why NebulaLoom?

NebulaLoom is a self-hosted, plugin-first collaboration and business operating system that unifies team communication, knowledge management, approvals, meetings, and AI workflows in one client:

- **Zero-Config Personal Mode → Enterprise Multi-User HA**: Start locally in 1 command with zero external dependencies (embedded PGlite + raw `local-fs` disk storage). Enable `official.auth-org` for accounts & RBAC, and switch via `.env` to **PostgreSQL 16 + Redis 7 (Pub/Sub & shared TTL presence) + S3-compatible object storage (MinIO / AWS S3 / R2 / OSS / COS)** without code changes.
- **Never-Obsolete Recursive Extensibility**: Built on versioned capability contracts (`cap:messaging/v1`, `cap:identity/v1`, `cap:tasks/v1`, `cap:docs/v1`, `cap:rtc/v1`, `cap:integrations/v1`, `cap:storage/v1`). Supports **plugins extending plugins** via Hook Pipelines, UI Extension Slots, **A2UI Interactive Cards (`a2ui/v1`)**, **A2UI Dynamic Page Engine (`a2ui/page-v1`)**, Entity Extensions, cross-plugin ACL `Cmd+K` Global Search, 1-click WebUI `.js/.mjs` plugin import, and zero lock-in data export.
- **Full Internationalization (`en` / `zh-CN`) & Multi-Theme UI**: Built-in WebUI i18n with auto browser detection and instant theme switching.
- **Official Workplace Plugin Suite**:
  - `official.auth-org` — Accounts, org hierarchy, and dynamic RBAC permission matrix.
  - `official.im` — Direct messages, group chats, rich media previews (lightbox, Range 206 audio/video, voice notes, inline PDF), quote replies, emoji reactions, recall, `@mentions`, A2UI cards, and UI slots.
  - `official.oa-approval` — Approval workflows with live IM cards, extension hooks, and critical AI tool confirmation.
  - `official.tasks` — Collaborative tasks & Kanban board (100% rendered via `a2ui/page-v1`, bidirectional IM card sync).
  - `official.docs` — Multi-format collaborative knowledge base: nested document-as-directory trees, rich text with **Word (`.docx`) import/export**, **Univer Sheets (Apache-2.0) online Excel (`.xlsx`/`.csv`)** with real formula calculation, native **PDF viewer with page-anchored annotations**, WebSocket real-time co-editing, and immutable revision history with 1-click rollback.
  - `official.rtc-p2p` — **Zero-dependency, $0 free WebRTC P2P** audio/video & screen-sharing calls (built-in unicast signaling over NebulaLoom's realtime bus, Perfect Negotiation mesh up to 8 peers, preloaded public STUN + optional encrypted self-hosted TURN, live NAT/STUN diagnostic probe, and `cap:rtc/v1` coexistence with TyTalk).
  - `official.rtc-tytalk` — Audio/video & 1080p screen-sharing meetings powered by TyTalk RTC (avatar grid by default, on-demand video/screen stage, creator-only manual end + auto-end when all participants leave, floating mini-capsule).
  - `official.integrations` — Custom inbound group bots (`/api/webhooks/in/:token` with HMAC-SHA256 verification & A2UI cards) + outbound HMAC-signed event webhooks with SSRF firewall and delivery logs.
  - `official.openclaw` — Native **OpenClaw Channel & Bot Bridge** (`/ws/openclaw` WebSocket stream + `/api/openclaw/v1/*` Bot API + Direct Gateway mode) with ready-to-install [OpenClaw channel extension](./extensions/openclaw-channel-nebulaloom/) so OpenClaw bots work in both 1-on-1 DMs and team group chats.
  - `official.automation` — **Programmable Automation & Custom Data-Processing Hub** (Cron scheduler, cross-plugin domain event triggers, HMAC-signed Webhooks `/api/automation/hooks/:token`, locked-down `node:vm` custom JS script sandbox with persistent per-flow KV state, AI LLM processing steps, SSRF-guarded HTTP, Human-in-the-Loop IM approval gates, 6 built-in templates & natural-language flow generation).
- **7-Layer Defense-in-Depth Security**: Default loopback binding guard, `User ∩ Plugin` permission intersection, SSRF egress firewall, per-plugin PostgreSQL schema & real DB Role isolation, `worker_threads` watchdog sandbox, Redis multi-node event bus & ephemeral state, AES-256-GCM Secret Vault, Ed25519 supply-chain signing & offline commercial license verification, critical AI action human-in-the-loop interception, SHA-256 hash-chained audit logs, and Safe Mode / Quarantine.
- **Built-In AI Harness, Plugin Studio & Central Hub**: Model-agnostic AI gateway (DeepSeek V4 Pro / Flash, OpenAI-compatible, Anthropic, Ollama, built-in demo mode), automatic permission-scoped tool discovery, natural-language sandboxed Plugin Studio, and a standalone Central Developer Hub (`packages/hub`) supporting public/private org registries, security scanning, Ed25519 signing, and commercial licensing.

---

## Quick Start

```bash
# 1. Install dependencies (Node.js >= 22, pnpm >= 9)
pnpm install

# 2. Build all 17 workspace packages & unified Web client
pnpm build

# 3. Run all 24 security, multi-workspace & end-to-end test suites (66+ tests)
pnpm test

# 4. Start NebulaLoom Organization OS (http://127.0.0.1:3100, embedded PGlite)
pnpm start

# 5. (Optional) Start Central Developer Hub & Marketplace (http://127.0.0.1:3200)
pnpm run hub
```

## Production Deployment (Docker Compose)

```bash
# Lite Single-Box Mode (embedded PGlite + local-fs blobs, 1 command):
cp .env.example .env
docker compose up -d --build

# Enterprise HA Mode (PostgreSQL 16 + Redis 7 + MinIO/S3):
# Uncomment HA vars in .env, then run:
docker compose --profile ha up -d --build
```

Readiness probe: `GET /api/health` (exposes version, uptime, `dbDriver`, `eventBusDriver`, `ephemeralDriver`, `storageDriver`, enabled plugins, and active capabilities).

See [docs/SELF_HOSTING.md](./docs/SELF_HOSTING.md) for Nginx/Caddy HTTPS reverse proxy configs and [docs/PLUGIN_DEVELOPMENT.md](./docs/PLUGIN_DEVELOPMENT.md) for building, importing, and publishing plugins.

## Desktop & Mobile Clients (macOS / Windows / Linux / Android / iOS / PWA)

Download prebuilt unified clients from **[GitHub Releases](https://github.com/nebulaloom/nebulaloom/releases)** and connect to any self-hosted NebulaLoom server (with multi-server switching and mobile-first responsive UI):

- **Desktop (Tauri v2)**: macOS Apple Silicon & Intel (`.dmg`), Windows x64 (`.exe` / `.msi`), Linux x64 (`.deb` / `.AppImage`) — see [apps/desktop/README.md](./apps/desktop/README.md).
- **Mobile (Capacitor 7 + PWA)**: Signed Android `.apk`, iOS `.ipa` / Simulator bundle, plus instant Browser PWA install — see [apps/mobile/README.md](./apps/mobile/README.md).
- Full download, server connection, Apple signing/notarization, and local build guide: **[docs/CLIENTS.md](./docs/CLIENTS.md)**.

> **macOS First-Launch Note**: Community `.dmg` builds are not Apple-notarized yet. If macOS displays *"NebulaLoom" is damaged and can't be opened*, drag `NebulaLoom.app` to `/Applications` and run `xattr -dr com.apple.quarantine /Applications/NebulaLoom.app` in Terminal (see [docs/CLIENTS.md](./docs/CLIENTS.md) for fallback steps).

---

## Architecture RFCs

- [RFC-001: Microkernel Protocol & Never-Obsolete Evolution](./docs/rfc/001-microkernel-and-protocol.md)
- [RFC-002: Seven-Layer Defense-in-Depth Security Baseline](./docs/rfc/002-security-baseline.md)
- [RFC-003: Central Developer Hub, Private Registries & Commercial Licensing](./docs/rfc/003-hub-and-commercial-license.md)
- [RFC-004: Plugin Collaboration Protocol v2 (Resource URI, Links, Domain Events, Scheduler & Multi-Provider SPI)](./docs/rfc/004-plugin-collaboration-protocol-v2.md)

---

## Monorepo Layout (17 Workspace Packages)

```text
packages/
  protocol/       # @nebulaloom/protocol (MIT) — Manifest, Capability SPI, A2UI Cards/Pages & Search SPI
  sdk/            # @nebulaloom/sdk (MIT)      — Plugin SDK (definePlugin, typed PluginContext)
  security/       # @nebulaloom/security       — PolicyEngine, SSRF Guard, Vault, Ed25519, Audit Chain, Scanner
  kernel/         # @nebulaloom/kernel         — Microkernel (IoC, PGlite/Postgres isolation, Worker Sandbox, Redis Bus)
  harness/        # @nebulaloom/harness        — AI Harness (Model Gateway, HITL Approvals) & Plugin Studio
  hub/            # @nebulaloom/hub            — Central Developer Hub & Commercial Plugin Marketplace
  cli/            # @nebulaloom/cli            — Developer CLI (plugin init / validate / publish)
  server/         # @nebulaloom/server         — Hono HTTP + WebSocket Gateway + Inbound Webhook Gateway + CLI
plugins/
  auth-org/       # Accounts, Org Directory & Dynamic RBAC (with idempotent defaultRoles auto-sync)
  im/             # Team Chat (DM, Groups, Member Management, Signed Attachments, A2UI Cards, Slots)
  oa-approval/    # OA Approvals (Interactive IM Cards + Hook Extension Pipeline)
  tasks/          # Collaborative Tasks & Kanban Board (A2UI Page Driven + IM Bidirectional Sync)
  docs/           # Multi-Format Collaborative Knowledge Base (Nested Trees, Word .docx, Univer Excel .xlsx, PDF)
  rtc-p2p/        # Zero-Dependency Free WebRTC P2P Voice/Video/Screen-Share Mesh
  rtc-tytalk/     # TyTalk Real-Time Audio/Video & Screen-Share Meetings
  integrations/   # Custom Group Bots & HMAC-SHA256 Signed Outbound Event Webhooks
apps/
  web/            # Unified Client Shell (React 19 + Tailwind v4 + Mobile Responsive + Multi-Server + PWA)
  desktop/        # Unified Native Desktop Client (Tauri v2: macOS / Windows / Linux)
  mobile/         # Unified Native Mobile Client (Capacitor 7: Android APK / iOS IPA)
```

---

## Licensing

NebulaLoom is **source-open and dual-licensed** (see [LICENSE](./LICENSE) and [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)):

- **Personal, Educational, Research & Non-Commercial Use**: **Free** under the **PolyForm Noncommercial License 1.0.0**.
- **Plugin Ecosystem SDK (`packages/sdk`, `packages/protocol`)**: **MIT License** — build open-source or commercial plugins freely.
- **Commercial / Enterprise / SaaS / OEM Use**: **Paid Commercial License required**. Please contact the author at `stephen@orangelab.cn` or via [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md).
