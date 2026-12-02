#!/bin/bash
# End-to-end smoke test. Needs: xvfb, dbus-run-session, gnome-keyring-daemon,
# WebKitWebDriver (webkit2gtk-driver), tauri-driver (cargo install tauri-driver),
# node, and a built binary (cargo tauri build, or HIVE_BIN=...).
set -euo pipefail
cd "$(dirname "$0")/../.."
export HIVE_BIN="${HIVE_BIN:-src-tauri/target/release/hive-linux}"
[ -x "$HIVE_BIN" ] || { echo "build first: $HIVE_BIN missing"; exit 2; }
tls_dir="$(mktemp -d)"
trap 'rm -rf "$tls_dir"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=Hive-smoke-CA \
  -keyout "$tls_dir/ca.key" -out "$tls_dir/ca.pem" \
  -addext 'basicConstraints=critical,CA:TRUE' 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj /CN=127.0.0.1 \
  -keyout "$tls_dir/leaf.key" -out "$tls_dir/leaf.csr" 2>/dev/null
openssl x509 -req -in "$tls_dir/leaf.csr" -CA "$tls_dir/ca.pem" -CAkey "$tls_dir/ca.key" \
  -CAcreateserial -days 1 -out "$tls_dir/leaf.pem" \
  -extfile <(printf 'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n') 2>/dev/null
export HIVE_MOCK_TLS_CERT="$tls_dir/leaf.pem" HIVE_MOCK_TLS_KEY="$tls_dir/leaf.key"
export SSL_CERT_FILE="$tls_dir/ca.pem" NODE_EXTRA_CA_CERTS="$tls_dir/ca.pem"
xvfb-run -a -s "-screen 0 1400x1000x24" dbus-run-session -- bash -c '
  set -e
  # A private, unlocked Secret Service for the app under test.
  eval "$(printf "%s" "e2e-test-password" | gnome-keyring-daemon --unlock --components=secrets 2>/dev/null)"
  export GNOME_KEYRING_CONTROL SSH_AUTH_SOCK 2>/dev/null || true
  export WEBKIT_DISABLE_DMABUF_RENDERER=1
  exec node tests/e2e/smoke.mjs
'
