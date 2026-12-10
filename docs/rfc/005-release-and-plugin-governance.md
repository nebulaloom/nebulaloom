# RFC-005: Release Compatibility, Plugin Namespace Governance & Ecosystem Sync

- **Status**: Implemented (P0 + P1 in `v0.1.9`)
- **Authors**: NebulaLoom Core Team
- **Scope**: Core Server, Desktop/Mobile Clients, Plugin Microkernel, Central/Private Hub, Developer CLI

---

## 1. Motivation & Goals

As NebulaLoom evolves into a long-lived open-source Modular Organization OS, four independent layers evolve at different cadences:

1. **Core Server (`coreVersion`)**: Microkernel, HTTP/WS API, RBAC, Audit Chain, and Host Capabilities.
2. **Protocol & Capability Contracts (`protocolVersion: 2`, `cap:*/v1`)**: Stable interfaces decoupling clients, core, and plugins.
3. **Multi-Platform Clients (`clientVersion`)**: Web SPA, Tauri v2 Desktop (macOS/Windows/Linux), Capacitor Mobile (Android/iOS).
4. **Plugins (`official.*`, `org.<orgSlug>.*`, `<devHandle>.*`)**: Independent SemVer packages with isolated schemas and capabilities.

RFC-005 locks down hard stability & governance rules so Core, Clients, and third-party plugins upgrade smoothly without silent privilege escalation, namespace squatting, version-mismatch crashes, or environment drift.

---

## 2. Core & Multi-Client Upgrade Contract (SemVer + N-2 Window)

### 2.1 SemVer Rules
- **PATCH (`x.y.Z`)**: Bug fixes & security patches — 100% zero-breaking, safe for unattended rolling upgrades.
- **MINOR (`x.Y.0`)**: Additive capabilities, optional fields, new official plugins — strictly backwards-compatible with older clients and older plugins across at least an **N-2 minor window**.
- **MAJOR (`X.0.0`)**: Breaking protocol or storage changes — requires at least one preceding minor deprecation notice and documented migration path.

### 2.2 Server ↔ Client Startup Handshake
Both `GET /api/health` and `GET /api/bootstrap` expose compatibility metadata:

```json
{
  "ok": true,
  "version": "0.1.9",
  "coreVersion": "0.1.9",
  "protocolVersion": 2,
  "minClientVersion": "0.1.0",
  "recommendedClientVersion": "0.1.9",
  "capabilities": ["cap:messaging/v1", "cap:docs/v1", "cap:base/v1", "cap:minutes/v1"],
  "clientUpdateBaseUrl": "https://updates.internal.example.com/nebulaloom"
}
```

Clients evaluate three compatibility tiers upon connecting to any self-hosted server:

| Condition | Behavior |
| :--- | :--- |
| `clientVersion < server.minClientVersion` | **Hard incompatibility guard**: blocks potentially destructive actions and shows a clear upgrade prompt (in-app updater / download link). |
| `minClientVersion <= clientVersion < recommendedClientVersion` | **Gentle recommendation**: full access with a dismissible top banner suggesting upgrade; missing capabilities degrade gracefully. |
| `clientVersion > server.coreVersion` | **New client ↔ older server (N-2)**: dynamically hides unsupported entries based on `capabilities` & `protocolVersion`, never white-screening. |

### 2.3 Enterprise Intranet Update Mirror (`NEBULALOOM_CLIENT_UPDATE_BASE_URL`)
Self-hosted air-gapped or intranet servers may set `NEBULALOOM_CLIENT_UPDATE_BASE_URL` pointing to an internal Nginx/OSS mirror serving `latest.json`, `mobile-latest.json`, and signed installers. Clients prefer the server-advertised `clientUpdateBaseUrl` before falling back to GitHub Releases.

---

## 3. Plugin Governance Rules

### 3.1 Namespace Ownership & Protection
| Prefix | Owner | Hub Enforcement |
| :--- | :--- | :--- |
| `official.<slug>` | NebulaLoom Core Team | **Hard-reserved**: Hub rejects registration/publication of `official.*` by non-official publishers. |
| `org.<orgSlug>.<slug>` | Organization internal plugins | Bound to the publisher's Hub organization (`orgId`), preventing cross-org squatting. |
| `<devHandle>.<slug>` | Community & commercial publishers | Mandatory two-segment `<namespace>.<slug>` format on all Hub publications; prevents single-word collisions and brand spoofing. |

