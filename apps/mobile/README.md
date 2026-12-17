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
cd apps/mobile/android && ./gradlew assembleRelease

# 4. Open in Android Studio or Xcode
pnpm --filter @nebulaloom/mobile open:android
pnpm --filter @nebulaloom/mobile open:ios
```

See [docs/CLIENTS.md](../../docs/CLIENTS.md) for signing instructions and automated GitHub Actions release builds.
