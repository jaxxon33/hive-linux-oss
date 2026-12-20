//! Google Drive videos linked in a post, played in place.
//!
//! hive-api checks that the thread links the file and hands out a stream path
//! that carries its own short-lived ticket (`/api/triage/drive/stream/<hex>`).
//! The webview never gets the server address or makes requests of its own:
//! its `<video>` loads a local address and Rust fetches the bytes.
//!
//! - **Desktop**: WebKitGTK plays media through GStreamer, which only fetches
//!   http(s) URLs, so a custom URI scheme cannot carry video. A small HTTP
//!   server on 127.0.0.1 (random port, random secret in every path) relays
//!   `GET /<secret>/<ticket>` with the player's `Range` to hive-api, streaming.
//! - **Android**: the WebView's player loads custom schemes, so
//!   `http://hivevideo.localhost/<ticket>` is answered in Rust, one bounded
//!   range at a time (scheme responses are buffered, not streamed).

use crate::core::Core;
use std::sync::Arc;
use tauri::http::{header, Request, Response, StatusCode};

/// The custom URI scheme the Android player loads Drive videos from.
pub const SCHEME: &str = "hivevideo";

/// hive-api's stream path; the ticket follows it.
pub const STREAM_PREFIX: &str = "/api/triage/drive/stream/";

/// Largest piece one Android scheme request fetches. Players ask again for the rest.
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

/// A single `bytes=a-b` range (either end may be open), as hive-api accepts.
pub fn single_range(value: &str) -> bool {
    let Some((from, to)) = value.strip_prefix("bytes=").and_then(|v| v.split_once('-')) else {
        return false;
    };
    let digits = |s: &str| s.len() <= 19 && s.bytes().all(|b| b.is_ascii_digit());
    digits(from) && digits(to) && !(from.is_empty() && to.is_empty())
}

/// Where `<video>` loads a ticket from on this device.
pub struct Player {
    base: String,
}

impl Player {
    pub fn src(&self, ticket: &str) -> String {
        format!("{}/{ticket}", self.base)
    }
}

/// Get the player ready: on desktop, start the loopback relay.
pub fn start(core: Arc<Core>) -> std::io::Result<Player> {
    #[cfg(target_os = "android")]
    {
        let _ = core;
        Ok(Player {
            base: format!("http://{SCHEME}.localhost"),
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        loopback::start(core)
    }
}

// ---- Android: the hivevideo scheme ----------------------------------------

/// The upstream `Range` for a player's request: a single byte range, at most
/// `CHUNK` long. No range (or one we don't understand) starts at byte 0.
pub fn bounded_range(requested: Option<&str>) -> String {
    let first = |start: u64| format!("bytes={start}-{}", start.saturating_add(CHUNK - 1));
    let Some(spec) = requested
        .map(str::trim)
        .filter(|v| single_range(v))
        .and_then(|v| v.strip_prefix("bytes="))
    else {
        return first(0);
    };
    let (start, end) = spec.split_once('-').unwrap_or((spec, ""));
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

/// Answer one `hivevideo` scheme request (Android).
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

// ---- Desktop: the loopback relay -------------------------------------------

/// The parts of a player's request the relay reads.
#[derive(Debug, PartialEq, Eq)]
pub struct Head {
    pub method: String,
    pub path: String,
    pub range: Option<String>,
}

/// Parse an HTTP/1.x request head (request line and headers, no body).
pub fn parse_head(head: &str) -> Option<Head> {
    let mut lines = head.split("\r\n");
    let mut request = lines.next()?.split(' ');
    let (method, path, version) = (request.next()?, request.next()?, request.next()?);
    if request.next().is_some() || !version.starts_with("HTTP/1.") {
        return None;
    }
    let range = lines
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case("range"))
        .map(|(_, value)| value.trim().to_owned());
    Some(Head {
        method: method.to_owned(),
        path: path.to_owned(),
        range,
    })
}

/// The ticket in a relay path `/<secret>/<ticket>`.
pub fn relay_ticket<'a>(path: &'a str, secret: &str) -> Option<&'a str> {
    path.strip_prefix('/')?
        .strip_prefix(secret)?
        .strip_prefix('/')
        .filter(|t| valid_ticket(t))
}

#[cfg(not(target_os = "android"))]
mod loopback {
    use super::{parse_head, relay_ticket, single_range, Player};
    use crate::core::Core;
    use std::sync::Arc;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    const MAX_HEAD: usize = 16 * 1024;

