//! Secret storage. The nsec lives only in the Linux Secret Service (gnome-keyring,
//! KeePassXC, ...) via the `keyring` crate. There is deliberately no file or
//! environment fallback: without a Secret Service the key is refused.

use crate::error::{AppError, Result};
use crate::signing;
use nostr::Keys;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

// Keeps the pre-rename name (the app was hive-desktop until 2026-10-11) so the
// key already saved in the Secret Service is still found.
pub const SERVICE: &str = "au.net.x.hive-desktop";
pub const ACCOUNT_NSEC: &str = "owner-signing-key";
pub const ACCOUNT_DEVICE_TOKEN: &str = "device-token";

pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>>;
    fn set(&self, account: &str, secret: &str) -> Result<()>;
    fn delete(&self, account: &str) -> Result<()>;
}

/// The real store: freedesktop Secret Service over D-Bus.
pub struct SecretServiceStore;

impl SecretServiceStore {
    fn entry(account: &str) -> Result<keyring::Entry> {
        keyring::Entry::new(SERVICE, account).map_err(map_err)
    }
}

fn map_err(e: keyring::Error) -> AppError {
    // A reachable but locked collection needs a different instruction.
    if matches!(
        &e,
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_)
    ) && e.to_string().to_lowercase().contains("locked")
    {
        return AppError::secret_service_locked(&e);
    }
    match e {
        // Anything that means "there is nobody to keep the secret" is the
        // actionable case: the user has to start/unlock a keyring.
        keyring::Error::NoStorageAccess(inner) => AppError::no_secret_service(inner),
        keyring::Error::PlatformFailure(inner) => AppError::no_secret_service(inner),
        other => AppError::new("keyring", format!("Secret Service error: {other}")),
    }
}

impl SecretStore for SecretServiceStore {
    fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>> {
        match Self::entry(account)?.get_password() {
            Ok(secret) => Ok(Some(Zeroizing::new(secret))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(map_err(e)),
        }
    }
    fn set(&self, account: &str, secret: &str) -> Result<()> {
        Self::entry(account)?.set_password(secret).map_err(map_err)
    }
    fn delete(&self, account: &str) -> Result<()> {
        match Self::entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(map_err(e)),
        }
    }
}

/// In-memory store for tests. Can simulate a missing Secret Service.
#[derive(Default)]
pub struct MemoryStore {
    items: Mutex<HashMap<String, String>>,
    unavailable: bool,
}

impl MemoryStore {
    pub fn unavailable() -> Self {
        Self {
            items: Mutex::default(),
            unavailable: true,
        }
    }
    fn check(&self) -> Result<()> {
        if self.unavailable {
            Err(AppError::no_secret_service("test: no D-Bus session"))
        } else {
            Ok(())
        }
    }
}

impl SecretStore for MemoryStore {
    fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>> {
        self.check()?;
        Ok(self
            .items
            .lock()
            .unwrap()
            .get(account)
            .cloned()
            .map(Zeroizing::new))
    }
    fn set(&self, account: &str, secret: &str) -> Result<()> {
        self.check()?;
        self.items
            .lock()
            .unwrap()
            .insert(account.to_string(), secret.to_string());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<()> {
        self.check()?;
        self.items.lock().unwrap().remove(account);
        Ok(())
    }
}

/// The signing identity on top of a [`SecretStore`].
#[derive(Clone)]
pub struct Vault {
    store: Arc<dyn SecretStore>,
    origin: Option<String>,
    legacy: bool,
}

impl Vault {
    pub fn new(store: Arc<dyn SecretStore>) -> Self {
        Self {
            store,
            origin: None,
            legacy: false,
        }
    }

    /// Scopes every secret to the captured origin. Legacy reads are allowed
    /// only for the address persisted before this upgrade.
    pub fn for_server(&self, origin: &str, legacy: bool) -> Self {
        Self {
            store: self.store.clone(),
            origin: Some(origin.into()),
            legacy,
        }
    }
    fn account(&self, name: &str) -> String {
        match &self.origin {
            Some(origin) => format!("{name}|{origin}"),
            None => name.to_string(),
        }
    }
    pub fn system() -> Self {
        #[cfg(target_os = "android")]
        {
            // No Secret Service exists on Android; the Keystore-backed store
            // writes ciphertext into the app's private directory.
            let dir = crate::state::Paths::discover().data_dir.join("secrets");
            return Self::new(Arc::new(
                crate::keystore_android::AndroidKeystoreStore::new(dir),
            ));
        }
        #[cfg(not(target_os = "android"))]
        Self::new(Arc::new(SecretServiceStore))
    }

