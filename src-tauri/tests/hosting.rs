//! Protocol fixture: real client signing, secret storage and retry paths. No
//! worker or provider is launched; the LAN acceptance run covers those.
use axum::{
    body::Bytes,
    extract::{OriginalUri, State},
    http::{HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use hive_linux_lib::{
    core::Core,
    keystore::{MemoryStore, Vault},
    signing,
    state::{LocalState, Paths},
};
use nostr::{
    secp256k1::{schnorr::Signature, Message, XOnlyPublicKey, SECP256K1},
    Event,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    str::FromStr,
    sync::{Arc, Mutex},
};

const CHANNEL: &str = "c0ffee00-0000-4000-8000-000000000001";
#[derive(Default)]
struct Fixture {
    warming: bool,
    gate_config: bool,
    status_mode: String,
    member_role: String,
    delay_status: bool,
    status_started: bool,
    origin: String,
    installation: String,
    owner: Option<String>,
    agent: Option<Value>,
    intent: Option<Value>,
    lose_claim: bool,
    lose_create: bool,
    paired: bool,
    member: bool,
    creates: usize,
    requests: Vec<(String, Option<String>)>,
    redirect: Option<String>,
    reject_triage: Option<u16>,
}
type Shared = Arc<Mutex<Fixture>>;
fn reply(code: u16, value: Value) -> Response {
    (StatusCode::from_u16(code).unwrap(), axum::Json(value)).into_response()
}
fn signer(f: &Fixture, headers: &HeaderMap, method: &Method, path: &str, bytes: &[u8]) -> String {
    assert!(headers.get("cookie").is_none());
    let auth = headers
        .get("authorization")
        .unwrap()
        .to_str()
        .unwrap()
        .strip_prefix("Nostr ")
        .unwrap();
    let event: Event = serde_json::from_slice(&STANDARD.decode(auth).unwrap()).unwrap();
    event.verify().unwrap();
    assert_eq!(event.kind.as_u16(), 27235);
    let tags = signing::tags_of(&event);
    assert!(tags.contains(&vec!["u".into(), format!("{}{path}", f.origin)]));
    assert!(tags.contains(&vec!["method".into(), method.to_string()]));
    if !bytes.is_empty() {
        assert!(tags.contains(&vec!["payload".into(), signing::sha256_hex(bytes)]));
    }
    let public = event.pubkey.to_hex();
    if let Some(owner) = &f.owner {
        assert_eq!(owner, &public);
    }
    public
}
async fn handle(
    State(shared): State<Shared>,
    OriginalUri(uri): OriginalUri,
    method: Method,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    let path = uri.path();
    if path == "/api/auth/device" && method == Method::GET {
        let (paired, delay) = {
            let mut f = shared.lock().unwrap();
            f.status_started = true;
            if f.warming {
                f.warming = false;
                return reply(
                    404,
                    json!({"error":"temporary claim process still restarting"}),
                );
            }
            let paired = f.paired
                && headers
                    .get("authorization")
                    .is_some_and(|v| v == "Device fixture-token");
            (paired, f.delay_status)
        };
        if delay {
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
        return reply(
            200,
            json!({"paired":paired,"scope":if paired {Some("triage")}else{None},"label":"fixture"}),
        );
    }
    let mut f = shared.lock().unwrap();
    f.requests.push((
        path.into(),
        headers
            .get("authorization")
            .map(|v| v.to_str().unwrap().into()),
    ));
    if path == "/api/setup/status" {
        assert!(
            headers.get("authorization").is_none(),
            "handshake is anonymous"
        );
        if f.status_mode == "404" {
            return reply(404, json!({"error":"older API"}));
        }
        if f.status_mode == "config" {
            return reply(
                200,
                json!({"claimed":true,"ownerSource":"config","installPubkey":null,"owner":"ab".repeat(32),"version":{"version":"1","commit":"fixture"},"capabilities":{"bootstrap":["setup-status-v1"],"hosted":{"available":false}}}),
            );
        }
        return reply(
            200,
            json!({"claimed":f.owner.is_some(), "installPubkey":f.installation, "owner":f.owner, "release":"fixture", "version":{"version":"1","commit":"fixture"}, "capabilities":{"bootstrap":["setup-status-v1","device-pairing-v1"], "hosted":{"available":true,"capabilities":["agent-create-request-id-v1"],"providerKinds":["openai-compatible"]}}}),
        );
    }
    if path == "/api/setup/claim" {
        let public = signer(&f, &headers, &method, path, &bytes);
        assert_eq!(
            serde_json::from_slice::<Value>(&bytes).unwrap()["code"],
            "fixture-code"
        );
        f.owner = Some(public.clone());
        f.warming = true;
        if f.lose_claim {
            f.lose_claim = false;
            return reply(503, json!({"error":"lost claim receipt"}));
        }
        return reply(200, json!({"ok":true,"owner":public}));
    }
    if path == "/api/chat/config" {
        if f.gate_config
            && !headers
                .get("authorization")
                .is_some_and(|v| v == "Device fixture-token")
        {
            return reply(401, json!({"error":"sign in or pair this device"}));
        }
        return reply(
            200,
            json!({"ownerPubkey":f.owner,"relayUrl":f.origin,"nip98EventsUrl":format!("{}/events",f.origin),"mediaHost":"fixture.invalid"}),
        );
    }
    if path == "/api/auth/device" {
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        return if body["action"] == "start" {
            reply(
                200,
                json!({"userCode":"FIXTCODE","deviceCode":"fixture-device","expiresAt":"2099-01-01"}),
            )
        } else if f.paired {
            reply(
                200,
                json!({"status":"approved","scope":"triage","token":"fixture-token","label":"fixture"}),
            )
        } else {
            reply(200, json!({"status":"pending"}))
        };
    }
    if path == "/api/auth/devices" {
        signer(&f, &headers, &method, path, &bytes);
        f.paired = true;
        return reply(200, json!({"approved":true}));
    }
    if matches!(path, "/api/desktop" | "/api/displays") {
        assert_eq!(headers["authorization"], "Device fixture-token");
        return reply(200, json!({}));
    }
    if path == "/api/triage" {
        if let Some(code) = f.reject_triage {
            return reply(code, json!({}));
        }
        if let Some(target) = &f.redirect {
            return (StatusCode::FOUND, [("Location", target.clone())]).into_response();
        }
        return reply(200, json!({"channels":[],"threads":[]}));
    }
    if path == format!("/api/channels/{CHANNEL}/members") {
        let mut members = vec![json!({"pubkey":f.owner,"role":"owner","label":"Owner"})];
        if f.member {
            members.push(json!({"pubkey":"cd".repeat(32),"role":if f.member_role.is_empty() {"bot"} else {&f.member_role},"label":"Fixture agent"}));
        }
        return reply(200, json!({"members":members}));
    }
    if path == "/events" {
        signer(&f, &headers, &method, path, &bytes);
        let event: Event = serde_json::from_slice(&bytes).unwrap();
        event.verify().unwrap();
        if event.kind.as_u16() == 9000 {
            assert!(signing::tags_of(&event).contains(&vec!["role".into(), "bot".into()]));
            f.member = true;
            f.member_role = "bot".into();
        }
        return reply(200, json!({"accepted":true,"event_id":event.id.to_hex()}));
    }
    if path.starts_with("/api/hosted/") {
        signer(&f, &headers, &method, path, &bytes);
        if path == "/api/hosted/agents" && method == Method::POST {
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            if let Some(previous) = &f.intent {
                if previous != &body {
                    return reply(409, json!({"error":"intent conflict"}));
                }
            } else {
                f.intent = Some(body.clone());
                f.creates += 1;
                f.agent = Some(
                    json!({"id":"fixture-agent","pubkey":"cd".repeat(32),"name":body["name"],"state":"awaiting_authorization","providerId":body["providerId"],"model":body["model"]}),
                );
            }
            if f.lose_create {
                f.lose_create = false;
                return reply(503, json!({"error":"lost create receipt"}));
            }
            return reply(200, f.agent.clone().unwrap());
        }
        if path.ends_with("/authorize") {
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            let tag: Vec<String> = serde_json::from_str(body["authTag"].as_str().unwrap()).unwrap();
            assert_eq!(tag[0], "auth");
            assert_eq!(Some(&tag[1]), f.owner.as_ref());
            assert!(tag[2].is_empty());
            let hash: [u8; 32] =
                Sha256::digest(format!("nostr:agent-auth:{}:", "cd".repeat(32)).as_bytes()).into();
            SECP256K1
                .verify_schnorr(
                    &Signature::from_str(&tag[3]).unwrap(),
                    &Message::from_digest(hash),
                    &XOnlyPublicKey::from_str(&tag[1]).unwrap(),
                )
                .unwrap();
            f.agent.as_mut().unwrap()["state"] = json!("running");
        } else if path.ends_with("/stop") {
            f.agent.as_mut().unwrap()["state"] = json!("stopped");
        } else if path.ends_with("/start") {
            f.agent.as_mut().unwrap()["state"] = json!("running");
        }
        return reply(200, f.agent.clone().unwrap_or(json!({})));
    }
    reply(404, json!({"error":"fixture path missing"}))
}
async fn server() -> (Shared, String) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let f = Arc::new(Mutex::new(Fixture {
        origin: origin.clone(),
        installation: "ab".repeat(32),
        gate_config: true,
        ..Default::default()
    }));
    let app = Router::new().fallback(any(handle)).with_state(f.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (f, origin)
}
fn core(dir: &tempfile::TempDir) -> Core {
    Core::new(
        LocalState::load(&Paths {
            config_dir: dir.path().join("config"),
            data_dir: dir.path().join("data"),
        }),
        Vault::new(Arc::new(MemoryStore::default())),
    )
}

#[tokio::test]
async fn first_owner_and_agent_resume_after_lost_receipts_with_real_signatures() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    let owner = c.setup_generate().await.unwrap().pubkey.unwrap();
    assert_eq!(
        c.setup_generate().await.unwrap().pubkey.as_deref(),
        Some(owner.as_str())
    );
    let recovery = c.setup_recovery().await.unwrap();
    assert!(signing::keys_for_owner(&recovery, &owner).is_ok());
    drop(recovery);
    f.lock().unwrap().lose_claim = true;
    assert!(c.setup_claim("fixture-code").await.is_err());
    c.setup_claim("fixture-code").await.unwrap();
    assert_eq!(f.lock().unwrap().owner.as_deref(), Some(owner.as_str()));
    let intent = json!({"requestId":uuid::Uuid::new_v4().to_string(),"name":"Fixture","instructions":"Reply briefly","providerId":"fixture","model":"fixture-model"});
    f.lock().unwrap().lose_create = true;
    assert!(c
        .hosted_request("POST", "agents", Some(intent.clone()))
        .await
        .is_err());
    c.hosted_request("POST", "agents", Some(intent))
        .await
        .unwrap();
    assert_eq!(f.lock().unwrap().creates, 1);
    let authorized = c.hosted_authorize("fixture-agent").await.unwrap();
    assert_eq!(authorized["state"], "running");
    c.hosted_add_to_project("fixture-agent", CHANNEL)
        .await
        .unwrap();
    assert!(f.lock().unwrap().member);
    assert_eq!(
        c.hosted_request("POST", "agents/fixture-agent/stop", Some(json!({})))
            .await
            .unwrap()["state"],
        "stopped"
    );
    assert_eq!(
        c.hosted_request("POST", "agents/fixture-agent/start", Some(json!({})))
            .await
            .unwrap()["state"],
        "running"
    );
}

#[tokio::test]
async fn replacement_identity_and_redirects_never_receive_saved_credentials() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    c.setup_generate().await.unwrap();
    c.setup_claim("fixture-code").await.unwrap();
    let before = f.lock().unwrap().requests.len();
    f.lock().unwrap().installation = "ef".repeat(32);
    assert_eq!(c.triage().await.unwrap_err().kind, "server_identity");
    assert!(f.lock().unwrap().requests[before..]
        .iter()
        .all(|(path, auth)| path == "/api/setup/status" && auth.is_none()));
    f.lock().unwrap().installation = "ab".repeat(32);
    let (sink, target) = server().await;
    f.lock().unwrap().redirect = Some(format!("{target}/stolen"));
    assert!(c.triage().await.is_err());
    assert!(sink.lock().unwrap().requests.is_empty());
    c.connect_server(&target).await.unwrap();
    assert!(!c.signing_status().saved);
    c.triage().await.unwrap();
    assert!(sink
        .lock()
        .unwrap()
        .requests
        .iter()
        .all(|(_, auth)| auth.is_none()));
}

#[tokio::test]
async fn provider_credentials_in_urls_are_refused_before_network_access() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    let before = f.lock().unwrap().requests.len();
    for base in [
        "https://user:public-test-value@provider.example/v1",
        "https://provider.example/v1?key=public-test-value",
        "https://provider.example/v1#secret",
        "http://provider.example/v1",
    ] {
        let body = json!({"kind":"openai-compatible","baseUrl":base,"apiKey":"public-test-value","createOnly":true});
        assert_eq!(
            c.hosted_request("PUT", "providers/new", Some(body))
                .await
                .unwrap_err()
                .kind,
            "invalid"
        );
    }
    assert_eq!(f.lock().unwrap().requests.len(), before);
}

