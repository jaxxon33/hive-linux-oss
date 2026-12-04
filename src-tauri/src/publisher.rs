//! Signed writes straight to the relay (`POST /events`), the lookup used to
//! recover from a lost receipt (`POST /query`), and the generic NIP-98 request
//! used for owner actions against hive-api. Mirrors `RelayPublisher.swift`.

use crate::error::{AppError, Result};
use crate::signing;
use nostr::{Event, Keys};
use serde::Deserialize;
use url::Url;

/// `GET /api/chat/config`.
#[derive(Debug, Clone, Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatConfig {
    pub owner_pubkey: String,
    pub nip98_events_url: String,
    #[serde(default)]
    pub relay_url: String,
    #[serde(default)]
    pub media_host: String,
    /// The "Core team" New Project offers as one pick (hive-api `HIVE_CORE_AGENTS`).
    #[serde(default)]
    pub core_agents: Vec<String>,
    /// The owner set up a quota feed; only `true` shows quotas in the app.
    #[serde(default)]
    pub usage_configured: bool,
}

/// A stored event is resent as-is inside this age. The relay accepts
/// created_at within +-900 s; 600 s keeps a margin inside that window.
pub const REUSE_WINDOW_SECS: u64 = 600;

/// Decide what to do with an event stored from an earlier attempt.
///
/// * younger than 10 minutes: resend exactly as stored (same id, same sig);
/// * older: ask the relay whether it already has that id. If yes, nothing is
///   left to send (`None`); if it is confirmed absent, re-sign with a fresh
///   timestamp (`Some(new)`). An unavailable or malformed lookup is an error:
///   absence must be confirmed before a second event may exist.
pub async fn resolve_pending(
    previous: &Event,
    now_secs: u64,
    lookup: impl AsyncFnOnce(&Event) -> Result<bool>,
    refresh: impl AsyncFnOnce(&Event) -> Result<Event>,
) -> Result<Option<Event>> {
    let age = now_secs.abs_diff(previous.created_at.as_secs());
    if age < REUSE_WINDOW_SECS {
        return Ok(Some(previous.clone()));
    }
    if lookup(previous).await? {
        return Ok(None);
    }
    Ok(Some(refresh(previous).await?))
}

fn checked_url(endpoint: &str) -> Result<Url> {
    let url = Url::parse(endpoint).map_err(|_| AppError::bad_address())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(AppError::bad_address());
    }
    Ok(url)
}

/// `…/events` → `…/query`. The events URL must end in `events`.
pub fn query_url(events_endpoint: &str) -> Result<String> {
    let mut url = checked_url(events_endpoint)?;
    let last = url
        .path_segments()
        .and_then(|mut s| s.next_back().map(str::to_string));
    if last.as_deref() != Some("events") {
        return Err(AppError::bad_address());
    }
    url.path_segments_mut()
        .map_err(|_| AppError::bad_address())?
        .pop()
        .push("query");
    Ok(url.to_string())
}

pub fn query_body(event: &Event) -> Result<Vec<u8>> {
    if !signing::valid_pubkey(&event.id.to_hex()) {
        return Err(AppError::bad_address());
    }
    serde_json::to_vec(&serde_json::json!([{
        "authors": [event.pubkey.to_hex()],
        "ids": [event.id.to_hex()],
        "kinds": [event.kind.as_u16()],
        "limit": 1,
    }]))
    .map_err(|_| AppError::invalid_event())
}

/// One NIP-98 authenticated request. No cookies and no device token ever
/// accompany it. The `u` tag is the exact URL requested.
pub struct HttpReply {
    pub status: u16,
    pub headers: reqwest::header::HeaderMap,
    pub body: Vec<u8>,
}

/// One NIP-98 authenticated request, including response headers. No cookies
/// and no device token ever accompany it. The `u` tag is the exact URL requested.
pub async fn nip98_exchange(
    http: &reqwest::Client,
    keys: &Keys,
    method: reqwest::Method,
    url: &str,
    body: Option<Vec<u8>>,
    now_secs: u64,
) -> Result<HttpReply> {
    let url = checked_url(url)?;
    let header = signing::nip98_header(
        keys,
        url.as_str(),
        method.as_str(),
        body.as_deref(),
        now_secs,
    )?;
    let mut request = http
        .request(method, url.clone())
        .header("Authorization", header);
    if url.path().starts_with("/api/agents/") && url.path().ends_with("/restart") {
        request = request.timeout(std::time::Duration::from_secs(130));
    }
    if let Some(body) = body {
        request = request
            .header("Content-Type", "application/json")
            .body(body);
    }
    let response = request.send().await?;
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let bytes = response.bytes().await?;
    Ok(HttpReply {
        status,
        headers,
        body: bytes.to_vec(),
    })
}

pub async fn nip98_request(
    http: &reqwest::Client,
    keys: &Keys,
    method: reqwest::Method,
    url: &str,
    body: Option<Vec<u8>>,
    now_secs: u64,
) -> Result<(u16, Vec<u8>)> {
    let reply = nip98_exchange(http, keys, method, url, body, now_secs).await?;
    Ok((reply.status, reply.body))
}

