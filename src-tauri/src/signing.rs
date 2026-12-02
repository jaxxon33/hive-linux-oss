//! Event signing and NIP-98 headers. Everything that touches a secret key lives
//! in this module and `keystore`; the webview never sees either.

use crate::error::{AppError, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use nostr::{Event, EventBuilder, FromBech32, Keys, Kind, SecretKey, Tag, Timestamp};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub const NIP98_KIND: u16 = 27235;

/// Only accepts NIP-19's checksummed, 32-byte `nsec` form (all lower or all
/// upper case, like the Apple client). Hex keys and `ncryptsec` are refused.
pub fn decode_nsec(input: &str) -> Result<SecretKey> {
    let text = Zeroizing::new(input.trim().to_string());
    if text.as_str() != text.to_lowercase() && text.as_str() != text.to_uppercase() {
        return Err(AppError::invalid_key());
    }
    let lower = Zeroizing::new(text.to_lowercase());
    if lower.len() != 63 || !lower.starts_with("nsec1") {
        return Err(AppError::invalid_key());
    }
    SecretKey::from_bech32(&lower).map_err(|_| AppError::invalid_key())
}

/// Validate an nsec against the configured owner. A wrong key is
/// `wrong_identity`; a malformed one is `invalid_key`.
pub fn keys_for_owner(nsec: &str, owner: &str) -> Result<Keys> {
    let keys = Keys::new(decode_nsec(nsec)?);
    ensure_owner(&keys, owner)?;
    Ok(keys)
}

pub fn ensure_owner(keys: &Keys, owner: &str) -> Result<()> {
    if keys.public_key().to_hex() == owner.to_lowercase() {
        Ok(())
    } else {
        Err(AppError::wrong_identity())
    }
}

pub fn valid_pubkey(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Project creation selects agents; make their bot role explicit on the wire.
pub fn project_member_tags(channel_id: &str, pubkey: &str) -> Vec<Vec<String>> {
    vec![
        vec!["h".into(), channel_id.into()],
        vec!["p".into(), pubkey.into()],
        vec!["role".into(), "bot".into()],
    ]
}

pub fn sign_event(
    keys: &Keys,
    kind: u16,
    tags: &[Vec<String>],
    content: &str,
    at_secs: u64,
) -> Result<Event> {
    let tags = tags
        .iter()
        .map(|t| Tag::parse(t.iter().map(String::as_str)).map_err(|_| AppError::invalid_event()))
        .collect::<Result<Vec<_>>>()?;
    let event = EventBuilder::new(Kind::Custom(kind), content)
        .tags(tags)
        .custom_created_at(Timestamp::from_secs(at_secs))
        .sign_with_keys(keys)
        .map_err(|_| AppError::invalid_event())?;
    // Never hand out an event the relay would reject.
    event.verify().map_err(|_| AppError::invalid_event())?;
    Ok(event)
}

pub fn tags_of(event: &Event) -> Vec<Vec<String>> {
    event.tags.iter().map(|t| t.as_slice().to_vec()).collect()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// The value of `Authorization` for a NIP-98 request: `Nostr <base64(event)>`.
///
/// Tags: `u` (the exact URL requested), `method`, a random `challenge` (so two
/// retries in the same second still have distinct ids; hive-api treats ids as
/// single use) and, when there is a body, `payload` (sha256 hex of the exact
/// bytes sent). Content is empty.
pub fn nip98_header(
    keys: &Keys,
    url: &str,
    method: &str,
    body: Option<&[u8]>,
    now_secs: u64,
) -> Result<String> {
    let event = nip98_event(
        keys,
        url,
        method,
        body,
        now_secs,
        &uuid::Uuid::new_v4().to_string(),
    )?;
    let json = serde_json::to_vec(&event).map_err(|_| AppError::invalid_event())?;
    Ok(format!("Nostr {}", STANDARD.encode(json)))
}

pub fn nip98_event(
    keys: &Keys,
    url: &str,
    method: &str,
    body: Option<&[u8]>,
    now_secs: u64,
    challenge: &str,
) -> Result<Event> {
    let mut tags = vec![
        vec!["u".to_string(), url.to_string()],
        vec!["method".to_string(), method.to_string()],
        vec!["challenge".to_string(), challenge.to_string()],
    ];
    if let Some(body) = body {
        tags.push(vec!["payload".to_string(), sha256_hex(body)]);
    }
    sign_event(keys, NIP98_KIND, &tags, "", now_secs)
}

pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use std::collections::BTreeMap;

    #[derive(Deserialize)]
    struct Vectors {
        nsec: String,
        pubkey: String,
        created_at: u64,
        tags: Vec<Vec<String>>,
        events: BTreeMap<String, Vector>,
    }
    #[derive(Deserialize)]
    struct Vector {
        content: String,
        id: String,
    }

    fn vectors() -> Vectors {
        serde_json::from_str(include_str!("../../tests/vectors/event-ids.json")).unwrap()
    }

    /// Public scalar-3 test key (the same one the Apple tests use).
    fn test_keys() -> Keys {
        keys_for_owner(&vectors().nsec, &vectors().pubkey).unwrap()
    }

    #[test]
    fn project_agent_membership_preserves_bot_role_in_signed_event() {
        let channel = "00000000-0000-0000-0000-000000000001";
        let agent = "ab".repeat(32);
        let event = sign_event(
            &test_keys(),
            9000,
            &project_member_tags(channel, &agent),
            "",
            1_800_000_000,
        )
        .unwrap();
        assert_eq!(event.kind.as_u16(), 9000);
        assert!(event.content.is_empty());
        assert_eq!(
            tags_of(&event),
            vec![
                vec!["h".into(), channel.into()],
                vec!["p".into(), agent],
                vec!["role".into(), "bot".into()]
            ]
        );
        assert!(event.verify().is_ok());
        let decoded: Event = serde_json::from_slice(&serde_json::to_vec(&event).unwrap()).unwrap();
        assert_eq!(tags_of(&decoded), tags_of(&event));
    }

    #[test]
    fn event_ids_match_nostr_tools_for_hard_content() {
        let v = vectors();
        let keys = test_keys();
        assert!(v.events.len() >= 6);
        for (name, vector) in &v.events {
            let event = sign_event(&keys, 9, &v.tags, &vector.content, v.created_at).unwrap();
            assert_eq!(
                event.id.to_hex(),
                vector.id,
                "event id differs for content '{name}'"
            );
            assert_eq!(event.pubkey.to_hex(), v.pubkey);
            assert!(event.verify().is_ok(), "signature invalid for '{name}'");
        }
    }

    #[test]
    fn vectors_cover_control_chars_line_separators_and_emoji() {
        let v = vectors();
        assert!(v.events["control"].content.contains('\u{0}'));
        assert!(v.events["line_separators"].content.contains('\u{2028}'));
        assert!(v.events["emoji"].content.contains('\u{1F41D}'));
    }

    #[test]
    fn signed_event_round_trips_through_json_unchanged() {
        let v = vectors();
        let event = sign_event(
            &test_keys(),
            9,
            &v.tags,
            &v.events["control"].content,
            v.created_at,
        )
        .unwrap();
        let json = serde_json::to_string(&event).unwrap();
        let back: Event = serde_json::from_str(&json).unwrap();
        assert_eq!(back, event);
        assert!(back.verify().is_ok());
        assert_eq!(tags_of(&back), v.tags);
    }

    #[test]
    fn nip98_header_has_url_method_payload_and_verifies() {
        let keys = test_keys();
        let body = br#"{"action":"settle"}"#;
        let url = "https://hive.example.ts.net:3100/api/triage?x=1";
        let header = nip98_header(&keys, url, "POST", Some(body), 1_790_000_000).unwrap();
        let encoded = header.strip_prefix("Nostr ").expect("scheme");
        let event: Event = serde_json::from_slice(&STANDARD.decode(encoded).unwrap()).unwrap();
        assert_eq!(event.kind.as_u16(), 27235);
        assert!(event.verify().is_ok());
        assert_eq!(event.content, "");
        assert_eq!(event.created_at.as_secs(), 1_790_000_000);
        let tags = tags_of(&event);
        let one = |name: &str| {
            let found: Vec<_> = tags.iter().filter(|t| t[0] == name).collect();
            assert_eq!(found.len(), 1, "exactly one {name} tag");
            found[0][1].clone()
        };
        assert_eq!(one("u"), url);
        assert_eq!(one("method"), "POST");
        assert_eq!(one("payload"), sha256_hex(body));
        // Independently computed with coreutils: printf '%s' '{"action":"settle"}' | sha256sum
        assert_eq!(
            one("payload"),
            "bf6b6e694b327d8f08fc62b13b9abc1580e17950a4676b2b0ea85ea5d8155432"
        );
    }

    #[test]
    fn nip98_without_body_has_no_payload_tag() {
        let event = nip98_event(
            &test_keys(),
            "https://h.example/api/auth/devices",
            "GET",
            None,
            1,
            "c",
        )
        .unwrap();
        let tags = tags_of(&event);
        assert!(tags.iter().all(|t| t[0] != "payload"));
        assert!(tags.contains(&vec!["method".to_string(), "GET".to_string()]));
    }

    #[test]
    fn two_headers_in_the_same_second_differ() {
        let keys = test_keys();
        let a = nip98_header(&keys, "https://h/x", "GET", None, 5).unwrap();
        let b = nip98_header(&keys, "https://h/x", "GET", None, 5).unwrap();
        assert_ne!(a, b);
    }

    #[test]
    fn payload_hash_is_the_known_sha256() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn nsec_validation() {
        let v = vectors();
        assert!(decode_nsec(&v.nsec).is_ok());
        assert!(
            decode_nsec(&format!("  {}\n", v.nsec)).is_ok(),
            "whitespace is trimmed"
        );
        assert!(
            decode_nsec(&v.nsec.to_uppercase()).is_ok(),
            "all-uppercase bech32 is valid"
        );
        // Mixed case is refused.
        let mut mixed = v.nsec.clone();
        mixed.replace_range(6..7, "Q");
        assert_eq!(decode_nsec(&mixed).unwrap_err().kind, "invalid_key");
        // Bad checksum.
        let mut bad = v.nsec.clone();
        bad.pop();
        bad.push('q');
        assert_eq!(decode_nsec(&bad).unwrap_err().kind, "invalid_key");
        // Wrong prefix / hex / npub / empty.
        assert_eq!(
            decode_nsec(&"ab".repeat(32)).unwrap_err().kind,
            "invalid_key"
        );
        assert_eq!(decode_nsec("").unwrap_err().kind, "invalid_key");
        assert_eq!(
            decode_nsec("npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqhqpq4c")
                .unwrap_err()
                .kind,
            "invalid_key"
        );
    }

    #[test]
    fn owner_mismatch_is_rejected() {
        let v = vectors();
        let other_owner = "ab".repeat(32);
        assert_eq!(
            keys_for_owner(&v.nsec, &other_owner).unwrap_err().kind,
            "wrong_identity"
        );
        assert!(keys_for_owner(&v.nsec, &v.pubkey).is_ok());
        assert!(
            keys_for_owner(&v.nsec, &v.pubkey.to_uppercase()).is_ok(),
            "owner compare ignores case"
        );
        assert_eq!(
            keys_for_owner("nsec1junk", &v.pubkey).unwrap_err().kind,
            "invalid_key"
        );
    }

    #[test]
    fn pubkey_shape() {
        assert!(valid_pubkey(&"ab".repeat(32)));
        assert!(!valid_pubkey(&"AB".repeat(32)));
        assert!(!valid_pubkey("abc"));
        assert!(!valid_pubkey(&"zz".repeat(32)));
    }
}