#[tokio::test]
async fn subscriptions_carry_no_key_and_need_a_server_that_offers_them() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    let before = f.lock().unwrap().requests.len();
    // A key or an address on a subscription is refused before any request.
    for body in [
        json!({"kind":"claude-subscription","apiKey":"public-test-value","createOnly":true}),
        json!({"kind":"grok-subscription","baseUrl":"https://provider.example/v1","createOnly":true}),
    ] {
        assert_eq!(
            c.hosted_request("PUT", "providers/claude", Some(body))
                .await
                .unwrap_err()
                .kind,
            "invalid"
        );
    }
    assert_eq!(f.lock().unwrap().requests.len(), before);
    // This fixture server offers neither subscriptions nor sign-in checks.
    let plain = json!({"kind":"claude-subscription","createOnly":true});
    let refused = c
        .hosted_request("PUT", "providers/claude", Some(plain))
        .await
        .unwrap_err();
    assert_eq!(refused.kind, "server_version");
    let refused = c
        .hosted_request("POST", "providers/claude/check", Some(json!({})))
        .await
        .unwrap_err();
    assert_eq!(refused.kind, "server_version");
    for (method, path) in [
        ("GET", "providers/claude/check"),
        ("POST", "providers/claude/start"),
        ("POST", "providers//check"),
    ] {
        assert_eq!(
            c.hosted_request(method, path, None).await.unwrap_err().kind,
            "invalid",
            "{method} {path}"
        );
    }
}

