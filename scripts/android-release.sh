#!/usr/bin/env bash
# Build a signed release APK of Hive 2 Android and install it on the phone.
#
#   scripts/android-release.sh            build, sign, install
#   scripts/android-release.sh --no-install
#
# Needs JAVA_HOME (JDK 17), ANDROID_HOME (SDK with NDK and build-tools) and the
# Rust Android targets; see README.md "Android". Settings come from the
# environment:
#   HIVE_SIGNING     properties file: storeFile, storePassword, keyAlias, keyPassword
#                    (default ~/.secrets/android/hive2-android.properties)
#   ADB_SERIAL       adb device to install on (default: the only connected device,
#                    else the first wireless-debugging phone found over mDNS)
#   TAILDROP_TARGET  Tailscale device name to send the APK to when adb can't
#                    reach a phone (Paul taps it in the Tailscale notification)
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
signing=${HIVE_SIGNING:-$HOME/.secrets/android/hive2-android.properties}
install=1
[ "${1:-}" = "--no-install" ] && install=0

: "${ANDROID_HOME:?set ANDROID_HOME}"
: "${JAVA_HOME:?set JAVA_HOME}"
[ -f "$signing" ] || { echo "No signing properties at $signing" >&2; exit 1; }
prop() { sed -n "s/^$1=//p" "$signing"; }
export PATH="$JAVA_HOME/bin:$PATH"
build_tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
adb="$ANDROID_HOME/platform-tools/adb"

cd "$root"
npm test
npm run tauri android build -- --apk --target aarch64

out=src-tauri/gen/android/app/build/outputs/apk/universal/release
apk="$out/hive2-android-$(git rev-parse --short HEAD).apk"
"$build_tools/zipalign" -f -p 4 "$out/app-universal-release-unsigned.apk" "$out/aligned.apk"
KS_PASS=$(prop storePassword) KEY_PASS=$(prop keyPassword) "$build_tools/apksigner" sign \
  --ks "$(prop storeFile)" --ks-pass env:KS_PASS --ks-key-alias "$(prop keyAlias)" --key-pass env:KEY_PASS \
  --out "$apk" "$out/aligned.apk"
rm -f "$out/aligned.apk"
"$build_tools/apksigner" verify "$apk"
echo "Signed: $apk"
[ "$install" = 1 ] || exit 0

serial=${ADB_SERIAL:-}
if [ -z "$serial" ]; then
  serial=$("$adb" devices | awk 'NR > 1 && $2 == "device" { print $1; exit }')
fi
if [ -z "$serial" ]; then
  # Wireless debugging advertises itself over mDNS; its port changes each time it's switched on.
  found=$("$adb" mdns services | awk '/_adb-tls-connect/ { print $3; exit }')
  [ -n "$found" ] && "$adb" connect "$found" >/dev/null && serial=$found
fi
if [ -n "$serial" ] && "$adb" -s "$serial" install -r "$apk"; then
  echo "Installed on $serial"
elif [ -n "${TAILDROP_TARGET:-}" ]; then
  tailscale file cp "$apk" "$TAILDROP_TARGET:"
  echo "No adb connection; sent $apk to $TAILDROP_TARGET with Taildrop. Open it there to install."
else
  echo "No adb connection. Turn on Wireless debugging on the phone, or set TAILDROP_TARGET." >&2
  exit 1
fi
