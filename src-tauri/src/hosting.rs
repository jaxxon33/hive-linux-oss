//! First-owner setup and the owner-only remote agent controls.
use crate::{
    core::{Core, SigningStatus},
    error::{AppError, Result},
    publisher, signing,
};
use nostr::{secp256k1::Message, ToBech32};
use reqwest::Method;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use std::time::{Duration, Instant, SystemTime};

struct TrustStamp {
    server: String,
    pin: Value,
    tick: Instant,
    wall: SystemTime,
}

struct TrustState {
    generation: u64,
    stamp: Option<TrustStamp>,
    ttl: Duration,
}

// One active connection per Core. A generation fences off a status response
// that arrives after sign-out, a server change, or rejected credentials.
pub(crate) struct TrustCache {
    state: std::sync::Mutex<TrustState>,
    flight: tokio::sync::Mutex<()>,
}

impl Default for TrustCache {
    fn default() -> Self {
        Self {
            state: std::sync::Mutex::new(TrustState {
                generation: 0,
                stamp: None,
                ttl: Duration::from_secs(60),
            }),
            flight: tokio::sync::Mutex::new(()),
        }
    }
}

fn status_identity(value: &Value) -> Result<()> {
    if !value["claimed"].is_boolean()
        || !(value["installPubkey"]
            .as_str()
            .is_some_and(signing::valid_pubkey)
            || (value["ownerSource"] == "config"
                && value["installPubkey"].is_null()
                && value["claimed"] == true))
        || (value["claimed"] == true && !value["owner"].as_str().is_some_and(signing::valid_pubkey))
        || !value["capabilities"]["bootstrap"]
            .as_array()
            .is_some_and(|list| list.iter().any(|v| v == "setup-status-v1"))
    {
        return Err(AppError::new(
            "server_version",
            "This server needs a compatible self-hosting update.",
        ));
    }
    Ok(())
}
pub fn compare_identity(previous: &Value, current: &Value) -> Result<()> {
    if previous["installPubkey"] != current["installPubkey"]
        || previous["owner"] != current["owner"]
    {
        return Err(AppError::new("server_identity", "This address reports a different installation or owner. Saved credentials have not been sent."));
    }
    Ok(())
}

impl Core {
    #[doc(hidden)]
    pub fn with_trust_ttl(self, ttl: Duration) -> Self {
        self.trust.state.lock().unwrap().ttl = ttl.min(Duration::from_secs(60));
        self
    }

    pub(crate) fn invalidate_trust(&self) {
        let mut state = self.trust.state.lock().unwrap();
        state.generation = state.generation.wrapping_add(1);
        state.stamp = None;
    }

    pub(crate) fn observe_status(&self, code: u16) {
        if matches!(code, 401 | 403) {
            self.invalidate_trust();
        }
    }

    pub async fn review_server(&self, input: &str) -> Result<Value> {
        self.invalidate_trust();
        let server = crate::state::normalize_server_url(input)?;
        let current = self.setup_status_at(&server).await?;
        Ok(json!({"server":server,"previous":self.local.server_pin(&server),"current":current}))
    }
    /// Called only after the user has reviewed both identities and confirmed
    /// removal of this origin's local credentials and pending work.
    pub async fn trust_replacement(&self, input: &str, expected: Value) -> Result<()> {
        self.invalidate_trust();
        let server = crate::state::normalize_server_url(input)?;
        let current = self.setup_status_at(&server).await?;
        compare_identity(&expected, &current)?;
        let vault = self.vault.for_server(&server, self.legacy_origin == server);
        vault.remove_key().await?;
        vault.clear_device_token().await?;
        self.forget_token_cache();
        self.local.reset_origin(&server)?;
        self.local.set_server_pin(&server, current)
    }
    pub async fn setup_status_at(&self, server: &str) -> Result<Value> {
        let result = self.fetch_status(server).await;
        if result.is_err() {
            self.invalidate_trust();
        }
        result
    }