    pub fn start(core: Arc<Core>) -> std::io::Result<Player> {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let secret = hex::encode(rand::random::<[u8; 16]>());
        // No overall timeout: a range can be a whole film. Stalls still end.
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(60))
            .user_agent(concat!("hive-linux/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(std::io::Error::other)?;
        let base = format!("http://127.0.0.1:{port}/{secret}");
        tauri::async_runtime::spawn(async move {
            let Ok(listener) = TcpListener::from_std(listener) else {
                return;
            };
            loop {
                let Ok((socket, _)) = listener.accept().await else {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                };
                let (core, client, secret) = (core.clone(), client.clone(), secret.clone());
                tokio::spawn(async move {
                    let _ = relay(socket, &core, &client, &secret).await;
                });
            }
        });
        Ok(Player { base })
    }

    async fn read_head(socket: &mut TcpStream) -> std::io::Result<Option<String>> {
        let mut head = Vec::new();
        let mut buf = [0u8; 2048];
        while !head.windows(4).any(|w| w == b"\r\n\r\n") {
            if head.len() > MAX_HEAD {
                return Ok(None);
            }
            let n = socket.read(&mut buf).await?;
            if n == 0 {
                return Ok(None);
            }
            head.extend_from_slice(&buf[..n]);
        }
        Ok(String::from_utf8(head).ok())
    }

    async fn reply(socket: &mut TcpStream, status: u16, message: &str) -> std::io::Result<()> {
        let reason = reqwest::StatusCode::from_u16(status)
            .ok()
            .and_then(|s| s.canonical_reason())
            .unwrap_or("Error");
        let response = format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{message}",
            message.len()
        );
        socket.write_all(response.as_bytes()).await?;
        socket.shutdown().await
    }

    async fn relay(
        mut socket: TcpStream,
        core: &Core,
        client: &reqwest::Client,
        secret: &str,
    ) -> std::io::Result<()> {
        let head = tokio::time::timeout(Duration::from_secs(10), read_head(&mut socket)).await;
        let Some(head) = head
            .ok()
            .transpose()?
            .flatten()
            .as_deref()
            .and_then(parse_head)
        else {
            return reply(&mut socket, 400, "bad request").await;
        };
        if head.method != "GET" && head.method != "HEAD" {
            return reply(&mut socket, 405, "GET only").await;
        }
        let Some(ticket) = relay_ticket(&head.path, secret) else {
            return reply(&mut socket, 404, "no such video").await;
        };
        let url = match core.drive_stream_url(ticket) {
            Ok(url) => url,
            Err(error) => return reply(&mut socket, 502, &error.message).await,
        };
        let mut request = client.get(url);
        if let Some(range) = head.range.as_deref().filter(|r| single_range(r)) {
            request = request.header(reqwest::header::RANGE, range);
        }
        let mut upstream = match request.send().await {
            Ok(response) => response,
            Err(_) => return reply(&mut socket, 502, "could not reach the Hive server").await,
        };
        let status = upstream.status();
        match status.as_u16() {
            200 | 206 | 416 => {}
            404 => return reply(&mut socket, 404, "this video link has expired").await,
            other => {
                return reply(
                    &mut socket,
                    502,
                    &format!("the Hive server answered {other}"),
                )
                .await
            }
        }
        let mut out = format!(
            "HTTP/1.1 {} {}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n",
            status.as_u16(),
            status.canonical_reason().unwrap_or("OK")
        );
        for name in [
            reqwest::header::CONTENT_TYPE,
            reqwest::header::CONTENT_LENGTH,
            reqwest::header::CONTENT_RANGE,
        ] {
            if let Some(value) = upstream.headers().get(&name).and_then(|v| v.to_str().ok()) {
                out.push_str(&format!("{name}: {value}\r\n"));
            }
        }
        out.push_str("\r\n");
        socket.write_all(out.as_bytes()).await?;
        if head.method == "GET" {
            while let Some(chunk) = upstream.chunk().await.map_err(std::io::Error::other)? {
                socket.write_all(&chunk).await?;
            }
        }
        socket.shutdown().await
    }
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
    fn passes_on_single_ranges_only() {
        for ok in ["bytes=0-1", "bytes=500-", "bytes=-500"] {
            assert!(single_range(ok), "{ok}");
        }
        for bad in [
            "bytes=-",
            "bytes=0-1,5-9",
            "items=0-1",
            "bytes=a-b",
            "bytes=0",
        ] {
            assert!(!single_range(bad), "{bad}");
        }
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
        for bad in ["bytes=0-1,5-9", "bytes=9-1", "items=0-1", "bytes=x-"] {
            assert_eq!(bounded_range(Some(bad)), format!("bytes=0-{max}"), "{bad}");
        }
    }

    #[test]
    fn reads_the_request_line_and_range() {
        let head =
            "GET /s/t HTTP/1.1\r\nHost: 127.0.0.1:9\r\nrange: bytes=5-\r\nAccept: */*\r\n\r\n";
        assert_eq!(
            parse_head(head),
            Some(Head {
                method: "GET".into(),
                path: "/s/t".into(),
                range: Some("bytes=5-".into())
            })
        );
        assert_eq!(parse_head("GET /s/t\r\n\r\n"), None);
        assert_eq!(parse_head("GET /s/t SPDY/3\r\n\r\n"), None);
        assert_eq!(parse_head("GET / x HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_head("HEAD /x HTTP/1.0\r\n\r\n").unwrap().range, None);
    }

    #[test]
    fn relays_only_secret_ticket_paths() {
        let secret = "abc123";
        assert_eq!(relay_ticket(&format!("/{secret}/{T}"), secret), Some(T));
        assert_eq!(relay_ticket(&format!("/{T}"), secret), None);
        assert_eq!(relay_ticket(&format!("/wrong/{T}"), secret), None);
        assert_eq!(relay_ticket(&format!("/{secret}{T}"), secret), None);
        assert_eq!(relay_ticket(&format!("/{secret}/{T}?a=1"), secret), None);
        assert_eq!(relay_ticket(&format!("/{secret}/../{T}"), secret), None);
    }
}
