//! Google Drive videos linked in a post, played in place.
//!
//! hive-api checks that the thread links the file and hands out a stream path
//! that carries its own short-lived ticket (`/api/triage/drive/stream/<hex>`).
//! The webview still never touches the network: `<video>` loads
//! `hivevideo://localhost/<ticket>` (`http://hivevideo.localhost/<ticket>` on
//! Android), and this module fetches the bytes from hive-api in Rust, one
//! bounded range at a time so a long video is never held in memory.

use crate::core::Core;
use tauri::http::{header, Request, Response, StatusCode};

/// The custom URI scheme `<video>` elements load Drive videos from.
pub const SCHEME: &str = "hivevideo";

/// hive-api's stream path; the ticket follows it.
pub const STREAM_PREFIX: &str = "/api/triage/drive/stream/";

/// Largest piece fetched per request. Players ask again for the rest.
pub const CHUNK: u64 = 2 * 1024 * 1024;

/// A ticket is what hive-api issues: 32 random bytes as hex.
pub fn valid_ticket(ticket: &str) -> bool {
    ticket.len() == 64 && ticket.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The ticket at the end of hive-api's stream path.
pub fn ticket_from_stream(stream: &str) -> Option<&str> {
    stream
        .strip_prefix(STREAM_PREFIX)
        .filter(|t| valid_ticket(t))
}

/// The upstream `Range` for a player's request: a single byte range, at most
/// `CHUNK` long. No range (or one we don't understand) starts at byte 0.
pub fn bounded_range(requested: Option<&str>) -> String {
    let first = |start: u64| format!("bytes={start}-{}", start.saturating_add(CHUNK - 1));
    let Some(spec) = requested
        .map(str::trim)
        .and_then(|v| v.strip_prefix("bytes="))
    else {
        return first(0);
    };
    if spec.contains(',') {
        return first(0);
    }
    let Some((start, end)) = spec.split_once('-') else {
        return first(0);
    };
    let (start, end) = (start.trim(), end.trim());
    if start.is_empty() {
        // `bytes=-N`: the last N bytes (players read the end of an MP4 for its index).
        return match end.parse::<u64>() {
            Ok(n) if n > 0 => format!("bytes=-{}", n.min(CHUNK)),
            _ => first(0),
        };
    }
    let Ok(start) = start.parse::<u64>() else {
        return first(0);
    };
    match end.parse::<u64>() {
        Ok(end) if end >= start => {
            format!("bytes={start}-{}", end.min(start.saturating_add(CHUNK - 1)))
        }
        Ok(_) => first(0),
        Err(_) => first(start),
    }
}

/// What came back from hive-api for one range.
pub struct Piece {
    pub status: u16,
    pub content_type: Option<String>,
    pub content_range: Option<String>,
    pub body: Vec<u8>,
}

fn plain(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(message.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

/// Answer one `hivevideo` request.
pub async fn respond(core: &Core, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    if request.method() != tauri::http::Method::GET {
        return plain(StatusCode::METHOD_NOT_ALLOWED, "GET only");
    }
    let ticket = request.uri().path().trim_start_matches('/');
    if !valid_ticket(ticket) {
        return plain(StatusCode::NOT_FOUND, "no such video");
    }
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());
    let piece = {
        let _connection = core.connection_gate.read().await;
        core.drive_stream(ticket, &bounded_range(range)).await
    };
    let piece = match piece {
        Ok(piece) => piece,
        Err(error) => return plain(StatusCode::BAD_GATEWAY, &error.message),
    };
    if std::env::var_os("HIVE_VIDEO_DEBUG").is_some() {
        eprintln!(
            "hivevideo: asked {range:?} -> {} {} bytes {:?} {:?}",
            piece.status,
            piece.body.len(),
            piece.content_range,
            piece.content_type
        );
    }
    let status = StatusCode::from_u16(piece.status).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut response = Response::builder()
        .status(status)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header("x-content-type-options", "nosniff")
        .header(header::CONTENT_LENGTH, piece.body.len().to_string());
    if let Some(value) = piece.content_type {
        response = response.header(header::CONTENT_TYPE, value);
    }
    if let Some(value) = piece.content_range {
        response = response.header(header::CONTENT_RANGE, value);
    }
    response
        .body(piece.body)
        .unwrap_or_else(|_| plain(StatusCode::BAD_GATEWAY, "could not build the response"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn accepts_hive_api_tickets_only() {
        assert!(valid_ticket(T));
        assert!(!valid_ticket(&T[1..]));
        assert!(!valid_ticket(&format!("{}/", &T[1..])));
        assert!(!valid_ticket("../../api/triage"));
        assert_eq!(ticket_from_stream(&format!("{STREAM_PREFIX}{T}")), Some(T));
        assert_eq!(ticket_from_stream(&format!("/api/triage/media/{T}")), None);
        assert_eq!(ticket_from_stream(&format!("{STREAM_PREFIX}{T}?x=1")), None);
    }

    #[test]
    fn asks_for_one_bounded_range() {
        let max = CHUNK - 1;
        assert_eq!(bounded_range(None), format!("bytes=0-{max}"));
        assert_eq!(bounded_range(Some("bytes=0-")), format!("bytes=0-{max}"));
        assert_eq!(bounded_range(Some("bytes=0-1")), "bytes=0-1");
        assert_eq!(
            bounded_range(Some("bytes=100-")),
            format!("bytes=100-{}", 100 + max)
        );
        assert_eq!(
            bounded_range(Some("bytes=100-99999999")),
            format!("bytes=100-{}", 100 + max)
        );
        assert_eq!(bounded_range(Some("bytes=-500")), "bytes=-500");
        assert_eq!(
            bounded_range(Some("bytes=-99999999")),
            format!("bytes=-{CHUNK}")
        );
        assert_eq!(
            bounded_range(Some("bytes=0-1,5-9")),
            format!("bytes=0-{max}")
        );
        assert_eq!(bounded_range(Some("bytes=9-1")), format!("bytes=0-{max}"));
        assert_eq!(bounded_range(Some("items=0-1")), format!("bytes=0-{max}"));
        assert_eq!(bounded_range(Some("bytes=x-")), format!("bytes=0-{max}"));
    }
}
