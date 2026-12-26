//! The application core: everything the UI can ask for. All network access,
//! signing and persistence happens here (Rust side); the Tauri commands in
//! `commands.rs` are thin wrappers. Tests drive this type directly.

use crate::error::{AppError, Result};
use crate::keystore::Vault;
use crate::publisher::{self, error_message, ChatConfig, RelayPublisher};
use crate::signing::{self, now_secs, tags_of, valid_pubkey};
use crate::state::{self, Draft, LocalState, ProjectDraft};
use nostr::Keys;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;
use url::Url;
use zeroize::Zeroizing;

/// How far a routine created from a chat card is backdated: past normal clock
/// skew, well inside the relay's 900 s window.
pub const ROUTINE_CREATE_BACKDATE_SECS: u64 = 60;

pub const MAX_MESSAGE_UTF16: usize = 32_000;
pub const MAX_PROJECT_NAME: usize = 100;
const MAX_MEDIA_BYTES: usize = 32 * 1024 * 1024;

pub struct Core {
    pub local: LocalState,
    pub vault: Vault,
    pub http: reqwest::Client,
    inflight: Mutex<HashSet<String>>,
    pub(crate) trust: crate::hosting::TrustCache,
    token_cache: Mutex<Option<(String, Option<Zeroizing<String>>)>>,
    pub(crate) legacy_origin: String,
    /// IPC calls retain a read lease for their complete operation. Switching
    /// waits for existing operations and prevents new ones starting meanwhile.
    pub connection_gate: tokio::sync::RwLock<()>,
}

pub(crate) struct InflightGuard<'a> {
    set: &'a Mutex<HashSet<String>>,
    key: String,
}

