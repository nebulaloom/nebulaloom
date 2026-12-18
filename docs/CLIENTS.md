# NebulaLoom Desktop & Mobile Clients Guide

> **One unified client for your entire organization — connect to any self-hosted NebulaLoom server across macOS, Windows, Linux, Android, iOS, and Web/PWA.**

## 1. Download Official Prebuilt Binaries

All multi-platform builds are automatically compiled from source by GitHub Actions and published with `SHA256SUMS.txt` on **[GitHub Releases](https://github.com/nebulaloom/nebulaloom/releases)**:

| Platform | Architecture / Target | Installer / Package | Notes |
| --- | --- | --- | --- |
| **macOS** | Apple Silicon (`arm64`) | `NebulaLoom-vX.Y.Z-macos-arm64.dmg` | Drag `NebulaLoom.app` to Applications |
| **macOS** | Intel (`x86_64`) | `NebulaLoom-vX.Y.Z-macos-x64.dmg` | Drag `NebulaLoom.app` to Applications |
| **Windows** | 64-bit (`x64`) | `NebulaLoom-vX.Y.Z-windows-x64-setup.exe` / `.msi` | Uses built-in WebView2 runtime |
| **Linux** | 64-bit (`x64`) | `NebulaLoom-vX.Y.Z-linux-x64.deb` / `.AppImage` | Debian/Ubuntu & portable AppImage |
| **Android** | Android 8.0+ (Universal) | `NebulaLoom-vX.Y.Z-android.apk` | Signed APK, directly installable |
| **iOS** | iOS 14+ Device | `NebulaLoom-vX.Y.Z-ios-unsigned.ipa` | Re-sign with AltStore, Sideloadly, or Apple Developer cert |
| **iOS Simulator** | macOS Xcode Simulator | `NebulaLoom-vX.Y.Z-ios-simulator.zip` | Extract and drag `App.app` onto Simulator |
| **Web / PWA** | Any modern browser | Open your server URL → **Install App / Add to Home Screen** | Zero install friction on iOS/Android/Desktop |

### Android: Google Play and direct APK downloads

[Google Play](https://play.google.com/store/apps/details?id=com.nebulaloom.mobile) is pending public release. For a new installation, download the signed APK from [GitHub Releases](https://github.com/nebulaloom/nebulaloom/releases/latest). The Play build requires HTTPS and updates through Google Play. The direct APK keeps its built-in updater and supports private LAN HTTP servers. Stay on the original update channel: the two packages use the same application ID, and a manual cross-channel install can change the update and notification behavior.

Google Play 版待上架。首次安装可使用上方签名 APK；已安装用户请保留原分发渠道，不要手动跨渠道覆盖。商店版仅支持 HTTPS，由 Google Play 更新；独立 APK 保留应用内更新和局域网 HTTP 支持。

### macOS First-Launch / macOS 首次打开提示「已损坏，无法打开」处理说明

Community open-source macOS `.dmg` builds are not signed and notarized with an Apple Developer ID certificate yet. When downloaded via a browser (such as Chrome or Safari), macOS attaches the `com.apple.quarantine` extended attribute and Gatekeeper will block the first launch with:

- **English**: *"NebulaLoom" is damaged and can't be opened. You should move it to the Trash.*
- **中文**：`“NebulaLoom”已损坏，无法打开。你应该将它移到废纸篓。`

> This does **not** mean the installer is corrupted (you can verify the file hash against `SHA256SUMS.txt` on the Release page). On newer macOS versions (especially Apple Silicon / macOS Sequoia+), right-clicking → **Open** or **System Settings → Privacy & Security** often no longer bypasses this dialog; clear the quarantine attribute via Terminal instead:

开源社区版 macOS `.dmg` 尚未接入 Apple Developer ID 商业签名与公证，经浏览器下载后会被系统写入 `com.apple.quarantine` 隔离属性，从而触发 Gatekeeper 拦截弹窗（并非安装包损坏，可使用发布页的 `SHA256SUMS.txt` 校验文件完整性）。新版 macOS（尤其是 Apple Silicon / macOS Sequoia 及以上）右键「打开」或系统设置「仍要打开」通常已无法绕过该提示，请按以下步骤放行：

1. Open the `.dmg` and drag `NebulaLoom.app` into `/Applications`（打开 `.dmg`，将 `NebulaLoom.app` 拖入「应用程序」文件夹）。
2. Open **Terminal（终端）** and remove the quarantine attribute:
   ```bash
   xattr -dr com.apple.quarantine /Applications/NebulaLoom.app
   ```
3. Launch **NebulaLoom** normally from Applications or Launchpad.
4. *(Fallback / 兜底)* If macOS on Apple Silicon still reports a signature or integrity error, clear all extended attributes and re-sign locally with an ad-hoc signature:
   ```bash
   xattr -cr /Applications/NebulaLoom.app
   codesign --force --deep --sign - /Applications/NebulaLoom.app
   ```

> **Alternative / 免安装备选**：You can also install NebulaLoom directly as a **PWA** from your self-hosted server URL in Safari/Chrome without triggering macOS Gatekeeper.

---

## 2. Connecting to Any Self-Hosted NebulaLoom Server

NebulaLoom native Desktop and Mobile clients are **server-agnostic**:

1. Launch **NebulaLoom**.
2. On first launch, the **Server Connection Gate** opens automatically:
   - Enter any self-hosted server URL (e.g., `https://nebulaloom.company.com`, `http://192.168.1.20:3100`, or `http://127.0.0.1:3100`), or tap **Official Cloud (`https://app.nebulaloom.com`)**.
   - Click **Test Health** to verify `/api/health` (displays version, authentication mode, enabled plugins, and latency).
   - Click **Save & Connect Server**.
3. Sign in with your organization account (or enter directly if the server runs in Personal Zero-Config mode).
4. **Multi-Organization Switching**: Open **Settings → Multi-Server Profiles** (or tap the server badge in the sidebar / login screen) to save multiple organization servers and switch between them at any time. Each server keeps its own isolated session token.

### Server-Side CORS & WebSocket Configuration

NebulaLoom Server (`packages/server`) automatically allows native client origins out of the box:
- `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`
- `capacitor://localhost`, `http://localhost`, `https://localhost`

If you host a custom web shell on an additional domain, set `NEBULALOOM_CORS_ORIGINS` in `.env` (comma-separated):

```env
NEBULALOOM_CORS_ORIGINS=https://workspace.company.com,https://portal.company.com
```

Native clients authenticate API calls via `Authorization: Bearer <token>`, real-time streams via `/ws?token=<token>`, and media previews via HMAC signed URLs or session tokens.

---

## 3. Building Clients Locally from Source

### Prerequisites
- **Common**: Node.js >= 22, pnpm >= 9
- **Desktop (`apps/desktop` — Tauri v2)**:
  - Rust stable (`https://rustup.rs`)
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)
  - **Windows**: Visual Studio C++ Build Tools + WebView2
  - **Linux (Ubuntu/Debian)**:
    ```bash
    sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf libssl-dev libgtk-3-dev
    ```
- **Mobile (`apps/mobile` — Capacitor 7)**:
  - **Android**: JDK 21 + Android SDK (Android Studio)
  - **iOS**: macOS + Xcode 15+ (uses Swift Package Manager via `CapApp-SPM` — no CocoaPods required)

### Build Commands

```bash
# 1. Install workspace dependencies
pnpm install

# 2. (Optional) Regenerate PNG / ICO / ICNS icons from deterministic vector script
pnpm run icons:generate

# 3. Desktop client (Tauri v2)
pnpm run desktop:dev
pnpm run desktop:build

# 4. Mobile client (Capacitor 7)
pnpm run mobile:sync

# Android APK
cd apps/mobile/android
bash gradlew :app:assembleDirectRelease

# iOS (Xcode)
pnpm --filter @nebulaloom/mobile open:ios
```

### macOS Code Signing & Notarization (Optional Production Signing)

To eliminate the macOS Gatekeeper *"damaged / unverified developer"* warning for your organization's self-built `.dmg` releases, configure an Apple Developer Program (**Developer ID Application**) certificate in your GitHub Actions repository secrets (or local shell environment):

**Code Signing (Required together):**
- `APPLE_CERTIFICATE` — Base64-encoded `.p12` Developer ID Application certificate (`openssl base64 -A -in certificate.p12`)
- `APPLE_CERTIFICATE_PASSWORD` — Password used when exporting the `.p12` file
- `APPLE_SIGNING_IDENTITY` — Exact signing identity string, e.g. `Developer ID Application: Your Organization (TEAMID1234)`

**Apple Notarization (Choose one method):**
- **Option A — App Store Connect API Key (Recommended for CI):**
  - `APPLE_API_KEY` — Key ID
  - `APPLE_API_ISSUER` — Issuer ID (UUID)
  - `APPLE_API_KEY_P8_BASE64` — Base64-encoded `.p8` private key file (CI decodes it into `$RUNNER_TEMP` and exports `APPLE_API_KEY_PATH`; for local builds, set `APPLE_API_KEY_PATH` directly)
- **Option B — Apple ID + App-Specific Password:**
  - `APPLE_ID` — Apple Developer account email
  - `APPLE_PASSWORD` — App-specific password generated at `appleid.apple.com`
  - `APPLE_TEAM_ID` — 10-character Apple Developer Team ID

When these secrets are unset, `.github/workflows/release-clients.yml` automatically skips Apple signing and builds unsigned community `.dmg` packages cleanly.

### Android Release Keystore (Required for the official APK)

For your own organization's signed APK upgrades, set these environment variables (or GitHub Actions repository secrets):
- `NEBULALOOM_ANDROID_KEYSTORE_BASE64` (Base64-encoded `.keystore`/`.jks` file)
- `NEBULALOOM_KEYSTORE_PASSWORD`
- `NEBULALOOM_KEY_ALIAS`
- `NEBULALOOM_KEY_PASSWORD`

Official releases fail closed if signing settings are missing or the certificate differs from the previous direct APK. Forks must use their own application ID, signing identity and matching certificate check. See [mobile builds](../apps/mobile/README.md) for distribution selection and version allocation.

---

## 4. Publishing a New Multi-Platform Release

Push a semantic version tag (`v*`), or trigger **Release Desktop & Mobile Clients** manually via GitHub Actions `workflow_dispatch` with the same existing tag selected as the workflow ref and input (never a branch). Check the Android allocation before tagging. The release remains a prerelease until both workflows, package signatures and checksums are verified:

```bash
git tag v0.1.0
git push origin v0.1.0
```
