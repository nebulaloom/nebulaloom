#!/usr/bin/env bash
# Fail closed before uploading an APK, using the public certificate of the previous direct release.
set -euo pipefail
APK="${1:?APK path}"; VERSION="${2:?version name}"; TOOLS="${3:?Android build-tools directory}"
CODE=$(node "$(dirname "$0")/android-version-code.mjs" "$VERSION")
CERT=02e8aa8a21081200f2f1bdecb177117684678605b515bb4e769480c1780784c8
SIG=$("$TOOLS/apksigner" verify --verbose --print-certs "$APK")
# Build Tools 37 prefixes the certificate with the signing scheme instead of its index.
# Do not accept public-key digests, a second signer, or a second certificate.
if ! printf '%s\n' "$SIG" | awk -v expected="$CERT" '
  /^Number of signers:/ { counts++; if ($0 != "Number of signers: 1") bad=1 }
  /certificate SHA-256 digest:/ {
    certs++
    if ($0 !~ /^(Signer #1|V[0-9]+(\.[0-9]+)? Signer:) certificate SHA-256 digest: [0-9a-fA-F]+$/ || tolower($NF) != expected) bad=1
  }
  END { exit (bad || counts != 1 || certs != 1) }
'; then
  echo 'Expected exactly one verified APK signer matching the previous direct certificate' >&2
  exit 1
fi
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
