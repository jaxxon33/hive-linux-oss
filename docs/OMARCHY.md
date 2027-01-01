# Building and running Hive 2 on Omarchy

Omarchy is Arch Linux with Hyprland (Wayland). Hive 2 is a Tauri 2 app, so on
Linux it renders with **WebKitGTK 4.1** and talks to the **freedesktop Secret
Service** over D-Bus for the signing key.

> Tested here: the full build, unit/integration tests and an end-to-end smoke
> test on Ubuntu 24.04 under Xvfb with WebKitGTK 2.52 and gnome-keyring. **Not
> tested on a real Omarchy/Hyprland session**: the Wayland notes below come from
> the WebKitGTK/Tauri documentation and general experience, not from running
> this build on Hyprland.

## Install (Arch package)

```sh
sudo pacman -S --needed base-devel git rust nodejs npm webkit2gtk-4.1 gtk3 libsecret
git clone https://github.com/jaxxon33/hive-linux-oss.git
cd hive-linux-oss/packaging/arch
makepkg -si          # builds the working tree this PKGBUILD sits in
```

The `PKGBUILD` runs `npm ci`, `npm run build`, `cargo build --release --locked
--features custom-protocol`, the frontend and Rust tests, and installs
`/usr/bin/hive-linux`, a desktop entry and icons. Skip the tests with
`makepkg -si --nocheck`.

## Install (AppImage / .deb)

`cargo tauri build` (needs `cargo install tauri-cli --version '^2'`) writes
`src-tauri/target/release/bundle/{appimage,deb}/`. On Arch use the PKGBUILD; the
AppImage is a fallback and bundles its own WebKitGTK, so it is large.

## Secret Service (required for the signing key)

The nsec is only ever stored in a Secret Service provider. The app refuses to
save a key if none answers. Omarchy ships `gnome-keyring`; check it is running
and unlocked:

```sh
secret-tool store --label=hive-check hive check <<< test && secret-tool lookup hive check
secret-tool clear hive check
```

If that fails, start a provider (`gnome-keyring-daemon --start --components=secrets`
in your Hyprland `exec-once`, or enable KeePassXC's Secret Service integration).
Importing from a terminal keeps the key out of the webview entirely:

```sh
hive-linux import-key      # prompts for the nsec with echo off
```

## First run

1. Start `hive-linux` (or the **Hive 2** launcher entry).
2. Settings opens: enter the hive-api address (its configured public origin,
   with scheme and port, for example `https://hive.example.ts.net:3100`). It is
   saved to `~/.config/hive-desktop/config.json`.
3. Under **Signing identity** save your nsec (it must match the server's owner
   pubkey) or run `hive-linux import-key`. Without a key the app is a
   read-only viewer unless you pair this device ("Connect to Buzz") and approve
   it from another signed-in device.

Files: config `~/.config/hive-desktop/config.json`, drafts and in-flight events
`~/.local/share/hive-desktop/state.json` (both 0600, no secrets).
`HIVE_CONFIG_DIR` / `HIVE_DATA_DIR` override the locations.

## Keyboard

| Key | Action |
| --- | --- |
| `n` | Next thread (works on Home too) |
| `e` | Settle (only once the newest message has been scrolled into view) |
| `s` | Snooze menu |
| `r` | Reply |
| `Esc` | Close a dialog, otherwise go back |
| `←` / `→` | Browse projects on Home |
| `↑` / `↓`, then `Enter` | Pick a thread and open it |

## Wayland / Hyprland caveats

- **Blank or flickering window, especially on NVIDIA:** WebKitGTK's DMABUF
  renderer misbehaves on some drivers. The app sets
  `WEBKIT_DISABLE_DMABUF_RENDERER=1` itself; set `HIVE_KEEP_DMABUF=1` to opt out.
  If the window is still blank try `WEBKIT_DISABLE_COMPOSITING_MODE=1`.
- **Rendering as X11 (XWayland):** `GDK_BACKEND=x11 hive-linux` forces
  XWayland, which sidesteps some Wayland-specific WebKitGTK bugs at the cost of
  fractional-scaling sharpness.
- **Fractional scaling** (`monitor=,preferred,auto,1.5`) can make GTK3/WebKit text
  slightly soft; Tauri on GTK3 has no native fractional-scale support.
- **Window rules.** Find the class with `hyprctl clients`, then for example:
  ```
  windowrule = float, class:^(hive-linux)$
  windowrule = size 1180 800, class:^(hive-linux)$
  windowrule = center, class:^(hive-linux)$
  ```
  (Omarchy tiles by default, which suits the hive; floating is optional.) If the
  class differs, adjust the rule; the desktop entry sets
  `StartupWMClass=hive-linux`.
- **Links** open with `xdg-open` (the default browser). Omarchy's default
  handlers apply.
- **IME / emoji:** text input uses GTK's input-method module; on Hyprland set
  `GTK_IM_MODULE`/`QT_IM_MODULE` as you would for any GTK3 app.