pub fn error_message(bytes: &[u8]) -> Option<String> {
    serde_json::from_slice::<serde_json::Value>(bytes)
        .ok()
        .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
}

pub struct RelayPublisher<'a> {
    pub http: &'a reqwest::Client,
    pub config: &'a ChatConfig,
}

#[derive(Deserialize)]
struct Receipt {
    accepted: bool,
    event_id: String,
    message: Option<String>,
}

impl RelayPublisher<'_> {
    /// POST the event and require a matching, accepted receipt. The body bytes
    /// hashed into the NIP-98 payload tag are exactly the bytes sent.
    pub async fn submit(&self, keys: &Keys, event: &Event, now_secs: u64) -> Result<()> {
        if event.pubkey.to_hex() != self.config.owner_pubkey.to_lowercase() {
            return Err(AppError::wrong_identity());
        }
        let body = serde_json::to_vec(event).map_err(|_| AppError::invalid_event())?;
        let (status, bytes) = nip98_request(
            self.http,
            keys,
            reqwest::Method::POST,
            &self.config.nip98_events_url,
            Some(body),
            now_secs,
        )
        .await?;
        interpret_receipt(event, status, &bytes)
    }

    /// Does the relay already hold exactly this event?
    pub async fn contains(&self, keys: &Keys, event: &Event, now_secs: u64) -> Result<bool> {
        if event.pubkey.to_hex() != self.config.owner_pubkey.to_lowercase() {
            return Err(AppError::wrong_identity());
        }
        let url = query_url(&self.config.nip98_events_url)?;
        let (status, bytes) = nip98_request(
            self.http,
            keys,
            reqwest::Method::POST,
            &url,
            Some(query_body(event)?),
            now_secs,
        )
        .await?;
        interpret_query(event, status, &bytes)
    }
}

pub fn interpret_receipt(event: &Event, status: u16, bytes: &[u8]) -> Result<()> {
    if !(200..300).contains(&status) {
        return Err(AppError::refused(error_message(bytes).unwrap_or_else(
            || format!("Relay request failed (HTTP {status}). Your draft is saved."),
        )));
    }
    let receipt: Receipt =
        serde_json::from_slice(bytes).map_err(|_| AppError::unexpected_response())?;
    if receipt.event_id != event.id.to_hex() {
        return Err(AppError::unexpected_response());
    }
    if receipt.accepted {
        return Ok(());
    }
    let message = receipt.message.unwrap_or_default();
    if event.kind.as_u16() == 9007 && message == "duplicate: channel already exists" {
        return Err(AppError::duplicate_project());
    }
    // The relay already has this very event (matching id): it is delivered.
    if event.kind.as_u16() != 9007 && message.starts_with("duplicate:") {
        return Ok(());
    }
    Err(AppError::refused(if message.is_empty() {
        "The relay refused this event. Your draft is saved.".to_string()
    } else {
        message
    }))
}

