//! Integration tests: the real `Core` against an in-process mock relay/hive-api
//! (axum). The mock verifies NIP-98 for real (signature, u, method, payload).

use axum::{
    body::Bytes,
    extract::{OriginalUri, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Router,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use hive_linux_lib::core::Core;
use hive_linux_lib::keystore::{MemoryStore, Vault};
use hive_linux_lib::signing::{self, sha256_hex, tags_of};
use hive_linux_lib::state::{Draft, LocalState, Paths};
use nostr::{Event, Keys};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

const NSEC: &str = "nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqps52s3re";
const OWNER: &str = "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9";
const AGENT: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const CHANNEL: &str = "c0ffee00-0000-4000-8000-000000000001";
const ROOT: &str = "1111111111111111111111111111111111111111111111111111111111111111";
const ROOT_HEX: &str = ROOT;

#[derive(Default)]
struct Mock {
    origin: String,
    events: Vec<Event>,
    log: Vec<String>,
    /// Store the next event but drop the receipt (HTTP 500).
    lose_next_receipt: bool,
    query_fails: bool,
    upload_fails: bool,
    upload_bad_descriptor: bool,
    uploads: usize,
    members_fail: bool,
    members: Vec<Value>,
    refused_roots: Vec<String>,
    delay_ms: u64,
    device_tokens: Vec<String>,
    blocked_people: bool,
    dm_channel: Option<String>,
    dm_hidden: bool,
    new_person_human: bool,
    reject_next_event: bool,
    reactions: Vec<Value>,
    /// `/api/routines/{id}` states, one per lookup (the last repeats); empty =
    /// the server predates the lookup (404).
    routine_states: Vec<String>,
    routine_lookups: usize,
}

type Shared = Arc<Mutex<Mock>>;

fn verify_nip98(
    m: &Mock,
    headers: &HeaderMap,
    method: &str,
    uri: &str,
    body: &[u8],
) -> Result<(), String> {
    let header = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .ok_or("no auth")?;
    let encoded = header.strip_prefix("Nostr ").ok_or("not nostr")?;
    let event: Event =
        serde_json::from_slice(&STANDARD.decode(encoded).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    event.verify().map_err(|e| e.to_string())?;
    if event.kind.as_u16() != 27235 || event.pubkey.to_hex() != OWNER {
        return Err("kind/pubkey".into());
    }
    let tags = tags_of(&event);
    let one = |name: &str| -> Result<String, String> {
        let found: Vec<_> = tags.iter().filter(|t| t[0] == name).collect();
        if found.len() == 1 {
            Ok(found[0][1].clone())
        } else {
            Err(format!("need exactly one {name}"))
        }
    };
    if one("u")? != format!("{}{}", m.origin, uri) {
        return Err(format!("u mismatch {} vs {}{}", one("u")?, m.origin, uri));
    }
    if one("method")? != method {
        return Err("method".into());
    }
    if !body.is_empty() && one("payload")? != sha256_hex(body) {
        return Err("payload".into());
    }
    let age = signing::now_secs().abs_diff(event.created_at.as_secs());
    if age > 900 {
        return Err("stale".into());
    }
    Ok(())
}

fn err(status: u16, msg: &str) -> Response {
    (
        StatusCode::from_u16(status).unwrap(),
        json!({"error": msg}).to_string(),
    )
        .into_response()
}

async fn config(State(s): State<Shared>) -> Response {
    let m = s.lock().unwrap();
    json!({"ownerPubkey": OWNER, "nip98EventsUrl": format!("{}/events", m.origin), "relayUrl": m.origin, "mediaHost": "media.test"}).to_string().into_response()
}

async fn upload(State(s): State<Shared>, headers: HeaderMap, body: Bytes) -> Response {
    let mut m = s.lock().unwrap();
    let auth = headers
        .get("authorization")
        .unwrap()
        .to_str()
        .unwrap()
        .strip_prefix("Nostr ")
        .unwrap();
    let event: Event = serde_json::from_slice(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(auth)
            .unwrap(),
    )
    .unwrap();
    event.verify().unwrap();
    assert_eq!(event.kind.as_u16(), 24242);
    assert_eq!(event.pubkey.to_hex(), OWNER);
    assert!(headers.get("cookie").is_none());
    let hash = sha256_hex(&body);
    let tags = tags_of(&event);
    assert!(tags.contains(&vec!["t".into(), "upload".into()]));
    assert!(tags.contains(&vec!["x".into(), hash.clone()]));
    let authority = m.origin.strip_prefix("http://").unwrap();
    assert!(tags.contains(&vec!["server".into(), authority.into()]));
    assert_eq!(headers.get("x-sha-256").unwrap().to_str().unwrap(), hash);
    m.uploads += 1;
    if m.upload_fails {
        return err(503, "try later");
    }
    json!({"url": format!("https://media.test/media/{hash}.pdf"), "sha256": if m.upload_bad_descriptor { "bad" } else { &hash }, "size": body.len(), "type": "application/pdf"}).to_string().into_response()
}

async fn members(State(s): State<Shared>, Path(_id): Path<String>) -> Response {
    let m = s.lock().unwrap();
    if m.members_fail {
        return err(404, "channel not found");
    }
    json!({"members": m.members}).to_string().into_response()
}

async fn events(
    State(s): State<Shared>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let delay = s.lock().unwrap().delay_ms;
    if delay > 0 {
        tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
    }
    let mut m = s.lock().unwrap();
    if let Err(e) = verify_nip98(
        &m,
        &headers,
        "POST",
        uri.path_and_query().unwrap().as_str(),
        &body,
    ) {
        m.log.push(format!("events rejected: {e}"));
        return err(401, &e);
    }
    let event: Event = match serde_json::from_slice(&body) {
        Ok(e) => e,
        Err(_) => return err(400, "bad json"),
    };
    let receipt = |accepted: bool, message: &str| {
        json!({"accepted": accepted, "event_id": event.id.to_hex(), "message": message})
            .to_string()
            .into_response()
    };
    if event.verify().is_err() {
        return receipt(false, "invalid: bad signature");
    }
    if m.reject_next_event {
        m.reject_next_event = false;
        return err(503, "not accepted");
    }
    if m.events.iter().any(|e| e.id == event.id) {
        return receipt(false, "duplicate: already have this event");
    }
    let tag = |n: &str| {
        tags_of(&event)
            .into_iter()
            .find(|t| t[0] == n)
            .map(|t| t[1].clone())
    };
    if event.kind.as_u16() == 9007 {
        let already =
            m.members.iter().any(|x| x["role"] == "owner") && m.log.iter().any(|l| l == "created");
        if already {
            return receipt(false, "duplicate: channel already exists");
        }
        m.log.push("created".into());
        m.members
            .push(json!({"pubkey": OWNER, "role": "owner", "label": "Owner", "joinedAt": ""}));
    }
    if event.kind.as_u16() == 9000 {
        m.members.push(
            json!({"pubkey": tag("p").unwrap(), "role": tag("role").unwrap_or_else(|| "member".into()), "label": "Agent", "joinedAt": ""}),
        );
    }
    if event.kind.as_u16() == 9001 {
        let target = tag("p").unwrap();
        m.members.retain(|person| person["pubkey"] != target);
    }
    if event.kind.as_u16() == 41010 {
        m.dm_channel = Some(CHANNEL.into());
        m.dm_hidden = false;
    }
    if event.kind.as_u16() == 7 {
        m.reactions
            .push(json!({"eventId": tag("e").unwrap(), "pubkey": OWNER, "emoji": event.content}));
    }
    m.events.push(event.clone());
    m.log.push(format!("event kind {}", event.kind.as_u16()));
    if m.lose_next_receipt {
        m.lose_next_receipt = false;
        return err(500, "gateway timeout");
    }
    receipt(true, "")
}

async fn query(
    State(s): State<Shared>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let mut m = s.lock().unwrap();
    if let Err(e) = verify_nip98(
        &m,
        &headers,
        "POST",
        uri.path_and_query().unwrap().as_str(),
        &body,
    ) {
        return err(401, &e);
    }
    m.log.push("query".into());
    if m.query_fails {
        return err(503, "unavailable");
    }
    let filters: Value = serde_json::from_slice(&body).unwrap();
    let ids: Vec<String> = filters[0]["ids"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    let found: Vec<&Event> = m
        .events
        .iter()
        .filter(|e| ids.contains(&e.id.to_hex()))
        .collect();
    serde_json::to_string(&found).unwrap().into_response()
}

async fn triage_post(
    State(s): State<Shared>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let mut m = s.lock().unwrap();
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let who = if auth.starts_with("Nostr ") {
        if let Err(e) = verify_nip98(
            &m,
            &headers,
            "POST",
            uri.path_and_query().unwrap().as_str(),
            &body,
        ) {
            return err(401, &e);
        }
        "owner"
    } else if let Some(token) = auth.strip_prefix("Device ") {
        if !m.device_tokens.iter().any(|t| t == token) || headers.get("x-buzz-triage").is_none() {
            return err(401, "bad device");
        }
        "device"
    } else {
        return err(401, "unauthorized");
    };
    let b: Value = serde_json::from_slice(&body).unwrap();
    m.log
        .push(format!("triage {} by {who}", b["action"].as_str().unwrap()));
    let refused = m.refused_roots.clone();
    json!({"revision": 2, "refused": refused})
        .to_string()
        .into_response()
}

async fn media(
    State(s): State<Shared>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Response {
    let mut m = s.lock().unwrap();
    if let Err(e) = verify_nip98(
        &m,
        &headers,
        "GET",
        uri.path_and_query().unwrap().as_str(),
        b"",
    ) {
        return err(401, &e);
    }
    m.log.push(format!("media {}", uri.query().unwrap_or("")));
    (
        StatusCode::OK,
        [("content-type", "image/png")],
        vec![0x89u8, 0x50, 0x4e, 0x47],
    )
        .into_response()
}

const DRIVE_ID: &str = "1MockPromoVideoSharedWithHive0";
const TICKET: &str = "d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7";

/// The "video" the mock streams: 100 kB of a repeating pattern.
fn film() -> Vec<u8> {
    (0..100_000u32).map(|i| (i % 251) as u8).collect()
}

async fn drive(
    State(s): State<Shared>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Response {
    let mut m = s.lock().unwrap();
    if let Err(e) = verify_nip98(
        &m,
        &headers,
        "GET",
        uri.path_and_query().unwrap().as_str(),
        b"",
    ) {
        return err(401, &e);
    }
    m.log.push(format!("drive {}", uri.query().unwrap_or("")));
    if !uri.query().unwrap_or("").contains(DRIVE_ID) {
        return err(404, "not a video, or its folder is not shared with Hive");
    }
    json!({"name": "Promo.mp4", "mimeType": "video/mp4", "size": 100_000, "stream": format!("/api/triage/drive/stream/{TICKET}")})
        .to_string()
        .into_response()
}

async fn drive_stream(
    State(s): State<Shared>,
    Path(ticket): Path<String>,
    headers: HeaderMap,
) -> Response {
    let range = headers.get("range").map(|v| v.to_str().unwrap().to_owned());
    s.lock().unwrap().log.push(format!(
        "stream {range:?} auth={}",
        headers.contains_key("authorization")
    ));
    if ticket != TICKET {
        return err(404, "this video link has expired");
    }
    let film = film();
    let Some(range) = range else {
        return (StatusCode::OK, [("content-type", "video/mp4")], film).into_response();
    };
    let (from, to) = range
        .strip_prefix("bytes=")
        .unwrap()
        .split_once('-')
        .unwrap();
    let from: usize = from.parse().unwrap();
    let to: usize = to
        .parse()
        .map_or(film.len() - 1, |t: usize| t.min(film.len() - 1));
    (
        StatusCode::PARTIAL_CONTENT,
        [
            ("content-type", "video/mp4".to_owned()),
            ("content-range", format!("bytes {from}-{to}/{}", film.len())),
        ],
        film[from..=to].to_vec(),
    )
        .into_response()
}

async fn device_poll(State(s): State<Shared>, body: Bytes) -> Response {
    let mut m = s.lock().unwrap();
    let b: Value = serde_json::from_slice(&body).unwrap();
    if b["action"] == "poll" {
        m.device_tokens.push("secret-device-token".into());
        return json!({"status": "approved", "token": "secret-device-token", "scope": "triage", "label": "x"}).to_string().into_response();
    }
    json!({"userCode": "ABCD1234", "deviceCode": "dc", "expiresAt": "x"})
        .to_string()
        .into_response()
}

async fn job_enabled(
    State(s): State<Shared>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let mut m = s.lock().unwrap();
    if let Err(e) = verify_nip98(&m, &headers, "POST", uri.path(), &body) {
        return err(401, &e);
    }
    assert!(headers.get("cookie").is_none());
    let value: Value = serde_json::from_slice(&body).unwrap();
    assert!(value["enabled"].is_boolean());
    m.log
        .push(format!("job enabled {} by owner", value["enabled"]));
    json!({"ok":true,"id":"health","enabled":value["enabled"]})
        .to_string()
        .into_response()
}

async fn start_mock() -> (Shared, String) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let shared: Shared = Arc::new(Mutex::new(Mock {
        origin: origin.clone(),
        members: vec![
            json!({"pubkey": OWNER, "role": "owner", "label": "Owner", "joinedAt": ""}),
            json!({"pubkey": AGENT, "role": "bot", "label": "Agent", "joinedAt": ""}),
        ],
        ..Default::default()
    }));
    let app = Router::new()
        .route("/api/chat/config", get(config))
        .route("/api/people", get(tool_read))
        .route("/api/dms", get(tool_read))
        .route("/api/reactions", get(tool_read))
        .route("/api/triage/thread", get(tool_read))
        .route("/api/channels/:id/canvas", get(tool_read))
        .route("/api/agents/fixture/restart", post(tool_restart))
        .route("/api/jobs/health/enabled", post(job_enabled))
        .route("/api/routines/:id", get(routine_lookup))
        .route("/api/channels/:id/members", get(members))
        .route("/api/triage/media", get(media))
        .route("/api/triage/drive", get(drive))
        .route("/api/triage/drive/stream/:ticket", get(drive_stream))
        .route("/api/triage", post(triage_post))
        .route("/api/auth/device", post(device_poll))
        .route("/upload", put(upload))
        .route("/events", post(events))
        .route("/query", post(query))
        .with_state(shared.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (shared, origin)
}

struct Harness {
    core: Core,
    mock: Shared,
    keys: Keys,
    _dir: tempfile::TempDir,
}

async fn harness() -> Harness {
    let (mock, origin) = start_mock().await;
    let dir = tempfile::tempdir().unwrap();
    let local = LocalState::load(&Paths {
        config_dir: dir.path().join("c"),
        data_dir: dir.path().join("d"),
    });
    let vault = Vault::new(Arc::new(MemoryStore::default()));
    let core = Core::new(local, vault);
    core.set_server_url(&origin).unwrap();
    core.signing_save(Zeroizing::new(NSEC.into()))
        .await
        .unwrap();
    let keys = signing::keys_for_owner(NSEC, OWNER).unwrap();
    Harness {
        core,
        mock,
        keys,
        _dir: dir,
    }
}

fn recipients() -> Vec<String> {
    vec![AGENT.to_string()]
}

#[tokio::test]
async fn reply_is_signed_sent_with_nip98_and_the_draft_cleared() {
    let h = harness().await;
    h.core
        .draft_save(CHANNEL, Some(ROOT), "hello \u{1F41D}".into(), recipients())
        .unwrap();
    let out = h
        .core
        .send_message(CHANNEL, Some(ROOT), "hello \u{1F41D}", &recipients(), None)
        .await
        .unwrap();
    assert_eq!(out.status, "sent");
    let m = h.mock.lock().unwrap();
    assert_eq!(m.events.len(), 1, "log: {:?}", m.log);
    let event = &m.events[0];
    assert_eq!(event.kind.as_u16(), 9);
    assert_eq!(event.content, "hello \u{1F41D}");
    assert_eq!(
        tags_of(event),
        vec![
            vec!["h".to_string(), CHANNEL.to_string()],
            vec!["p".to_string(), AGENT.to_string()],
            vec![
                "e".to_string(),
                ROOT.to_string(),
                String::new(),
                "reply".to_string()
            ],
        ]
    );
    drop(m);
    assert_eq!(h.core.draft_get(CHANNEL, Some(ROOT)), Draft::default());
}

#[tokio::test]
async fn an_approval_reply_tags_the_request_and_keeps_the_composer_draft() {
    // Approval cards plan (2026-11-17): the signed reply carries an extra `e`
    // tag for the request event and uses its own draft key, so the composer's
    // in-progress text for the same thread is never frozen by the tap.
    const REQUEST: &str = "00000000000000000000000000000000000000000000000000000000000000aa";
    let h = harness().await;
    h.core
        .draft_save(CHANNEL, Some(ROOT), "typing\u{2026}".into(), recipients())
        .unwrap();
    let out = h
        .core
        .send_message(
            CHANNEL,
            Some(ROOT),
            "@Agent Approved: Deploy v2",
            &recipients(),
            Some(REQUEST),
        )
        .await
        .unwrap();
    assert_eq!(out.status, "sent");
    let tags = {
        let m = h.mock.lock().unwrap();
        assert_eq!(m.events.len(), 1, "log: {:?}", m.log);
        tags_of(&m.events[0])
    };
    assert!(tags.contains(&vec![
        "e".to_string(),
        ROOT.to_string(),
        String::new(),
        "root".to_string()
    ]));
    assert!(tags.contains(&vec![
        "e".to_string(),
        REQUEST.to_string(),
        String::new(),
        "reply".to_string()
    ]));
    // Review fix (2026-11-18): the built tags must resolve like the relay's own
    // NIP-10 parser, i.e. to (root, request) — a thread reply anchored on the
    // request event, not a new thread rooted at the request. Mirrors
    // buzz-core `nip10::ThreadMarkers::resolve` (last valid marker of each
    // kind wins; a rootless reply is its own root), vendored here because
    // buzz-core is not a dependency of this crate.
    assert_eq!(
        nip10_resolve(&tags),
        Some((ROOT.to_string(), REQUEST.to_string())),
        "tags: {tags:?}"
    );
    // The composer draft for the thread is untouched by the approval send.
    let draft = h.core.draft_get(CHANNEL, Some(ROOT));
    assert_eq!(draft.text, "typing\u{2026}");
    assert!(draft.pending.is_none());
    // A bad request id is refused before anything is signed.
    let err = h
        .core
        .send_message(CHANNEL, Some(ROOT), "x", &recipients(), Some("nope"))
        .await
        .unwrap_err();
    assert!(err.message.contains("approval"), "{err:?}");
}

/// Vendor of buzz-core `nip10::parse_thread_markers_from_parts` +
/// `ThreadMarkers::resolve` (the relay's NIP-10 truth), kept verbatim so the
/// approval reply's tags are checked against what ingest actually does.
fn nip10_resolve(tags: &[Vec<String>]) -> Option<(String, String)> {
    let is_id = |id: &str| id.len() == 64 && id.chars().all(|c| c.is_ascii_hexdigit());
    let mut root: Option<String> = None;
    let mut reply: Option<String> = None;
    for parts in tags {
        if parts.len() >= 4 && parts[0] == "e" && is_id(&parts[1]) {
            match parts[3].as_str() {
                "root" => root = Some(parts[1].clone()),
                "reply" => reply = Some(parts[1].clone()),
                _ => {}
            }
        }
    }
    match (root, reply) {
        (Some(r), Some(p)) => Some((r, p)),
        (None, Some(p)) => Some((p.clone(), p)),
        _ => None,
    }
}

#[tokio::test]
async fn an_approval_of_the_root_itself_stays_a_direct_reply() {
    // When the request event IS the thread root there is no parent distinct
    // from the root: the reply keeps the single direct-reply tag (the same
    // shape buzz-sdk `thread_tags` emits when root == parent).
    const SAME: &str = ROOT;
    let h = harness().await;
    let out = h
        .core
        .send_message(
            CHANNEL,
            Some(ROOT),
            "@Agent Approved: Deploy v2",
            &recipients(),
            Some(SAME),
        )
        .await
        .unwrap();
    assert_eq!(out.status, "sent");
    let tags = tags_of(&h.mock.lock().unwrap().events[0]);
    assert!(tags.contains(&vec![
        "e".to_string(),
        ROOT.to_string(),
        String::new(),
        "reply".to_string()
    ]));
    assert_eq!(
        nip10_resolve(&tags),
        Some((ROOT.to_string(), ROOT.to_string())),
        "tags: {tags:?}"
    );
}

#[tokio::test]
async fn new_thread_has_no_reply_tag() {
    let h = harness().await;
    h.core
        .send_message(CHANNEL, None, "fresh thread", &recipients(), None)
        .await
        .unwrap();
    let m = h.mock.lock().unwrap();
    assert!(tags_of(&m.events[0]).iter().all(|t| t[0] != "e"));
}

#[tokio::test]
async fn lost_receipt_keeps_the_draft_and_a_retry_resends_the_same_event() {
    let h = harness().await;
    h.mock.lock().unwrap().lose_next_receipt = true;
    let err = h
        .core
        .send_message(CHANNEL, Some(ROOT), "important", &recipients(), None)
        .await
        .unwrap_err();
    assert!(err.message.contains("gateway timeout"), "{err:?}");
    let draft = h.core.draft_get(CHANNEL, Some(ROOT));
    let pending = draft.pending.clone().expect("signed event is persisted");
    assert_eq!(draft.text, "important");
    // Text edits are ignored while an event is pending.
    h.core
        .draft_save(CHANNEL, Some(ROOT), "changed".into(), recipients())
        .unwrap();
    assert_eq!(h.core.draft_get(CHANNEL, Some(ROOT)).text, "important");

    // Within 10 minutes: resent as stored (same id); the relay says duplicate, which is delivery.
    let out = h
        .core
        .send_message(CHANNEL, Some(ROOT), "important", &recipients(), None)
        .await
        .unwrap();
    assert_eq!(out.status, "sent");
    let m = h.mock.lock().unwrap();
    assert_eq!(m.events.len(), 1, "exactly one message on the relay");
    assert_eq!(m.events[0].id, pending.id);
    assert!(
        !m.log.contains(&"query".to_string()),
        "no lookup inside the reuse window"
    );
    drop(m);
    assert_eq!(h.core.draft_get(CHANNEL, Some(ROOT)), Draft::default());
}

#[tokio::test]
async fn an_answer_whose_receipt_was_lost_is_listed_until_it_is_sent() {
    let h = harness().await;
    let answers = || h.core.pending_answers(CHANNEL, ROOT);
    // An unsent reply in the thread is a draft, not an answer.
    h.core
        .draft_save(CHANNEL, Some(ROOT), "typing".into(), recipients())
        .unwrap();
    assert!(answers().is_empty());
    let request = "c".repeat(64);
    h.mock.lock().unwrap().lose_next_receipt = true;
    assert!(h
        .core
        .send_message(CHANNEL, Some(ROOT), "Yes", &recipients(), Some(&request))
        .await
        .is_err());
    assert_eq!(
        answers(),
        std::collections::BTreeMap::from([(request.clone(), "Yes".to_string())])
    );
    assert!(h.core.pending_answers(CHANNEL, &"d".repeat(64)).is_empty());
    h.core
        .send_message(CHANNEL, Some(ROOT), "Yes", &recipients(), Some(&request))
        .await
        .unwrap();
    assert!(answers().is_empty());
    assert_eq!(h.mock.lock().unwrap().events.len(), 1, "sent once");
}

fn store_old_pending(h: &Harness, age_secs: u64) -> Event {
    let tags = vec![
        vec!["h".to_string(), CHANNEL.to_string()],
        vec!["p".to_string(), AGENT.to_string()],
    ];
    let old = signing::sign_event(
        &h.keys,
        9,
        &tags,
        "stale draft",
        signing::now_secs() - age_secs,
    )
    .unwrap();
    h.core
        .local
        .put_draft(
            &format!("{}|{}|new", h.core.server_url(), CHANNEL),
            Draft {
                text: "stale draft".into(),
                recipients: recipients(),
                pending: Some(old.clone()),
                ..Default::default()
            },
        )
        .unwrap();
    old
}

#[tokio::test]
async fn old_pending_event_already_on_the_relay_is_not_sent_again() {
    let h = harness().await;
    let old = store_old_pending(&h, 700);
    h.mock.lock().unwrap().events.push(old.clone());
    let out = h
        .core
        .send_message(CHANNEL, None, "stale draft", &recipients(), None)
        .await
        .unwrap();
    assert_eq!(out.status, "already_delivered");
    let m = h.mock.lock().unwrap();
    assert_eq!(m.events.len(), 1);
    assert!(m.log.contains(&"query".to_string()));
    drop(m);
    assert_eq!(h.core.draft_get(CHANNEL, None), Draft::default());
}

#[tokio::test]
async fn old_pending_event_absent_from_the_relay_is_re_signed_with_a_fresh_timestamp() {
    let h = harness().await;
    let old = store_old_pending(&h, 700);
    let out = h
        .core
        .send_message(CHANNEL, None, "stale draft", &recipients(), None)
        .await
        .unwrap();
    assert_eq!(out.status, "sent");
    let m = h.mock.lock().unwrap();
    assert_eq!(m.events.len(), 1);
    assert_ne!(m.events[0].id, old.id);
    assert_eq!(m.events[0].content, "stale draft");
    assert!(m.events[0].created_at.as_secs() > old.created_at.as_secs() + 600);
}

#[tokio::test]
async fn failed_lookup_blocks_re_signing_and_keeps_the_draft() {
    let h = harness().await;
    let old = store_old_pending(&h, 700);
    h.mock.lock().unwrap().query_fails = true;
    let err = h
        .core
        .send_message(CHANNEL, None, "stale draft", &recipients(), None)
        .await
        .unwrap_err();
    assert!(err.message.contains("HTTP 503"), "{err:?}");
    assert!(
        h.mock.lock().unwrap().events.is_empty(),
        "nothing sent when absence is unconfirmed"
    );
    assert_eq!(h.core.draft_get(CHANNEL, None).pending.unwrap().id, old.id);
}

#[tokio::test]
async fn pending_event_of_another_identity_is_refused() {
    let h = harness().await;
    let other = Keys::generate();
    let foreign = signing::sign_event(
        &other,
        9,
        &[vec!["h".into(), CHANNEL.into()]],
        "x",
        signing::now_secs(),
    )
    .unwrap();
    h.core
        .local
        .put_draft(
            &format!("{}|{}|new", h.core.server_url(), CHANNEL),
            Draft {
                text: "x".into(),
                recipients: recipients(),
                pending: Some(foreign),
                ..Default::default()
            },
        )
        .unwrap();
    let err = h
        .core
        .send_message(CHANNEL, None, "x", &recipients(), None)
        .await
        .unwrap_err();
    assert_eq!(err.kind, "wrong_identity");
    assert!(h.mock.lock().unwrap().events.is_empty());
}

#[tokio::test]
async fn recipients_must_be_project_members_and_text_must_fit() {
    let h = harness().await;
    let stranger = vec!["ee".repeat(32)];
    let e = h
        .core
        .send_message(CHANNEL, None, "hi", &stranger, None)
        .await
        .unwrap_err();
    assert_eq!(e.kind, "invalid");
    assert_eq!(
        h.core
            .send_message(CHANNEL, None, "hi", &[], None)
            .await
            .unwrap_err()
            .kind,
        "invalid"
    );
    assert_eq!(
        h.core
            .send_message(CHANNEL, None, "   ", &recipients(), None)
            .await
            .unwrap_err()
            .kind,
        "invalid"
    );
    let long = "\u{1F41D}".repeat(16_001); // 32,002 UTF-16 units
    assert_eq!(
        h.core
            .send_message(CHANNEL, None, &long, &recipients(), None)
            .await
            .unwrap_err()
            .kind,
        "invalid"
    );
    assert!(h.mock.lock().unwrap().events.is_empty());
}

#[tokio::test]
async fn sending_twice_at_once_does_not_duplicate() {
    let h = harness().await;
    h.mock.lock().unwrap().delay_ms = 300;
    let r = recipients();
    let (a, b) = tokio::join!(
        h.core.send_message(CHANNEL, None, "once", &r, None),
        h.core.send_message(CHANNEL, None, "once", &r, None),
    );
    assert!(
        a.is_ok() != b.is_ok(),
        "exactly one send proceeds: {a:?} / {b:?}"
    );
    assert_eq!(h.mock.lock().unwrap().events.len(), 1);
}

#[tokio::test]
async fn without_a_saved_key_sending_fails_cleanly_and_nothing_is_sent() {
    let h = harness().await;
    h.core.signing_remove().await.unwrap();
    let err = h
        .core
        .send_message(CHANNEL, None, "hi", &recipients(), None)
        .await
        .unwrap_err();
    assert_eq!(err.kind, "missing_key");
    assert!(h.mock.lock().unwrap().events.is_empty());
}

#[tokio::test]
async fn saving_a_key_for_a_different_owner_is_refused() {
    let (_mock, origin) = start_mock().await;
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        LocalState::load(&Paths {
            config_dir: dir.path().join("c"),
            data_dir: dir.path().join("d"),
        }),
        Vault::new(Arc::new(MemoryStore::default())),
    );
    core.set_server_url(&origin).unwrap();
    let other = nostr::ToBech32::to_bech32(Keys::generate().secret_key()).unwrap();
    let err = core.signing_save(Zeroizing::new(other)).await.unwrap_err();
    assert_eq!(err.kind, "wrong_identity");
    assert!(!core.signing_status().saved);
    assert_eq!(
        core.signing_save(Zeroizing::new("nsec1bad".into()))
            .await
            .unwrap_err()
            .kind,
        "invalid_key"
    );
}

#[tokio::test]
async fn without_a_secret_service_the_key_is_not_saved() {
    let (_mock, origin) = start_mock().await;
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        LocalState::load(&Paths {
            config_dir: dir.path().join("c"),
            data_dir: dir.path().join("d"),
        }),
        Vault::new(Arc::new(MemoryStore::unavailable())),
    );
    core.set_server_url(&origin).unwrap();
    let err = core
        .signing_save(Zeroizing::new(NSEC.into()))
        .await
        .unwrap_err();
    assert_eq!(err.kind, "no_secret_service");
    assert!(!core.signing_status().saved);
}

#[tokio::test]
async fn new_project_creates_then_adds_agents_and_clears_its_draft() {
    let h = harness().await;
    h.mock.lock().unwrap().members.clear();
    let draft = h.core.project_draft_get().unwrap();
    h.core
        .project_draft_update(
            "My Project".into(),
            "about it".into(),
            "open".into(),
            vec![AGENT.into(), "junk".into()],
        )
        .unwrap();
    let out = h.core.project_create().await.unwrap();
    assert_eq!(
        out,
        hive_linux_lib::core::ProjectOutcome {
            channel_id: draft.channel_id.clone(),
            completed: true
        }
    );
    let m = h.mock.lock().unwrap();
    let kinds: Vec<u16> = m.events.iter().map(|e| e.kind.as_u16()).collect();
    assert_eq!(kinds, vec![9007, 9000]);
    let create = tags_of(&m.events[0]);
    assert_eq!(create.iter().filter(|t| t[0] == "h").count(), 1);
    assert!(create.contains(&vec!["h".to_string(), draft.channel_id.clone()]));
    assert!(create.contains(&vec!["name".to_string(), "My Project".to_string()]));
    assert!(create.contains(&vec!["channel_type".to_string(), "stream".to_string()]));
    assert!(create.contains(&vec!["visibility".to_string(), "open".to_string()]));
    assert!(create.contains(&vec!["about".to_string(), "about it".to_string()]));
    assert_eq!(m.events[0].content, "");
    assert_eq!(
        tags_of(&m.events[1]),
        vec![
            vec!["h".to_string(), draft.channel_id.clone()],
            vec!["p".to_string(), AGENT.to_string()],
            vec!["role".to_string(), "bot".to_string()]
        ]
    );
    assert!(m
        .members
        .iter()
        .any(|member| member["pubkey"] == AGENT && member["role"] == "bot"));
    drop(m);
    // The draft is gone; a new project gets a new UUID.
    assert_ne!(
        h.core.project_draft_get().unwrap().channel_id,
        draft.channel_id
    );
}

#[tokio::test]
async fn project_creation_resumes_after_a_lost_create_receipt_without_re_sending() {
    let h = harness().await;
    h.mock.lock().unwrap().members.clear();
    let id = h.core.project_draft_get().unwrap().channel_id;
    h.core
        .project_draft_update(
            "P".into(),
            String::new(),
            "private".into(),
            vec![AGENT.into()],
        )
        .unwrap();
    h.mock.lock().unwrap().lose_next_receipt = true;
    assert!(h.core.project_create().await.is_err());
    let saved = h.core.project_draft_get().unwrap();
    assert!(
        saved.event.is_some() && !saved.created,
        "event is persisted, creation unconfirmed"
    );
    // Retry: the roster already shows the owner for this exact UUID -> created.
    let out = h.core.project_create().await.unwrap();
    assert!(out.completed);
    let m = h.mock.lock().unwrap();
    let kinds: Vec<u16> = m.events.iter().map(|e| e.kind.as_u16()).collect();
    assert_eq!(kinds, vec![9007, 9000], "9007 is not sent twice");
    assert_eq!(out.channel_id, id);
}

#[tokio::test]
async fn duplicate_create_receipt_counts_as_created_even_if_the_roster_read_fails() {
    let h = harness().await;
    h.mock.lock().unwrap().members.clear();
    h.core.project_draft_get().unwrap();
    h.core
        .project_draft_update("P".into(), String::new(), "private".into(), vec![])
        .unwrap();
    h.mock.lock().unwrap().lose_next_receipt = true;
    assert!(h.core.project_create().await.is_err());
    // Retry within the reuse window resends the stored 9007; the relay answers
    // "duplicate: channel already exists" and the roster read fails (404).
    {
        let mut m = h.mock.lock().unwrap();
        m.members_fail = true;
        // make the mock treat the channel as existing
        m.members
            .push(json!({"pubkey": OWNER, "role": "owner", "label": "Owner", "joinedAt": ""}));
        m.events.clear();
    }
    let out = h.core.project_create().await.unwrap();
    assert!(out.completed);
}

#[tokio::test]
async fn project_name_rules() {
    let h = harness().await;
    h.core.project_draft_get().unwrap();
    h.core
        .project_draft_update("   ".into(), String::new(), "private".into(), vec![])
        .unwrap();
    assert_eq!(h.core.project_create().await.unwrap_err().kind, "invalid");
    h.core
        .project_draft_update("x".repeat(101), String::new(), "private".into(), vec![])
        .unwrap();
    assert_eq!(h.core.project_create().await.unwrap_err().kind, "invalid");
    assert_eq!(
        h.core
            .project_draft_update("ok".into(), String::new(), "secret".into(), vec![])
            .unwrap_err()
            .kind,
        "invalid"
    );
}

#[tokio::test]
async fn triage_uses_owner_nip98_when_a_key_is_saved_and_never_a_device_token() {
    let h = harness().await;
    h.core.triage_action(json!({"action": "settle", "items": [{"rootId": ROOT_HEX, "upTo": "x", "upToAt": "y"}]})).await.unwrap();
    let open_ended = h
        .core
        .triage_action(json!({"action": "settle", "items": [{"rootId": ROOT_HEX}]}))
        .await
        .unwrap_err();
    assert_eq!(open_ended.kind, "invalid");
    assert!(h
        .mock
        .lock()
        .unwrap()
        .log
        .contains(&"triage settle by owner".to_string()));
}

#[tokio::test]
async fn triage_falls_back_to_a_paired_device_token_without_a_key() {
    let h = harness().await;
    h.core.signing_remove().await.unwrap();
    let err = h
        .core
        .triage_action(json!({"action": "snooze", "rootIds": [ROOT], "preset": "1h"}))
        .await
        .unwrap_err();
    assert_eq!(err.kind, "not_connected");
    h.core.pairing_start("desk").await.unwrap();
    let poll = h.core.pairing_poll("dc").await.unwrap();
    assert!(
        poll.get("token").is_none(),
        "the token is never returned to the UI"
    );
    h.core
        .triage_action(json!({"action": "snooze", "rootIds": [ROOT], "preset": "1h"}))
        .await
        .unwrap();
    assert!(h
        .mock
        .lock()
        .unwrap()
        .log
        .contains(&"triage snooze by device".to_string()));
    // Accepting a suggestion is owner-only: a device token cannot.
    let e = h
        .core
        .triage_action(json!({"action": "accept", "items": [{"rootId": ROOT, "proposalId": "p"}]}))
        .await
        .unwrap_err();
    assert_eq!(e.kind, "missing_key");
    assert_eq!(
        h.core
            .triage_action(json!({"action": "dismiss"}))
            .await
            .unwrap_err()
            .kind,
        "invalid"
    );
}

#[tokio::test]
async fn accepting_a_stale_suggestion_reports_it() {
    let h = harness().await;
    h.core
        .triage_action(json!({"action": "accept", "items": [{"rootId": ROOT, "proposalId": "p"}]}))
        .await
        .unwrap();
    h.mock.lock().unwrap().refused_roots = vec![ROOT.into()];
    let e = h
        .core
        .triage_action(json!({"action": "accept", "items": [{"rootId": ROOT, "proposalId": "p"}]}))
        .await
        .unwrap_err();
    assert!(e.message.contains("suggestion changed"));
}

#[tokio::test]
async fn media_is_fetched_with_a_per_request_owner_signature_over_the_exact_url() {
    let h = harness().await;
    let url = format!("https://media.test/media/{}.png", "ab".repeat(32));
    let bytes = h.core.media(ROOT, &url, true).await.unwrap();
    assert_eq!(bytes, vec![0x89, 0x50, 0x4e, 0x47]);
    {
        let m = h.mock.lock().unwrap();
        let line = m.log.iter().find(|l| l.starts_with("media ")).unwrap();
        assert!(
            line.contains("thumb=1")
                && line.contains("root=")
                && line.contains("url=https%3A%2F%2Fmedia.test")
        );
    }
    assert_eq!(
        h.core
            .media(ROOT, "http://media.test/x.png", false)
            .await
            .unwrap_err()
            .kind,
        "invalid"
    );
    assert_eq!(
        h.core.media("nothex", &url, false).await.unwrap_err().kind,
        "invalid"
    );
}

#[tokio::test]
async fn attachment_upload_is_owner_signed_persisted_and_sent_without_reupload_on_retry() {
    let h = harness().await;
    h.core.attachment_check_identity().await.unwrap();
    h.core
        .draft_save(CHANNEL, Some(ROOT), "note".into(), recipients())
        .unwrap();
    let draft = h
        .core
        .attachment_upload(
            CHANNEL,
            Some(ROOT),
            "manual.pdf".into(),
            b"%PDF-test".to_vec(),
        )
        .await
        .unwrap();
    assert_eq!(draft.attachments.len(), 1);
    assert_eq!(draft.text, "note");
    h.mock.lock().unwrap().lose_next_receipt = true;
    assert!(h
        .core
        .send_message(CHANNEL, Some(ROOT), "note", &recipients(), None)
        .await
        .is_err());
    let pending = h.core.draft_get(CHANNEL, Some(ROOT));
    assert!(pending
        .pending
        .as_ref()
        .unwrap()
        .content
        .contains("manual.pdf"));
    assert!(tags_of(pending.pending.as_ref().unwrap()).contains(&draft.attachments[0].tag()));
    assert!(h.core.attachment_remove(CHANNEL, Some(ROOT), 0).is_err());
    assert!(h
        .core
        .attachment_upload(CHANNEL, Some(ROOT), "other.pdf".into(), b"x".to_vec())
        .await
        .is_err());
    h.core
        .send_message(CHANNEL, Some(ROOT), "changed", &[], None)
        .await
        .unwrap();
    assert_eq!(h.mock.lock().unwrap().uploads, 1);
    assert_eq!(h.core.draft_get(CHANNEL, Some(ROOT)), Draft::default());
}

#[tokio::test]
async fn failed_or_unverified_upload_keeps_the_text_and_no_attachment() {
    let h = harness().await;
    h.core
        .draft_save(CHANNEL, None, "keep me".into(), recipients())
        .unwrap();
    h.mock.lock().unwrap().upload_fails = true;
    assert!(h
        .core
        .attachment_upload(CHANNEL, None, "file.pdf".into(), b"%PDF-test".to_vec())
        .await
        .is_err());
    h.mock.lock().unwrap().upload_fails = false;
    h.mock.lock().unwrap().upload_bad_descriptor = true;
    assert!(h
        .core
        .attachment_upload(CHANNEL, None, "file.pdf".into(), b"%PDF-test".to_vec())
        .await
        .is_err());
    let draft = h.core.draft_get(CHANNEL, None);
    assert_eq!(draft.text, "keep me");
    assert!(draft.attachments.is_empty());
}

#[tokio::test]
async fn attachment_picker_access_requires_a_matching_saved_signer() {
    let h = harness().await;
    h.core.signing_remove().await.unwrap();
    assert!(h.core.attachment_check_identity().await.is_err());
    assert!(h
        .core
        .attachment_upload(CHANNEL, None, "file.pdf".into(), b"%PDF-test".to_vec())
        .await
        .is_err());
    assert_eq!(h.mock.lock().unwrap().uploads, 0);
}

#[tokio::test]
async fn job_controls_use_owner_signature_even_when_paired_and_never_fall_back_to_device() {
    let h = harness().await;
    h.core.pairing_start("desk").await.unwrap();
    h.core.pairing_poll("dc").await.unwrap();
    let reply = h.core.job_enabled("health", false).await.unwrap();
    assert_eq!(reply["enabled"], false);
    assert!(h
        .mock
        .lock()
        .unwrap()
        .log
        .contains(&"job enabled false by owner".into()));
    h.core.signing_remove().await.unwrap();
    assert_eq!(
        h.core.job_enabled("health", true).await.unwrap_err().kind,
        "missing_key"
    );
    assert_eq!(
        h.core
            .job_enabled("../health", true)
            .await
            .unwrap_err()
            .kind,
        "invalid_job"
    );
    assert_eq!(
        h.mock
            .lock()
            .unwrap()
            .log
            .iter()
            .filter(|line| line.starts_with("job enabled"))
            .count(),
        1
    );
}

// The new tool reads use the actual Rust signing and exact request bytes.
async fn routine_lookup(
    State(s): State<Shared>,
    Path(id): Path<String>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Response {
    let mut m = s.lock().unwrap();
    if let Err(e) = verify_nip98(&m, &headers, "GET", uri.path(), b"") {
        return err(401, &e);
    }
    m.routine_lookups += 1;
    let state = if m.routine_states.len() > 1 {
        Some(m.routine_states.remove(0))
    } else {
        m.routine_states.first().cloned()
    };
    match state {
        Some(state) => json!({"id": id, "state": state})
            .to_string()
            .into_response(),
        None => err(404, "not found"),
    }
}

async fn tool_read(
    State(s): State<Shared>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Response {
    let m = s.lock().unwrap();
    assert!(headers.get("cookie").is_none());
    if uri.path() != "/api/triage/thread" {
        assert!(!headers
            .get("authorization")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .starts_with("Device "));
        if let Err(e) = verify_nip98(
            &m,
            &headers,
            "GET",
            uri.path_and_query().unwrap().as_str(),
            b"",
        ) {
            return err(401, &e);
        }
    }
    let value = match uri.path() {
        "/api/people" => json!({"members": if m.blocked_people { vec![] } else { vec![
            json!({"pubkey":AGENT,"role":"member","label":"Agent","isAgent":true}),
            json!({"pubkey":"b".repeat(64),"role":"member","label":"New agent","isAgent":!m.new_person_human})] }}),
        "/api/dms" => json!({"channelId":m.dm_channel,"hidden":m.dm_hidden}),
        "/api/reactions" => json!({"items":m.reactions,"truncated":false}),
        "/api/triage/thread" => {
            json!({"events":[{"id":ROOT,"pubkey":AGENT,"label":"Agent","content":"hello","createdAt":"2026-01-01T00:00:00Z","mentionsOwner":false}]})
        }
        _ => json!({"content":"Shared decision context","updatedAt":"2026-01-01T00:00:00Z"}),
    };
    value.to_string().into_response()
}
async fn tool_restart(
    State(s): State<Shared>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let mut m = s.lock().unwrap();
    if let Err(e) = verify_nip98(&m, &headers, "POST", uri.path(), &body) {
        return err(401, &e);
    }
    assert_eq!(&body[..], b"{}");
    m.log.push("restart fixture".into());
    json!({"restarted":true,"name":"fixture","unit":"buzz-acp@fixture.service"})
        .to_string()
        .into_response()
}
#[tokio::test]
async fn canvas_and_restart_use_the_owner_signature_and_bound_request() {
    let h = harness().await;
    assert_eq!(
        h.core.canvas(CHANNEL).await.unwrap()["content"],
        "Shared decision context"
    );
    assert_eq!(
        h.core.agent_restart("fixture").await.unwrap()["restarted"],
        true
    );
    assert!(h.core.agent_restart("../fixture").await.is_err());
    assert_eq!(
        h.mock
            .lock()
            .unwrap()
            .log
            .iter()
            .filter(|s| *s == "restart fixture")
            .count(),
        1
    );
}
#[tokio::test]
async fn dm_open_recovers_a_lost_receipt_by_exact_participants_and_does_not_duplicate() {
    let h = harness().await;
    h.mock.lock().unwrap().lose_next_receipt = true;
    assert_eq!(h.core.dm_open(&[AGENT.into()]).await.unwrap(), CHANNEL);
    assert_eq!(h.core.dm_open(&[AGENT.into()]).await.unwrap(), CHANNEL);
    let m = h.mock.lock().unwrap();
    let events = m
        .events
        .iter()
        .filter(|e| e.kind.as_u16() == 41010)
        .collect::<Vec<_>>();
    assert_eq!(events.len(), 1);
    assert_eq!(
        tags_of(events[0]),
        vec![vec!["p".to_string(), AGENT.to_string()]]
    );
}
#[tokio::test]
async fn dm_open_refuses_owner_invalid_and_unavailable_people_before_publishing() {
    let h = harness().await;
    assert!(h.core.dm_open(&[OWNER.into()]).await.is_err());
    assert!(h.core.dm_open(&["bad".into()]).await.is_err());
    h.mock.lock().unwrap().blocked_people = true;
    assert!(h.core.dm_open(&[AGENT.into()]).await.is_err());
    assert!(h.mock.lock().unwrap().events.is_empty());
}
#[tokio::test]
async fn member_changes_keep_bot_roles_confirm_roster_and_recover_lost_receipts() {
    let h = harness().await;
    let target = "b".repeat(64);
    h.mock.lock().unwrap().lose_next_receipt = true;
    let roster = h.core.member_change(CHANNEL, &target, true).await.unwrap();
    assert!(roster
        .iter()
        .any(|p| p["pubkey"] == target && p["role"] == "bot"));
    assert!(h.core.member_change(CHANNEL, OWNER, false).await.is_err());
    h.mock.lock().unwrap().lose_next_receipt = true;
    let roster = h.core.member_change(CHANNEL, &target, false).await.unwrap();
    assert!(!roster.iter().any(|p| p["pubkey"] == target));
    let m = h.mock.lock().unwrap();
    let event = m.events.iter().find(|e| e.kind.as_u16() == 9000).unwrap();
    assert!(tags_of(event).contains(&vec!["role".into(), "bot".into()]));
}
#[tokio::test]
async fn non_admin_cannot_publish_a_membership_event() {
    let h = harness().await;
    h.mock.lock().unwrap().members[0]["role"] = json!("member");
    assert!(h
        .core
        .member_change(CHANNEL, &"b".repeat(64), true)
        .await
        .is_err());
    assert!(h.mock.lock().unwrap().events.is_empty());
}
#[tokio::test]
async fn reaction_is_signed_for_the_actual_author_and_retry_keeps_its_event_id() {
    let h = harness().await;
    assert!(h.core.react(ROOT, ROOT, OWNER, "👍").await.is_err());
    h.mock.lock().unwrap().lose_next_receipt = true;
    assert!(h.core.react(ROOT, ROOT, AGENT, "👍").await.is_err());
    let first = h.mock.lock().unwrap().events[0].clone();
    let snapshot = h.core.react(ROOT, ROOT, AGENT, "👍").await.unwrap();
    assert_eq!(snapshot["items"][0]["emoji"], "👍");
    let m = h.mock.lock().unwrap();
    assert_eq!(m.events.len(), 1);
    assert_eq!(m.events[0].id, first.id);
    assert_eq!(
        tags_of(&first),
        vec![
            vec!["e".to_string(), ROOT.to_string()],
            vec!["p".to_string(), AGENT.to_string()]
        ]
    );
}

#[tokio::test]
async fn opening_a_hidden_dm_publishes_the_unhide_command() {
    let h = harness().await;
    {
        let mut m = h.mock.lock().unwrap();
        m.dm_channel = Some(CHANNEL.into());
        m.dm_hidden = true;
    }
    assert_eq!(h.core.dm_open(&[AGENT.into()]).await.unwrap(), CHANNEL);
    let m = h.mock.lock().unwrap();
    assert!(!m.dm_hidden);
    assert_eq!(
        m.events.iter().filter(|e| e.kind.as_u16() == 41010).count(),
        1
    );
}
#[tokio::test]
async fn changed_agent_metadata_cannot_strand_a_failed_membership_action() {
    let h = harness().await;
    let target = "b".repeat(64);
    h.mock.lock().unwrap().reject_next_event = true;
    assert!(h.core.member_change(CHANNEL, &target, true).await.is_err());
    h.mock.lock().unwrap().new_person_human = true;
    let roster = h.core.member_change(CHANNEL, &target, true).await.unwrap();
    assert!(roster
        .iter()
        .any(|p| p["pubkey"] == target && p["role"] == "member"));
}

#[tokio::test]
async fn a_recovered_dm_open_can_unhide_again_without_replaying_the_old_command() {
    let h = harness().await;
    h.mock.lock().unwrap().lose_next_receipt = true;
    assert_eq!(h.core.dm_open(&[AGENT.into()]).await.unwrap(), CHANNEL);
    // Nostr timestamps have second resolution; represent a later user action.
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    h.mock.lock().unwrap().dm_hidden = true;
    assert_eq!(h.core.dm_open(&[AGENT.into()]).await.unwrap(), CHANNEL);
    assert!(!h.mock.lock().unwrap().dm_hidden);
    assert_eq!(
        h.mock
            .lock()
            .unwrap()
            .events
            .iter()
            .filter(|e| e.kind.as_u16() == 41010)
            .count(),
        2
    );
}
#[tokio::test]
async fn a_recovered_add_can_be_removed_and_added_again() {
    let h = harness().await;
    let target = "b".repeat(64);
    h.mock.lock().unwrap().lose_next_receipt = true;
    h.core.member_change(CHANNEL, &target, true).await.unwrap();
    h.core.member_change(CHANNEL, &target, false).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let roster = h.core.member_change(CHANNEL, &target, true).await.unwrap();
    assert!(roster.iter().any(|p| p["pubkey"] == target));
    assert_eq!(
        h.mock
            .lock()
            .unwrap()
            .events
            .iter()
            .filter(|e| e.kind.as_u16() == 9000)
            .count(),
        2
    );
}

// Routines from chat: exact lookup, at most one
// create, then the Approved reply with its receipt, all on one connection.
const CARD: &str = "00000000000000000000000000000000000000000000000000000000000000cc";
const ROUTINE: &str = "00000000-0000-8000-8000-0000000000cc";

fn card_draft() -> hive_linux_lib::routines::RoutineDraft {
    hive_linux_lib::routines::RoutineDraft {
        id: ROUTINE.into(),
        channel_id: CHANNEL.into(),
        revision: None,
        name: "Check backups".into(),
        text: "@Agent check the backups".into(),
        description: format!(
            "hive-routine v1 repeat=days tz=Australia/Melbourne at=07:00 days=MON agent={AGENT}"
        ),
        cron: Some("0 20 * * SUN".into()),
        interval: None,
        enabled: true,
    }
}

fn card_reply() -> String {
    format!("@Agent Approved: create routine \"Check backups\" — routine {ROUTINE}")
}

async fn from_card(h: &Harness, server: &str) -> Result<(), String> {
    h.core
        .routine_from_card(
            server,
            card_draft(),
            CHANNEL,
            Some(ROOT),
            &card_reply(),
            &recipients(),
            CARD,
        )
        .await
        .map(|_| ())
        .map_err(|e| e.message)
}

#[tokio::test]
async fn routine_from_card_creates_once_then_replies_with_the_receipt() {
    let h = harness().await;
    let server = h.core.server_url();
    h.mock.lock().unwrap().routine_states = vec!["none".into()];
    from_card(&h, &server).await.unwrap();
    let m = h.mock.lock().unwrap();
    assert_eq!(m.events.len(), 2, "log: {:?}", m.log);
    let routine = &m.events[0];
    assert_eq!(routine.kind.as_u16(), 30620);
    assert!(tags_of(routine).contains(&vec!["d".to_string(), ROUTINE.to_string()]));
    assert!(!tags_of(routine).iter().any(|t| t[0] == "expected-revision"));
    // Backdated past clock skew: a write another device makes after the final
    // lookup is newer, so the relay keeps it.
    let age = signing::now_secs() - routine.created_at.as_secs();
    assert!(
        (hive_linux_lib::core::ROUTINE_CREATE_BACKDATE_SECS
            ..=hive_linux_lib::core::ROUTINE_CREATE_BACKDATE_SECS + 5)
            .contains(&age),
        "{age}"
    );
    assert_eq!(m.routine_lookups, 2, "looked up before and after signing");
    let reply = &m.events[1];
    assert_eq!(reply.kind.as_u16(), 9);
    assert_eq!(reply.content, card_reply());
    assert!(tags_of(reply).contains(&vec![
        "e".to_string(),
        CARD.to_string(),
        String::new(),
        "reply".to_string()
    ]));
}

#[tokio::test]
async fn routine_from_card_keeps_an_existing_routine_and_only_replies() {
    let h = harness().await;
    let server = h.core.server_url();
    h.mock.lock().unwrap().routine_states = vec!["live".into()];
    from_card(&h, &server).await.unwrap();
    let m = h.mock.lock().unwrap();
    assert_eq!(
        m.events.len(),
        1,
        "an existing (maybe edited or paused) routine is never rewritten"
    );
    assert_eq!(m.events[0].kind.as_u16(), 9);
}

#[tokio::test]
async fn routine_from_card_refuses_deleted_taken_old_servers_and_a_changed_server() {
    for state in [Some("deleted"), Some("taken"), None] {
        let h = harness().await;
        let server = h.core.server_url();
        h.mock.lock().unwrap().routine_states = state.map(String::from).into_iter().collect();
        assert!(from_card(&h, &server).await.is_err(), "{state:?}");
        assert!(
            h.mock.lock().unwrap().events.is_empty(),
            "{state:?}: nothing written or sent"
        );
    }
    let h = harness().await;
    h.mock.lock().unwrap().routine_states = vec!["none".into()];
    let error = from_card(&h, "http://127.0.0.1:1").await.unwrap_err();
    assert!(error.contains("server changed"), "{error}");
    assert!(h.mock.lock().unwrap().events.is_empty());
    // The reply must carry this routine's receipt, and the draft must be a new routine here.
    let server = h.core.server_url();
    let plain = h
        .core
        .routine_from_card(
            &server,
            card_draft(),
            CHANNEL,
            Some(ROOT),
            "@Agent Approved: create routine \"Check backups\"",
            &recipients(),
            CARD,
        )
        .await;
    assert!(plain.is_err());
    let mut edit = card_draft();
    edit.revision = Some("2".repeat(64));
    assert!(h
        .core
        .routine_from_card(
            &server,
            edit,
            CHANNEL,
            Some(ROOT),
            &card_reply(),
            &recipients(),
            CARD
        )
        .await
        .is_err());
    assert!(h.mock.lock().unwrap().events.is_empty());
}

#[tokio::test]
async fn routine_from_card_made_elsewhere_during_approval_is_not_overwritten() {
    // Concurrent create: device A sees none, waits on authorization; device B
    // creates (and maybe pauses) the routine meanwhile. A's lookup after
    // signing sees it, so A writes nothing and only replies with the receipt.
    let h = harness().await;
    let server = h.core.server_url();
    h.mock.lock().unwrap().routine_states = vec!["none".into(), "live".into()];
    from_card(&h, &server).await.unwrap();
    {
        let m = h.mock.lock().unwrap();
        assert_eq!(m.routine_lookups, 2);
        assert_eq!(
            m.events.len(),
            1,
            "no definition written over B's: {:?}",
            m.log
        );
        assert_eq!(m.events[0].kind.as_u16(), 9);
        assert_eq!(m.events[0].content, card_reply());
    }
    // Deleted meanwhile: nothing written or sent.
    let h = harness().await;
    h.mock.lock().unwrap().routine_states = vec!["none".into(), "deleted".into()];
    assert!(from_card(&h, &server_of(&h)).await.is_err());
    assert!(h.mock.lock().unwrap().events.is_empty());
}

fn server_of(h: &Harness) -> String {
    h.core.server_url()
}

#[tokio::test]
async fn a_drive_video_streams_through_the_loopback_relay() {
    let h = harness().await;
    let link = format!("https://drive.google.com/file/d/{DRIVE_ID}/view");
    let video = h.core.drive_video(ROOT, &link).await.unwrap();
    assert_eq!(video["name"], "Promo.mp4");
    assert_eq!(video["ticket"], TICKET);
    let other = "https://drive.google.com/file/d/1SomeOtherFileNotSharedWithHive/view";
    let refused = h.core.drive_video(ROOT, other).await.unwrap_err();
    assert!(refused.message.contains("not shared"), "{refused:?}");
    assert!(h
        .core
        .drive_video(ROOT, "https://example.com/x")
        .await
        .is_err());

    let Harness {
        core, mock, _dir, ..
    } = h;
    let player = hive_linux_lib::video::start(Arc::new(core)).unwrap();
    let src = player.src(TICKET);
    assert!(src.starts_with("http://127.0.0.1:"), "{src}");
    let http = reqwest::Client::new();

    // A player's range comes back as-is, streamed.
    let r = http
        .get(&src)
        .header("range", "bytes=10-19")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 206);
    assert_eq!(r.headers()["content-range"], "bytes 10-19/100000");
    assert_eq!(r.headers()["content-type"], "video/mp4");
    assert_eq!(r.bytes().await.unwrap().as_ref(), &film()[10..20]);
    let r = http
        .get(&src)
        .header("range", "bytes=99990-")
        .send()
        .await
        .unwrap();
    assert_eq!(r.bytes().await.unwrap().as_ref(), &film()[99_990..]);
    let r = http.get(&src).send().await.unwrap();
    assert_eq!(r.status(), 200);
    assert_eq!(r.bytes().await.unwrap().len(), 100_000);

    // Only /<secret>/<ticket> is relayed; an expired ticket is a 404.
    let port_and_secret = src.strip_suffix(TICKET).unwrap();
    let without_secret = format!("{}{TICKET}", &port_and_secret[..port_and_secret.len() - 33]);
    assert_eq!(
        http.get(&without_secret).send().await.unwrap().status(),
        404
    );
    let expired = format!("{port_and_secret}{}", "0".repeat(64));
    assert_eq!(http.get(&expired).send().await.unwrap().status(), 404);
    assert_eq!(http.post(&src).send().await.unwrap().status(), 405);

    let log = mock.lock().unwrap().log.clone();
    let streams: Vec<_> = log.iter().filter(|l| l.starts_with("stream")).collect();
    assert_eq!(streams.len(), 4, "{log:?}");
    assert!(streams.iter().all(|l| l.ends_with("auth=false")), "{log:?}");
    assert!(streams[0].contains("bytes=10-19"));
}
