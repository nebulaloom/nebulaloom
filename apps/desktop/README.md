# NebulaLoom Unified Desktop Client (Tauri v2)

One lightweight cross-platform desktop client (**macOS Apple Silicon & Intel**, **Windows x64**, **Linux x64**) that connects to any self-hosted NebulaLoom server (or multiple organization servers with instant switching) and dynamically loads every enabled workplace plugin.

## Prebuilt Downloads

Download ready-to-install binaries directly from [GitHub Releases](https://github.com/nebulaloom/nebulaloom/releases):

- **macOS**: `.dmg` (Apple Silicon `aarch64` & Intel `x86_64`)
- **Windows**: `.exe` (NSIS installer) & `.msi`
- **Linux**: `.deb` & `.AppImage`

### macOS First-Launch / macOS 首次打开提示「已损坏，无法打开」

Community `.dmg` builds are not Apple-notarized yet, so macOS Gatekeeper may show **"NebulaLoom" is damaged and can't be opened** (`“NebulaLoom”已损坏，无法打开`) after downloading via a browser. Drag `NebulaLoom.app` into `/Applications`, then run in **Terminal（终端）**:

```bash
xattr -dr com.apple.quarantine /Applications/NebulaLoom.app
```

If Apple Silicon / macOS still blocks launch, run the fallback ad-hoc re-sign:

```bash
xattr -cr /Applications/NebulaLoom.app
codesign --force --deep --sign - /Applications/NebulaLoom.app
```

See [docs/CLIENTS.md](../../docs/CLIENTS.md) for full details and optional Apple Developer ID signing / notarization setup.

## Features

- **Multi-Server Switcher**: Connect to `https://test.nebulaloom.com`, `http://127.0.0.1:3100`, or any private corporate self-hosted NebulaLoom instance with live `/api/health` probing.
- **Cross-Origin Token + WebSocket Auth**: Uses `Authorization: Bearer` headers and `/ws?token=` streams with full native media preview support.
- **Full Workplace Suite**: Team IM, Knowledge Base (Rich Text / Word `.docx` / Univer Excel `.xlsx` / PDF), Approvals, Kanban Tasks, TyTalk Video Meetings, AI Harness & Plugin Studio.

## Local Development & Building

Prerequisites: **Node.js >= 22**, **pnpm >= 9**, and the **Rust toolchain** (`rustup.rs`) + OS WebView libraries.

```bash
# 1. Install workspace dependencies
pnpm install

# 2. (Optional) Regenerate PNG / ICO / ICNS brand icons
node scripts/generate-client-icons.mjs

# 3. Launch live development window
pnpm --filter @nebulaloom/desktop dev

# 4. Build native installer bundles for your current OS
pnpm --filter @nebulaloom/desktop build
```

See [docs/CLIENTS.md](../../docs/CLIENTS.md) for platform prerequisites (Xcode Command Line Tools, Visual Studio C++ Build Tools, Linux WebKitGTK) and CI release workflows.
