//! One error type for every command. The webview gets `{kind, message}`; the
//! message is always safe to show (no key material, tokens or auth headers).

use serde::Serialize;
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppError {
    pub kind: &'static str,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, AppError>;

impl AppError {
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
    pub fn invalid_key() -> Self {
        Self::new("invalid_key", "Enter a valid nsec private key.")
    }
    pub fn wrong_identity() -> Self {
        Self::new(
            "wrong_identity",
            "This key belongs to a different identity.",
        )
    }
    pub fn missing_key() -> Self {
        Self::new("missing_key", "Connect your signing identity in Settings.")
    }
    pub fn no_secret_service(detail: impl fmt::Display) -> Self {
        Self::new(
            "no_secret_service",
            format!(
                "No Secret Service (gnome-keyring or KeePassXC) is available, so the key cannot be stored safely. \
                 Start one and unlock it, then try again. ({detail})"
            ),
        )
    }
    pub fn secret_service_locked(detail: impl fmt::Display) -> Self {
        Self::new(
            "secret_service_locked",
            format!("The Secret Service is locked. Unlock your keyring (log in again, or unlock it in Seahorse/KeePassXC) and try again. ({detail})"),
        )
    }
    pub fn bad_address() -> Self {
        Self::new("bad_address", "The relay address is invalid.")
    }
    pub fn no_server() -> Self {
        Self::new("no_server", "Enter the Hive server address in Settings.")
    }
    pub fn refused(message: impl Into<String>) -> Self {
        Self::new("refused", message)
    }
    pub fn unexpected_response() -> Self {
        Self::new(
            "unexpected_response",
            "The relay did not confirm this message. Your draft is saved.",
        )
    }
    pub fn duplicate_project() -> Self {
        Self::new("duplicate_project", "This project already exists.")
    }
    pub fn invalid_event() -> Self {
        Self::new("invalid_event", "The signed event could not be verified.")
    }
    pub fn network(detail: impl fmt::Display) -> Self {
        Self::new("network", format!("Network error: {detail}"))
    }
    pub fn http(status: u16, message: Option<String>) -> Self {
        // Refused credentials get their own kind, so the app can drop what it
        // saved for this pairing (the saved inbox).
        let kind = if matches!(status, 401 | 403) {
            "auth_rejected"
        } else {
            "http"
        };
        Self::new(kind, message.unwrap_or_else(|| format!("HTTP {status}")))
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid", message)
    }
    pub fn storage(detail: impl fmt::Display) -> Self {
        Self::new("storage", format!("Could not save local state: {detail}"))
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

impl From<reqwest::Error> for AppError {
    fn from(e: reqwest::Error) -> Self {
        // Setting up a phone, this is the first message people meet, so say what
        // to check. Most often the phone's VPN is off.
        const CHECK: &str = "Check this device's connection, and its VPN (such as Tailscale) if the server needs one.";
        if e.is_timeout() {
            return Self::new(
                "network",
                format!("The server took too long to answer. {CHECK}"),
            );
        }
        if e.is_connect() {
            return Self::new(
                "network",
                if names_certificate(&e) {
                    "This device doesn't trust the server's certificate. Check the address, or ask whoever runs the server.".to_string()
                } else {
                    format!("Couldn't reach the server. {CHECK}")
                },
            );
        }
        // reqwest's Display can include the URL; the URL never carries secrets
        // here (auth lives in headers) but strip it anyway.
        Self::network(e.without_url())
    }
}

/// TLS failures arrive as connection errors; only the causes say "certificate".
fn names_certificate(e: &dyn std::error::Error) -> bool {
    std::iter::successors(e.source(), |cause| cause.source())
        .any(|cause| cause.to_string().to_lowercase().contains("certificate"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_unreachable_server_says_what_to_check() {
        // A port that was free a moment ago refuses the connection.
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let error: AppError = reqwest::get(format!("http://127.0.0.1:{port}/private"))
            .await
            .unwrap_err()
            .into();
        assert_eq!(error.kind, "network");
        assert!(error.message.starts_with("Couldn't reach the server."));
        assert!(error.message.contains("Tailscale"));
        assert!(!error.message.contains("private"));
    }

    #[tokio::test]
    async fn a_silent_server_says_it_took_too_long() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let error: AppError = reqwest::Client::new()
            .get(format!("http://{}", listener.local_addr().unwrap()))
            .timeout(std::time::Duration::from_millis(100))
            .send()
            .await
            .unwrap_err()
            .into();
        assert_eq!(error.kind, "network");
        assert!(error.message.starts_with("The server took too long"));
    }

    #[test]
    fn a_certificate_problem_is_found_among_the_causes() {
        let tls = std::io::Error::other("invalid peer certificate: UnknownIssuer");
        assert!(names_certificate(&std::io::Error::other(Wrapped(tls))));
        assert!(!names_certificate(&std::io::Error::other("refused")));
    }

    #[derive(Debug)]
    struct Wrapped(std::io::Error);
    impl fmt::Display for Wrapped {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("client error (Connect)")
        }
    }
    impl std::error::Error for Wrapped {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            Some(&self.0)
        }
    }
}
