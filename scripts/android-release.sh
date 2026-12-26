#!/usr/bin/env bash
# Build a signed release APK or Google Play App Bundle (AAB) of Hive Android.
#
#   scripts/android-release.sh                build signed APK and install on phone
#   scripts/android-release.sh --no-install   build signed APK only
#   scripts/android-release.sh --aab          build signed Google Play AAB only
#
# Needs JAVA_HOME (JDK 17), ANDROID_HOME (SDK with NDK and build-tools) and the
# Rust Android targets; see README.md "Android". Settings come from the
# environment:
#   HIVE_SIGNING               properties file: storeFile, storePassword, keyAlias, keyPassword
#                              (default ~/.secrets/android/hive2-android.properties)
#   HIVE_ANDROID_VERSION_CODE  optional positive integer overriding versionCode for Play uploads
#   ADB_SERIAL                 adb device to install on (default: the only connected device,
#                              else the first wireless-debugging phone found over mDNS)
#   TAILDROP_TARGET            Tailscale device name to send the APK to when adb can't
#                              reach a phone (tap it in the Tailscale notification)
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
signing=${HIVE_SIGNING:-$HOME/.secrets/android/hive2-android.properties}
install=1
mode=apk
for arg in "$@"; do
  case "$arg" in
    --no-install) install=0 ;;
    --apk) mode=apk ;;
    --aab) mode=aab; install=0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

: "${ANDROID_HOME:?set ANDROID_HOME}"
: "${JAVA_HOME:?set JAVA_HOME}"
if [ -n "$signing" ] && [ -f "$signing" ]; then
  export HIVE_SIGNING="$(cd "$(dirname "$signing")" && pwd)/$(basename "$signing")"
elif [ -n "${HIVE_SIGNING:-}" ]; then
  echo "Signing properties file not found" >&2
  exit 1
elif [ ! -f "$root/src-tauri/gen/android/key.properties" ] && [ ! -f "$root/src-tauri/gen/android/keystore.properties" ]; then
  : "${ANDROID_KEYSTORE_PATH:?set ANDROID_KEYSTORE_PATH or HIVE_SIGNING}"
  : "${ANDROID_KEYSTORE_PASSWORD:?set ANDROID_KEYSTORE_PASSWORD}"
  : "${ANDROID_KEY_ALIAS:?set ANDROID_KEY_ALIAS}"
  : "${ANDROID_KEY_PASSWORD:?set ANDROID_KEY_PASSWORD}"
fi
export PATH="$JAVA_HOME/bin:$PATH"
build_tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
adb="$ANDROID_HOME/platform-tools/adb"

cd "$root"
npm test

sha=$(git rev-parse --short HEAD)

if [ "$mode" = aab ]; then
  npm run tauri android build -- --aab --target aarch64 --target armv7
  out=src-tauri/gen/android/app/build/outputs/bundle/universalRelease
  raw="$out/app-universal-release.aab"
  [ -f "$raw" ] || { echo "Expected signed bundle at $raw" >&2; exit 1; }
  aab="$out/hive-android-$sha.aab"
  (cd src-tauri/gen/android && ./gradlew :app:verifyReleaseBundle)
  entries=$(unzip -Z1 "$raw")
  for abi in arm64-v8a armeabi-v7a; do
    if ! grep -Eq "^base/lib/$abi/libhive[^/]*\.so$" <<<"$entries"; then
      echo "Missing Hive library for $abi" >&2
      exit 1
    fi
  done
  cp "$raw" "$aab"
  echo "Signed AAB: $aab"
  exit 0
fi

npm run tauri android build -- --apk --target aarch64

out=src-tauri/gen/android/app/build/outputs/apk/universal/release
apk="$out/hive2-android-$sha.apk"
raw="$out/app-universal-release.apk"
[ -f "$raw" ] || { echo "Expected a Gradle-signed APK" >&2; exit 1; }
cp "$raw" "$apk"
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