pub fn interpret_query(event: &Event, status: u16, bytes: &[u8]) -> Result<bool> {
    if !(200..300).contains(&status) {
        return Err(AppError::refused(format!(
            "Couldn't confirm the previous send (HTTP {status}). Your draft is saved."
        )));
    }
    let events: Vec<Event> =
        serde_json::from_slice(bytes).map_err(|_| AppError::unexpected_response())?;
    if events.len() > 1 || events.iter().any(|e| e != event) {
        return Err(AppError::unexpected_response());
    }
    Ok(!events.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn keys() -> Keys {
        signing::keys_for_owner(
            "nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqps52s3re",
            "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9",
        )
        .unwrap()
    }

    fn event_at(secs: u64) -> Event {
        signing::sign_event(
            &keys(),
            9,
            &[vec!["h".into(), "chan".into()]],
            "hello",
            secs,
        )
        .unwrap()
    }

    const NOW: u64 = 1_790_000_000;

    #[tokio::test]
    async fn young_pending_event_is_resent_as_stored_without_a_lookup() {
        let stored = event_at(NOW - 599);
        let lookups = Cell::new(0);
        let out = resolve_pending(
            &stored,
            NOW,
            async |_| {
                lookups.set(lookups.get() + 1);
                Ok(false)
            },
            async |_| panic!("must not re-sign"),
        )
        .await
        .unwrap();
        assert_eq!(out, Some(stored));
        assert_eq!(lookups.get(), 0);
    }

    #[tokio::test]
    async fn old_pending_event_found_on_relay_needs_nothing_more() {
        let stored = event_at(NOW - 600);
        let out = resolve_pending(
            &stored,
            NOW,
            async |_| Ok(true),
            async |_| panic!("must not re-sign"),
        )
        .await
        .unwrap();
        assert_eq!(out, None);
    }

    #[tokio::test]
    async fn old_pending_event_confirmed_absent_is_re_signed_with_the_same_content() {
        let stored = event_at(NOW - 3600);
        let out = resolve_pending(
            &stored,
            NOW,
            async |_| Ok(false),
            async |old| {
                signing::sign_event(
                    &keys(),
                    old.kind.as_u16(),
                    &signing::tags_of(old),
                    &old.content,
                    NOW,
                )
            },
        )
        .await
        .unwrap()
        .unwrap();
        assert_ne!(out.id, stored.id, "a new timestamp means a new id");
        assert_eq!(out.content, stored.content);
        assert_eq!(out.created_at.as_secs(), NOW);
    }

    #[tokio::test]
    async fn failed_lookup_blocks_re_signing() {
        let stored = event_at(NOW - 3600);
        let err = resolve_pending(
            &stored,
            NOW,
            async |_| Err(AppError::network("down")),
            async |_| panic!("absence was not confirmed"),
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, "network");
    }

    #[tokio::test]
    async fn future_dated_events_use_the_same_window() {
        let stored = event_at(NOW + 700);
        let out = resolve_pending(&stored, NOW, async |_| Ok(true), async |_| panic!())
            .await
            .unwrap();
        assert_eq!(out, None);
        let near = event_at(NOW + 599);
        let out = resolve_pending(&near, NOW, async |_| panic!(), async |_| panic!())
            .await
            .unwrap();
        assert_eq!(out, Some(near));
    }

    #[test]
    fn query_url_swaps_the_last_segment() {
        assert_eq!(
            query_url("https://relay.example/events").unwrap(),
            "https://relay.example/query"
        );
        assert_eq!(
            query_url("http://127.0.0.1:3000/x/events").unwrap(),
            "http://127.0.0.1:3000/x/query"
        );
        assert!(query_url("https://relay.example/other").is_err());
        assert!(query_url("ftp://relay.example/events").is_err());
        assert!(query_url("not a url").is_err());
    }

    #[test]
    fn query_body_filters_by_id_author_and_kind() {
        let e = event_at(NOW);
        let v: serde_json::Value = serde_json::from_slice(&query_body(&e).unwrap()).unwrap();
        assert_eq!(v[0]["ids"][0], e.id.to_hex());
        assert_eq!(v[0]["authors"][0], e.pubkey.to_hex());
        assert_eq!(v[0]["kinds"][0], 9);
        assert_eq!(v[0]["limit"], 1);
    }

    #[test]
    fn receipt_rules() {
        let e = event_at(NOW);
        let id = e.id.to_hex();
        let ok = format!(r#"{{"accepted":true,"event_id":"{id}"}}"#);
        assert!(interpret_receipt(&e, 200, ok.as_bytes()).is_ok());
        // Wrong event id in an accepted receipt is not a confirmation.
        let other = format!(r#"{{"accepted":true,"event_id":"{}"}}"#, "0".repeat(64));
        assert_eq!(
            interpret_receipt(&e, 200, other.as_bytes())
                .unwrap_err()
                .kind,
            "unexpected_response"
        );
        assert_eq!(
            interpret_receipt(&e, 200, b"nope").unwrap_err().kind,
            "unexpected_response"
        );
        let refused = format!(r#"{{"accepted":false,"event_id":"{id}","message":"blocked: no"}}"#);
        assert_eq!(
            interpret_receipt(&e, 200, refused.as_bytes())
                .unwrap_err()
                .message,
            "blocked: no"
        );
        let http = interpret_receipt(&e, 401, br#"{"error":"bad auth"}"#).unwrap_err();
        assert_eq!(http.message, "bad auth");
        assert!(interpret_receipt(&e, 500, b"")
            .unwrap_err()
            .message
            .contains("HTTP 500"));
        // Re-delivery of the same message is success.
        let dup = format!(
            r#"{{"accepted":false,"event_id":"{id}","message":"duplicate: already have this event"}}"#
        );
        assert!(interpret_receipt(&e, 200, dup.as_bytes()).is_ok());
    }

    #[test]
    fn duplicate_project_is_its_own_outcome() {
        let e =
            signing::sign_event(&keys(), 9007, &[vec!["h".into(), "u".into()]], "", NOW).unwrap();
        let body = format!(
            r#"{{"accepted":false,"event_id":"{}","message":"duplicate: channel already exists"}}"#,
            e.id.to_hex()
        );
        assert_eq!(
            interpret_receipt(&e, 200, body.as_bytes())
                .unwrap_err()
                .kind,
            "duplicate_project"
        );
    }

    #[test]
    fn query_response_rules() {
        let e = event_at(NOW);
        let one = serde_json::to_vec(&vec![e.clone()]).unwrap();
        assert!(interpret_query(&e, 200, &one).unwrap());
        assert!(!interpret_query(&e, 200, b"[]").unwrap());
        let other = event_at(NOW + 1);
        let wrong = serde_json::to_vec(&vec![other.clone()]).unwrap();
        assert_eq!(
            interpret_query(&e, 200, &wrong).unwrap_err().kind,
            "unexpected_response"
        );
        let two = serde_json::to_vec(&vec![e.clone(), e.clone()]).unwrap();
        assert_eq!(
            interpret_query(&e, 200, &two).unwrap_err().kind,
            "unexpected_response"
        );
        assert_eq!(
            interpret_query(&e, 200, b"{}").unwrap_err().kind,
            "unexpected_response"
        );
        assert!(interpret_query(&e, 503, b"")
            .unwrap_err()
            .message
            .contains("HTTP 503"));
    }
}
