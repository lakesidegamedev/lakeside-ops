//! Device tokens and provider keys, in the keychain of the operating system.
use std::{collections::HashMap, sync::Mutex};

pub struct Vault {
    service: Option<&'static str>,
    open: Mutex<HashMap<String, Option<String>>>,
}

impl Vault {
    pub fn system() -> Self {
        Self { service: Some("net.lakesidegames.andy"), open: Mutex::default() }
    }
    /// Forgets everything when the app closes. For tests and sample data.
    pub fn memory() -> Self {
        Self { service: None, open: Mutex::default() }
    }
    fn entry(&self, name: &str) -> Option<keyring::Entry> {
        self.service.and_then(|service| keyring::Entry::new(service, name).ok())
    }
    pub fn get(&self, name: &str) -> Option<String> {
        if let Some(cached) = self.open.lock().unwrap().get(name) {
            return cached.clone();
        }
        let value = self.entry(name).and_then(|entry| entry.get_password().ok());
        self.open.lock().unwrap().insert(name.into(), value.clone());
        value
    }
    /// True when the system kept it. Otherwise it lasts until the app closes.
    pub fn set(&self, name: &str, value: &str) -> bool {
        self.open.lock().unwrap().insert(name.into(), Some(value.into()));
        self.entry(name).is_some_and(|entry| entry.set_password(value).is_ok())
    }
    pub fn delete(&self, name: &str) {
        self.open.lock().unwrap().insert(name.into(), None);
        if let Some(entry) = self.entry(name) {
            let _ = entry.delete_credential();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_keys_are_cached() {
        let vault = Vault::memory();
        assert_eq!(vault.get("absent"), None);
        assert!(vault.open.lock().unwrap().contains_key("absent"));
        assert!(matches!(vault.open.lock().unwrap().get("absent"), Some(None)));
        vault.set("present", "val");
        assert_eq!(vault.get("present").as_deref(), Some("val"));
        vault.delete("present");
        assert_eq!(vault.get("present"), None);
        assert!(matches!(vault.open.lock().unwrap().get("present"), Some(None)));
    }
}
