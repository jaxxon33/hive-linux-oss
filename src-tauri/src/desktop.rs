//! Pure pieces of the desktop live view: grant JSON the server will accept,
//! and frame replies reduced to what the screen is allowed to show.

use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};

const MAX_JPEG: usize = 4 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopHttp {
    pub status: u16,
    pub body: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopFrame {
    pub status: u16,
    pub reason: Option<String>,
    pub epoch: Option<String>,
    pub gen: Option<u64>,
    pub state: Option<String>,
    pub age_ms: Option<u64>,
    pub display_id: Option<String>,
    pub captured_at: Option<String>,
    pub jpeg_base64: Option<String>,
}

pub fn valid_epoch(epoch: &str) -> bool {
    (1..=64).contains(&epoch.len())
        && epoch
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The worker must be reached directly over HTTPS. No credentials, path,
/// redirect, query or fragment may change where the owner signs.
pub fn control_origin(raw: &str) -> crate::error::Result<String> {
    let url = url::Url::parse(raw).map_err(|_| crate::error::AppError::bad_address())?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(crate::error::AppError::bad_address());
    }
    Ok(url.origin().ascii_serialization())
}

/// `desktopView` / `desktopStop` are JSON booleans. Strings are refused.
pub fn approve_body(code: &str, scope: &str, view: bool, stop: bool) -> Value {
    json!({
        "action": "approve",
        "userCode": code,
        "scope": scope,
        "desktopView": view,
        "desktopStop": stop,
    })
}

pub fn set_desktop_body(id: &str, view: bool, stop: bool) -> Value {
    json!({
        "action": "set-desktop",
        "id": id,
        "desktopView": view,
        "desktopStop": stop,
    })
}

pub fn resume_body(epoch: &str, gen: u64) -> Value {
    json!({"epoch": epoch, "gen": gen})
}

fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

/// A 200 is a picture only when the bytes are a JPEG. Anything else stays empty
/// so the screen cannot treat a status page as the desktop.
pub fn frame_from(status: u16, headers: &[(String, String)], body: &[u8]) -> DesktopFrame {
    let reason = header(headers, "x-desktop-reason").map(str::to_string);
    let epoch = header(headers, "x-desktop-epoch").map(str::to_string);
    let gen = header(headers, "x-desktop-gen").and_then(|v| v.parse().ok());
    let state = header(headers, "x-desktop-state").map(str::to_string);
    let age_ms = header(headers, "x-desktop-frame-age-ms").and_then(|v| v.parse().ok());
    let mime = header(headers, "content-type").unwrap_or("");
    let jpeg = status == 200
        && body.len() >= 2
        && body.len() <= MAX_JPEG
        && body.starts_with(&[0xFF, 0xD8])
        && (mime.is_empty() || mime.to_ascii_lowercase().starts_with("image/jpeg"));
    DesktopFrame {
        status,
        reason,
        epoch,
        gen,
        state,
        age_ms,
        display_id: header(headers, "x-desktop-display").map(str::to_string),
        captured_at: header(headers, "x-desktop-captured-at").map(str::to_string),
        jpeg_base64: jpeg.then(|| base64::engine::general_purpose::STANDARD.encode(body)),
    }
}

pub fn http_body(status: u16, bytes: &[u8]) -> DesktopHttp {
    let body = serde_json::from_slice(bytes).unwrap_or(Value::Null);
    DesktopHttp { status, body }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_control_requires_a_bare_https_origin() {
        assert_eq!(
            control_origin("https://worker.test/").unwrap(),
            "https://worker.test"
        );
        for bad in [
            "http://worker.test",
            "https://u:p@worker.test",
            "https://worker.test/path",
            "https://worker.test/?query",
            "https://worker.test/#fragment",
        ] {
            assert!(control_origin(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn grants_are_booleans_and_resume_gen_is_a_number() {
        let body = approve_body("AB12CD34", "triage", true, false);
        assert!(body["desktopView"].is_boolean());
        assert_eq!(body["desktopStop"], json!(false));
        assert!(body["desktopView"].as_str().is_none());
        let later = set_desktop_body("dev-1", true, true);
        assert_eq!(later["action"], "set-desktop");
        assert!(later["desktopStop"].is_boolean());
        let resume = resume_body("epoch-1", 7);
        assert_eq!(resume["gen"], json!(7));
        assert!(resume["gen"].as_u64().is_some());
        assert!(valid_epoch("epoch-1"));
        assert!(!valid_epoch("bad epoch"));
        assert!(!valid_epoch(""));
    }

    #[test]
    fn only_a_jpeg_becomes_a_picture() {
        let headers = vec![
            ("X-Desktop-Epoch".into(), "epoch-1".into()),
            ("X-Desktop-Gen".into(), "4".into()),
            ("X-Desktop-Display".into(), "display-1".into()),
            (
                "X-Desktop-Captured-At".into(),
                "2026-10-17T00:00:02.000Z".into(),
            ),
            ("X-Desktop-Frame-Age-Ms".into(), "265".into()),
            ("Content-Type".into(), "image/jpeg".into()),
        ];
        let jpeg = frame_from(200, &headers, &[0xFF, 0xD8, 0xFF, 0xD9]);
        assert!(jpeg.jpeg_base64.is_some());
        assert_eq!(jpeg.age_ms, Some(265));
        assert_eq!(jpeg.gen, Some(4));
        assert_eq!(jpeg.display_id.as_deref(), Some("display-1"));
        assert_eq!(
            jpeg.captured_at.as_deref(),
            Some("2026-10-17T00:00:02.000Z")
        );
        let text = frame_from(200, &headers, b"not a jpeg");
        assert!(text.jpeg_base64.is_none());
        let empty = frame_from(
            204,
            &[("X-Desktop-Reason".into(), "no_display".into())],
            b"",
        );
        assert_eq!(empty.reason.as_deref(), Some("no_display"));
        assert!(empty.jpeg_base64.is_none());
    }
}