    /// Reuse any saved key; first-owner retry must never rotate it.
    pub async fn generate_key(&self) -> Result<String> {
        let store = self.store.clone();
        let account = self.account(ACCOUNT_NSEC);
        run_blocking(move || {
            let keys = if let Some(secret) = store.get(&account)? {
                Keys::new(nostr::SecretKey::from_hex(&secret).map_err(|_| AppError::invalid_key())?)
            } else {
                let keys = Keys::generate();
                store.set(&account, &Zeroizing::new(keys.secret_key().to_secret_hex()))?;
                keys
            };
            Ok(keys.public_key().to_hex())
        })
        .await
    }

    /// Validate `nsec` against `owner`, then store the 32-byte secret (hex).
    /// Validation happens first so a wrong key never reaches the keyring, and
    /// the previous key survives a failed save. Returns the pubkey.
    pub async fn save_nsec(&self, nsec: Zeroizing<String>, owner: &str) -> Result<String> {
        let store = self.store.clone();
        let account = self.account(ACCOUNT_NSEC);
        let owner = owner.to_string();
        run_blocking(move || {
            let keys = signing::keys_for_owner(&nsec, &owner)?;
            let secret = Zeroizing::new(keys.secret_key().to_secret_hex());
            store.set(&account, &secret)?;
            Ok(keys.public_key().to_hex())
        })
        .await
    }

    /// Read the key for one explicit operation. The caller drops the returned
    /// `Keys` as soon as it is done (nostr erases the scalar on drop).
    pub async fn load_keys(&self, owner: &str) -> Result<Keys> {
        let store = self.store.clone();
        let account = self.account(ACCOUNT_NSEC);
        let legacy = self.legacy;
        let owner = owner.to_string();
        run_blocking(move || {
            let secret = store.get(&account)?;
            let secret = if secret.is_none() && legacy {
                store.get(ACCOUNT_NSEC)?
            } else {
                secret
            };
            let secret = secret.ok_or_else(AppError::missing_key)?;
            let key = nostr::SecretKey::from_hex(&secret).map_err(|_| AppError::invalid_key())?;
            let keys = Keys::new(key);
            signing::ensure_owner(&keys, &owner)?;
            Ok(keys)
        })
        .await
    }

    pub async fn remove_key(&self) -> Result<()> {
        let store = self.store.clone();
        let account = self.account(ACCOUNT_NSEC);
        let legacy = self.legacy;
        run_blocking(move || {
            store.delete(&account)?;
            if legacy {
                store.delete(ACCOUNT_NSEC)?;
            }
            Ok(())
        })
        .await
    }

    pub async fn device_token(&self) -> Result<Option<Zeroizing<String>>> {
        let store = self.store.clone();
        let account = self.account(ACCOUNT_DEVICE_TOKEN);
        let legacy = self.legacy;
        run_blocking(move || {
            let token = store.get(&account)?;
            if token.is_none() && legacy {
                store.get(ACCOUNT_DEVICE_TOKEN)
            } else {
                Ok(token)
            }
        })
        .await
    }

    pub async fn save_device_token(&self, token: &str) -> Result<()> {
        let store = self.store.clone();
        let token = Zeroizing::new(token.to_string());
        let account = self.account(ACCOUNT_DEVICE_TOKEN);
        run_blocking(move || store.set(&account, &token)).await
    }

