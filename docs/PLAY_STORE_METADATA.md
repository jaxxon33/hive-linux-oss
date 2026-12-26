# Google Play Console submission metadata (Hive Android)

Reference checklist for publishing `au.net.x.hive2android` to Google Play.

## Store listing & contact

- **App name (public display name):** `Hive` (matches `@string/app_name` and
  `@string/main_activity_title`)
- **Application ID:** `au.net.x.hive2android`
- **Category:** Productivity
- **Developer contact / support email:** Confirm a monitored role address in Play Console before submission.
- **Website / support URL:** `https://github.com/jaxxon33/hive-linux-oss`
- **Privacy Policy URL:** `https://github.com/jaxxon33/hive-linux-oss/blob/main/PRIVACY.md`
- **Target audience:** 13+ (not directed at children)
- **Form factors:** Phone and Tablet (not Android TV — `LEANBACK_LAUNCHER` is
  removed)

## Data Safety form

- **Does your app collect or share any of the required user data types?**
  - **Yes** — solely because the Android app bundles Firebase Cloud Messaging
    (`com.google.firebase:firebase-messaging`) for push notifications:
    - **Device or other IDs** (FCM registration token / Firebase Installation ID)
    - **Collected:** Yes (processed ephemerally for push delivery)
    - **Shared with third parties:** No
    - **Purpose:** App functionality (push notification delivery)
    - **Encrypted in transit:** Yes
    - **Data deletion / opt-out:** Users can disable notifications in
      **Settings → Notifications** (unregisters the token from their Hive
      server) or uninstall the app.
- **Advertising ID (`AD_ID`):** Declare **No**. `AndroidManifest.xml`
  explicitly strips `com.google.android.gms.permission.AD_ID` and deactivates
  Firebase Analytics.
- **Self-hosted server data:** Messages, projects, and attachments are sent
  only to the user's chosen self-hosted Hive server, not to the developer.

## Release signing & AAB build

Google Play requires a signed Android App Bundle (`.aab`), not an `.apk`.

1. Place your Firebase `google-services.json` at
   `src-tauri/gen/android/app/google-services.json` (gitignored).
2. Ensure your release/upload keystore properties file exists (default
   `~/.secrets/android/hive2-android.properties`, or set `HIVE_SIGNING`).
   Alternatively, use the ignored Android root key.properties or keystore.properties file,
   or set ANDROID_KEYSTORE_PATH, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS and
   ANDROID_KEY_PASSWORD together. Both ARM targets must be installed for bundles.
3. Set a strictly increasing `HIVE_ANDROID_VERSION_CODE` above the latest
   Play Console upload (if bumping above `tauri.conf.json`'s generated code),
   and run:

```sh
HIVE_ANDROID_VERSION_CODE=2 scripts/android-release.sh --aab
```

4. Upload the verified `.aab` from
   `src-tauri/gen/android/app/build/outputs/bundle/universalRelease/` to Play
   Console (Internal Testing → Closed/Open Testing → Production).
5. Enable **Play App Signing** in Play Console (recommended) and keep an
   offline backup of your upload keystore.
6. Upload the R8 mapping file from
   `src-tauri/gen/android/app/build/outputs/mapping/universalRelease/mapping.txt`
   if Play Console does not extract it automatically from the AAB.

## App access (Play Review)

- Hive requires a self-hosted Hive server address and device pairing/owner
  key before showing threads.
- In Play Console → **App content → App access**, choose **All or some
  functionality is restricted** and provide a temporary review Hive server
  URL plus a disposable pairing code / owner key; tear the review server down
  after approval.
