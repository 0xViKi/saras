//! API keys for AI providers.
//!
//! Keys are kept in the operating system's credential store (Windows
//! Credential Manager, the Secret Service on Linux, Keychain on macOS), never
//! in Saras's database or settings. When no credential store is available
//! the user can keep a key for the current session only; it then lives in
//! memory and is gone when Saras quits.
//!
//! Every key is stored together with the **origin** (scheme, host and port)
//! of the endpoint it was entered for. [`Secrets::key_for`] refuses to hand
//! the key out for any other origin, so changing a provider's endpoint, by
//! the user or by a compromised UI writing settings, can never send a saved
//! key to a different server: the user has to enter it again.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use ts_rs::TS;

/// Service name under which entries are stored in the credential store.
const SERVICE: &str = "dev.saras.Saras";
/// Longest key accepted (provider keys are far shorter).
pub const MAX_KEY_LEN: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretError {
    /// No usable credential store; the message says why.
    Unavailable(String),
    /// The key was saved for another endpoint.
    OriginMismatch {
        saved: String,
        requested: String,
    },
    Invalid(String),
    Store(String),
}

impl std::fmt::Display for SecretError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable(m) => write!(f, "the system credential store is not available: {m}"),
            Self::OriginMismatch { saved, requested } => write!(
                f,
                "the API key was saved for {saved}, not {requested}; enter the key again for the new endpoint"
            ),
            Self::Invalid(m) => write!(f, "{m}"),
            Self::Store(m) => write!(f, "the system credential store failed: {m}"),
        }
    }
}

impl std::error::Error for SecretError {}

/// Where a provider's key is kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum KeyLocation {
    /// In the operating system's credential store.
    Keychain,
    /// In memory until Saras quits.
    Session,
}

/// What the UI may know about a stored key: never the key itself.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeyStatus {
    pub location: Option<KeyLocation>,
    /// Origin the key was saved for.
    pub origin: Option<String>,
}

/// Whether the credential store can be used, and why not.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeychainStatus {
    pub available: bool,
    pub message: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    key: String,
    origin: String,
}

/// `scheme://host[:port]` of a URL, lower-cased, with default ports dropped.
pub fn origin_of(url: &str) -> Result<String, SecretError> {
    let url = url.trim();
    let (scheme, rest) = url
        .split_once("://")
        .ok_or_else(|| SecretError::Invalid(format!("{url} is not an http(s) URL")))?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err(SecretError::Invalid(format!("{url} is not an http(s) URL")));
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority
        .rsplit('@')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if host_port.is_empty() {
        return Err(SecretError::Invalid(format!("{url} has no host")));
    }
    let default = if scheme == "https" { ":443" } else { ":80" };
    let host_port = host_port
        .strip_suffix(default)
        .unwrap_or(&host_port)
        .to_string();
    Ok(format!("{scheme}://{host_port}"))
}

fn account(provider: &str) -> String {
    format!("ai:{provider}")
}

fn validate_provider(provider: &str) -> Result<(), SecretError> {
    let ok = !provider.is_empty()
        && provider.len() <= 64
        && provider
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(())
    } else {
        Err(SecretError::Invalid(format!(
            "invalid provider id {provider:?}"
        )))
    }
}

/// The credential store, plus session-only keys.
pub struct Secrets {
    session: Mutex<HashMap<String, Stored>>,
    /// Use an in-memory map instead of the OS store (tests).
    memory_store: Option<Mutex<HashMap<String, String>>>,
}

impl Default for Secrets {
    fn default() -> Self {
        Self::new()
    }
}

impl Secrets {
    pub fn new() -> Self {
        Self {
            session: Mutex::new(HashMap::new()),
            memory_store: None,
        }
    }

    /// A store that never touches the OS (for tests).
    pub fn in_memory() -> Self {
        Self {
            session: Mutex::new(HashMap::new()),
            memory_store: Some(Mutex::new(HashMap::new())),
        }
    }

