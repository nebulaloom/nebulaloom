#!/usr/bin/env bash
# Fail closed before uploading an APK, using the public certificate of the previous direct release.
set -euo pipefail
APK="${1:?APK path}"; VERSION="${2:?version name}"; TOOLS="${3:?Android build-tools directory}"
CODE=$(node "$(dirname "$0")/android-version-code.mjs" "$VERSION")
CERT=02e8aa8a21081200f2f1bdecb177117684678605b515bb4e769480c1780784c8
SIG=$("$TOOLS/apksigner" verify --verbose --print-certs "$APK")
test "$(printf '%s\n' "$SIG" | awk '/^Signer #[0-9]+ certificate SHA-256 digest:/ {print $NF}')" = "$CERT"
META=$("$TOOLS/aapt" dump badging "$APK")
grep -F "package: name='com.nebulaloom.mobile' versionCode='$CODE' versionName='$VERSION' " <<< "$META"
grep -Fx "sdkVersion:'23'" <<< "$META"
XML=$("$TOOLS/aapt" dump xmltree "$APK" AndroidManifest.xml)
for name in REQUEST_INSTALL_PACKAGES FOREGROUND_SERVICE_REMOTE_MESSAGING com.nebulaloom.mobile.RealtimeKeepAliveService; do
  grep -Fq "$name" <<< "$XML"
done
if grep -Eq 'PlayPushReceiver|firebase.MESSAGING_EVENT|permission.AD_ID' <<< "$XML"; then exit 1; fi
unzip -p "$APK" assets/public/index.html | grep -F 'name="nebulaloom-distribution" content="direct"'
echo "Direct APK $VERSION ($CODE), certificate SHA-256 $CERT"