### 3.2 Mandatory `minCoreVersion` & Required `consumes` Preflight
When installing, upgrading, or enabling any plugin, `NebulaLoomKernel` enforces:
1. **SemVer Range Verification**: Evaluates `coreVersion` against `manifest.minCoreVersion` (supporting `>=`, `>`, `<=`, `<`, `^`, `~`, exact, and space-separated ranges). Incompatible plugins are rejected with a clear message stating required vs current core version.
2. **Required Capability Check**: Every entry in `manifest.consumes` with `required: true` must already have an active provider registered in the kernel; otherwise enablement is rejected with structured `missingCapabilities: string[]` so the UI/CLI can guide installation.

### 3.3 Atomic Plugin Upgrade, Permission Diff Approval & Rollback
Upgrading an installed plugin follows a 4-stage atomic pipeline (`kernel.upgradePlugin()`):
1. **Verify Signature & Security Scan**: Ed25519 signature & SHA-256 verification (for Hub packages) + static AST/regex security scan + `minCoreVersion` check.
2. **Permission & Egress Diff Gate (`computePermissionDiff`)**: Any newly added `permissions.request`, `network.allowedHosts`, or newly enabled `allowPrivateNetwork` **blocks silent upgrade** and returns `{ requiresPermissionApproval: true, permissionDiff }`. The administrator must explicitly confirm with `approvePermissionDiff: true`.
3. **Snapshot + Declarative Migrations + Dry-Run**: Previous source code & manifest are persisted into `core_plugin_snapshots` (keeping at least the latest 2 revisions). Any declarative `migrations[]` execute idempotently inside the plugin's isolated schema (`plugin_schema_migrations`).
4. **Automatic & Manual Rollback**: If loading, migration, or `setup()` throws, the kernel automatically restores and re-enables the previous snapshot. Administrators can also invoke manual 1-click rollback (`POST /api/plugins/:id/rollback`) at any time.

### 3.4 Declarative Plugin Database Migrations
Plugins may declare ordered SQL migrations on `manifest.migrations` (or `definePlugin({ migrations })`):

```ts
migrations: [
  { version: 1, name: 'init_items', upSql: 'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, name TEXT NOT NULL);' },
  { version: 2, name: 'add_status_col', upSql: "ALTER TABLE items ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'open';" },
]
```

The kernel maintains `plugin_schema_migrations(version INTEGER PRIMARY KEY, name TEXT, checksum TEXT, applied_at TIMESTAMPTZ)` inside the plugin's isolated schema and runs pending migrations strictly in ascending version order.

---

## 4. Multi-Registry Discovery, Developer CLI & Lockfile Sync

### 4.1 Ordered Multi-Registry Configuration
Servers support multiple ordered plugin registries via `/api/hub/config` (fully backwards-compatible with single `hubUrl`):
- Default primary registry: `official` (`https://hub.nebulaloom.com` or `NEBULALOOM_HUB_URL`).
- Additional private enterprise or team staging registries with independent `apiToken`, `orgAccessToken`, and Ed25519 trust keys.
- `GET /api/hub/updates` compares all installed plugins against all configured registries, filters out releases incompatible with `coreVersion`, and returns available upgrades together with precomputed `permissionDiff` and changelogs.

### 4.2 Team Environment Sync via `nebulaloom-plugins.lock.json`
Like `pnpm-lock.yaml`, teams can export a deterministic plugin lockfile from any server and replay it across staging, production, and developer machines:

```json
{
  "schemaVersion": 1,
  "coreVersion": "0.1.9",
  "exportedAt": "2026-12-11T00:00:00.000Z",
  "registries": [
    { "id": "official", "name": "NebulaLoom Official Hub", "url": "https://hub.nebulaloom.com" }
  ],
  "plugins": [
    {
      "id": "acme.crm-sync",
      "version": "1.2.3",
      "registry": "official",
      "sha256": "...",
      "enabled": true,
      "origin": "marketplace"
    }
  ]
}
```

- **Server APIs**: `GET /api/plugins/lockfile` & `POST /api/plugins/sync-lockfile` (supports `approvePermissionDiff` and returns structured `applied`, `skipped`, `pendingApproval`, `errors`).
- **Developer CLI (`@nebulaloom/cli`)**:
  - `nebulaloom plugin search <query> [--hub <url>]`
  - `nebulaloom plugin pull <id[@version]> [--hub <url>] [--out <dir>]` (verifies Ed25519 + SHA-256)
  - `nebulaloom plugin install <id[@version]> --server <url> --token <token> [--approve-diff]`
  - `nebulaloom plugin export-lock --server <url> --token <token> [--out nebulaloom-plugins.lock.json]`
  - `nebulaloom plugin sync --lock <file> --server <url> --token <token> [--approve-diff]`