#[tokio::test]
async fn an_old_unpaired_read_cannot_erase_a_newly_approved_token() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = Arc::new(core(&dir));
    c.connect_server(&origin).await.unwrap();
    c.setup_generate().await.unwrap();
    c.setup_claim("fixture-code").await.unwrap();
    c.unpair_local().await.unwrap();
    f.lock().unwrap().delay_status = true;
    let reader = c.clone();
    let pending = tokio::spawn(async move { reader.device_status().await });
    for _ in 0..100 {
        if f.lock().unwrap().status_started {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(1)).await;
    }
    assert!(f.lock().unwrap().status_started);
    c.pairing_poll("fixture-device").await.unwrap();
    assert_eq!(
        pending.await.unwrap().unwrap_err().kind,
        "stale_credentials"
    );
    f.lock().unwrap().delay_status = false;
    assert_eq!(c.device_status().await.unwrap()["paired"], true);
}

#[tokio::test]
async fn private_deployments_and_older_servers_connect_without_bootstrap() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    f.lock().unwrap().status_mode = "404".into();
    c.connect_server(&origin).await.unwrap();
    c.triage().await.unwrap();
    f.lock().unwrap().status_mode = "config".into();
    c.connect_server(&origin).await.unwrap();
    c.triage().await.unwrap();
    assert!(c.setup_generate().await.is_err());
    f.lock().unwrap().status_mode = "404".into();
    assert!(
        c.connect_server(&origin).await.is_err(),
        "a pin cannot be downgraded to no handshake"
    );
}
#[tokio::test]
async fn replacement_requires_exact_review_and_clears_only_that_origins_access() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    c.setup_generate().await.unwrap();
    c.setup_claim("fixture-code").await.unwrap();
    let old = c.setup_status().await.unwrap();
    f.lock().unwrap().installation = "ef".repeat(32);
    assert!(c.trust_replacement(&origin, old).await.is_err());
    assert!(c.signing_status().saved);
    let reviewed = c.review_server(&origin).await.unwrap();
    assert_ne!(
        reviewed["previous"]["installPubkey"],
        reviewed["current"]["installPubkey"]
    );
    c.trust_replacement(&origin, reviewed["current"].clone())
        .await
        .unwrap();
    assert!(!c.signing_status().saved);
    assert_eq!(c.device_status().await.unwrap()["paired"], false);
    let before = f.lock().unwrap().requests.len();
    c.triage().await.unwrap();
    assert!(f.lock().unwrap().requests[before..]
        .iter()
        .all(|(_, auth)| auth.is_none()));
}
#[tokio::test]
async fn hosted_access_promotes_an_existing_plain_member_to_bot() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    c.setup_generate().await.unwrap();
    c.setup_claim("fixture-code").await.unwrap();
    let intent = json!({"requestId":uuid::Uuid::new_v4().to_string(),"name":"Fixture","providerId":"fixture","model":"fixture"});
    c.hosted_request("POST", "agents", Some(intent))
        .await
        .unwrap();
    {
        let mut state = f.lock().unwrap();
        state.member = true;
        state.member_role = "member".into();
    }
    c.hosted_add_to_project("fixture-agent", CHANNEL)
        .await
        .unwrap();
    assert_eq!(f.lock().unwrap().member_role, "bot");
}

