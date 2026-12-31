//! Local persistence. Nothing secret lives here: the server URL (config dir),
//! reply drafts, in-flight signed events (public data once signed) and project
//! creation progress (data dir). Keys and device tokens go to the Secret Service.

use crate::error::{AppError, Result};
use nostr::Event;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

#[derive(Debug, Clone)]
pub struct Paths {
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
}

/// Android processes have no HOME/XDG environment, so `dirs` returns None there.
/// The app's private writable directory is `/data/data/<package>`, and the first
/// NUL-separated token of `/proc/self/cmdline` is exactly that package name.
/// Returns None on desktop (cmdline is a path without a dot, or unreadable).
pub(crate) fn android_private_dir() -> Option<PathBuf> {
    let cmdline = std::fs::read("/proc/self/cmdline").ok()?;
    let pkg = String::from_utf8_lossy(cmdline.split(|b| *b == 0).next()?).into_owned();
    if pkg.contains('.') && !pkg.contains('/') {
        let mut dir = PathBuf::from("/data/data");
        dir.push(pkg);
        Some(dir)
    } else {
        None
    }
}

impl Paths {
    /// `HIVE_CONFIG_DIR` / `HIVE_DATA_DIR` override the XDG locations (tests, e2e).
    pub fn discover() -> Self {
        let env = |name: &str| {
            std::env::var_os(name)
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        };
        let fallback = || android_private_dir().unwrap_or_else(|| PathBuf::from("."));
        // The folders keep the pre-rename name (hive-desktop until 2026-10-11)
        // so existing settings, drafts and in-flight sends carry over.
        Self {
            config_dir: env("HIVE_CONFIG_DIR").unwrap_or_else(|| {
                dirs::config_dir()
                    .unwrap_or_else(fallback)
                    .join("hive-desktop")
            }),
            data_dir: env("HIVE_DATA_DIR").unwrap_or_else(|| {
                dirs::data_dir()
                    .unwrap_or_else(fallback)
                    .join("hive-desktop")
            }),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub server_url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Draft {
    pub text: String,
    pub recipients: Vec<String>,
    pub attachments: Vec<crate::attachments::Attachment>,
    /// The signed kind 9 awaiting a relay receipt. While set, the text is frozen.
    pub pending: Option<Event>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectDraft {
    pub channel_id: String,
    pub name: String,
    pub about: String,
    pub visibility: String,
    pub selected: BTreeSet<String>,
    pub created: bool,
    pub added: BTreeSet<String>,
    pub event: Option<Event>,
}

impl Default for ProjectDraft {
    fn default() -> Self {
        Self {
            channel_id: uuid::Uuid::new_v4().to_string(),
            name: String::new(),
            about: String::new(),
            visibility: "private".into(),
            selected: BTreeSet::new(),
            created: false,
            added: BTreeSet::new(),
            event: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct StateFile {
    drafts: BTreeMap<String, Draft>,
    actions: BTreeMap<String, Event>,
    projects: BTreeMap<String, ProjectDraft>,
    /// Public key of the saved signing identity (not secret; lets Settings show
    /// status without touching the Secret Service).
    signing_pubkey: Option<String>,
    signing_by_origin: BTreeMap<String, String>,
    legacy_credential_origin: Option<String>,
    server_pins: BTreeMap<String, serde_json::Value>,
}

pub struct LocalState {
    config_path: PathBuf,
    state_path: PathBuf,
    config: Mutex<Config>,
    state: Mutex<StateFile>,
}

impl LocalState {
    pub fn load(paths: &Paths) -> Self {
        let config_path = paths.config_dir.join("config.json");
        let state_path = paths.data_dir.join("state.json");
        Self {
            config: Mutex::new(read_json(&config_path)),
            state: Mutex::new(read_json(&state_path)),
            config_path,
            state_path,
        }
    }

    pub fn server_url(&self) -> String {
        self.config.lock().unwrap().server_url.clone()
    }

    pub fn set_server_url(&self, url: &str) -> Result<()> {
        let mut config = self.config.lock().unwrap();
        let next = Config {
            server_url: url.to_string(),
        };
        write_json(&self.config_path, &next)?;
        *config = next;
        Ok(())
    }

    fn edit<T>(&self, f: impl FnOnce(&mut StateFile) -> T) -> Result<T> {
        let mut state = self.state.lock().unwrap();
        let mut next = state.clone();
        let out = f(&mut next);
        write_json(&self.state_path, &next)?;
        *state = next;
        Ok(out)
    }

    fn read<T>(&self, f: impl FnOnce(&StateFile) -> T) -> T {
        f(&self.state.lock().unwrap())
    }

    pub fn draft(&self, key: &str) -> Draft {
        self.read(|s| s.drafts.get(key).cloned().unwrap_or_default())
    }

    /// The text of each signed, unconfirmed message under `prefix`, by the rest of its key.
    pub fn pending_content(&self, prefix: &str) -> BTreeMap<String, String> {
        self.read(|s| {
            s.drafts
                .iter()
                .filter_map(|(key, draft)| {
                    let rest = key.strip_prefix(prefix)?;
                    Some((rest.to_string(), draft.pending.as_ref()?.content.clone()))
                })
                .collect()
        })
    }

    pub fn put_draft(&self, key: &str, draft: Draft) -> Result<()> {
        self.edit(|s| {
            if draft == Draft::default() {
                s.drafts.remove(key);
            } else {
                s.drafts.insert(key.to_string(), draft);
            }
        })
    }

    pub fn clear_draft(&self, key: &str) -> Result<()> {
        self.edit(|s| {
            s.drafts.remove(key);
        })
    }

    pub fn project(&self, key: &str) -> Option<ProjectDraft> {
        self.read(|s| s.projects.get(key).cloned())
    }

    pub fn put_project(&self, key: &str, draft: ProjectDraft) -> Result<()> {
        self.edit(|s| {
            s.projects.insert(key.to_string(), draft);
        })
    }

    pub fn clear_project(&self, key: &str) -> Result<()> {
        self.edit(|s| {
            s.projects.remove(key);
        })
    }

    pub fn action(&self, key: &str) -> Option<Event> {
        self.read(|s| s.actions.get(key).cloned())
    }

    pub fn put_action(&self, key: &str, event: Option<Event>) -> Result<()> {
        self.edit(|s| {
            if let Some(event) = event {
                s.actions.insert(key.to_string(), event);
            } else {
                s.actions.remove(key);
            }
        })
    }

    pub fn clear_actions(&self, prefix: &str) -> Result<()> {
        self.edit(|s| s.actions.retain(|key, _| !key.starts_with(prefix)))
    }

    /// Record the old connection once, before a server switch is possible.
    /// Never infer a legacy credential's server from a newly entered address.
    pub fn bind_legacy_credentials(&self) -> Result<String> {
        let origin = self.server_url();
        if let Some(existing) = self.read(|s| s.legacy_credential_origin.clone()) {
            return Ok(existing);
        }
        self.edit(|s| {
            s.legacy_credential_origin = Some(origin.clone());
            if !origin.is_empty() {
                if let Some(pubkey) = s.signing_pubkey.take() {
                    s.signing_by_origin.insert(origin.clone(), pubkey);
                }
            }
        })?;
        Ok(origin)
    }

    /// Explicit replacement-server reset. Keep other origins untouched.
    pub fn reset_origin(&self, server: &str) -> Result<()> {
        let prefix = format!("{server}|");
        self.edit(|s| {
            s.drafts.retain(|k, _| !k.starts_with(&prefix));
            s.actions.retain(|k, _| !k.starts_with(&prefix));
            s.projects.remove(server);
            s.signing_by_origin.remove(server);
        })
    }
    pub fn server_pin(&self, server: &str) -> Option<serde_json::Value> {
        self.read(|s| s.server_pins.get(server).cloned())
    }
    pub fn set_server_pin(&self, server: &str, pin: serde_json::Value) -> Result<()> {
        self.edit(|s| {
            s.server_pins.insert(server.into(), pin);
        })
    }

    pub fn signing_pubkey(&self) -> Option<String> {
        let origin = self.server_url();
        self.read(|s| s.signing_by_origin.get(&origin).cloned())
    }

    pub fn set_signing_pubkey(&self, pubkey: Option<String>) -> Result<()> {
        let origin = self.server_url();
        self.edit(|s| {
            if let Some(pubkey) = pubkey {
                s.signing_by_origin.insert(origin, pubkey);
            } else {
                s.signing_by_origin.remove(&origin);
            }
        })
    }
}

fn read_json<T: Default + for<'de> Deserialize<'de>>(path: &Path) -> T {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Atomic write (unique temp file + fsync + rename), mode 0600 in a 0700 directory.
fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let dir = path
        .parent()
        .ok_or_else(|| AppError::storage("no parent directory"))?;
    let stem = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("state.json");
    std::fs::create_dir_all(dir).map_err(AppError::storage)?;
    let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dir.join(format!(".{stem}.{}.{seq}.tmp", std::process::id()));
    let bytes = serde_json::to_vec_pretty(value).map_err(AppError::storage)?;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(AppError::storage)?;
    let write_res = file.write_all(&bytes).and_then(|_| file.sync_all());
    drop(file);
    let write_res = write_res.and_then(|_| std::fs::rename(&tmp, path));
    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::storage(err));
    }
    Ok(())
}

/// A server address must be an http(s) URL with a host. Trailing slashes and
/// any path are dropped: hive-api's NIP-98 `u` tag is origin + path + query.
pub fn normalize_server_url(input: &str) -> Result<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let url = url::Url::parse(trimmed).map_err(|_| {
        AppError::invalid("Enter the full HTTPS address, such as https://hive.example.com. It needs a trusted certificate.")
    })?;
    let fixture = cfg!(debug_assertions)
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if (url.scheme() != "https" && !fixture) || url.host_str().is_none() {
        return Err(AppError::invalid(
            "Enter the full HTTPS address, such as https://hive.example.com. It needs a trusted certificate.",
        ));
    }
    if url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return Err(AppError::invalid(
            "Use only the server origin, without credentials, a path, a query or a fragment.",
        ));
    }
    Ok(url.origin().ascii_serialization())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(dir: &tempfile::TempDir) -> Paths {
        Paths {
            config_dir: dir.path().join("cfg"),
            data_dir: dir.path().join("data"),
        }
    }

    #[test]
    fn legacy_binding_and_signing_status_survive_switches_and_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let paths = paths(&dir);
        let local = LocalState::load(&paths);
        local.set_server_url("https://a.example").unwrap();
        local
            .edit(|s| s.signing_pubkey = Some("owner-a".into()))
            .unwrap();
        assert_eq!(
            local.bind_legacy_credentials().unwrap(),
            "https://a.example"
        );
        assert_eq!(local.signing_pubkey().as_deref(), Some("owner-a"));
        local.set_server_url("https://b.example").unwrap();
        assert!(local.signing_pubkey().is_none());
        local.set_signing_pubkey(Some("owner-b".into())).unwrap();
        let again = LocalState::load(&paths);
        assert_eq!(
            again.bind_legacy_credentials().unwrap(),
            "https://a.example"
        );
        assert_eq!(again.signing_pubkey().as_deref(), Some("owner-b"));
        again.set_server_url("https://a.example").unwrap();
        assert_eq!(again.signing_pubkey().as_deref(), Some("owner-a"));
    }

    #[test]
    fn public_connections_reject_ambiguous_or_insecure_origins() {
        for bad in [
            "http://public.example",
            "https://host/path",
            "https://host/?claim=secret",
            "https://host/#secret",
            "https://:secret@host",
        ] {
            assert!(normalize_server_url(bad).is_err(), "{bad}");
        }
        assert_eq!(
            normalize_server_url("HTTPS://EXAMPLE.COM:443/").unwrap(),
            "https://example.com"
        );
    }

    #[test]
    fn server_url_normalisation() {
        assert_eq!(normalize_server_url("").unwrap(), "");
        assert_eq!(
            normalize_server_url(" https://hive.ts.net:3100/ ").unwrap(),
            "https://hive.ts.net:3100"
        );
        assert_eq!(
            normalize_server_url("http://127.0.0.1:3100").unwrap(),
            "http://127.0.0.1:3100"
        );
        assert!(normalize_server_url("hive.ts.net").is_err());
        assert!(normalize_server_url("ftp://x").is_err());
        assert!(normalize_server_url("https://u:p@x").is_err());
        assert!(normalize_server_url("https://x?a=1").is_err());
    }

    #[test]
    fn config_and_state_persist_across_loads_with_private_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let p = paths(&dir);
        let local = LocalState::load(&p);
        assert_eq!(local.server_url(), "");
        local.set_server_url("https://h.example").unwrap();
        local
            .put_draft(
                "k",
                Draft {
                    text: "hi".into(),
                    recipients: vec!["a".into()],
                    pending: None,
                    ..Default::default()
                },
            )
            .unwrap();
        let again = LocalState::load(&p);
        assert_eq!(again.server_url(), "https://h.example");
        assert_eq!(again.draft("k").text, "hi");
        let mode = std::fs::metadata(p.config_dir.join("config.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn empty_draft_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let local = LocalState::load(&paths(&dir));
        local
            .put_draft(
                "k",
                Draft {
                    text: "x".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        local.put_draft("k", Draft::default()).unwrap();
        assert_eq!(local.draft("k"), Draft::default());
    }

    #[test]
    fn config_never_holds_secrets_fields() {
        let json = serde_json::to_string(&Config {
            server_url: "https://x".into(),
        })
        .unwrap();
        assert_eq!(json, r#"{"serverUrl":"https://x"}"#);
    }

    #[test]
    fn failed_write_cleans_up_temp_file_and_preserves_state() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("config.json");
        // Replacing target with a directory forces rename() to fail.
        std::fs::create_dir(&target).unwrap();
        let err = write_json(
            &target,
            &Config {
                server_url: "https://a.example".into(),
            },
        );
        assert!(err.is_err());
        let entries: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["config.json".to_string()]);
    }
}
