//! Signed Blossom uploads. Only verified public descriptors enter a draft.
use crate::{
    error::{AppError, Result},
    publisher::ChatConfig,
    signing,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use nostr::Keys;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

pub const MAX_BYTES: usize = 50 * 1024 * 1024;
pub const MAX_ATTACHMENTS: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Attachment {
    pub name: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
    #[serde(rename = "type")]
    pub mime: String,
}

impl Attachment {
    pub fn tag(&self) -> Vec<String> {
        vec![
            "imeta".into(),
            format!("url {}", self.url),
            format!("m {}", self.mime),
            format!("x {}", self.sha256),
            format!("size {}", self.size),
        ]
    }
    pub fn markdown(&self) -> String {
        // Filename is presentation only; never allow it to inject Markdown.
        let name: String = self
            .name
            .chars()
            .filter(|c| !c.is_control())
            .map(|c| {
                if matches!(c, '[' | ']' | '(' | ')' | '\\' | '!' | '*' | '_' | '`') {
                    ' '
                } else {
                    c
                }
            })
            .collect();
        format!(
            "{}[{}]({})",
            if self.mime.starts_with("image/") {
                "!"
            } else {
                ""
            },
            name,
            self.url
        )
    }
}

pub fn content(text: &str, attachments: &[Attachment]) -> String {
    let mut parts = vec![text.to_string()];
    parts.extend(attachments.iter().map(Attachment::markdown));
    parts
        .into_iter()
        .filter(|s| !s.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

pub async fn upload(
    config: &ChatConfig,
    keys: Keys,
    name: String,
    bytes: Vec<u8>,
) -> Result<Attachment> {
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err(AppError::invalid("Choose a nonempty file up to 50 MB."));
    }
    let mut url = Url::parse(&config.relay_url).map_err(|_| AppError::bad_address())?;
    if url.scheme() == "wss" {
        url.set_scheme("https")
            .map_err(|_| AppError::bad_address())?;
    }
    if url.scheme() == "ws" {
        url.set_scheme("http")
            .map_err(|_| AppError::bad_address())?;
    }
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
    {
        return Err(AppError::bad_address());
    }
    url.set_path(&format!("{}/upload", url.path().trim_end_matches('/')));
    url.set_query(None);
    url.set_fragment(None);
    let hash = hex::encode(Sha256::digest(&bytes));
    let now = signing::now_secs();
    let authority = match url.port() {
        Some(port) => format!("{}:{port}", url.host_str().unwrap()),
        None => url.host_str().unwrap().to_string(),
    };
    let auth = signing::sign_event(
        &keys,
        24242,
        &[
            vec!["t".into(), "upload".into()],
            vec!["x".into(), hash.clone()],
            vec!["expiration".into(), (now + 600).to_string()],
            vec!["server".into(), authority],
        ],
        "Upload file",
        now,
    )?;
    let header = format!(
        "Nostr {}",
        URL_SAFE_NO_PAD.encode(
            serde_json::to_vec(&auth)
                .map_err(|_| AppError::invalid("Couldn't sign the upload."))?
        )
    );
    drop(keys);
    let size = bytes.len() as u64;
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|_| AppError::bad_address())?;
    let response = http
        .put(url)
        .header("Authorization", header)
        .header("X-SHA-256", &hash)
        .header("Content-Type", "application/octet-stream")
        .body(bytes)
        .send()
        .await
        .map_err(|_| {
            AppError::new(
                "upload",
                "Upload failed. Your draft is saved; try the file again.",
            )
        })?;
    if !response.status().is_success() {
        return Err(AppError::new(
            "upload",
            format!(
                "Upload refused (HTTP {}). Your draft is saved.",
                response.status().as_u16()
            ),
        ));
    }
    #[derive(Deserialize)]
    struct Descriptor {
        url: String,
        sha256: String,
        size: u64,
        #[serde(rename = "type")]
        mime: String,
    }
    let descriptor: Descriptor = response
        .json()
        .await
        .map_err(|_| AppError::new("upload", "The relay didn't confirm this file."))?;
    let media = Url::parse(&descriptor.url).map_err(|_| AppError::bad_address())?;
    if descriptor.sha256 != hash
        || descriptor.size != size
        || descriptor.mime.is_empty()
        || media.scheme() != "https"
        || media.host_str() != Some(config.media_host.as_str())
        || !media.path().starts_with(&format!("/media/{hash}."))
        || media.query().is_some()
        || media.fragment().is_some()
        || !media.username().is_empty()
        || media.password().is_some()
    {
        return Err(AppError::new(
            "upload",
            "The relay returned an unexpected file descriptor.",
        ));
    }
    Ok(Attachment {
        name: name.chars().take(200).collect(),
        url: descriptor.url,
        sha256: hash,
        size,
        mime: descriptor.mime,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filenames_cannot_inject_markup_and_attachment_only_content_is_valid() {
        let file = Attachment {
            name: "a](https://evil.test)\n.pdf".into(),
            url: "https://media.test/media/abc.pdf".into(),
            sha256: "a".repeat(64),
            size: 12,
            mime: "application/pdf".into(),
        };
        let text = content("", std::slice::from_ref(&file));
        assert!(text.ends_with("](https://media.test/media/abc.pdf)"));
        assert!(!text.contains("](https://evil.test)"));
        assert_eq!(
            file.tag(),
            vec![
                "imeta",
                "url https://media.test/media/abc.pdf",
                "m application/pdf",
                &format!("x {}", "a".repeat(64)),
                "size 12"
            ]
        );
    }
}