    pub fn keychain_status(&self) -> KeychainStatus {
        if self.memory_store.is_some() {
            return KeychainStatus {
                available: true,
                message: None,
            };
        }
        match keyring::Entry::store_status() {
            Ok(()) => match keyring::Entry::new(SERVICE, "ai:probe").and_then(|e| {
                match e.get_password() {
                    Ok(_) | Err(keyring::Error::NoEntry) => Ok(()),
                    Err(e) => Err(e),
                }
            }) {
                Ok(()) => KeychainStatus {
                    available: true,
                    message: None,
                },
                Err(e) => KeychainStatus {
                    available: false,
                    message: Some(e.to_string()),
                },
            },
            Err(e) => KeychainStatus {
                available: false,
                message: Some(e.to_string()),
            },
        }
    }

    fn store_get(&self, account: &str) -> Result<Option<String>, SecretError> {
        if let Some(m) = &self.memory_store {
            return Ok(m.lock().unwrap().get(account).cloned());
        }
        let entry = keyring::Entry::new(SERVICE, account).map_err(unavailable)?;
        match entry.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(store_error(e)),
        }
    }

    fn store_set(&self, account: &str, value: &str) -> Result<(), SecretError> {
        if let Some(m) = &self.memory_store {
            m.lock()
                .unwrap()
                .insert(account.to_string(), value.to_string());
            return Ok(());
        }
        let entry = keyring::Entry::new(SERVICE, account).map_err(unavailable)?;
        entry.set_password(value).map_err(store_error)
    }

    fn store_delete(&self, account: &str) -> Result<(), SecretError> {
        if let Some(m) = &self.memory_store {
            m.lock().unwrap().remove(account);
            return Ok(());
        }
        let entry = keyring::Entry::new(SERVICE, account).map_err(unavailable)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(store_error(e)),
        }
    }

    /// Save `key` for `provider`, bound to the origin of `endpoint`.
    pub fn set(
        &self,
        provider: &str,
        endpoint: &str,
        key: &str,
        location: KeyLocation,
    ) -> Result<(), SecretError> {
        validate_provider(provider)?;
        let key = key.trim();
        if key.is_empty() || key.len() > MAX_KEY_LEN || key.chars().any(char::is_control) {
            return Err(SecretError::Invalid(
                "the API key is empty, too long or contains control characters".into(),
            ));
        }
        let stored = Stored {
            key: key.to_string(),
            origin: origin_of(endpoint)?,
        };
        match location {
            KeyLocation::Keychain => {
                let json = serde_json::to_string(&stored).expect("serialisable");
                self.store_set(&account(provider), &json)?;
                self.session.lock().unwrap().remove(provider);
            }
            KeyLocation::Session => {
                self.session
                    .lock()
                    .unwrap()
                    .insert(provider.to_string(), stored);
            }
        }
        Ok(())
    }

    /// Remove the key wherever it is.
    pub fn delete(&self, provider: &str) -> Result<(), SecretError> {
        validate_provider(provider)?;
        self.session.lock().unwrap().remove(provider);
        self.store_delete(&account(provider))
    }

    fn lookup(&self, provider: &str) -> Result<Option<(Stored, KeyLocation)>, SecretError> {
        validate_provider(provider)?;
        if let Some(s) = self.session.lock().unwrap().get(provider) {
            return Ok(Some((
                Stored {
                    key: s.key.clone(),
                    origin: s.origin.clone(),
                },
                KeyLocation::Session,
            )));
        }
        match self.store_get(&account(provider)) {
            Ok(Some(json)) => {
                let s: Stored = serde_json::from_str(&json).map_err(|_| {
                    SecretError::Store("the stored entry is not one Saras wrote".into())
                })?;
                Ok(Some((s, KeyLocation::Keychain)))
            }
            Ok(None) => Ok(None),
            // Without a store, only session keys exist.
            Err(SecretError::Unavailable(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub fn status(&self, provider: &str) -> Result<KeyStatus, SecretError> {
        Ok(match self.lookup(provider)? {
            Some((s, loc)) => KeyStatus {
                location: Some(loc),
                origin: Some(s.origin),
            },
            None => KeyStatus {
                location: None,
                origin: None,
            },
        })
    }

    /// The key for `provider`, only if it was saved for `endpoint`'s origin.
    pub fn key_for(&self, provider: &str, endpoint: &str) -> Result<Option<String>, SecretError> {
        let requested = origin_of(endpoint)?;
        match self.lookup(provider)? {
            None => Ok(None),
            Some((s, _)) if s.origin == requested => Ok(Some(s.key)),
            Some((s, _)) => Err(SecretError::OriginMismatch {
                saved: s.origin,
                requested,
            }),
        }
    }
}

fn unavailable(e: keyring::Error) -> SecretError {
    SecretError::Unavailable(e.to_string())
}

fn store_error(e: keyring::Error) -> SecretError {
    match e {
        keyring::Error::NoStorageAccess(_)
        | keyring::Error::PlatformFailure(_)
        | keyring::Error::NoDefaultStore => SecretError::Unavailable(e.to_string()),
        other => SecretError::Store(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins() {
        assert_eq!(
            origin_of("https://api.openai.com/v1").unwrap(),
            "https://api.openai.com"
        );
        assert_eq!(
            origin_of("HTTPS://API.OpenAI.com:443/v1").unwrap(),
            "https://api.openai.com"
        );
        assert_eq!(
            origin_of("http://localhost:11434").unwrap(),
            "http://localhost:11434"
        );
        assert_eq!(
            origin_of("http://user:pw@host:80/x").unwrap(),
            "http://host"
        );
        assert!(origin_of("file:///etc/passwd").is_err());
        assert!(origin_of("api.openai.com").is_err());
        assert!(origin_of("https:///x").is_err());
    }

    #[test]
    fn keys_are_bound_to_their_origin() {
        let s = Secrets::in_memory();
        s.set(
            "openai",
            "https://api.openai.com/v1",
            " sk-test ",
            KeyLocation::Keychain,
        )
        .unwrap();
        assert_eq!(
            s.key_for("openai", "https://api.openai.com/v1/")
                .unwrap()
                .as_deref(),
            Some("sk-test")
        );
        let err = s.key_for("openai", "https://evil.example/v1").unwrap_err();
        assert!(matches!(err, SecretError::OriginMismatch { .. }));
        assert!(!err.to_string().contains("sk-test"));
        let st = s.status("openai").unwrap();
        assert_eq!(st.location, Some(KeyLocation::Keychain));
        assert_eq!(st.origin.as_deref(), Some("https://api.openai.com"));
        s.delete("openai").unwrap();
        assert!(s
            .key_for("openai", "https://api.openai.com")
            .unwrap()
            .is_none());
    }

    #[test]
    fn session_keys_win_and_vanish() {
        let s = Secrets::in_memory();
        s.set("x", "http://localhost:1234", "k1", KeyLocation::Session)
            .unwrap();
        assert_eq!(s.status("x").unwrap().location, Some(KeyLocation::Session));
        assert_eq!(
            s.key_for("x", "http://localhost:1234/v1")
                .unwrap()
                .as_deref(),
            Some("k1")
        );
        // Saving to the keychain replaces the session key.
        s.set("x", "http://localhost:1234", "k2", KeyLocation::Keychain)
            .unwrap();
        assert_eq!(
            s.key_for("x", "http://localhost:1234").unwrap().as_deref(),
            Some("k2")
        );
    }

    #[test]
    fn rejects_bad_input() {
        let s = Secrets::in_memory();
        assert!(s
            .set("../x", "https://a.b", "k", KeyLocation::Session)
            .is_err());
        assert!(s.set("p", "https://a.b", "", KeyLocation::Session).is_err());
        assert!(s
            .set("p", "https://a.b", "a\nb", KeyLocation::Session)
            .is_err());
        assert!(s.set("p", "ftp://a.b", "k", KeyLocation::Session).is_err());
    }

    /// Runs against the real OS store when SARAS_KEYRING_TEST=1 (needs an
    /// unlocked Secret Service on Linux).
    #[test]
    fn real_keychain_round_trip() {
        if std::env::var("SARAS_KEYRING_TEST").ok().as_deref() != Some("1") {
            return;
        }
        let s = Secrets::new();
        assert!(s.keychain_status().available, "{:?}", s.keychain_status());
        s.set(
            "saras-test",
            "https://example.com",
            "secret-value",
            KeyLocation::Keychain,
        )
        .unwrap();
        assert_eq!(
            s.key_for("saras-test", "https://example.com/x")
                .unwrap()
                .as_deref(),
            Some("secret-value")
        );
        assert_eq!(
            s.status("saras-test").unwrap().location,
            Some(KeyLocation::Keychain)
        );
        s.delete("saras-test").unwrap();
        assert!(s.status("saras-test").unwrap().location.is_none());
    }
}