    async fn fetch_status(&self, server: &str) -> Result<Value> {
        let response = self
            .http
            .get(format!("{server}/api/setup/status"))
            .send()
            .await?;
        let code = response.status().as_u16();
        let bytes = response.bytes().await?;
        if code != 200 {
            return Err(AppError::new(
                "setup_http",
                format!("Could not check server setup (HTTP {code})."),
            ));
        }
        let value: Value =
            serde_json::from_slice(&bytes).map_err(|_| AppError::unexpected_response())?;
        status_identity(&value)?;
        Ok(value)
    }
    pub async fn setup_status(&self) -> Result<Value> {
        self.setup_status_at(&self.server_url()).await
    }

    // Setup and signing decisions always use a fresh response.
    pub(crate) async fn verified_setup(&self) -> Result<Value> {
        let server = self.server_url();
        let status = self.setup_status_at(&server).await?;
        if let Some(pin) = self.local.server_pin(&server) {
            compare_identity(&pin, &status).inspect_err(|_| self.invalidate_trust())?;
        }
        Ok(status)
    }

    pub async fn verify_server(&self) -> Result<()> {
        let _flight = self.trust.flight.lock().await;
        let server = self.server_url();
        let Some(pin) = self.local.server_pin(&server) else {
            self.invalidate_trust();
            return Ok(());
        };
        let generation = {
            let state = self.trust.state.lock().unwrap();
            if state.stamp.as_ref().is_some_and(|stamp| {
                stamp.server == server
                    && compare_identity(&stamp.pin, &pin).is_ok()
                    && stamp.tick.elapsed() < state.ttl
                    && stamp.wall.elapsed().is_ok_and(|age| age < state.ttl)
            }) {
                return Ok(());
            }
            state.generation
        };
        let status = self.setup_status_at(&server).await?;
        compare_identity(&pin, &status).inspect_err(|_| self.invalidate_trust())?;
        let mut state = self.trust.state.lock().unwrap();
        if state.generation != generation
            || self.server_url() != server
            || self.local.server_pin(&server).as_ref() != Some(&pin)
        {
            return Err(AppError::new(
                "server_identity",
                "Server access changed. Try again.",
            ));
        }
        state.stamp = Some(TrustStamp {
            server,
            pin,
            tick: Instant::now(),
            wall: SystemTime::now(),
        });
        Ok(())
    }
    pub async fn connect_server(&self, input: &str) -> Result<String> {
        self.invalidate_trust();
        let server = crate::state::normalize_server_url(input)?;
        if server.is_empty() {
            return self.set_server_url("");
        }
        match self.setup_status_at(&server).await {
            Ok(status) => {
                if let Some(pin) = self.local.server_pin(&server) {
                    compare_identity(&pin, &status)?;
                }
                self.local.set_server_pin(&server, status)?;
            }
            Err(e) if self.local.server_pin(&server).is_none() && e.kind == "setup_http" => {
                // Older private deployments have no handshake. Never permit
                // this fallback to downgrade an already pinned connection.
                if !e.message.contains("404") {
                    return Err(e);
                }
            }
            Err(e) => return Err(e),
        }
        self.set_server_url(&server)
    }
    pub async fn setup_generate(&self) -> Result<SigningStatus> {
        let _operation = self.begin("first-owner-identity")?;
        let status = self.verified_setup().await?;
        if status["claimed"] == true {
            return Err(AppError::invalid(
                "Import this server owner's recovery key instead.",
            ));
        }
        let pubkey = self.active_vault().generate_key().await?;
        self.local.set_signing_pubkey(Some(pubkey))?;
        Ok(self.signing_status())
    }
    pub async fn setup_import(&self, nsec: zeroize::Zeroizing<String>) -> Result<SigningStatus> {
        let _operation = self.begin("first-owner-identity")?;
        if self.verified_setup().await?["claimed"] == true {
            return Err(AppError::invalid(
                "Use Signing identity to import the established owner's key.",
            ));
        }
        let keys = nostr::Keys::new(signing::decode_nsec(&nsec)?);
        let owner = keys.public_key().to_hex();
        if self
            .local
            .signing_pubkey()
            .is_some_and(|previous| previous != owner)
        {
            return Err(AppError::wrong_identity());
        }
        self.active_vault().save_nsec(nsec, &owner).await?;
        self.local.set_signing_pubkey(Some(owner))?;
        Ok(self.signing_status())
    }