impl Drop for InflightGuard<'_> {
    fn drop(&mut self) {
        self.set.lock().unwrap().remove(&self.key);
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SendOutcome {
    /// `sent`, or `already_delivered` when recovery found the message on the relay.
    pub status: &'static str,
    /// Signed event ID, also the root for a new thread.
    pub event_id: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectOutcome {
    pub channel_id: String,
    pub completed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SigningStatus {
    pub saved: bool,
    pub pubkey: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: &'static str,
    pub commit: &'static str,
}

fn valid_hex64(s: &str) -> bool {
    valid_pubkey(s)
}

/// `None` when the query is too short to search. A bad thread id is an error.
fn search_path(query: &str, root: Option<&str>) -> Result<Option<String>> {
    let query = query.trim();
    if query.chars().count() < 2 {
        return Ok(None);
    }
    if let Some(root) = root {
        if !valid_hex64(root) {
            return Err(AppError::invalid("Invalid thread id."));
        }
    }
    let mut pairs = url::form_urlencoded::Serializer::new(String::new());
    pairs.append_pair("q", query);
    if let Some(root) = root {
        pairs.append_pair("root", root);
    }
    Ok(Some(format!("/api/search?{}", pairs.finish())))
}

/// Display ids go into a path: letters, digits and dashes only.
fn display_id_ok(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

impl Core {
    pub fn new(local: LocalState, vault: Vault) -> Self {
        let legacy_origin = local.bind_legacy_credentials().unwrap_or_default();
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(30))
            .user_agent(concat!("hive-linux/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("http client");
        Self {
            local,
            vault,
            http,
            inflight: Mutex::default(),
            trust: Default::default(),
            token_cache: Mutex::new(None),
            legacy_origin,
            connection_gate: tokio::sync::RwLock::new(()),
        }
    }

    pub fn app_info(&self) -> AppInfo {
        AppInfo {
            version: env!("CARGO_PKG_VERSION"),
            commit: env!("HIVE_BUILD_COMMIT"),
        }
    }

    // ---- configuration -------------------------------------------------

    pub fn server_url(&self) -> String {
        self.local.server_url()
    }

    pub fn set_server_url(&self, input: &str) -> Result<String> {
        let normalized = state::normalize_server_url(input)?;
        self.local.set_server_url(&normalized)?;
        self.forget_token_cache();
        Ok(normalized)
    }

    fn base(&self) -> Result<Url> {
        let s = self.local.server_url();
        if s.is_empty() {
            return Err(AppError::no_server());
        }
        Url::parse(&s).map_err(|_| AppError::no_server())
    }

    /// Resolve an absolute path (with query) against the server, exactly as
    /// requested: this string is also what NIP-98 signs as `u`.
    fn url(&self, path_and_query: &str) -> Result<String> {
        self.base()?
            .join(path_and_query)
            .map(|u| u.to_string())
            .map_err(|_| AppError::bad_address())
    }

    // ---- tokens --------------------------------------------------------

    fn vault_for(&self, server: &str) -> Vault {
        self.vault
            .for_server(server, !server.is_empty() && server == self.legacy_origin)
    }
    pub(crate) fn active_vault(&self) -> Vault {
        self.vault_for(&self.server_url())
    }
    async fn device_token(&self) -> Option<Zeroizing<String>> {
        self.device_token_for(&self.server_url()).await
    }
    async fn device_token_for(&self, server: &str) -> Option<Zeroizing<String>> {
        if let Some((origin, token)) = self.token_cache.lock().unwrap().clone() {
            if origin == server {
                return token;
            }
        }
        match self.vault_for(server).device_token().await {
            Ok(token) => {
                *self.token_cache.lock().unwrap() = Some((server.into(), token.clone()));
                token
            }
            Err(_) => None,
        }
    }

    /// Opaque name for the webview's saved inbox (same rule as the Apple
    /// client): the pinned installation and owner plus a hash of this device's
    /// pairing token. Works offline and never hands the token to the webview.
    /// None when the server is unpinned or this device is not paired, so the
    /// webview saves nothing.
    pub async fn inbox_cache_key(&self) -> Option<String> {
        let server = self.server_url();
        let pin = self.local.server_pin(&server)?;
        let owner = pin.get("owner")?.as_str()?.to_owned();
        // Config-owned servers pin no installation key (see `status_identity`);
        // tag both forms so neither can collide with the other.
        let install = match pin.get("installPubkey").and_then(Value::as_str) {
            Some(key) => format!("install:{key}"),
            None if pin["ownerSource"] == "config" => "config-only".to_owned(),
            None => return None,
        };
        let token = self.device_token_for(&server).await?;
        Some(inbox_cache_key(&server, &install, &owner, token.as_str()))
    }

    pub(crate) fn forget_token_cache(&self) {
        self.invalidate_trust();
        *self.token_cache.lock().unwrap() = None;
    }

    // ---- reads ---------------------------------------------------------

    async fn read_json(&self, path_and_query: &str) -> Result<Value> {
        self.verify_server().await?;
        let server = self.server_url();
        let url = Url::parse(&server)
            .map_err(|_| AppError::no_server())?
            .join(path_and_query)
            .map_err(|_| AppError::bad_address())?;
        let mut request = self.http.get(url);
        if let Some(token) = self.device_token_for(&server).await {
            request = request.header("Authorization", format!("Device {}", token.as_str()));
        }
        let response = request.send().await?;
        let status = response.status().as_u16();
        self.observe_status(status);
        let bytes = response.bytes().await?;
        if !(200..300).contains(&status) {
            return Err(AppError::http(status, error_message(&bytes)));
        }
        serde_json::from_slice(&bytes)
            .map_err(|_| AppError::new("bad_response", "The server sent an unreadable response."))
    }

    pub async fn jobs(&self) -> Result<Value> {
        if self.device_token().await.is_some() {
            self.read_json("/api/jobs").await
        } else {
            self.owner_call(Method::GET, "/api/jobs", None).await
        }
    }
    /// The owner's routines; `null` when the server predates `/api/routines`.
    pub async fn routines(&self) -> Result<Value> {
        let read = if self.device_token().await.is_some() {
            self.read_json("/api/routines").await
        } else {
            self.owner_call(Method::GET, "/api/routines", None).await
        };
        match read {
            Ok(value) => Ok(value.get("routines").cloned().unwrap_or(Value::Null)),
            Err(e) if e.kind == "http" && e.message == "HTTP 404" => Ok(Value::Null),
            Err(e) => Err(e),
        }
    }
    /// One routine id looked up exactly (`{id, state}`: none, live, deleted,
    /// taken); `null` when the server predates `/api/routines/{id}`.
    pub async fn routine_lookup(&self, id: &str) -> Result<Value> {
        if !crate::routines::uuid(id) {
            return Err(AppError::invalid("Bad routine id."));
        }
        let path = format!("/api/routines/{id}");
        let read = if self.device_token().await.is_some() {
            self.read_json(&path).await
        } else {
            self.owner_call(Method::GET, &path, None).await
        };
        match read {
            Ok(value) => Ok(value),
            Err(e) if e.kind == "http" && e.message == "HTTP 404" => Ok(Value::Null),
            Err(e) => Err(e),
        }
    }

    /// Routines from chat: one exact lookup, at most
    /// one create, then the Approved reply carrying the routine id as its
    /// receipt. The caller holds the connection gate for the whole call, and
    /// `expected_server` is the server the card was read from, so the routine
    /// and its reply can't land on different servers. An existing routine is
    /// left as it is now (a later edit or pause survives); a deleted one is
    /// never recreated.
    #[allow(clippy::too_many_arguments)]
    pub async fn routine_from_card(
        &self,
        expected_server: &str,
        draft: crate::routines::RoutineDraft,
        channel_id: &str,
        root_id: Option<&str>,
        content: &str,
        recipients: &[String],
        request_id: &str,
    ) -> Result<SendOutcome> {
        if self.server_url() != expected_server {
            return Err(AppError::invalid(
                "The server changed. Open the thread again.",
            ));
        }
        if draft.revision.is_some() || !draft.enabled || draft.channel_id != channel_id {
            return Err(AppError::invalid("Not a new routine for this project."));
        }
        if !content.ends_with(&format!(" — routine {}", draft.id)) {
            return Err(AppError::invalid(
                "The reply must carry the routine receipt.",
            ));
        }
        // The relay has no create-only write, so sign the
        // definition backdated by ROUTINE_CREATE_BACKDATE_SECS, look the id up
        // again after signing, and submit only if it is still unmade. Anything
        // another device wrote before that last lookup is seen by it; anything
        // written after it is newer than this event, so the relay keeps that
        // (an older parameterized replacement is superseded, not applied).
        // Not stored as a pending action: a retry starts from a fresh lookup.
        if self.routine_write_needed(&draft.id).await? {
            let (tags, yaml) = crate::routines::definition(&draft)?;
            let (config, keys) = self.owner_keys().await?;
            let created_at = now_secs().saturating_sub(ROUTINE_CREATE_BACKDATE_SECS);
            let event = signing::sign_event(
                &keys,
                crate::routines::KIND_WORKFLOW,
                &tags,
                &yaml,
                created_at,
            )?;
            if self.routine_write_needed(&draft.id).await? {
                RelayPublisher {
                    http: &self.http,
                    config: &config,
                }
                .submit(&keys, &event, now_secs())
                .await?;
            }
        }
        self.send_message(channel_id, root_id, content, recipients, Some(request_id))
            .await
    }

    /// True when the routine id is unmade; false when it is live (keep it as
    /// it is now). Deleted, taken or an old server are refused.
    async fn routine_write_needed(&self, id: &str) -> Result<bool> {
        let lookup = self.routine_lookup(id).await?;
        match lookup.get("state").and_then(Value::as_str) {
            Some("live") => Ok(false),
            Some("none") => Ok(true),
            Some("deleted") => Err(AppError::invalid(
                "This routine was deleted. Ask the agent again or make it in Jobs.",
            )),
            Some("taken") => Err(AppError::invalid(
                "Another key already uses this routine's id.",
            )),
            _ => Err(AppError::invalid(
                "Update the Hive server to create routines from chat.",
            )),
        }
    }

    /// Signs and sends a routine definition (create, edit, pause, resume).
    pub async fn routine_save(&self, draft: crate::routines::RoutineDraft) -> Result<()> {
        let (tags, yaml) = crate::routines::definition(&draft)?;
        self.tool_publish(
            &format!("routine:{}", draft.id),
            crate::routines::KIND_WORKFLOW,
            &tags,
            &yaml,
        )
        .await
    }
    /// Deletes the owner's routine (kind 5 for its address).
    pub async fn routine_delete(&self, id: &str) -> Result<()> {
        let config = self.chat_config().await?;
        let tags = crate::routines::deletion(&config.owner_pubkey, id)?;
        self.tool_publish(&format!("routine-delete:{id}"), 5, &tags, "")
            .await
    }
    pub async fn job_enabled(&self, id: &str, enabled: bool) -> Result<Value> {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-@".contains(&b))
        {
            return Err(AppError::new("invalid_job", "Invalid job identity."));
        }
        self.owner_call(
            Method::POST,
            &format!("/api/jobs/{id}/enabled"),
            Some(json!({"enabled":enabled})),
        )
        .await
    }

    pub async fn triage(&self) -> Result<Value> {
        self.read_json("/api/triage?view=compact").await
    }

    pub async fn thread(&self, root: &str, focus: Option<&str>) -> Result<Value> {
        if !valid_hex64(root) {
            return Err(AppError::invalid("Invalid thread id."));
        }
        if let Some(focus) = focus {
            if !valid_hex64(focus) {
                return Err(AppError::invalid("Invalid message id."));
            }
            return self
                .read_json(&format!("/api/triage/thread?root={root}&focus={focus}"))
                .await;
        }
        self.read_json(&format!("/api/triage/thread?root={root}"))
            .await
    }

    pub async fn search(&self, query: &str, root: Option<&str>) -> Result<Value> {
        match search_path(query, root)? {
            Some(path) => self.read_json(&path).await,
            None => Ok(serde_json::json!({ "items": [] })),
        }
    }

    pub async fn changes(&self, cursor: &str) -> Result<Value> {
        if !cursor.is_empty() && !valid_hex64(cursor) {
            return Err(AppError::new("invalid", "Invalid change cursor."));
        }
        self.read_json(&format!("/api/changes?cursor={cursor}"))
            .await
    }

    pub async fn working(&self) -> Result<Value> {
        tokio::time::timeout(
            std::time::Duration::from_secs(3),
            self.read_json("/api/working-agents"),
        )
        .await
        .map_err(|_| AppError::new("timeout", "Activity request timed out."))?
    }

    pub async fn usage(&self) -> Result<Value> {
        self.read_json("/api/usage").await
    }

    pub async fn agent_tiles(&self) -> Result<Value> {
        self.read_json("/api/agent-tiles").await
    }

    pub async fn gx10(&self) -> Result<Value> {
        self.read_json("/api/gx10/system").await
    }

    pub async fn version(&self) -> Result<Value> {
        self.read_json("/api/version").await
    }

    pub async fn chat_config(&self) -> Result<ChatConfig> {
        let value = self.read_json("/api/chat/config").await?;
        let config: ChatConfig = serde_json::from_value(value).map_err(|_| {
            AppError::new(
                "bad_response",
                "The server's signing configuration is unreadable.",
            )
        })?;
        if !valid_hex64(&config.owner_pubkey.to_lowercase()) {
            return Err(AppError::new(
                "bad_response",
                "The server reported an invalid owner key.",
            ));
        }
        Ok(config)
    }

    /// Members of a project, valid pubkeys only.
    pub async fn members(&self, channel_id: &str) -> Result<Vec<Value>> {
        if !valid_id(channel_id) {
            return Err(AppError::invalid("Invalid project id."));
        }
        let value = self
            .read_json(&format!("/api/channels/{channel_id}/members"))
            .await?;
        let members = value
            .get("members")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Ok(members
            .into_iter()
            .filter_map(|m| {
                let pubkey = m.get("pubkey")?.as_str()?.to_string();
                if !valid_pubkey(&pubkey) {
                    return None;
                }
                let label = m.get("label").and_then(Value::as_str).map(str::to_string);
                let title = label
                    .clone()
                    .unwrap_or_else(|| pubkey.chars().take(12).collect());
                Some(json!({
                    "pubkey": pubkey,
                    "role": m.get("role").and_then(Value::as_str).unwrap_or(""),
                    "label": label,
                    "title": title,
                }))
            })
            .collect())
    }

    /// The selectable agent roster: not archived, valid, de-duplicated.
    pub async fn agents(&self) -> Result<Vec<Value>> {
        let value = self.read_json("/api/agents").await?;
        let agents = value
            .get("agents")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut seen = HashSet::new();
        Ok(agents
            .into_iter()
            .filter_map(|a| {
                if a.get("archived").and_then(Value::as_bool) == Some(true) {
                    return None;
                }
                let pubkey = a.get("pubkey")?.as_str()?.to_lowercase();
                if !valid_pubkey(&pubkey) || !seen.insert(pubkey.clone()) {
                    return None;
                }
                let title = a
                    .get("displayName")
                    .and_then(Value::as_str)
                    .or_else(|| a.get("name").and_then(Value::as_str))
                    .map(str::to_string)
                    .unwrap_or_else(|| pubkey.chars().take(12).collect());
                Some(
                    json!({"pubkey": pubkey, "title": title, "name": a.get("name"),
                    "restartable": a.get("restartable").and_then(Value::as_bool).unwrap_or(false),
                    "unit": a.get("unit")}),
                )
            })
            .collect())
    }

    // ---- direct chat and project tools ---------------------------------

    async fn tool_read(&self, path: &str) -> Result<Value> {
        if self.device_token().await.is_some() {
            self.read_json(path).await
        } else {
            self.owner_call(Method::GET, path, None).await
        }
    }

    pub async fn canvas(&self, channel: &str) -> Result<Value> {
        uuid::Uuid::parse_str(channel).map_err(|_| AppError::invalid("Invalid project id."))?;
        self.tool_read(&format!("/api/channels/{channel}/canvas"))
            .await
    }

    pub async fn reactions(&self, root: &str) -> Result<Value> {
        if !valid_hex64(root) {
            return Err(AppError::invalid("Invalid thread id."));
        }
        self.tool_read(&format!("/api/reactions?root={root}")).await
    }

    pub async fn people(&self) -> Result<Value> {
        self.owner_call(Method::GET, "/api/people", None).await
    }

    pub async fn agent_restart(&self, name: &str) -> Result<Value> {
        if name.is_empty()
            || name.len() > 32
            || !name.as_bytes()[0].is_ascii_lowercase()
            || !name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err(AppError::invalid("Invalid agent name."));
        }
        let _guard = self.begin(&format!("restart:{name}"))?;
        self.owner_call(
            Method::POST,
            &format!("/api/agents/{name}/restart"),
            Some(json!({})),
        )
        .await
    }

    /// Public signed pending events survive a lost receipt and an app restart.
    pub(crate) async fn tool_publish(
        &self,
        action: &str,
        kind: u16,
        tags: &[Vec<String>],
        content: &str,
    ) -> Result<()> {
        let descriptor =
            serde_json::to_string(&(kind, tags, content)).map_err(|_| AppError::invalid_event())?;
        let key = format!("{}|tool|{action}|{descriptor}", self.server_url());
        let _guard = self.begin(&key)?;
        let (config, keys) = self.owner_keys().await?;
        let publisher = RelayPublisher {
            http: &self.http,
            config: &config,
        };
        let previous = self.local.action(&key);
        let event = if let Some(previous) = previous {
            if previous.pubkey != keys.public_key()
                || previous.kind.as_u16() != kind
                || tags_of(&previous) != tags
                || previous.content != content
            {
                return Err(AppError::invalid_event());
            }
            publisher::resolve_pending(
                &previous,
                now_secs(),
                async |stored| publisher.contains(&keys, stored, now_secs()).await,
                async |_| signing::sign_event(&keys, kind, tags, content, now_secs()),
            )
            .await?
        } else {
            Some(signing::sign_event(&keys, kind, tags, content, now_secs())?)
        };
        if let Some(event) = event {
            self.local.put_action(&key, Some(event.clone()))?;
            publisher.submit(&keys, &event, now_secs()).await?;
        }
        self.local.put_action(&key, None)
    }

    pub async fn react(
        &self,
        root: &str,
        event_id: &str,
        author: &str,
        emoji: &str,
    ) -> Result<Value> {
        if !valid_hex64(root)
            || !valid_hex64(event_id)
            || !valid_hex64(author)
            || !["👍", "❤️", "🎉", "👀", "✅"].contains(&emoji)
        {
            return Err(AppError::invalid("Invalid reaction."));
        }
        // Verify that the target/author really belong to this thread, even for
        // a search-anchored page older than the usual newest 200 messages.
        let page = self.thread(root, Some(event_id)).await?;
        if !page["events"].as_array().is_some_and(|events| {
            events
                .iter()
                .any(|e| e["id"].as_str() == Some(event_id) && e["pubkey"].as_str() == Some(author))
        }) {
            return Err(AppError::invalid("That message is no longer available."));
        }
        let tags = vec![
            vec!["e".into(), event_id.into()],
            vec!["p".into(), author.into()],
        ];
        self.tool_publish(&format!("reaction:{event_id}:{emoji}"), 7, &tags, emoji)
            .await?;
        self.reactions(root).await
    }

    pub(crate) fn clear_confirmed_tool(&self, action: &str) -> Result<()> {
        self.local
            .clear_actions(&format!("{}|tool|{action}|", self.server_url()))
    }

    pub async fn dm_open(&self, participants: &[String]) -> Result<String> {
        let server = self.server_url();
        let config = self.chat_config().await?;
        let mut peers = participants.to_vec();
        peers.sort();
        peers.dedup();
        if peers.is_empty()
            || peers.len() > 8
            || peers.len() != participants.len()
            || peers
                .iter()
                .any(|p| !valid_pubkey(p) || *p == config.owner_pubkey)
        {
            return Err(AppError::invalid("Choose one to eight other people."));
        }
        let people = self.people().await?;
        if !people["members"].as_array().is_some_and(|members| {
            peers
                .iter()
                .all(|p| members.iter().any(|m| m["pubkey"].as_str() == Some(p)))
        }) {
            return Err(AppError::invalid(
                "A selected person is no longer available. Refresh the list.",
            ));
        }
        let path = format!("/api/dms?participants={}", peers.join(","));
        let existing = self.owner_call(Method::GET, &path, None).await?;
        if let Some(id) = existing["channelId"]
            .as_str()
            .filter(|_| existing["hidden"].as_bool() != Some(true))
        {
            uuid::Uuid::parse_str(id).map_err(|_| AppError::unexpected_response())?;
            self.clear_confirmed_tool(&format!("dm:{}", peers.join(",")))?;
            return Ok(id.to_string());
        }
        if self.server_url() != server {
            return Err(AppError::invalid("The server changed. Try again."));
        }
        let tags = peers
            .iter()
            .map(|p| vec!["p".into(), p.clone()])
            .collect::<Vec<_>>();
        // The relay's kind-41010 response loses channel_id on duplicate receipts.
        // Exact participant lookup confirms both fresh and resumed opens.
        let sent = self
            .tool_publish(&format!("dm:{}", peers.join(",")), 41010, &tags, "")
            .await;
        for _ in 0..5 {
            let found = self.owner_call(Method::GET, &path, None).await?;
            if let Some(id) = found["channelId"]
                .as_str()
                .filter(|_| found["hidden"].as_bool() != Some(true))
            {
                uuid::Uuid::parse_str(id).map_err(|_| AppError::unexpected_response())?;
                self.clear_confirmed_tool(&format!("dm:{}", peers.join(",")))?;
                return Ok(id.to_string());
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        sent?;
        Err(AppError::new(
            "pending",
            "The DM was sent but is not visible yet. Try Open again.",
        ))
    }

    pub async fn member_change(
        &self,
        channel: &str,
        pubkey: &str,
        add: bool,
    ) -> Result<Vec<Value>> {
        uuid::Uuid::parse_str(channel).map_err(|_| AppError::invalid("Invalid project id."))?;
        if !valid_pubkey(pubkey) {
            return Err(AppError::invalid("Invalid member identity."));
        }
        let server = self.server_url();
        let config = self.chat_config().await?;
        let roster = self.members(channel).await?;
        if pubkey == config.owner_pubkey
            || !roster.iter().any(|m| {
                m["pubkey"] == config.owner_pubkey
                    && matches!(m["role"].as_str(), Some("owner" | "admin"))
            })
        {
            return Err(AppError::invalid(
                "Only the project owner or an admin can manage its members.",
            ));
        }
        let existing = roster.iter().find(|m| m["pubkey"].as_str() == Some(pubkey));
        if existing.is_some_and(|m| matches!(m["role"].as_str(), Some("owner" | "admin"))) {
            return Err(AppError::invalid(
                "Owners and admins cannot be removed here.",
            ));
        }
        if add == existing.is_some() {
            self.clear_confirmed_tool(&format!("member:{channel}:{pubkey}:{add}"))?;
            return Ok(roster);
        }
        let mut tags = vec![
            vec!["h".into(), channel.into()],
            vec!["p".into(), pubkey.into()],
        ];
        if add {
            let people = self.people().await?;
            let person = people["members"]
                .as_array()
                .and_then(|ms| ms.iter().find(|p| p["pubkey"].as_str() == Some(pubkey)))
                .ok_or_else(|| AppError::invalid("That person is no longer available."))?;
            tags.push(vec![
                "role".into(),
                if person["isAgent"].as_bool() == Some(true) {
                    "bot"
                } else {
                    "member"
                }
                .into(),
            ]);
        }
        if self.server_url() != server {
            return Err(AppError::invalid("The server changed. Try again."));
        }
        let sent = self
            .tool_publish(
                &format!("member:{channel}:{pubkey}:{add}"),
                if add { 9000 } else { 9001 },
                &tags,
                "",
            )
            .await;
        for _ in 0..5 {
            let next = self.members(channel).await?;
            if next.iter().any(|m| m["pubkey"].as_str() == Some(pubkey)) == add {
                self.clear_confirmed_tool(&format!("member:{channel}:{pubkey}:{add}"))?;
                return Ok(next);
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        sent?;
        Err(AppError::new(
            "pending",
            "The relay accepted the change. Refresh members to confirm it.",
        ))
    }

    // ---- authenticated calls -------------------------------------------

    pub(crate) async fn owner_keys(&self) -> Result<(ChatConfig, Keys)> {
        let config = self.chat_config().await?;
        let keys = self.active_vault().load_keys(&config.owner_pubkey).await?;
        Ok((config, keys))
    }

    /// An owner action against hive-api: fresh NIP-98 per request, no cookies,
    /// no device token.
    pub(crate) async fn owner_call(
        &self,
        method: Method,
        path_and_query: &str,
        body: Option<Value>,
    ) -> Result<Value> {
        let url = self.url(path_and_query)?;
        let bytes = body
            .map(|b| serde_json::to_vec(&b))
            .transpose()
            .map_err(|_| AppError::invalid("bad body"))?;
        let (_config, keys) = self.owner_keys().await?;
        let (status, response) =
            publisher::nip98_request(&self.http, &keys, method, &url, bytes, now_secs()).await?;
        drop(keys);
        self.observe_status(status);
        if !(200..300).contains(&status) {
            return Err(AppError::http(status, error_message(&response)));
        }
        if status == 204 {
            return Ok(json!({}));
        }
        serde_json::from_slice(&response)
            .map_err(|_| AppError::new("bad_response", "The server sent an unreadable response."))
    }

    /// Settle / snooze / wake / undo / accept. Uses the owner signature when a signing
    /// identity is saved; otherwise the paired device token (triage scope).
    /// Accepting a suggestion is owner-only.
    pub async fn triage_action(&self, body: Value) -> Result<Value> {
        let action = body
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if !matches!(
            action.as_str(),
            "settle" | "snooze" | "wake" | "undo" | "accept"
        ) {
            return Err(AppError::invalid("Unsupported triage action."));
        }
        validate_triage_body(&action, &body)?;
        let owner_possible = self.local.signing_pubkey().is_some();
        let token = if action == "accept" {
            None
        } else {
            self.device_token().await
        };
        let response = if owner_possible || action == "accept" {
            self.owner_call(Method::POST, "/api/triage", Some(body.clone()))
                .await?
        } else if let Some(token) = token {
            self.verify_server().await?;
            let bytes = serde_json::to_vec(&body).map_err(|_| AppError::invalid("bad body"))?;
            let response = self
                .http
                .post(self.url("/api/triage")?)
                .header("Authorization", format!("Device {}", token.as_str()))
                .header("x-buzz-triage", "1")
                .header("Content-Type", "application/json")
                .body(bytes)
                .send()
                .await?;
            let status = response.status().as_u16();
            self.observe_status(status);
            let bytes = response.bytes().await?;
            if !(200..300).contains(&status) {
                return Err(AppError::http(status, error_message(&bytes)));
            }
            serde_json::from_slice(&bytes).unwrap_or(Value::Null)
        } else {
            return Err(AppError::new(
                "not_connected",
                "Connect this device in Settings (pair it, or save your signing identity) to settle and snooze.",
            ));
        };
        if action == "accept" {
            check_settlement(&body, &response)?;
        }
        Ok(response)
    }

    /// A screenshot's bytes through hive-api, authorised with a per-request
    /// owner NIP-98 signature (hive-api never forwards it anywhere).
    pub async fn media(&self, root: &str, media_url: &str, thumb: bool) -> Result<Vec<u8>> {
        if !valid_hex64(root) {
            return Err(AppError::invalid("Invalid thread id."));
        }
        let parsed =
            Url::parse(media_url).map_err(|_| AppError::invalid("Invalid image address."))?;
        if parsed.scheme() != "https" {
            return Err(AppError::invalid("Only https relay media can be loaded."));
        }
        let mut url =
            Url::parse(&self.url("/api/triage/media")?).map_err(|_| AppError::bad_address())?;
        {
            let mut q = url.query_pairs_mut();
            q.append_pair("root", root).append_pair("url", media_url);
            if thumb {
                q.append_pair("thumb", "1");
            }
        }
        let (_config, keys) = self.owner_keys().await?;
        let (status, bytes) = publisher::nip98_request(
            &self.http,
            &keys,
            Method::GET,
            url.as_str(),
            None,
            now_secs(),
        )
        .await?;
        drop(keys);
        self.observe_status(status);
        if !(200..300).contains(&status) {
            return Err(AppError::http(status, error_message(&bytes)));
        }
        if bytes.len() > MAX_MEDIA_BYTES {
            return Err(AppError::invalid("Image is too large."));
        }
        Ok(bytes)
    }

    /// Ask hive-api about a Google Drive link in thread `root` (owner NIP-98,
    /// like `media`). hive-api answers only for videos in folders shared with
    /// it, and only when the thread really links the file.
    async fn drive_get(&self, path: &str, root: &str, drive_url: &str) -> Result<Vec<u8>> {
        if !valid_hex64(root) {
            return Err(AppError::invalid("Invalid thread id."));
        }
        if !drive_url.starts_with("https://drive.google.com/") {
            return Err(AppError::invalid("Not a Google Drive link."));
        }
        let mut url = Url::parse(&self.url(path)?).map_err(|_| AppError::bad_address())?;
        url.query_pairs_mut()
            .append_pair("root", root)
            .append_pair("url", drive_url);
        let (_config, keys) = self.owner_keys().await?;
        let (status, bytes) = publisher::nip98_request(
            &self.http,
            &keys,
            Method::GET,
            url.as_str(),
            None,
            now_secs(),
        )
        .await?;
        drop(keys);
        self.observe_status(status);
        if !(200..300).contains(&status) {
            return Err(AppError::http(status, error_message(&bytes)));
        }
        Ok(bytes)
    }

    /// A Drive video's name, type and size, and the ticket that plays it
    /// through the `hivevideo` scheme for a few hours.
    pub async fn drive_video(&self, root: &str, drive_url: &str) -> Result<Value> {
        let bytes = self.drive_get("/api/triage/drive", root, drive_url).await?;
        let reply: Value =
            serde_json::from_slice(&bytes).map_err(|_| AppError::unexpected_response())?;
        let ticket = reply["stream"]
            .as_str()
            .and_then(crate::video::ticket_from_stream)
            .ok_or_else(AppError::unexpected_response)?;
        let name = reply["name"].as_str().unwrap_or_default();
        Ok(json!({
            "name": name.chars().take(300).collect::<String>(),
            "mimeType": reply["mimeType"].as_str().unwrap_or_default(),
            "size": reply["size"].as_u64(),
            "ticket": ticket,
        }))
    }

    /// The preview picture Google made for a Drive video.
    pub async fn drive_poster(&self, root: &str, drive_url: &str) -> Result<Vec<u8>> {
        let bytes = self
            .drive_get("/api/triage/drive/poster", root, drive_url)
            .await?;
        if bytes.len() > MAX_MEDIA_BYTES {
            return Err(AppError::invalid("Image is too large."));
        }
        Ok(bytes)
    }

    /// Where hive-api streams a ticketed Drive video. The ticket is the
    /// credential, so stream requests carry no signature.
    pub fn drive_stream_url(&self, ticket: &str) -> Result<String> {
        if !crate::video::valid_ticket(ticket) {
            return Err(AppError::invalid("Invalid video ticket."));
        }
        self.url(&format!("{}{ticket}", crate::video::STREAM_PREFIX))
    }

    /// One bounded range of a ticketed Drive video (the Android player).
    pub async fn drive_stream(&self, ticket: &str, range: &str) -> Result<crate::video::Piece> {
        let url = self.drive_stream_url(ticket)?;
        let mut response = self
            .http
            .get(&url)
            .header(reqwest::header::RANGE, range)
            .send()
            .await
            .map_err(AppError::network)?;
        let status = response.status().as_u16();
        self.observe_status(status);
        let text = |name: reqwest::header::HeaderName| {
            response
                .headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned)
        };
        let content_type = text(reqwest::header::CONTENT_TYPE);
        let content_range = text(reqwest::header::CONTENT_RANGE);
        // A server that ignores the range must not make us hold a whole film.
        let limit = (crate::video::CHUNK as usize) + 64 * 1024;
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(AppError::network)? {
            if body.len() + chunk.len() > limit {
                return Err(AppError::invalid("The video server sent too much at once."));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(crate::video::Piece {
            status,
            content_type,
            content_range,
            body,
        })
    }

    /// Saves the original image to ~/Pictures/Hive and returns the saved path.
    /// Android apps cannot write there: the image goes to the app's cache and
    /// the name comes back, for HivePhone.kt to put in the gallery or share.
    pub async fn media_save(&self, root: &str, media_url: &str) -> Result<String> {
        let bytes = self.media(root, media_url, false).await?;
        let name = saved_photo_name(media_url);
        let dir = photo_dir().ok_or_else(|| AppError::storage("no Pictures folder"))?;
        if cfg!(target_os = "android") {
            // Only the latest one is needed.
            let _ = std::fs::remove_dir_all(&dir);
        }
        std::fs::create_dir_all(&dir).map_err(AppError::storage)?;
        let path = dir.join(&name);
        std::fs::write(&path, bytes).map_err(AppError::storage)?;
        Ok(if cfg!(target_os = "android") {
            name
        } else {
            path.display().to_string()
        })
    }

    // ---- device pairing ------------------------------------------------

    pub async fn device_status(&self) -> Result<Value> {
        let credential = self.device_token().await;
        let status = self.read_json("/api/auth/device").await?;
        if credential != self.device_token().await {
            return Err(AppError::new(
                "stale_credentials",
                "Device access changed while status was loading. Refresh again.",
            ));
        }
        let paired = status
            .get("paired")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !paired && self.device_token().await.is_some() {
            let _ = self.active_vault().clear_device_token().await;
            self.forget_token_cache();
        }
        Ok(status)
    }

    async fn post_device_json(&self, body: Value) -> Result<Value> {
        self.verify_server().await?;
        let mut request = self
            .http
            .post(self.url("/api/auth/device")?)
            .header("x-buzz-triage", "1")
            .json(&body);
        if let Some(token) = self.device_token().await {
            request = request.header("Authorization", format!("Device {}", token.as_str()));
        }
        let response = request.send().await?;
        let status = response.status().as_u16();
        self.observe_status(status);
        let bytes = response.bytes().await?;
        if !(200..300).contains(&status) {
            return Err(AppError::http(status, error_message(&bytes)));
        }
        serde_json::from_slice(&bytes)
            .map_err(|_| AppError::new("bad_response", "The server sent an unreadable response."))
    }

    pub async fn pairing_start(&self, label: &str) -> Result<Value> {
        self.post_device_json(json!({"action": "start", "label": label}))
            .await
    }

    /// Poll a pairing. An approved token is stored in the Secret Service and is
    /// never returned to the UI.
    pub async fn pairing_poll(&self, device_code: &str) -> Result<Value> {
        let poll = self
            .post_device_json(json!({"action": "poll", "deviceCode": device_code}))
            .await?;
        if poll.get("status").and_then(Value::as_str) == Some("approved") {
            if let Some(token) = poll.get("token").and_then(Value::as_str) {
                self.active_vault().save_device_token(token).await?;
                self.forget_token_cache();
            }
        }
        let mut scrubbed = poll;
        if let Some(obj) = scrubbed.as_object_mut() {
            obj.remove("token");
        }
        Ok(scrubbed)
    }

    pub async fn unpair_local(&self) -> Result<()> {
        self.active_vault().clear_device_token().await?;
        self.forget_token_cache();
        Ok(())
    }

    // ---- owner device management ---------------------------------------

    pub async fn devices_preview(&self, code: &str) -> Result<Value> {
        let normalized = normalize_pair_code(code)?;
        self.owner_call(
            Method::GET,
            &format!("/api/auth/devices?pair={normalized}"),
            None,
        )
        .await
    }

    pub async fn devices_list(&self) -> Result<Value> {
        self.owner_call(Method::GET, "/api/auth/devices", None)
            .await
    }

    pub async fn devices_approve(
        &self,
        code: &str,
        scope: &str,
        desktop_view: bool,
        desktop_stop: bool,
    ) -> Result<Value> {
        let normalized = normalize_pair_code(code)?;
        if !matches!(scope, "view" | "triage") {
            return Err(AppError::invalid("Choose view or triage access."));
        }
        if desktop_stop && scope != "triage" {
            return Err(AppError::invalid(
                "Stop needs settle access, not view only.",
            ));
        }
        let receipt = self
            .owner_call(
                Method::POST,
                "/api/auth/devices",
                Some(crate::desktop::approve_body(
                    &normalized,
                    scope,
                    desktop_view,
                    desktop_stop,
                )),
            )
            .await?;
        if receipt.get("approved").and_then(Value::as_bool) != Some(true) {
            return Err(AppError::unexpected_response());
        }
        Ok(receipt)
    }

    pub async fn devices_set_desktop(
        &self,
        id: &str,
        desktop_view: bool,
        desktop_stop: bool,
    ) -> Result<Value> {
        if !valid_id(id) {
            return Err(AppError::invalid("Invalid device id."));
        }
        let receipt = self
            .owner_call(
                Method::POST,
                "/api/auth/devices",
                Some(crate::desktop::set_desktop_body(
                    id,
                    desktop_view,
                    desktop_stop,
                )),
            )
            .await?;
        if receipt.get("updated").and_then(Value::as_bool) != Some(true) {
            return Err(AppError::new("refused", "Desktop access was not saved."));
        }
        Ok(receipt)
    }

    pub async fn devices_set_displays(&self, id: &str, allowed: bool) -> Result<()> {
        if !valid_id(id) {
            return Err(AppError::invalid("Invalid device id."));
        }
        let body = json!({"action": "set-displays", "id": id, "displays": allowed});
        self.owner_call(Method::POST, "/api/auth/devices", Some(body))
            .await
            .map(|_| ())
    }

    // ---- displays (TVs) ------------------------------------------------

    /// The list, or why there is none (404: an older server; 401/403: this
    /// device is not allowed). Same credentials as the desktop view.
    pub async fn displays_list(&self) -> Result<Value> {
        let (status, _, body) = self
            .desktop_exchange(Method::GET, "/api/displays", None)
            .await?;
        let body: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        Ok(json!({"status": status, "body": body}))
    }

    /// Show an item on a display, stop it, or turn the TV off.
    pub async fn displays_act(&self, id: &str, action: &str, body: &Value) -> Result<()> {
        if !matches!(action, "show" | "stop" | "off") || !display_id_ok(id) {
            return Err(AppError::invalid("Invalid display request."));
        }
        let path = format!("/api/displays/{id}/{action}");
        let bytes = body.to_string().into_bytes();
        let (status, _, reply) = self
            .desktop_exchange(Method::POST, &path, Some(bytes))
            .await?;
        if !(200..300).contains(&status) {
            return Err(AppError::http(status, error_message(&reply)));
        }
        Ok(())
    }

    /// Add, rename or remove a display. Always signed by the owner.
    pub async fn displays_manage(
        &self,
        id: Option<&str>,
        action: &str,
        body: &Value,
    ) -> Result<()> {
        let path = match (id, action) {
            (None, "add") => "/api/displays".to_string(),
            (Some(id), "rename" | "remove") if display_id_ok(id) => {
                format!("/api/displays/{id}/{action}")
            }
            _ => return Err(AppError::invalid("Invalid display request.")),
        };
        self.owner_call(Method::POST, &path, Some(body.clone()))
            .await
            .map(|_| ())
    }

    pub async fn devices_revoke(&self, id: &str) -> Result<Value> {
        if !valid_id(id) {
            return Err(AppError::invalid("Invalid device id."));
        }
        self.owner_call(
            Method::POST,
            "/api/auth/devices",
            Some(json!({"action": "revoke", "id": id})),
        )
        .await
    }

    // ---- signing identity ----------------------------------------------

    pub fn signing_status(&self) -> SigningStatus {
        let pubkey = self.local.signing_pubkey();
        SigningStatus {
            saved: pubkey.is_some(),
            pubkey,
        }
    }

    /// Validate against the server's owner, then store in the Secret Service.
    pub async fn signing_save(&self, nsec: Zeroizing<String>) -> Result<SigningStatus> {
        let owner = match self.verified_setup().await {
            Ok(status) => status["owner"]
                .as_str()
                .filter(|key| valid_pubkey(key))
                .ok_or_else(AppError::wrong_identity)?
                .to_string(),
            Err(e)
                if e.kind == "setup_http"
                    && e.message.contains("404")
                    && self.local.server_pin(&self.server_url()).is_none() =>
            {
                self.chat_config().await?.owner_pubkey
            }
            Err(e) => return Err(e),
        };
        let pubkey = self.active_vault().save_nsec(nsec, &owner).await?;
        self.local.set_signing_pubkey(Some(pubkey))?;
        Ok(self.signing_status())
    }

    pub async fn signing_remove(&self) -> Result<SigningStatus> {
        self.invalidate_trust();
        self.active_vault().remove_key().await?;
        self.local.set_signing_pubkey(None)?;
        Ok(self.signing_status())
    }

    // ---- drafts and replies --------------------------------------------

    fn draft_key(&self, channel_id: &str, root_id: Option<&str>) -> String {
        format!(
            "{}|{}|{}",
            self.local.server_url(),
            channel_id,
            root_id.unwrap_or("new")
        )
    }

    pub fn draft_get(&self, channel_id: &str, root_id: Option<&str>) -> Draft {
        self.local.draft(&self.draft_key(channel_id, root_id))
    }

    /// Save the text/recipients. Ignored while a signed event is pending: the
    /// text is frozen to what was signed.
    pub fn draft_save(
        &self,
        channel_id: &str,
        root_id: Option<&str>,
        text: String,
        recipients: Vec<String>,
    ) -> Result<()> {
        let key = self.draft_key(channel_id, root_id);
        let mut draft = self.local.draft(&key);
        if draft.pending.is_some() {
            return Ok(());
        }
        draft.text = text;
        draft.recipients = recipients;
        self.local.put_draft(&key, draft)
    }

    /// "Clear pending send and edit": forget the signed event, keep the text.
    pub fn draft_clear_pending(&self, channel_id: &str, root_id: Option<&str>) -> Result<Draft> {
        let key = self.draft_key(channel_id, root_id);
        let mut draft = self.local.draft(&key);
        draft.pending = None;
        self.local.put_draft(&key, draft.clone())?;
        Ok(draft)
    }

    /// Answers to a thread's questions that were signed but never confirmed, by
    /// question id. After a restart the page offers to send them again.
    pub fn pending_answers(&self, channel_id: &str, root_id: &str) -> BTreeMap<String, String> {
        let prefix = format!("{}|req|", self.draft_key(channel_id, Some(root_id)));
        self.local.pending_content(&prefix)
    }

    pub(crate) fn begin(&self, key: &str) -> Result<InflightGuard<'_>> {
        if !self.inflight.lock().unwrap().insert(key.to_string()) {
            return Err(AppError::new("busy", "This is already being sent."));
        }
        Ok(InflightGuard {
            set: &self.inflight,
            key: key.to_string(),
        })
    }

    /// Sign and send a reply (`root_id` set) or a new thread. The draft survives
    /// every failure; it is cleared only after a matching accepted receipt.
    pub async fn send_message(
        &self,
        channel_id: &str,
        root_id: Option<&str>,
        content: &str,
        recipients: &[String],
        request_id: Option<&str>,
    ) -> Result<SendOutcome> {
        // An approval reply carries `request_id`: the request event gets its own
        // draft key (so it never freezes the composer's text) and an extra `e`
        // tag tying the signed reply to that exact request (approval cards plan).
        let key = match request_id {
            Some(r) => format!("{}|req|{}", self.draft_key(channel_id, root_id), r),
            None => self.draft_key(channel_id, root_id),
        };
        let _guard = self.begin(&key)?;
        if !valid_id(channel_id) || root_id.is_some_and(|r| !valid_hex64(r)) {
            return Err(AppError::invalid("Invalid project or thread."));
        }
        if request_id.is_some_and(|r| !valid_hex64(r)) {
            return Err(AppError::invalid("Invalid approval request."));
        }
        let config = self.chat_config().await?;
        let draft = self.local.draft(&key);
        let attachments = draft.attachments;
        let composed = crate::attachments::content(content, &attachments);
        let previous = draft.pending;
        if request_id.is_some()
            && previous
                .as_ref()
                .is_some_and(|event| event.content != composed)
        {
            return Err(AppError::invalid(
                "A different reply is pending for this request. Retry that reply first.",
            ));
        }

        if previous.is_none() {
            if composed.trim().is_empty() {
                return Err(AppError::invalid("Write a message first."));
            }
            if utf16_len(&composed) > MAX_MESSAGE_UTF16 {
                return Err(AppError::invalid(
                    "The message is longer than 32,000 characters.",
                ));
            }
            if recipients.is_empty() {
                return Err(AppError::invalid("Choose who receives this message."));
            }
            let roster = self.members(channel_id).await?;
            let known: HashSet<&str> = roster.iter().filter_map(|m| m["pubkey"].as_str()).collect();
            if recipients.iter().any(|r| !known.contains(r.as_str())) {
                return Err(AppError::invalid(
                    "A selected recipient is not a member of this project.",
                ));
            }
        }

        let keys = self.active_vault().load_keys(&config.owner_pubkey).await?;
        let publisher = RelayPublisher {
            http: &self.http,
            config: &config,
        };
        let now = now_secs();

        let event = match previous {
            Some(stored) => {
                if stored.pubkey.to_hex() != config.owner_pubkey.to_lowercase() {
                    return Err(AppError::wrong_identity());
                }
                let recovered = publisher::resolve_pending(
                    &stored,
                    now,
                    async |old| publisher.contains(&keys, old, now_secs()).await,
                    async |old| {
                        signing::sign_event(
                            &keys,
                            old.kind.as_u16(),
                            &tags_of(old),
                            &old.content,
                            now_secs(),
                        )
                    },
                )
                .await?;
                match recovered {
                    Some(event) => event,
                    None => {
                        self.local.clear_draft(&key)?;
                        return Ok(SendOutcome {
                            status: "already_delivered",
                            event_id: stored.id.to_hex(),
                        });
                    }
                }
            }
            None => {
                let mut sorted: Vec<&String> = recipients.iter().collect();
                sorted.sort();
                sorted.dedup();
                let mut tags = vec![vec!["h".to_string(), channel_id.to_string()]];
                tags.extend(sorted.iter().map(|p| vec!["p".to_string(), (*p).clone()]));
                if let Some(root) = root_id {
                    // NIP-10 e-tags follow the buzz-sdk thread_tags shape: a nested reply
                    // names the root with a root marker and the parent with a reply marker. Two reply
                    // markers would collapse (buzz-core nip10 ThreadMarkers::resolve keeps the last
                    // one and treats a rootless reply as its own root), filing the approval under the
                    // request event instead of the thread. An approval whose request is the root
                    // itself stays a direct reply.
                    match request_id {
                        Some(request) if request != root => {
                            tags.push(vec![
                                "e".into(),
                                root.to_string(),
                                String::new(),
                                "root".into(),
                            ]);
                            tags.push(vec![
                                "e".into(),
                                request.to_string(),
                                String::new(),
                                "reply".into(),
                            ]);
                        }
                        _ => {
                            tags.push(vec![
                                "e".into(),
                                root.to_string(),
                                String::new(),
                                "reply".into(),
                            ]);
                        }
                    }
                }
                tags.extend(attachments.iter().map(crate::attachments::Attachment::tag));
                signing::sign_event(&keys, 9, &tags, &composed, now)?
            }
        };

        // Persist the signed event before the first byte goes out.
        self.local.put_draft(
            &key,
            Draft {
                text: content.to_string(),
                recipients: recipients.to_vec(),
                pending: Some(event.clone()),
                attachments,
            },
        )?;
        publisher.submit(&keys, &event, now_secs()).await?;
        drop(keys);
        self.local.clear_draft(&key)?;
        Ok(SendOutcome {
            status: "sent",
            event_id: event.id.to_hex(),
        })
    }

    pub async fn attachment_check_identity(&self) -> Result<()> {
        let config = self.chat_config().await?;
        let keys = self.active_vault().load_keys(&config.owner_pubkey).await?;
        drop(keys);
        Ok(())
    }

    pub async fn attachment_upload(
        &self,
        channel_id: &str,
        root_id: Option<&str>,
        name: String,
        bytes: Vec<u8>,
    ) -> Result<Draft> {
        let key = self.draft_key(channel_id, root_id);
        let _guard = self.begin(&key)?;
        if !valid_id(channel_id) || root_id.is_some_and(|r| !valid_hex64(r)) {
            return Err(AppError::invalid("Invalid project or thread."));
        }
        let draft = self.local.draft(&key);
        if draft.pending.is_some() || draft.attachments.len() >= crate::attachments::MAX_ATTACHMENTS
        {
            return Err(AppError::invalid(
                "Finish the pending send or remove an attachment first.",
            ));
        }
        let config = self.chat_config().await?;
        let keys = self.active_vault().load_keys(&config.owner_pubkey).await?;
        let attachment = crate::attachments::upload(&config, keys, name, bytes).await?;
        // Text may have been saved during upload; don't replace it with a stale snapshot.
        let mut draft = self.local.draft(&key);
        draft.attachments.push(attachment);
        self.local.put_draft(&key, draft.clone())?;
        Ok(draft)
    }

    pub fn attachment_remove(
        &self,
        channel_id: &str,
        root_id: Option<&str>,
        index: usize,
    ) -> Result<Draft> {
        let key = self.draft_key(channel_id, root_id);
        let _guard = self.begin(&key)?;
        let mut draft = self.local.draft(&key);
        if draft.pending.is_some() {
            return Err(AppError::invalid("Clear the pending send before editing."));
        }
        if index >= draft.attachments.len() {
            return Err(AppError::invalid(
                "This attachment is no longer in the draft.",
            ));
        }
        draft.attachments.remove(index);
        self.local.put_draft(&key, draft.clone())?;
        Ok(draft)
    }

    // ---- new project ---------------------------------------------------

    fn project_key(&self) -> String {
        self.local.server_url()
    }

    /// The persisted creation draft, or a fresh one (new UUID) that is persisted
    /// so a retry reuses the same id.
    pub fn project_draft_get(&self) -> Result<ProjectDraft> {
        let key = self.project_key();
        if let Some(draft) = self.local.project(&key) {
            return Ok(draft);
        }
        let draft = ProjectDraft::default();
        self.local.put_project(&key, draft.clone())?;
        Ok(draft)
    }

    /// Edit the form fields. Locked once a create event exists.
    pub fn project_draft_update(
        &self,
        name: String,
        about: String,
        visibility: String,
        selected: Vec<String>,
    ) -> Result<ProjectDraft> {
        let mut draft = self.project_draft_get()?;
        if draft.event.is_some() || draft.created {
            return Ok(draft);
        }
        if !matches!(visibility.as_str(), "private" | "open") {
            return Err(AppError::invalid("Visibility must be private or open."));
        }
        draft.name = name;
        draft.about = about;
        draft.visibility = visibility;
        draft.selected = selected.into_iter().filter(|p| valid_pubkey(p)).collect();
        self.local.put_project(&self.project_key(), draft.clone())?;
        Ok(draft)
    }

    pub fn project_draft_discard(&self) -> Result<()> {
        self.local.clear_project(&self.project_key())
    }

    /// Create the channel (kind 9007), then add each chosen agent (kind 9000).
    /// Resumable: progress is persisted after every confirmed step, and after a
    /// lost receipt the exact UUID is checked before anything is re-sent.
    pub async fn project_create(&self) -> Result<ProjectOutcome> {
        let key = self.project_key();
        let _guard = self.begin(&format!("project|{key}"))?;
        let mut draft = self.project_draft_get()?;
        let name = draft.name.trim().to_string();
        if name.is_empty() || name.chars().count() > MAX_PROJECT_NAME {
            return Err(AppError::invalid(
                "Enter a project name of up to 100 characters.",
            ));
        }
        let config = self.chat_config().await?;
        let keys = self.active_vault().load_keys(&config.owner_pubkey).await?;
        let publisher = RelayPublisher {
            http: &self.http,
            config: &config,
        };

        if let Some(previous) = &draft.event {
            let h_tags: Vec<Vec<String>> = tags_of(previous)
                .into_iter()
                .filter(|t| t.first().map(String::as_str) == Some("h"))
                .collect();
            if previous.pubkey.to_hex() != config.owner_pubkey.to_lowercase() {
                return Err(AppError::wrong_identity());
            }
            if previous.kind.as_u16() != 9007
                || h_tags != vec![vec!["h".to_string(), draft.channel_id.clone()]]
            {
                return Err(AppError::invalid_event());
            }
        }

        if !draft.created {
            let existing = self.members(&draft.channel_id).await.ok();
            let owner_is_member = existing.is_some_and(|m| {
                m.iter().any(|m| {
                    m["pubkey"].as_str() == Some(&config.owner_pubkey.to_lowercase())
                        && m["role"].as_str() == Some("owner")
                })
            });
            if owner_is_member {
                draft.created = true;
            } else {
                let now = now_secs();
                let event = match draft.event.clone() {
                    Some(previous) => {
                        publisher::resolve_pending(
                            &previous,
                            now,
                            async |old| publisher.contains(&keys, old, now_secs()).await,
                            async |old| {
                                signing::sign_event(
                                    &keys,
                                    old.kind.as_u16(),
                                    &tags_of(old),
                                    &old.content,
                                    now_secs(),
                                )
                            },
                        )
                        .await?
                    }
                    None => {
                        let mut tags = vec![
                            vec!["h".to_string(), draft.channel_id.clone()],
                            vec!["name".to_string(), name.clone()],
                            vec!["channel_type".to_string(), "stream".to_string()],
                            vec!["visibility".to_string(), draft.visibility.clone()],
                        ];
                        if !draft.about.is_empty() {
                            tags.push(vec!["about".to_string(), draft.about.clone()]);
                        }
                        Some(signing::sign_event(&keys, 9007, &tags, "", now)?)
                    }
                };
                if let Some(event) = event {
                    draft.event = Some(event.clone());
                    self.local.put_project(&key, draft.clone())?;
                    match publisher.submit(&keys, &event, now_secs()).await {
                        Ok(()) => {}
                        // This exact UUID came from our persisted draft, so a
                        // duplicate receipt confirms the channel exists.
                        Err(e) if e.kind == "duplicate_project" => {}
                        Err(e) => return Err(e),
                    }
                }
                draft.created = true;
            }
            self.local.put_project(&key, draft.clone())?;
        }

        let pending: Vec<String> = draft
            .selected
            .iter()
            .filter(|p| !draft.added.contains(*p))
            .cloned()
            .collect();
        for pubkey in pending {
            let tags = signing::project_member_tags(&draft.channel_id, &pubkey);
            let event = signing::sign_event(&keys, 9000, &tags, "", now_secs())?;
            publisher.submit(&keys, &event, now_secs()).await?;
            draft.added.insert(pubkey);
            self.local.put_project(&key, draft.clone())?;
        }
        drop(keys);
        self.local.clear_project(&key)?;
        Ok(ProjectOutcome {
            channel_id: draft.channel_id,
            completed: true,
        })
    }

    // ---- desktop live view ---------------------------------------------

    /// Owner signature when this computer has the key (no prompt per poll).
    /// Otherwise the paired device token. Never both.
    async fn desktop_exchange(
        &self,
        method: Method,
        path: &str,
        body: Option<Vec<u8>>,
    ) -> Result<(u16, reqwest::header::HeaderMap, Vec<u8>)> {
        self.verify_server().await?;
        if self.local.signing_pubkey().is_some() {
            return self.owner_exchange(method, path, body).await;
        }
        let Some(token) = self.device_token().await else {
            return Err(AppError::new("not_granted", "Pair this device first."));
        };
        let mut request = self
            .http
            .request(method.clone(), self.url(path)?)
            .header("Authorization", format!("Device {}", token.as_str()));
        if method == Method::POST {
            request = request.header("x-buzz-triage", "1");
        }
        if let Some(body) = body {
            request = request
                .header("Content-Type", "application/json")
                .body(body);
        }
        let response = request.send().await.map_err(AppError::network)?;
        let status = response.status().as_u16();
        self.observe_status(status);
        let headers = response.headers().clone();
        let bytes = response.bytes().await.map_err(AppError::network)?;
        Ok((status, headers, bytes.to_vec()))
    }

    async fn owner_exchange(
        &self,
        method: Method,
        path: &str,
        body: Option<Vec<u8>>,
    ) -> Result<(u16, reqwest::header::HeaderMap, Vec<u8>)> {
        let url = self.url(path)?;
        let (_config, keys) = self.owner_keys().await?;
        let reply =
            publisher::nip98_exchange(&self.http, &keys, method, &url, body, now_secs()).await?;
        drop(keys);
        self.observe_status(reply.status);
        Ok((reply.status, reply.headers, reply.body))
    }

    pub async fn desktop_status(&self) -> Result<crate::desktop::DesktopHttp> {
        let (status, _, body) = self
            .desktop_exchange(Method::GET, "/api/desktop", None)
            .await?;
        Ok(crate::desktop::http_body(status, &body))
    }

    pub async fn desktop_frame(&self) -> Result<crate::desktop::DesktopFrame> {
        let (status, headers, body) = self
            .desktop_exchange(Method::GET, "/api/desktop/frame", None)
            .await?;
        let pairs: Vec<(String, String)> = headers
            .iter()
            .filter_map(|(name, value)| {
                value
                    .to_str()
                    .ok()
                    .map(|v| (name.as_str().to_string(), v.to_string()))
            })
            .collect();
        Ok(crate::desktop::frame_from(status, &pairs, &body))
    }

    pub async fn desktop_stop(&self) -> Result<crate::desktop::DesktopHttp> {
        let (status, _, body) = self
            .desktop_exchange(Method::POST, "/api/desktop/stop", Some(b"{}".to_vec()))
            .await?;
        Ok(crate::desktop::http_body(status, &body))
    }

    /// One owner signature opens a short-lived, worker-local browser session.
    /// No private input, browser cookie or launch ticket is saved in Hive.
    pub async fn desktop_secure_control(&self) -> Result<String> {
        let status = self.desktop_status().await?;
        let raw = status
            .body
            .get("control_origin")
            .and_then(Value::as_str)
            .filter(|_| status.status == 200)
            .ok_or_else(|| AppError::invalid("Secure control is not configured."))?;
        let origin = crate::desktop::control_origin(raw)?;
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(10))
            .build()?;
        let response = http.get(format!("{origin}/owner/challenge")).send().await?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(AppError::refused("Could not open secure control."));
        }
        let challenge: Value = response.json().await?;
        let nonce = challenge
            .get("nonce")
            .and_then(Value::as_str)
            .filter(|nonce| nonce.len() == 64 && nonce.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or_else(|| AppError::refused("Invalid secure-control response."))?;
        let bytes = serde_json::to_vec(&json!({"nonce": nonce}))
            .map_err(|_| AppError::invalid("bad body"))?;
        let (_config, keys) = self.owner_keys().await?;
        let reply = publisher::nip98_exchange(
            &http,
            &keys,
            Method::POST,
            &format!("{origin}/owner/session"),
            Some(bytes),
            now_secs(),
        )
        .await?;
        drop(keys);
        self.observe_status(reply.status);
        let result: Value = serde_json::from_slice(&reply.body)
            .map_err(|_| AppError::refused("Could not open secure control."))?;
        let ticket = result
            .get("ticket")
            .and_then(Value::as_str)
            .filter(|ticket| {
                reply.status == 200
                    && ticket.len() == 64
                    && ticket.bytes().all(|b| b.is_ascii_hexdigit())
            })
            .ok_or_else(|| {
                AppError::refused("Could not open secure control. Try opening it again.")
            })?;
        Ok(format!("{origin}/owner/#{ticket}"))
    }

    pub async fn desktop_resume(
        &self,
        epoch: &str,
        gen: u64,
    ) -> Result<crate::desktop::DesktopHttp> {
        if !crate::desktop::valid_epoch(epoch) {
            return Err(AppError::invalid(
                "The desktop state on screen is incomplete. Wait for it to refresh.",
            ));
        }
        if self.local.signing_pubkey().is_none() {
            return Err(AppError::missing_key());
        }
        let bytes = serde_json::to_vec(&crate::desktop::resume_body(epoch, gen))
            .map_err(|_| AppError::invalid("bad body"))?;
        let (status, _, body) = self
            .owner_exchange(Method::POST, "/api/desktop/resume", Some(bytes))
            .await?;
        Ok(crate::desktop::http_body(status, &body))
    }
}

/// A settle must name the event it settles through (the last event the reader
/// loaded, a bookmark) so it can never silently cover messages that arrived
/// after the user read the thread. Other actions must name their threads.
pub fn validate_triage_body(action: &str, body: &Value) -> Result<()> {
    let root_ok = |v: &Value| v.as_str().is_some_and(valid_hex64);
    match action {
        "settle" => {
            let items = body["items"].as_array().filter(|i| !i.is_empty());
            let ok = items.is_some_and(|items| {
                items.iter().all(|i| {
                    root_ok(&i["rootId"])
                        && i["upTo"].as_str().is_some_and(|s| !s.is_empty())
                        && i["upToAt"].as_str().is_some_and(|s| !s.is_empty())
                })
            });
            if ok {
                Ok(())
            } else {
                Err(AppError::invalid(
                    "A settle must name the last event it settles through.",
                ))
            }
        }
        "snooze" | "wake" | "undo" => {
            let ids = body["rootIds"].as_array().filter(|i| !i.is_empty());
            if ids.is_some_and(|ids| ids.iter().all(root_ok)) {
                Ok(())
            } else {
                Err(AppError::invalid("Choose a thread."))
            }
        }
        "accept" => {
            let items = body["items"].as_array().filter(|i| !i.is_empty());
            if items.is_some_and(|items| {
                items.iter().all(|i| {
                    root_ok(&i["rootId"]) && i["proposalId"].as_str().is_some_and(|s| !s.is_empty())
                })
            }) {
                Ok(())
            } else {
                Err(AppError::invalid(
                    "A suggestion needs its thread and proposal id.",
                ))
            }
        }
        _ => Err(AppError::invalid("Unsupported triage action.")),
    }
}

fn normalize_pair_code(code: &str) -> Result<String> {
    let normalized: String = code.trim().to_uppercase().replace('-', "");
    if normalized.len() != 8 || !normalized.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::invalid("Enter the eight-character pairing code."));
    }
    Ok(normalized)
}

#[derive(Deserialize)]
struct SettlementReceipt {
    refused: Option<Vec<String>>,
}

/// `accept` returns `refused: [rootId]` for suggestions that went stale.
pub fn check_settlement(request: &Value, response: &Value) -> Result<()> {
    let receipt: SettlementReceipt =
        serde_json::from_value(response.clone()).unwrap_or(SettlementReceipt { refused: None });
    let roots: Vec<&str> = request["items"]
        .as_array()
        .map(|items| items.iter().filter_map(|i| i["rootId"].as_str()).collect())
        .unwrap_or_default();
    if let Some(refused) = receipt.refused {
        if roots.iter().any(|r| refused.iter().any(|x| x == r)) {
            return Err(AppError::refused(
                "The thread or suggestion changed. Review the current suggestion.",
            ));
        }
    }
    Ok(())
}

#[cfg(target_os = "android")]
fn photo_dir() -> Option<std::path::PathBuf> {
    // The folder name is HivePhone.kt's `photo`.
    crate::state::android_private_dir().map(|dir| dir.join("cache/hive-photos"))
}

#[cfg(not(target_os = "android"))]
fn photo_dir() -> Option<std::path::PathBuf> {
    dirs::picture_dir()
        .or_else(dirs::home_dir)
        .map(|dir| dir.join("Hive"))
}

/// Relay media is named `<sha256>.<ext>`; keep only safe characters of the last path segment.
fn saved_photo_name(media_url: &str) -> String {
    let last = Url::parse(media_url)
        .ok()
        .and_then(|u| u.path_segments()?.next_back().map(str::to_owned))
        .unwrap_or_default();
    let safe: String = last
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    let safe = safe.trim_start_matches('.');
    if safe.is_empty() {
        "photo.jpg".into()
    } else if safe.contains('.') {
        safe.into()
    } else {
        format!("{safe}.jpg")
    }
}

/// SHA-256 over length-prefixed parts, so different inputs never share a key.
pub(crate) fn inbox_cache_key(server: &str, install: &str, owner: &str, token: &str) -> String {
    use sha2::{Digest, Sha256};
    let owner = owner.to_lowercase();
    let mut hash = Sha256::new();
    for part in [
        "hive-inbox-cache-v1",
        server,
        install,
        owner.as_str(),
        token,
    ] {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    hex::encode(hash.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refused_credentials_have_their_own_error_kind() {
        assert_eq!(AppError::http(401, None).kind, "auth_rejected");
        assert_eq!(AppError::http(403, None).kind, "auth_rejected");
        assert_eq!(AppError::http(404, None).kind, "http");
    }

    #[test]
    fn inbox_cache_key_binds_installation_owner_and_pairing() {
        let base = inbox_cache_key("https://hive.example", "inst", "AB", "token-1");
        assert_eq!(base.len(), 64);
        assert!(!base.contains("token"));
        assert_eq!(
            base,
            inbox_cache_key("https://hive.example", "inst", "ab", "token-1")
        );
        for other in [
            inbox_cache_key("https://other.example", "inst", "ab", "token-1"),
            inbox_cache_key("https://hive.example", "inst2", "ab", "token-1"),
            inbox_cache_key("https://hive.example", "inst", "cd", "token-1"),
            inbox_cache_key("https://hive.example", "inst", "ab", "token-2"),
            inbox_cache_key("https://hive.example", "ins", "tab", "token-1"),
            inbox_cache_key("https://hive.example", "config-only", "ab", "token-1"),
        ] {
            assert_ne!(base, other);
        }
    }

    #[test]
    fn saved_photo_names_stay_inside_the_folder() {
        let sha = "ab".repeat(32);
        assert_eq!(
            saved_photo_name(&format!("https://relay.example/media/{sha}.png")),
            format!("{sha}.png")
        );
        assert_eq!(saved_photo_name("https://relay.example/x/abc"), "abc.jpg");
        assert_eq!(
            saved_photo_name("https://relay.example/%2E%2E%2Fevil.png"),
            "2E2E2Fevil.png"
        );
        assert_eq!(saved_photo_name("https://relay.example/..png"), "png.jpg");
        assert_eq!(saved_photo_name("https://relay.example/"), "photo.jpg");
    }

    #[test]
    fn settle_must_name_the_last_event_it_settles_through() {
        let root = "ab".repeat(32);
        let good = json!({"action":"settle","items":[{"rootId": root, "upTo":"e1","upToAt":"2026-10-04T00:00:00Z"}]});
        assert!(validate_triage_body("settle", &good).is_ok());
        // Without upTo the server would settle through whatever is newest.
        let open_ended = json!({"action":"settle","items":[{"rootId": root}]});
        assert!(validate_triage_body("settle", &open_ended).is_err());
        assert!(validate_triage_body("settle", &json!({"action":"settle","items":[]})).is_err());
        assert!(validate_triage_body("settle", &json!({"action":"settle"})).is_err());
        let bad_root = json!({"action":"settle","items":[{"rootId":"x","upTo":"e","upToAt":"t"}]});
        assert!(validate_triage_body("settle", &bad_root).is_err());
    }

    #[test]
    fn snooze_wake_accept_bodies_are_checked() {
        let root = "ab".repeat(32);
        assert!(
            validate_triage_body("snooze", &json!({"rootIds":[root.clone()],"preset":"1h"}))
                .is_ok()
        );
        assert!(validate_triage_body("wake", &json!({"rootIds":[]})).is_err());
        assert!(validate_triage_body("undo", &json!({"rootIds":[root.clone()]})).is_ok());
        assert!(validate_triage_body("undo", &json!({"rootIds":["x"]})).is_err());
        assert!(validate_triage_body(
            "accept",
            &json!({"items":[{"rootId": root.clone(), "proposalId":"p"}]})
        )
        .is_ok());
        assert!(validate_triage_body("accept", &json!({"items":[{"rootId": root}]})).is_err());
        assert!(validate_triage_body("priority", &json!({})).is_err());
    }

    #[test]
    fn pair_codes_are_normalised() {
        assert_eq!(normalize_pair_code("ab12-cd34").unwrap(), "AB12CD34");
        assert!(normalize_pair_code("short").is_err());
        assert!(normalize_pair_code("AB12CD3!").is_err());
    }

    #[test]
    fn refused_settlement_is_an_error() {
        let req = json!({"action":"accept","items":[{"rootId":"r1","proposalId":"p"}]});
        assert!(check_settlement(&req, &json!({"revision": 3})).is_ok());
        assert!(check_settlement(&req, &json!({"revision": 3, "refused": []})).is_ok());
        assert!(check_settlement(&req, &json!({"revision": 3, "refused": ["other"]})).is_ok());
        assert!(check_settlement(&req, &json!({"revision": 3, "refused": ["r1"]})).is_err());
    }

    #[test]
    fn message_length_counts_utf16_units() {
        assert_eq!(utf16_len("a"), 1);
        assert_eq!(utf16_len("\u{1F41D}"), 2);
    }

    #[test]
    fn search_path_skips_short_queries_and_encodes() {
        assert!(search_path(" a ", None).unwrap().is_none());
        let path = search_path("yellow fin", None).unwrap().unwrap();
        assert_eq!(path, "/api/search?q=yellow+fin");
        let root = "ab".repeat(32);
        let scoped = search_path("hi", Some(&root)).unwrap().unwrap();
        assert_eq!(scoped, format!("/api/search?q=hi&root={root}"));
        assert!(search_path("hi", Some("nope")).is_err());
        let quoted = search_path("a\"b", None).unwrap().unwrap();
        assert_eq!(quoted, "/api/search?q=a%22b");
    }

    #[test]
    fn ids_are_restricted() {
        assert!(valid_id("c0ffee00-0000-4000-8000-000000000001"));
        assert!(!valid_id("../x"));
        assert!(!valid_id(""));
        assert!(!valid_id("a b"));
    }
}
