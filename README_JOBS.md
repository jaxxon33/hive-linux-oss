# Scheduled jobs

The Home Jobs button opens the same explicit agent-job inventory as Hive 2 on
Apple. Failed jobs sort first; unknown host/scheduler state disables controls.
Last/next times use the viewer's local timezone; the schedule keeps its own
explicit timezone. Event-driven jobs and launchd's unreported next firing show
Unavailable instead of an invented time. TV is view-only; Linux and owner Apple
apps sign pause/resume requests through the existing per-request owner path.

Network calls stay in Rust. No job target, command, token, key or SSH identity
is supplied by the webview. A switch keeps the last confirmed position while
a request is pending. Failed/uncertain controls clear stale actionable rows;
Refresh reconciles the actual host state. Polling stops after leaving the view.

Validation: `npm run typecheck`, `npm test`, `npm run build`; then
`CHROMIUM_BINARY=/path/to/chromium node tests/e2e/jobs-browser.mjs`.
The browser check drives the real built Svelte app with public synthetic IPC:
home entry, failed/paused/unknown states, a confirmed control, an uncertain
control, offline recovery and an unconfigured inventory. It writes a clearly
named fixture screenshot to `docs/screenshots/jobs-fixture.png`. It does not
claim real scheduler or native keychain coverage.

See [the Hive API jobs guide](https://github.com/jaxxon33/hive-api-oss/blob/main/docs/JOBS.md)
for the server-side inventory. Run the native test commands in [README.md](README.md)
to verify Linux packaging and keychain behavior.
