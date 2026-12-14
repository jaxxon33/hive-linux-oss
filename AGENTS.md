# Hive Linux development

Use an isolated Git worktree for changes. Follow [README.md](README.md) for
build and test commands and [DECISIONS.md](DECISIONS.md) for the app's design
and credential handling. Preserve the Hive API and relay protocol contracts
shared with the Apple clients.

The same code also builds for Android (`src-tauri/gen/android`,
`scripts/android-release.sh`). Android shares this UI, so check narrow-screen
layout when you touch it.
