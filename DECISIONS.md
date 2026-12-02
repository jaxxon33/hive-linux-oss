# Decisions

Recorded while building Hive 2 for Linux (Tauri 2). Nobody could be asked, so
each choice below is the one I would defend in review. Change any of them with
a normal PR.

## Stack

- **Tauri 2 + Svelte 5 + Vite + TypeScript.** Svelte compiles away (about 36 kB
  gzipped for the whole UI), has no virtual DOM, and its reactive state suits a
  screen that is mostly "poll, derive, render". Plain DOM would have meant
  hand-written re-render code for ten views and three modals. React/Solid add a
  runtime for no benefit here.
- **All logic that can be tested without a DOM is plain TypeScript** in
  `src/lib/` (hive geometry, colours, triage rules, reading progress, quota
  pacing, message text). The `.svelte` files only render it.
- **Hexagons are absolutely positioned `<button>`s with an inline SVG polygon**,
  not clip-path: a clip-path would clip the focus ring, and real buttons give
  Tab/Enter and screen-reader labels for free. Arrow keys move focus by
  geometry (`neighbor()` in `hex.ts`).
- **reqwest with rustls and the system trust store** (`rustls-tls-native-roots`):
  no OpenSSL at runtime, and a private CA that the user trusts system-wide works
  (tailnet certificates, a self-hosted proxy).
- **keyring 3.6 (not 4.x).** 4.x split the crate into a core plus per-platform
  store crates; 3.6 has the documented `sync-secret-service` backend, which is
  what the brief asks for.

## Security model (key handling)

- **The nsec is entered once and stored only in the Linux Secret Service**
  (`keyring`, Secret Service backend). There is no file, environment-variable or
  webview-storage fallback. If no Secret Service answers on D-Bus, saving is
  refused with a message naming gnome-keyring/KeePassXC.
- **Validation happens before storage**: NIP-19 checksum, 32 bytes, all-lower or
  all-upper case (as `Nsec.decode` in the Apple client), and the derived pubkey
  must equal the server's `ownerPubkey`. A wrong key never reaches the keyring
  and a failed save never removes a working key.
- **What is stored** is the 32-byte secret as hex under service
  `au.net.x.hive-desktop`, account `owner-signing-key`. The pubkey (not secret)
  is mirrored in `state.json` so Settings can show status without a keyring read.
- **The key is read per operation** (a send, a Settle, a device approval, a
  media fetch), held in a `nostr::Keys` that erases its scalar on drop, and
  dropped immediately after. Strings holding key material are `Zeroizing`.
  There is no long-lived signer and nothing polls the keyring.
- **The webview never sees a key, a device token or an Authorization header.**
  Every network call is a Tauri command executed by reqwest in Rust. The CSP has
  `connect-src` limited to Tauri IPC, so even a compromised page could not make
  its own requests.
- **The one unavoidable exposure** is typing the nsec into the Settings field:
  it passes through the webview's memory once. The field is a password input,
  cleared synchronously on submit, never persisted. To avoid even that,
  `hive-linux import-key` reads the nsec from the terminal with echo off and
  stores it directly from Rust.
- **Device tokens** (the "Connect to Buzz" pairing) are also stored in the Secret
  Service and cached only in Rust memory. The poll result is scrubbed of the
  token before it goes back to the UI.
- **Owner actions use per-request NIP-98** (fresh event, random `challenge` tag,
  payload hash over the exact body bytes, no cookies, no device token), exactly
  as `OwnerServiceClient` / `RelayPublisher.authenticatedRequest` do.
- Local state (`config.json`, `state.json`) is written atomically, mode 0600 in a
  0700 directory, and contains no secrets: the server URL, reply drafts, signed
  (public) pending events and project-creation progress.

## Behaviour choices where the Apple code or brief was silent

- **Triage writes (Settle / Snooze / Wake)** use the owner NIP-98 signature when a
  signing identity is saved, otherwise a paired triage-scope device token with
  `x-buzz-triage: 1`. hive-api accepts native owner auth on every
  `POST /api/triage` action, so the desktop does not need pairing when it can
  sign. `accept` is owner-only (a device token cannot accept), as in the README.
  The Apple app only has the device-token path for Settle on Hive 2 phone/pad.
- **State colours.** The Hive 2 mapping from `Hex.swift` (`#if HIVE2`): fresh
  needs-you = red, backlog / in-flight / snoozed = yellow, quiet = green, with the
  hex values from `PALETTE.md`. In-flight is yellow, not cyan: the brief says
  "red/yellow/green". Cyan from the palette is used for author names and links,
  as in the Apple UI.
- **Duplicate relay receipt.** The Apple client treats only
  `duplicate: channel already exists` (kind 9007) as success. Here, any
  `duplicate:` rejection whose `event_id` equals the event just sent also counts
  as delivered for kinds other than 9007: a retry inside the 10-minute reuse
  window re-sends the stored event, and a relay that has it already answers
  `duplicate`; without this the user would be stuck on "Retry Send" until the
  10-minute lookup path took over.
- **Draft keys include the server URL**, like the Apple `draftKey`.
- **Draft/pending state lives in Rust** (`state.json`), not in the webview. The
  UI cannot tamper with a stored signed event, and a pending event survives a
  webview reload or an app restart.
- **DM recipients are automatic**: opening a composer in a DM preselects the
  non-owner members (the brief: "DM recipients are automatic"); the send still
  requires at least one recipient, like Buzz UI.
- **Screenshots**: the `images` field plus Markdown image syntax and bare image
  URLs, but only relay media (`https://<mediaHost>/media/<sha256>.<ext>`). Other
  URLs stay links; the webview never loads remote images. Thumbnails first, the
  original on a 404 or on click. Bytes arrive over IPC and become blob URLs; the
  type is sniffed from magic bytes.
- **Message text** supports a safe inline subset (bold, italic, code, links,
  coloured `@mentions`) rendered as text nodes, never `{@html}`. Links open in the
  system browser through `tauri-plugin-opener`, http(s) only.
- **Home refresh**: triage every 60 s, telemetry every 10 s, as in `HiveStore`.
  No manual refresh control (the requirements list it as undecided).
- **"Fit" toggle** on Home: the Apple phone mode (`fitsScreen`) shrinks the whole
  hive to the window; on a desktop it is a user toggle (off by default), stored
  in `localStorage` (a per-viewer convenience, not state).
- **First run**: the server address is empty and the app opens on Settings.
- **WebKitGTK flags**: `WEBKIT_DISABLE_DMABUF_RENDERER=1` is set by default
  (opt out with `HIVE_KEEP_DMABUF=1`). Documented in `docs/OMARCHY.md`.
- **Bundles**: `deb` and `AppImage` from `cargo tauri build`, plus an Arch
  `PKGBUILD` (the supported route on Omarchy) in `packaging/arch/`.
- **Commit trailer**: commits end with the `Co-Authored-By` line the brief asked
  for, plus the session link line.

## Not done / deferred (also listed in the PR body)

- Not tested on a real Hyprland/Omarchy machine (none available here). The
  Wayland notes are from the WebKitGTK/Tauri documentation and general
  experience, flagged as such.
- No native QR code for pairing (the Apple pairing screen draws one for TVs;
  the desktop shows the code).
- No Tasks/Queue/sidebar/agent creation UI, by requirement.
- TV-only surfaces (focus engine, remote) have no equivalent.
- Pinch-to-zoom on the hive is not implemented; the Fit toggle and window
  resizing cover it.
