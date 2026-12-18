# NebulaLoom Unified Mobile Client (Capacitor 7 — Android & iOS)

Native Android (`.apk`) and iOS (`.ipa` / Simulator `.app`) mobile clients wrapping the responsive NebulaLoom Web workspace so teams can connect to any self-hosted NebulaLoom server on phones and tablets.

## Prebuilt Downloads

Download builds from [GitHub Releases](https://github.com/nebulaloom/nebulaloom/releases):

- **Android · [Google Play](https://play.google.com/store/apps/details?id=com.nebulaloom.mobile)**: Public listing pending. Play manages updates; HTTPS servers only. For direct installation or LAN HTTP, use the signed APK below.
- **Android**: `NebulaLoom-vX.Y.Z-android.apk` (signed & directly installable on Android 8.0+ devices)
- **iOS**: `NebulaLoom-vX.Y.Z-ios-unsigned.ipa` (for re-signing via AltStore / Sideloadly / enterprise Apple Developer distribution) & `NebulaLoom-vX.Y.Z-ios-simulator.zip` (macOS Xcode Simulator)
- **PWA Instant Install**: Open your self-hosted NebulaLoom URL in Safari (iOS) or Chrome (Android) and tap **Add to Home Screen** — zero app store needed.

## Permissions Configured

- **Android (`AndroidManifest.xml` + `network_security_config.xml`)**: Internet, Network State, Camera, Audio Recording & Modify Audio Settings (for TyTalk meetings & voice notes), plus LAN HTTP cleartext support for private intranet self-hosted NebulaLoom servers.
- **iOS (`Info.plist`)**: `NSCameraUsageDescription`, `NSMicrophoneUsageDescription`, `NSLocalNetworkUsageDescription`, and `NSAppTransportSecurity` allowing local/private self-hosted HTTP servers alongside HTTPS.

## Local Development & Building

```bash
# 1. Build responsive web workspace
pnpm --filter @nebulaloom/web build

# 2. Sync web bundle & Capacitor plugins into native Android / iOS projects
pnpm --filter @nebulaloom/mobile sync

# 3. Build Android APK (requires JDK 21 + Android SDK)
(cd apps/mobile/android && bash gradlew :app:assembleDirectRelease)

# 4. Open in Android Studio or Xcode
pnpm --filter @nebulaloom/mobile open:android
pnpm --filter @nebulaloom/mobile open:ios
```

See [docs/CLIENTS.md](../../docs/CLIENTS.md) for signing instructions and automated GitHub Actions release builds.

### Android distributions

Use the same distribution for Web build, Capacitor sync and Gradle. **Direct** is the default: min API 23, target 35, LAN HTTP, native background polling and APK updates. The **Play** variant is HTTPS only (min 24, target 36), uses FCM data-only wake hints followed by authenticated event replay, and has no APK installer or long-running messaging service. The server needs a configured FCM HTTP v1 sender for the matching Firebase project. Registration alone does not establish delivery. Older servers can still be used for foreground work.

```bash
# Local Play smoke test only; no signing credentials or production configuration.
(
  export NEBULALOOM_ANDROID_DISTRIBUTION=play
  pnpm --filter @nebulaloom/web build
  pnpm --filter @nebulaloom/mobile sync:android
  cd apps/mobile/android
  bash gradlew :app:testPlayDebugUnitTest :app:assemblePlayDebug
)
```

Rebuild and sync without this variable before building the standalone APK. The Gradle gate rejects stale assets from a different channel. The Play release configuration belongs in ignored `android/app/src/play/google-services.json`, never in the repository. A server service-account key must never enter either client. GitHub only distributes the direct APK, never an AAB. Stay on the original installation channel; identical package IDs and signing certificates do not guarantee safe cross-channel upgrades.

Allocate the next unused, increasing code in `android/version-codes.json` after checking **both** channels. Pass `-PVERSION_NAME` and `-PVERSION_CODE` to Gradle; GitHub resolves the direct code with `node scripts/android-version-code.mjs <version>` from the repo root. An independent Play release requires its own new allocation. Do not reuse a version code just because a draft was replaced.