    pub async fn clear_device_token(&self) -> Result<()> {
        let store = self.store.clone();
        let account = self.account(ACCOUNT_DEVICE_TOKEN);
        let legacy = self.legacy;
        run_blocking(move || {
            store.delete(&account)?;
            if legacy {
                store.delete(ACCOUNT_DEVICE_TOKEN)?;
            }
            Ok(())
        })
        .await
    }
}

async fn run_blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| AppError::new("internal", format!("task failed: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const NSEC3: &str = "nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqps52s3re";
    const PUB3: &str = "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9";

    fn vault() -> Vault {
        Vault::new(Arc::new(MemoryStore::default()))
    }

    #[tokio::test]
    async fn credentials_are_isolated_even_when_two_servers_have_the_same_owner() {
        let v = vault();
        let a = v.for_server("https://a.example", false);
        let b = v.for_server("https://b.example", false);
        a.save_nsec(Zeroizing::new(NSEC3.into()), PUB3)
            .await
            .unwrap();
        a.save_device_token("a-token").await.unwrap();
        assert!(b.device_token().await.unwrap().is_none());
        assert_eq!(b.load_keys(PUB3).await.unwrap_err().kind, "missing_key");
        b.save_device_token("b-token").await.unwrap();
        b.clear_device_token().await.unwrap();
        assert_eq!(a.device_token().await.unwrap().unwrap().as_str(), "a-token");
        assert_eq!(a.load_keys(PUB3).await.unwrap().public_key().to_hex(), PUB3);
    }

    /// HivePush.kt reads the pairing token under this same name.
    #[tokio::test]
    async fn device_token_is_saved_under_its_server() {
        let store = Arc::new(MemoryStore::default());
        let vault = Vault::new(store.clone()).for_server("https://a.example", false);
        vault.save_device_token("token").await.unwrap();
        assert_eq!(
            store
                .get("device-token|https://a.example")
                .unwrap()
                .unwrap()
                .as_str(),
            "token"
        );
        assert!(store.get(ACCOUNT_DEVICE_TOKEN).unwrap().is_none());
    }

    #[tokio::test]
    async fn legacy_fallback_requires_the_preexisting_origin() {
        let v = vault();
        v.save_nsec(Zeroizing::new(NSEC3.into()), PUB3)
            .await
            .unwrap();
        v.save_device_token("legacy-token").await.unwrap();
        assert!(v
            .for_server("https://new.example", false)
            .device_token()
            .await
            .unwrap()
            .is_none());
        assert!(v
            .for_server("https://old.example", true)
            .load_keys(PUB3)
            .await
            .is_ok());
        assert_eq!(
            v.for_server("https://new.example", false)
                .load_keys(PUB3)
                .await
                .unwrap_err()
                .kind,
            "missing_key"
        );
    }

    #[tokio::test]
    async fn save_validates_then_loads_the_same_identity() {
        let v = vault();
        assert_eq!(
            v.save_nsec(Zeroizing::new(NSEC3.into()), PUB3)
                .await
                .unwrap(),
            PUB3
        );
        let keys = v.load_keys(PUB3).await.unwrap();
        assert_eq!(keys.public_key().to_hex(), PUB3);
    }

    #[tokio::test]
    async fn owner_mismatch_stores_nothing() {
        let v = vault();
        let err = v
            .save_nsec(Zeroizing::new(NSEC3.into()), &"11".repeat(32))
            .await
            .unwrap_err();
        assert_eq!(err.kind, "wrong_identity");
        assert_eq!(v.load_keys(PUB3).await.unwrap_err().kind, "missing_key");
    }

    #[tokio::test]
    async fn malformed_nsec_is_rejected_and_keeps_the_old_key() {
        let v = vault();
        v.save_nsec(Zeroizing::new(NSEC3.into()), PUB3)
            .await
            .unwrap();
        let err = v
            .save_nsec(Zeroizing::new("nsec1nope".into()), PUB3)
            .await
            .unwrap_err();
        assert_eq!(err.kind, "invalid_key");
        assert!(
            v.load_keys(PUB3).await.is_ok(),
            "old key survives a failed replace"
        );
    }

    #[tokio::test]
    async fn loading_for_a_different_owner_fails() {
        let v = vault();
        v.save_nsec(Zeroizing::new(NSEC3.into()), PUB3)
            .await
            .unwrap();
        assert_eq!(
            v.load_keys(&"22".repeat(32)).await.unwrap_err().kind,
            "wrong_identity"
        );
    }

    #[tokio::test]
    async fn remove_deletes_the_key() {
        let v = vault();
        v.save_nsec(Zeroizing::new(NSEC3.into()), PUB3)
            .await
            .unwrap();
        v.remove_key().await.unwrap();
        assert_eq!(v.load_keys(PUB3).await.unwrap_err().kind, "missing_key");
        v.remove_key().await.unwrap(); // idempotent
    }

    #[tokio::test]
    async fn without_a_secret_service_the_key_is_refused_with_a_clear_message() {
        let v = Vault::new(Arc::new(MemoryStore::unavailable()));
        let err = v
            .save_nsec(Zeroizing::new(NSEC3.into()), PUB3)
            .await
            .unwrap_err();
        assert_eq!(err.kind, "no_secret_service");
        assert!(err.message.contains("Secret Service"));
        assert!(err.message.contains("gnome-keyring"));
    }

    #[test]
    fn a_locked_keyring_is_reported_as_locked() {
        let locked =
            keyring::Error::NoStorageAccess("Cannot create an item in a locked collection".into());
        assert_eq!(map_err(locked).kind, "secret_service_locked");
        let absent = keyring::Error::NoStorageAccess("Failed to connect to socket".into());
        assert_eq!(map_err(absent).kind, "no_secret_service");
    }

    #[tokio::test]
    async fn device_token_round_trip() {
        let v = vault();
        assert!(v.device_token().await.unwrap().is_none());
        v.save_device_token("tok").await.unwrap();
        assert_eq!(v.device_token().await.unwrap().unwrap().as_str(), "tok");
        v.clear_device_token().await.unwrap();
        assert!(v.device_token().await.unwrap().is_none());
    }
}
