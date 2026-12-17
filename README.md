<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-wordmark-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-wordmark-light.svg" />
  <img alt="NebulaLoom — Modular Organization OS" src="./docs/assets/logo-wordmark-light.svg" width="420" />
</picture>

<br />

**AI-Native, Security-First, Infinitely Extensible Self-Hosted Organization OS**

*One unified client for team chat, docs, meetings, tasks, approvals, and AI automation — extend with plugins anytime, never obsolete.*

<p>
  <a href="https://github.com/nebulaloom/nebulaloom/releases"><img alt="Release" src="https://img.shields.io/badge/release-v2.4.0-4F46E5?style=flat-square" /></a>
  <a href="https://app.nebulaloom.com"><img alt="Official Cloud" src="https://img.shields.io/badge/cloud-app.nebulaloom.com-059669?style=flat-square" /></a>
  <a href="./docs/CLIENTS.md"><img alt="Platforms" src="https://img.shields.io/badge/clients-macOS%20%7C%20Win%20%7C%20Linux%20%7C%20Android%20%7C%20iOS%20%7C%20PWA-0284C7?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-PolyForm_NC_%2B_MIT_SDK-7C3AED?style=flat-square" /></a>
</p>

**English** · [简体中文](./README.zh-CN.md) · [Website](https://nebulaloom.com) · [Official Cloud](https://app.nebulaloom.com) · [Plugin Hub](https://hub.nebulaloom.com) · [Clients](./docs/CLIENTS.md) · [Self-Hosting](./docs/SELF_HOSTING.md) · [Commercial License](./COMMERCIAL-LICENSE.md)

</div>

---

## What is NebulaLoom?

Instead of gluing together separate apps for chat, video calls, docs, tasks, approvals, bots, and workflow automation, **NebulaLoom** brings them into **one self-hosted workspace powered by a microkernel plugin OS**.

- **One Client, Every Platform** — Native Desktop (macOS / Windows / Linux), Mobile (Android / iOS), and Web/PWA with multi-server switching, live multi-site unread inbox, 15 locales, and instant theme switching.
- **v2.x Cross-Site Project Spaces & AI Project Manager** — Collaborate across organizations and self-hosted servers via QR / invite preview-confirm without exposing internal org directories or docs; includes project chat, explicitly authorized docs, tasks, meetings, HITL-approved AI Project Manager with periodic follow-ups, and atomic revocation on leave or archive.
- **v2.1–2.4 Identity Portability, Self-Host Lifecycle & Enterprise Governance** — Mutual proof-of-control account linking & offline Ed25519 contact recovery (works even after old-server shutdown, zero enterprise data carried out), Lite/HA setup wizard, isolated non-destructive backup restore drills, compliance audit CSV export, Ed25519 commercial licensing & 1-click MIT SDK scaffold export.
- **14 Official Plugins Out of the Box** — Team chat, **$0 free WebRTC P2P calls**, TyTalk HD meetings, Word/Excel/PDF knowledge base, Multi-Base tables, Team Calendar, AI Meeting Minutes, IMAP/SMTP Mail, Kanban tasks, OA approvals, programmable automation, and native **OpenClaw** bots.
- **Zero-Config Start → Enterprise HA** — Launch locally in 60 seconds with embedded PGlite (`$0` external deps), then scale via `.env` to PostgreSQL 16 + Redis 7 + S3/MinIO without touching code.
- **AI & Security Built Into the Core** — Model-agnostic AI gateway (DeepSeek / OpenAI / Anthropic / Ollama), natural-language Plugin Studio, and 7-layer sandbox isolation.

---

## Architecture at a Glance

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-en-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-en-light.svg" />
  <img alt="NebulaLoom Microkernel Architecture" src="./docs/assets/architecture-en-light.svg" width="100%" />
</picture>
</div>

---

## Official Plugin Suite

Everything in NebulaLoom is a modular plugin built on versioned capability contracts (`@nebulaloom/sdk`, **MIT**). Enable only what your team needs, import local `.mjs` plugins in 1 click, or install from the Central Hub:

| Category | Plugin | What It Does | Highlights |
| :--- | :--- | :--- | :--- |
| **Communication** | `official.im` | Team Chat & Direct Messages | Groups/DMs, lightbox, Range 206 audio/video, voice notes, inline PDF, quote replies, `@mentions`, A2UI interactive cards |
| **Voice & Video** | `official.rtc-p2p` | **$0 Free WebRTC P2P Calls** | Zero external media server, built-in signaling, Perfect Negotiation mesh (up to 8 peers), public STUN + optional TURN |
| **Voice & Video** | `official.rtc-tytalk` | HD Cloud Meetings (TyTalk) | Avatar grid by default, 1080p screen-share stage, auto-end lifecycle, floating mini-capsule, coexists via `cap:rtc/v1` |
| **Knowledge** | `official.docs` | Multi-Format Knowledge Base | Nested document-as-directory tree, 6 templates, **Word (`.docx`)**, **Univer Excel (`.xlsx`/`.csv`)**, native **PDF** annotations, linked Tasks/Calendar drawer, live co-editing & version rollback |
| **Multi-Base** | `official.base` | Multi-Dimensional Table & Forms | Grid / Kanban / Gantt Timeline / Form Collection views, safe formula fields, 4 business templates, AI insights, 1-click convert to Task / Calendar / Chat card (`cap:base/v1`) |
| **Scheduling** | `official.calendar` | Team Calendar & Availability | Month/Agenda views, multi-member free/busy slot finder, 1-click RTC video, Agenda Doc & AI Minutes binding, IM RSVP cards, `.ics` export (`cap:calendar/v1`) |
| **AI Minutes** | `official.minutes` | Smart Meeting Minutes | Live dictation & speaker-segmented transcript timeline, AI executive summary / decisions / risks extraction, 1-click batch dispatch Action Items to Tasks & Docs (`cap:minutes/v1`) |
| **Email** | `official.mail` | Standalone & Org Mail Client | Real encrypted IMAP/SMTP (SSRF guarded) + instant local org mail, AI writing/summarizing, 1-click convert email to Task / Doc / Calendar / Chat (`cap:mail/v1`) |
| **Execution** | `official.tasks` | Collaborative Tasks & Kanban | Native Kanban & List views, subtasks checklists, 1-click sync due dates to Team Calendar, bidirectional IM task cards & Protocol v2 links (`cap:tasks/v1`) |
| **Workflow** | `official.oa-approval` | Organizational Approvals | Live interactive approval cards in chat, extensible hook pipelines, and AI critical-action confirmation |
| **Automation** | `official.automation` | Programmable Workflow Hub | Cron schedules, cross-plugin domain events, HMAC Webhooks, locked-down `node:vm` JS sandbox + persistent KV, AI nodes, HITL approval gates, 6 templates & NL generator |
| **AI Agents** | `official.openclaw` | OpenClaw Channel & Bot Bridge | Native `/ws/openclaw` stream + Bot API + [OpenClaw channel extension](./extensions/openclaw-channel-nebulaloom/) for DMs and group chats |
| **Integrations** | `official.integrations` | Bots & Signed Webhooks | Inbound group bots (`/api/webhooks/in/:token`, HMAC-SHA256) + outbound SSRF-guarded event webhooks with delivery logs |
| **Governance** | `official.auth-org` | Identity, Org Tree & RBAC | Multi-user accounts, department hierarchy, dynamic role/permission matrix, and public sandbox isolation |

---

## How Plugins Collaborate & Automate

Plugins never reach into each other's internals. Instead, **Protocol v2 (`RFC-004`)** lets any plugin trigger, link, preview, and extend another — and **`official.automation`** turns those cross-plugin events into programmable workflows:

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/plugin-interop-en-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/plugin-interop-en-light.svg" />
  <img alt="NebulaLoom Plugin Collaboration and Automation Flow" src="./docs/assets/plugin-interop-en-light.svg" width="100%" />
</picture>
</div>

- **Universal Addressing & Graph**: Every entity gets a `nl://plugin/type/id` URI with bidirectional `ctx.links`, rich hover previews, and cross-plugin ACL `Cmd+K` search.
- **Safe Custom Business Logic**: Write custom JS transforms inside `official.automation`'s isolated `node:vm` sandbox (1500ms timeout, persistent per-flow KV, SSRF-guarded HTTP) or generate flows from plain English/Chinese.
- **Human-in-the-Loop A2UI**: Workflows and AI agents pause cleanly on sensitive actions, send an interactive A2UI approval card to IM, and resume automatically once approved.

---

## Quick Start & Scaling Path

Start on your laptop with **zero external databases**, or deploy straight to production — upgrading to Enterprise HA only requires updating `.env`:

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/deployment-scale-en-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/deployment-scale-en-light.svg" />
  <img alt="NebulaLoom Scaling Path from Personal Mode to Enterprise HA" src="./docs/assets/deployment-scale-en-light.svg" width="100%" />
</picture>
</div>

### Option 1 · Official Multi-Org Cloud (No Install)

- **Official Cloud Workspace**: [https://app.nebulaloom.com](https://app.nebulaloom.com) (Create a free persistent organization with Google, GitHub, or email)
- **Official Plugin Hub**: [https://hub.nebulaloom.com](https://hub.nebulaloom.com)

### Option 2 · Docker Compose (Self-Hosting)

```bash
# Lite Single-Box Mode (embedded PGlite + local-fs, ready in ~1 minute)
cp .env.example .env
docker compose up -d --build

# Enterprise HA Mode (PostgreSQL 16 + Redis 7 + MinIO / S3)
# Uncomment HA variables in .env, then run:
docker compose --profile ha up -d --build
```

Verify readiness anytime via `GET /api/health` (reports version, uptime, active DB/bus/storage drivers, enabled plugins, and capabilities). See [docs/SELF_HOSTING.md](./docs/SELF_HOSTING.md) for Nginx/Caddy HTTPS reverse proxy templates.

### Option 3 · Local Development (`Node.js >= 22`, `pnpm >= 9`)

```bash
pnpm install        # Install workspace dependencies
pnpm build          # Build all core packages, 14 official plugins & Web client
pnpm test           # Run 71 security, federation, project space, identity, AI PM & governance test suites (214+ tests)
pnpm start          # Start Organization OS on http://127.0.0.1:3100 (embedded PGlite)
pnpm run hub        # (Optional) Start Central Developer Hub on http://127.0.0.1:3200
```

---

## Desktop & Mobile Clients

Download prebuilt unified clients from **[GitHub Releases](https://github.com/nebulaloom/nebulaloom/releases)** and connect to any self-hosted server (with built-in in-app updates):

| Platform | Runtime | Distribution Formats | Guide |
| :--- | :--- | :--- | :--- |
| **macOS** (Apple Silicon & Intel) | Tauri v2 | `.dmg` | [apps/desktop/README.md](./apps/desktop/README.md) |
| **Windows x64** | Tauri v2 | `.exe` / `.msi` | [apps/desktop/README.md](./apps/desktop/README.md) |
| **Linux x64** | Tauri v2 | `.deb` / `.AppImage` | [apps/desktop/README.md](./apps/desktop/README.md) |
| **Android** | Capacitor 7 | [Google Play](https://play.google.com/store/apps/details?id=com.nebulaloom.mobile) (public listing pending) · Signed `.apk` available now (in-app updates) | [apps/mobile/README.md](./apps/mobile/README.md) |
| **iOS & PWA** | Capacitor 7 / Web | `.ipa` / Simulator / Browser PWA | [docs/CLIENTS.md](./docs/CLIENTS.md) |

<details>
<summary><strong>macOS First-Launch Tip (Community Unsigned Builds)</strong></summary>

Community `.dmg` builds are not Apple-notarized yet. If macOS displays *"NebulaLoom" is damaged and can't be opened*, drag `NebulaLoom.app` to `/Applications` and run:

```bash
xattr -dr com.apple.quarantine /Applications/NebulaLoom.app
```

See [docs/CLIENTS.md](./docs/CLIENTS.md) for Apple notarization setup and local build instructions.

</details>

---

## Security, Monorepo & Documentation

<details>
<summary><strong>7-Layer Defense-in-Depth Security Baseline</strong></summary>

1. **Network & Access Boundary** — Default `127.0.0.1` loopback guard, HTTPS/token auth, and multi-tenant isolation.
2. **Permission Intersection (`User ∩ Plugin`)** — Every plugin action and AI tool runs under the strict intersection of user RBAC and plugin manifest scopes.
3. **SSRF Egress Firewall** — Blocks private IPs, loopback, link-local, and DNS rebinding across webhooks, plugins, and automation HTTP steps.
4. **Database & Process Isolation** — Per-plugin PostgreSQL schema & real DB Role isolation plus `worker_threads` watchdog sandbox for untrusted code.
5. **Secrets & Supply Chain** — AES-256-GCM Secret Vault, Ed25519 plugin signing, security scanner, and offline commercial license verification.
6. **AI Human-in-the-Loop** — High-risk AI and automation actions require explicit approval via interactive IM cards.
7. **Tamper-Evident Audit & Safe Mode** — SHA-256 hash-chained audit logs, plugin quarantine, and Safe Mode boot.

</details>

<details>
<summary><strong>Monorepo Layout (21 Workspace Packages + OpenClaw Extension)</strong></summary>

```text
packages/       # Core Platform (8 packages)
  protocol/       @nebulaloom/protocol (MIT) — Manifest, Capability SPI, Protocol v2, A2UI & Search SPI
  sdk/            @nebulaloom/sdk (MIT)      — Plugin SDK (definePlugin, typed PluginContext)
  security/       @nebulaloom/security       — PolicyEngine, SSRF Guard, Vault, Ed25519, Audit Chain
  kernel/         @nebulaloom/kernel         — Microkernel (IoC, PGlite/Postgres, Worker Sandbox, Redis Bus)
  harness/        @nebulaloom/harness        — Model-Agnostic AI Harness, HITL & Plugin Studio
  hub/            @nebulaloom/hub            — Central Developer Hub & Private/Commercial Registry
  cli/            @nebulaloom/cli            — Developer CLI (plugin init / validate / publish)
  server/         @nebulaloom/server         — Hono HTTP + WebSocket Gateway + Webhook Ingress

plugins/        # Official Workplace Plugins (10 plugins)
  auth-org/       Accounts, Org Tree & Dynamic RBAC
  im/             Team Chat, DMs, Rich Media, Quote Replies, A2UI Cards & UI Slots
  oa-approval/    Approval Workflows & Hook Pipeline
  tasks/          Collaborative Tasks & Kanban (A2UI Page Driven)
  docs/           Multi-Format Knowledge Base (Trees, Word .docx, Univer Excel .xlsx, PDF)
  rtc-p2p/        $0 Zero-Dependency WebRTC P2P Voice/Video/Screen-Share Mesh
  rtc-tytalk/     TyTalk Real-Time HD Audio/Video & Screen-Share Meetings
  integrations/   Inbound Group Bots & HMAC-SHA256 Signed Outbound Webhooks
  openclaw/       Native OpenClaw Channel Bridge & Bot Gateway
  automation/     Cron, Domain Events, Webhooks, JS VM Sandbox + KV & AI Workflows

apps/           # Unified Multi-Platform Clients (3 apps)
  web/            React 19 + Tailwind v4 + Responsive + Multi-Server + PWA
  desktop/        Tauri v2 Native Desktop (macOS / Windows / Linux)
  mobile/         Capacitor 7 Native Mobile (Android APK / iOS IPA)

extensions/
  openclaw-channel-nebulaloom/   Ready-to-install OpenClaw Channel Plugin
```

</details>

### Guides & Architecture RFCs

- **Guides**: [Self-Hosting & HA](./docs/SELF_HOSTING.md) · [Plugin Development](./docs/PLUGIN_DEVELOPMENT.md) · [Desktop & Mobile Clients](./docs/CLIENTS.md) · [OpenClaw Integration](./docs/OPENCLAW_CHANNEL.md)
- **RFC-001**: [Microkernel Protocol & Never-Obsolete Evolution](./docs/rfc/001-microkernel-and-protocol.md)
- **RFC-002**: [Seven-Layer Defense-in-Depth Security Baseline](./docs/rfc/002-security-baseline.md)
- **RFC-003**: [Central Developer Hub, Private Registries & Commercial Licensing](./docs/rfc/003-hub-and-commercial-license.md)
- **RFC-004**: [Plugin Collaboration Protocol v2 (Resource URI, Links, Domain Events, Scheduler & Multi-Provider SPI)](./docs/rfc/004-plugin-collaboration-protocol-v2.md)
- **RFC-005**: [Release Compatibility, Plugin Namespace Governance, Atomic Upgrade & Ecosystem Sync](./docs/rfc/005-release-and-plugin-governance.md)

---

## Licensing

NebulaLoom is **source-open and dual-licensed** (see [LICENSE](./LICENSE) and [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)):

| Usage | License | Terms |
| :--- | :--- | :--- |
| **Personal, Education, Research & Non-Commercial** | PolyForm Noncommercial 1.0.0 | **Free** to self-host, modify, and use |
| **Plugin SDK (`packages/sdk`, `packages/protocol`)** | **MIT License** | Build open-source or commercial plugins freely |
| **Commercial / Enterprise / SaaS / OEM** | Commercial License | Paid license required — contact `contact@nebulascale.ai` |

Official cloud and app operator: ORANGE LABS INFORMATION TECHNOLOGY HONGKONG LIMITED · [Support](https://nebulaloom.com/support/) · [Account deletion](https://nebulaloom.com/delete-account/)