#[tokio::test]
async fn established_owner_import_and_self_pair_need_no_prior_device_token() {
    let (f, origin) = server().await;
    let recovery = "nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqps52s3re";
    let owner = nostr::Keys::new(signing::decode_nsec(recovery).unwrap())
        .public_key()
        .to_hex();
    f.lock().unwrap().owner = Some(owner);
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    c.signing_save(zeroize::Zeroizing::new(recovery.into()))
        .await
        .unwrap();
    c.setup_pair_owner().await.unwrap();
    assert_eq!(c.device_status().await.unwrap()["paired"], true);
    assert!(c.chat_config().await.is_ok());
}

fn status_checks(f: &Shared) -> usize {
    f.lock()
        .unwrap()
        .requests
        .iter()
        .filter(|(p, _)| p == "/api/setup/status")
        .count()
}

#[tokio::test]
async fn repeated_polls_share_one_handshake() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    c.vault
        .for_server(&origin, false)
        .save_device_token("fixture-token")
        .await
        .unwrap();
    let before = status_checks(&f);
    for _ in 0..10 {
        assert_eq!(c.desktop_status().await.unwrap().status, 200);
        assert_eq!(c.displays_list().await.unwrap()["status"], 200);
        if std::env::var_os("HIVE_TEST_REAL_POLL_INTERVAL").is_some() {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    }
    assert_eq!(status_checks(&f), before + 1);
}

