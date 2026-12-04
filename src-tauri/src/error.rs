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
        // reqwest's Display can include the URL; the URL never carries secrets
        // here (auth lives in headers) but strip it anyway.
        Self::network(e.without_url())
    }
}
