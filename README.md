# hive-linux

Hive 2 for Linux desktops (first target: **Omarchy**, Arch with Hyprland), built
with **Tauri 2**. It behaves like the Hive 2 app for
[iPhone, iPad and Mac](https://github.com/jaxxon33/hive-apple-source): projects side by side on
home, project → thread navigation, Settle / Snooze / Next with the "read to the end"
rule, replies with agent tiles, New Thread, resumable New Project, screenshots, Drive videos,
quotas, GPU telemetry, and Settings (server, signing identity, device pairing).

The app reads and pairs through [hive-api](https://github.com/jaxxon33/hive-api-oss).
It signs and publishes events directly to the Block Buzz relay. Use
[hive-server](https://github.com/jaxxon33/hive-server-oss) to run the stack.

## Layout

| Path | What |
| --- | --- |
| `src-tauri/` | Rust: signing, NIP-98, Secret Service, relay publisher, HTTP, local state, Tauri commands |
| `src/` | Svelte 5 + Vite + TypeScript UI. `src/lib/` is DOM-free logic with vitest tests |
| `src/lib/web/` | The browser version's stand-in for the Rust commands |
| `tests/mock-hive-api/` | Fixture server standing in for hive-api and the relay (verifies NIP-98) |
| `tests/e2e/` | WebDriver smoke test of the real binary (`run.sh`) |
| `packaging/arch/` | `PKGBUILD` for Omarchy / Arch |
| `docs/OMARCHY.md` | Build, run and Wayland notes |
| `docs/reference/PALETTE.md` | Palette used by the app |
| `DECISIONS.md` | Every judgement call, including the key-handling model |

## Develop

You need Node 22 or newer, Rust 1.85 or newer (CI uses Node 24 and Rust 1.98.0)
and the system packages listed below.

```sh
npm ci
npm run typecheck && npm test                       # frontend gates
cd src-tauri
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo tauri dev                                     # HIVE_DEV_HOST=0.0.0.0 opens the dev server to a phone; needs: cargo install tauri-cli --version '^2'
```

The inbox, thread and agent-tile types in `src/lib/api.gen.ts` are generated from
hive-api's [`docs/openapi.json`](https://github.com/jaxxon33/hive-api-oss/blob/main/docs/openapi.json),
pinned to one hive-api commit in `package.json`. When hive-api changes a reply,
put the new commit in the `api-types` script and run `npm run api-types`;
`npm run typecheck` then shows any code the change breaks. Do not edit the
generated file. `src/lib/types.ts` picks the fields the app reads and marks the
ones an older server may not send.

System packages (Debian/Ubuntu names): `libwebkit2gtk-4.1-dev libgtk-3-dev
libsoup-3.0-dev libjavascriptcoregtk-4.1-dev librsvg2-dev libsecret-1-dev
libdbus-1-dev libssl-dev build-essential`. To build a `.deb` or AppImage, also
install `libayatana-appindicator3-dev patchelf`. On Arch: `webkit2gtk-4.1 gtk3
libsecret base-devel`.

Google Drive videos linked in posts play in place through GStreamer. Running the
app needs the MP4/H.264 plugins: `gstreamer1.0-plugins-good gstreamer1.0-libav`
(Debian/Ubuntu) or `gst-plugins-good gst-libav` (Arch). hive-api only plays
videos in Drive folders shared with its service account; other links stay links.

## Build a bundle

```sh
cd src-tauri && cargo tauri build      # deb + AppImage under target/release/bundle/
```

## Browser version

`npm run build:web` builds the same screens for a browser into `dist-web/`. Copy
that folder to the server and point hive-api's `HIVE_WEB_DIR` at it; Hive then
opens at `/hive/` on hive-api's address.

`src/lib/web/invoke.ts` answers the commands Rust answers in the apps, so a new
screen or feature reaches the browser too. A new Tauri command needs a line
there: `src/lib/web/web.test.ts` fails until it has one.

- **Signing in:** the owner's key stays in a Nostr signing extension (NIP-07:
  Alby or nos2x on a computer, Nostash in Safari on iPhone). The page asks it for
  one signature at a time. Signing in once gives a 30-day session cookie that
  scripts cannot read. A browser without an extension can pair like a device, to
  read, settle and snooze.
- **Sending:** signed messages go straight to the relay when it shares the page's
  address, otherwise through hive-api's `/api/relay/*`, which only passes them on.
- **Unsent work** is kept in the browser's storage until the relay confirms it.
  Signing out clears it.
- **Only in the apps:** first-owner setup, switching servers, push notifications,
  the saved offline inbox and Secure control. Authorizing a new hosted agent needs
  an extension that offers `signSchnorr`.

`node tests/e2e/web-browser.mjs` uses the built page in headless Chromium against
the mock server, with hive-api's content policy and real signatures
(`CHROMIUM_BINARY` picks the browser).

`node tests/e2e/critical-browser.mjs` uses the same page and mock server to check
sending, threads, mentions, pairing, and what happens when the network drops or
access ends. Add words from a check's name to run only that one, or `1/2` and
`2/2` to split the run.

`node tests/e2e/check-browser-cleanup.mjs` checks that Chrome and its driver
process group exit after success, failure, Ctrl+C, SIGTERM and a frozen driver. It needs
matching Chrome and ChromeDriver binaries (`CHROMIUM_BINARY` and
`CHROMEDRIVER_BINARY`) and a free local port 19595.

## Android

The same app builds for Android phones (Tauri 2 Android target, app id
`au.net.x.hive2android`). The UI switches to a phone layout on narrow
screens, the Android Back button goes up one level, the signing key and device
token are encrypted with an Android Keystore key, and notifications come
through Firebase Cloud Messaging with Settle and Snooze buttons. Payloads carry
only ids and "New reply in #channel"; the text is fetched over Tailscale.

Another app can open a new thread with
`hive2://new-thread?channel=general&agent=<handle>`, as on iPhone and iPad: the
composer opens with that member tagged, and nothing is sent until you tap Send.
The handle is a member's name or 64-character pubkey, percent-encoded
(`tests/e2e/new-thread-link-browser.mjs` checks it in Chromium).
`hive2://thread/<root id>` opens a thread. Both links work from apps and
shortcuts, not from web pages.

`https://x.net.au/hive/thread/<root id>` opens the same thread from anywhere, as
on iPhone. Android hands it to Hive once `https://x.net.au/.well-known/assetlinks.json`
lists this app's signing certificate; until then it opens the site's **Open in
Hive** page. A fork needs its own domain in the manifest and in `ThreadLink.kt`.

Also as on iPhone:

- Leaving Hive before a message or an answer is out brings a notice: **Message
  not sent**, **Choice not sent**, or **not confirmed** when the reply is late
  and may have arrived. It goes away once the message is sent.
- **Share → Hive 2** in another app starts a thread with that text or link in the
  project you pick.
- The **Needs you** home-screen widget shows the count and the longest wait. It
  updates with Hive, with each notification and about every half hour.
- A reply to the thread on screen notifies without a sound. Settings → Notifications
  turns them off for this phone.
- **Copy** on a message, **Save** and **Share** on a picture, **Take photo** in the
  composer.

Voice works as on iPhone, on Android 12 and later with on-device speech
recognition installed:

- **Speak** in the composer turns speech into text. Tap **Done**, check the words,
  then Send. When the answer to a spoken message arrives, Hive reads it aloud
  while it is open, with a bar to stop it, hear more or reply.
- **Read aloud** on a message reads that message.
- **Talk** (the microphone on Home) reads what needs you, one thread at a time.
  Say *next*, *reply*, *settle*, *snooze* or *stop*. A reply is read back and goes
  only after you say *send*.

Speech becomes text on the phone and the recording is never sent. Leaving Hive or
a phone call stops the microphone. Hive reads with a voice that works without the
internet when the phone has one.

The iPhone's Watch, CarPlay, Siri and Face ID features are not in the Android app.

The phone reaches hive-api only over Tailscale (turn on **Always-on VPN** for
the Tailscale app). If Tailscale is off, the app says it can't reach the server
and to check the VPN.

Toolchain: JDK 17, the Android SDK with NDK and build-tools, and
`rustup target add aarch64-linux-android`. Firebase needs
`src-tauri/gen/android/app/google-services.json` (not in git; download
it from your own Firebase project).

Every Android build stops without that file. Register an Android app with the
package name `au.net.x.hive2android` in your Firebase project to get it. Push
notifications also need that project's service account on the server
(`HIVE_FCM_SERVICE_ACCOUNT_FILE` in hive-api).

```sh
export JAVA_HOME=~/opt/jdk-17 ANDROID_HOME=~/opt/android-sdk
npm run tauri android build -- --apk --debug --target aarch64   # debug APK
scripts/android-release.sh                                     # tests, signed release APK, install
scripts/android-release.sh --no-install
```

`scripts/android-release.sh` signs with the key in
`~/.secrets/android/hive2-android.properties` (or `HIVE_SIGNING`). Keep
a backup: without it, updates can't install over the app. It installs over adb
to a connected phone, or finds a phone with **Developer options → Wireless
debugging** on over mDNS (the port changes each time it's switched on). `ADB_SERIAL` picks a device; if no phone answers and
`TAILDROP_TARGET` is set to the phone's Tailscale name, the APK goes there by
Taildrop instead.

First run on a phone: Settings → **Connect to Buzz** pairs the device (approve
it from another Hive app), then paste the signing key once.

## End-to-end smoke test

```sh
cargo install tauri-driver --locked
sudo apt install xvfb webkit2gtk-driver gnome-keyring dbus-x11 gstreamer1.0-plugins-good gstreamer1.0-libav   # or Arch equivalents
(cd src-tauri && cargo tauri build --no-bundle)
tests/e2e/run.sh
```

The smoke test starts a local HTTPS fixture and trusts its temporary CA only
in the test processes. It starts a private D-Bus session with an unlocked gnome-keyring, the mock
server, `tauri-driver` under Xvfb, and drives the app through first-run
setup, key save, reading and Settle, replies, New Thread, New Project, device
management and more. Screenshots land in `docs/screenshots/`.

See [docs/OMARCHY.md](docs/OMARCHY.md) to install on Omarchy.

### Live updates and working indicators

The Desktop screen offers **Secure control…** when the server advertises a
worker-side HTTPS control origin and an owner signing identity is connected.
It opens the owner's browser using a one-use, owner-signed launch. Private
typing goes directly to the worker, outside Hive/chat. Closing the page keeps
agents paused; handback is explicit. Apple has the matching launch control;
TV remains view/Stop only. Deployment and the security boundary are described
in browser-broker `docs/OWNER_CONTROL.md`.

Foreground views hold `/api/changes` through the Rust bridge. The server samples
once per two seconds across all devices, returning compact version/activity
notifications. Only a changed data version triggers a triage read. Working rings
and per-agent labels use exact project/thread/pubkey matches; stale/disconnected
activity clears. Reduce Motion keeps the indicators static. Hidden windows
reconnect on visibility, and the existing 60-second polling is a recovery path.
A successful send immediately refreshes its own device, with five seconds of
read recovery for delayed relay projection.

`node tests/e2e/working-browser.mjs` exercises the actual Svelte UI against a
public-data IPC fixture with headless Chromium/chromedriver. It checks incoming
threads, exact agent scope, removal, activity-only reads, and Reduce Motion.
It does not exercise the native signing/keychain boundary.

### Direct chat and project tools

Hive can restart an agent from Settings, display project and thread canvases,
open DMs, show message reactions and edit project membership. Restart and
member removal require confirmation. Owners and admins are protected from
removal. New agent memberships keep the bot role.

Owner-only directory reads and mutations use fresh NIP-98 through Rust;
canvas/reaction reads also support paired devices. Signed public pending
actions persist through failed requests. Hidden DMs reopen through the relay
command and are found again by exact participant lookup.

`node tests/e2e/tools-browser.mjs` exercises all five built UI flows against
public synthetic IPC data. The Rust integration suite separately verifies
actual signatures, exact payload hashes, failed receipts, DM unhiding and
member permissions. Browser fixture screenshots do not prove live owner actions.

Messages show received reactions as read-only counts. Quick-reaction buttons
are hidden, and messages with no reactions have no emoji row.


### Self-hosting preview (Gate 3)

Settings includes a bundled server setup guide, first-owner key generation or
recovery import, a recoverable signed claim, and owner self-pairing for routine
reads. A new provider connection requires the server's atomic create-only
capability; keys never become relay events or readable configuration responses.
Hosted agent creation persists its request ID/intent, resumes authorization and
adds the agent as a bot to a selected project. Process status and a real reply
remain separate. Stop stays stopped across server restarts.

New addresses require HTTPS. Installation/owner pins are checked anonymously
before sending saved credentials. Credentials, drafts, media and asynchronous
view callbacks are isolated across server switches. Existing configured private
connections retain their explicit upgrade binding.

`node tests/e2e/hosting-browser.mjs` exercises the built Svelte forms with public
synthetic IPC. `src-tauri/tests/hosting.rs` checks the real HTTP/signing/retry
protocol against an in-process fixture. The explicitly invoked
`cargo run --example self_host_acceptance` checks a disposable unclaimed
server against a keyless test provider. Set `HIVE_GATE3_SERVER_URL`,
`HIVE_GATE3_PROVIDER_URL`, `HIVE_GATE3_MODEL` and `HIVE_GATE3_CLAIM_FILE` to a
mode-0600 file containing its one-use claim code. This test uses an in-memory
credential store and stops its worker on exit. The desktop smoke test
exercises the installed Secret Service separately.