#[tokio::test]
async fn concurrent_polls_share_one_handshake() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    let before = status_checks(&f);
    let (a, b, d) = tokio::join!(c.triage(), c.triage(), c.triage());
    a.unwrap();
    b.unwrap();
    d.unwrap();
    assert_eq!(status_checks(&f), before + 1);
}

#[tokio::test]
async fn rejection_invalidates_before_sending_any_more_credentials() {
    for status in [401, 403] {
        let (f, origin) = server().await;
        let dir = tempfile::tempdir().unwrap();
        let c = core(&dir);
        c.connect_server(&origin).await.unwrap();
        c.setup_generate().await.unwrap();
        c.setup_claim("fixture-code").await.unwrap();
        c.triage().await.unwrap();
        f.lock().unwrap().reject_triage = Some(status);
        assert!(c.triage().await.is_err());
        f.lock().unwrap().installation = "ef".repeat(32);
        let before = f.lock().unwrap().requests.len();
        assert_eq!(c.triage().await.unwrap_err().kind, "server_identity");
        let requests = &f.lock().unwrap().requests[before..];
        assert_eq!(requests, &[("/api/setup/status".into(), None)]);
    }
}

#[tokio::test]
async fn trust_expires() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir).with_trust_ttl(std::time::Duration::from_millis(50));
    c.connect_server(&origin).await.unwrap();
    c.triage().await.unwrap();
    let before = status_checks(&f);
    tokio::time::sleep(std::time::Duration::from_millis(75)).await;
    c.triage().await.unwrap();
    assert_eq!(status_checks(&f), before + 1);
}

#[tokio::test]
async fn unpair_and_server_switch_discard_trust() {
    let (f, origin) = server().await;
    let (_, other) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    c.triage().await.unwrap();
    let before = status_checks(&f);
    c.unpair_local().await.unwrap();
    c.triage().await.unwrap();
    c.set_server_url(&other).unwrap();
    c.set_server_url(&origin).unwrap();
    c.triage().await.unwrap();
    assert_eq!(status_checks(&f), before + 2);
}

#[tokio::test]
async fn missing_handshake_after_invalidation_is_never_cached_as_legacy() {
    let (f, origin) = server().await;
    let dir = tempfile::tempdir().unwrap();
    let c = core(&dir);
    c.connect_server(&origin).await.unwrap();
    c.triage().await.unwrap();
    c.signing_remove().await.unwrap();
    f.lock().unwrap().status_mode = "404".into();
    let before = status_checks(&f);
    for _ in 0..2 {
        assert_eq!(c.triage().await.unwrap_err().kind, "setup_http");
    }
    assert_eq!(status_checks(&f), before + 2);
}
