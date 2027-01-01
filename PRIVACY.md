# Hive privacy policy

Last updated: 25 December 2026

Hive is an app for working with your own AI agents. It connects only to a
**Hive server that you choose**, usually one you run yourself. This policy
covers the Hive app for Android, Linux desktop, and the self-hosted web build
from this repository.

## What the developer collects

**No personal messages, files, contacts, location, or advertising data.** The
people who publish Hive do not run a central backend service behind the app.
The app contains no advertising SDKs, no analytics SDKs, and no cross-app
tracking.

## Where your data goes

- **Your Hive server.** Your messages, projects, attachments, agent settings,
  and device pairing are sent directly to the server address you enter and
  stored there. Whoever operates that server can read it. If you run your own
  server, that is you.
- **AI providers you choose.** Agents you set up on your server send the
  content you give them to the AI provider you connect (for example OpenAI or
  OpenRouter). That provider's own privacy policy applies.
- **Google Firebase Cloud Messaging (Android notifications).** On Android,
  Hive uses Firebase Cloud Messaging (FCM) to wake the phone when a thread
  needs you. Firebase generates an app-instance registration token (device
  identifier) and transmits it over an encrypted connection for push delivery
  only. Push payloads carry only thread identifiers and a generic alert label —
  no message text — and the app disables Firebase Analytics and removes the
  Android Advertising ID permission. Turning off **Settings → Notifications**
  unregisters the token from your Hive server.

## On your device

- Your Nostr signing identity (recovery key) and paired device token are
  stored locally in Android Keystore (Android) or the Linux Secret Service
  (Linux desktop). Android cloud backup and device-to-device transfer are
  disabled (`allowBackup="false"` with explicit exclusion rules) so local
  credentials are never backed up to Google Drive.
- Hive may keep a cached copy of your latest inbox on the device so it opens
  quickly and updates the "Needs you" widget. That copy is cleared when you
  disconnect or switch servers.
- A local history keeps up to 100 recent thread navigation and reply steps on
  the device (times, actions, short hashed thread references, no message
  text). Hive does not upload this history. Review or clear it in Settings.

## Permissions (Android)

- **Notifications (`POST_NOTIFICATIONS`):** alerts when a reply needs you and
  reminds you if you leave the app before a message finishes sending.
- **Microphone (`RECORD_AUDIO`):** used only when you tap **Speak** or
  **Talk**. Speech is turned into text by Android's on-device speech
  recognizer (Android 12+) and audio recordings are never uploaded.
- **Camera and photos:** **Take photo** hands off to your phone's camera app
  via Android's system picker; **Save** writes a downloaded image to
  `Pictures/Hive` via MediaStore. Hive does not request broad gallery or
  storage permissions.

## Children

Hive is not directed at children under 13.

## Changes and contact

Changes to this policy are published in this repository. For questions or
support, email paul@x.net.au or open an issue without private details at
https://github.com/jaxxon33/hive-linux-oss/issues. For security reports, use
**Security → Report a vulnerability** in that repository.