    /// Explicit recovery export, never called by a poll or returned in status.
    pub async fn setup_recovery(&self) -> Result<String> {
        self.verify_server().await?;
        let owner = self
            .local
            .signing_pubkey()
            .ok_or_else(AppError::missing_key)?;
        self.active_vault()
            .load_keys(&owner)
            .await?
            .secret_key()
            .to_bech32()
            .map_err(|_| AppError::invalid_key())
    }
    pub async fn setup_claim(&self, code: &str) -> Result<Value> {
        self.invalidate_trust();
        let result = self.claim_and_pair(code).await;
        self.invalidate_trust();
        result
    }

    async fn claim_and_pair(&self, code: &str) -> Result<Value> {
        let server = self.server_url();
        let owner = self
            .local
            .signing_pubkey()
            .ok_or_else(AppError::missing_key)?;
        let status = self.setup_status().await?;
        if let Some(pin) = self.local.server_pin(&server) {
            if pin["installPubkey"] != status["installPubkey"] {
                return Err(AppError::new(
                    "server_identity",
                    "The installation changed.",
                ));
            }
        }
        let keys = self.active_vault().load_keys(&owner).await?;
        if status["claimed"] != true {
            let bytes = serde_json::to_vec(&json!({"code":code.trim()}))
                .map_err(|_| AppError::invalid("Invalid claim."))?;
            let (code, reply) = publisher::nip98_request(
                &self.http,
                &keys,
                Method::POST,
                &format!("{server}/api/setup/claim"),
                Some(bytes),
                signing::now_secs(),
            )
            .await?;
            if !(200..300).contains(&code) {
                return Err(AppError::http(code, publisher::error_message(&reply)));
            }
            let reply: Value =
                serde_json::from_slice(&reply).map_err(|_| AppError::unexpected_response())?;
            if reply["ok"] != true || reply["owner"] != owner {
                return Err(AppError::wrong_identity());
            }
        } else if status["owner"] != owner {
            return Err(AppError::wrong_identity());
        }
        drop(keys);
        for _ in 0..20 {
            if let Ok(current) = self.setup_status().await {
                if current["claimed"] == true && current["owner"] == owner {
                    self.local.set_server_pin(&server, current.clone())?;
                    // Setup mode reports the claim before the normal API has
                    // restarted. Wait for its public signing configuration.
                    // The temporary claim process reports the new owner before
                    // the normal routes have started. Readiness must use an
                    // anonymous normal-API route, not protected chat/config.
                    let ready = self
                        .http
                        .get(format!("{server}/api/auth/device"))
                        .send()
                        .await;
                    if let Ok(response) = ready {
                        if response.status() == reqwest::StatusCode::OK {
                            return self.setup_pair_owner().await;
                        }
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        Err(AppError::new("setup_pending", "Claim sent. Your identity is saved; reconnect this owner device when the server restarts."))
    }
    pub async fn setup_pair_owner(&self) -> Result<Value> {
        self.invalidate_trust();
        let start = self.pairing_start("Hive 2 desktop (Linux)").await?;
        let code = start["userCode"]
            .as_str()
            .ok_or_else(AppError::unexpected_response)?;
        // Before pairing, chat/config is authenticated. Bootstrap from the
        // independently verified public owner rather than asking owner_call
        // to load a config that itself requires the missing device token.
        let status = self.verified_setup().await?;
        let owner = status["owner"]
            .as_str()
            .filter(|v| signing::valid_pubkey(v))
            .ok_or_else(AppError::wrong_identity)?;
        let keys = self.active_vault().load_keys(owner).await?;
        let body =
            serde_json::to_vec(&json!({"action":"approve","userCode":code,"scope":"triage"}))
                .map_err(|_| AppError::invalid("Invalid pairing."))?;
        let (code, response) = publisher::nip98_request(
            &self.http,
            &keys,
            Method::POST,
            &format!("{}/api/auth/devices", self.server_url()),
            Some(body),
            signing::now_secs(),
        )
        .await?;
        drop(keys);
        self.observe_status(code);
        if !(200..300).contains(&code) {
            return Err(AppError::http(code, publisher::error_message(&response)));
        }
        let approved: Value =
            serde_json::from_slice(&response).map_err(|_| AppError::unexpected_response())?;
        if approved["approved"] != true {
            return Err(AppError::unexpected_response());
        }
        let dc = start["deviceCode"]
            .as_str()
            .ok_or_else(AppError::unexpected_response)?;
        let poll = self.pairing_poll(dc).await?;
        if poll["status"] != "approved" {
            return Err(AppError::unexpected_response());
        }
        Ok(poll)
    }
    pub async fn hosted_request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value> {
        let parts: Vec<_> = path.split('/').collect();
        let id = |v: &str| {
            !v.is_empty()
                && v.len() <= 64
                && v.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        };
        let allowed = match parts.as_slice() {
            ["agents"] => matches!(method, "GET" | "POST"),
            ["providers"] => method == "GET",
            ["agents", v] => id(v) && matches!(method, "GET" | "DELETE"),
            ["providers", v] => id(v) && matches!(method, "PUT" | "DELETE"),
            ["agents", v, action] => {
                id(v) && method == "POST" && matches!(*action, "start" | "stop")
            }
            ["providers", v, "check"] => id(v) && method == "POST",
            _ => false,
        };
        // A subscription (`claude-subscription`, …) is signed in on the
        // server itself, so it never carries an address or a key.
        let subscription = method == "PUT"
            && body
                .as_ref()
                .and_then(|b| b["kind"].as_str())
                .is_some_and(|kind| kind.ends_with("-subscription"));
        if !allowed {
            return Err(AppError::invalid("Unsupported agent operation."));
        }
        if method == "POST"
            && path == "agents"
            && !body
                .as_ref()
                .and_then(|b| b["requestId"].as_str())
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
        {
            return Err(AppError::invalid(
                "A saved creation request ID is required.",
            ));
        }
        if subscription {
            let body = body
                .as_ref()
                .ok_or_else(|| AppError::invalid("Missing connection."))?;
            if !body["baseUrl"].is_null() || !body["apiKey"].is_null() {
                return Err(AppError::invalid(
                    "A subscription connection takes no address or key. Sign in on your server instead.",
                ));
            }
        } else if method == "PUT" && path.starts_with("providers/") {
            if let Some(body) = &body {
                let endpoint = body["baseUrl"]
                    .as_str()
                    .and_then(|raw| url::Url::parse(raw).ok());
                if endpoint.as_ref().is_none_or(|url| {
                    !matches!(url.scheme(), "https" | "http")
                        || url.host_str().is_none()
                        || !url.username().is_empty()
                        || url.password().is_some()
                        || url.query().is_some()
                        || url.fragment().is_some()
                }) {
                    return Err(AppError::invalid("Use a provider API URL without credentials, a query or a fragment. Enter its key separately."));
                }
                let has_key = body["apiKey"].as_str().is_some_and(|key| !key.is_empty());
                if has_key
                    && !body["baseUrl"]
                        .as_str()
                        .is_some_and(|url| url.starts_with("https://"))
                {
                    return Err(AppError::invalid(
                        "A provider connection with a key requires HTTPS.",
                    ));
                }
            }
        }
        let status = self.setup_status().await?;
        let hosted = &status["capabilities"]["hosted"];
        let offers = |capability: &str| {
            hosted["capabilities"]
                .as_array()
                .is_some_and(|caps| caps.iter().any(|c| c == capability))
        };
        if (subscription && !offers("subscription-providers-v1"))
            || (path.ends_with("/check") && !offers("provider-check-v1"))
        {
            return Err(AppError::new(
                "server_version",
                "Update the server to use your own subscription with agents.",
            ));
        }
        if hosted["available"] != true
            || (method == "POST"
                && path == "agents"
                && !hosted["capabilities"]
                    .as_array()
                    .is_some_and(|caps| caps.iter().any(|c| c == "agent-create-request-id-v1")))
        {
            return Err(AppError::new(
                "server_version",
                "Update the server to use hosted agent management safely.",
            ));
        }
        if method == "PUT"
            && path.starts_with("providers/")
            && (body.as_ref().is_none_or(|b| b["createOnly"] != true)
                || !hosted["capabilities"]
                    .as_array()
                    .is_some_and(|caps| caps.iter().any(|c| c == "provider-create-only-v1")))
        {
            return Err(AppError::new(
                "server_version",
                "Update the server before adding provider connections safely.",
            ));
        }
        self.owner_call(
            Method::from_bytes(method.as_bytes())
                .map_err(|_| AppError::invalid("Invalid method."))?,
            &format!("/api/hosted/{path}"),
            body,
        )
        .await
    }
    pub async fn hosted_add_to_project(&self, id: &str, channel: &str) -> Result<Value> {
        uuid::Uuid::parse_str(channel).map_err(|_| AppError::invalid("Invalid project."))?;
        let agent = self
            .hosted_request("GET", &format!("agents/{id}"), None)
            .await?;
        let pubkey = agent["pubkey"]
            .as_str()
            .filter(|p| signing::valid_pubkey(p))
            .ok_or_else(AppError::unexpected_response)?;
        let config = self.chat_config().await?;
        let roster = self.members(channel).await?;
        if !roster.iter().any(|m| {
            m["pubkey"] == config.owner_pubkey
                && matches!(m["role"].as_str(), Some("owner" | "admin"))
        }) {
            return Err(AppError::invalid(
                "Only the project owner or an admin can add agents.",
            ));
        }
        let action = format!("hosted-member:{channel}:{pubkey}");
        if !roster
            .iter()
            .any(|m| m["pubkey"] == pubkey && m["role"] == "bot")
        {
            let tags = vec![
                vec!["h".into(), channel.into()],
                vec!["p".into(), pubkey.into()],
                vec!["role".into(), "bot".into()],
            ];
            self.tool_publish(&action, 9000, &tags, "").await?;
        }
        let confirmed = self.members(channel).await?;
        if !confirmed
            .iter()
            .any(|m| m["pubkey"] == pubkey && m["role"] == "bot")
        {
            return Err(AppError::new(
                "pending_membership",
                "Membership sent. Refresh the project before messaging to confirm access.",
            ));
        }
        self.clear_confirmed_tool(&action)?;
        Ok(json!({"added":true}))
    }
    pub async fn hosted_authorize(&self, id: &str) -> Result<Value> {
        let agent = self
            .hosted_request("GET", &format!("agents/{id}"), None)
            .await?;
        let pubkey = agent["pubkey"]
            .as_str()
            .filter(|v| signing::valid_pubkey(v))
            .ok_or_else(AppError::unexpected_response)?;
        let (_config, keys) = self.owner_keys().await?;
        let hash: [u8; 32] =
            Sha256::digest(format!("nostr:agent-auth:{pubkey}:").as_bytes()).into();
        let signature = keys.sign_schnorr(&Message::from_digest(hash)).to_string();
        let tag =
            serde_json::to_string(&json!(["auth", keys.public_key().to_hex(), "", signature]))
                .map_err(|_| AppError::invalid_event())?;
        drop(keys);
        self.owner_call(
            Method::POST,
            &format!("/api/hosted/agents/{id}/authorize"),
            Some(json!({"authTag":tag})),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replacement_installation_or_owner_is_refused() {
        let pin = json!({"installPubkey":"a", "owner":"owner"});
        assert!(compare_identity(&pin, &pin).is_ok());
        assert!(compare_identity(&pin, &json!({"installPubkey":"b", "owner":"owner"})).is_err());
        assert!(compare_identity(&pin, &json!({"installPubkey":"a", "owner":"other"})).is_err());
    }
}
