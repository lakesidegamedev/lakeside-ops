//! Device tokens and provider keys, in the keychain of the operating system.
use std::{collections::HashMap, sync::Mutex};

pub struct Vault {
    service: Option<&'static str>,
    open: Mutex<HashMap<String, String>>,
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
        if let Some(value) = self.open.lock().unwrap().get(name) {
            return Some(value.clone());
        }
        let value = self.entry(name)?.get_password().ok()?;
        self.open.lock().unwrap().insert(name.into(), value.clone());
        Some(value)
    }
    /// True when the system kept it. Otherwise it lasts until the app closes.
    pub fn set(&self, name: &str, value: &str) -> bool {
        self.open.lock().unwrap().insert(name.into(), value.into());
        self.entry(name).is_some_and(|entry| entry.set_password(value).is_ok())
    }
    pub fn delete(&self, name: &str) {
        self.open.lock().unwrap().remove(name);
        if let Some(entry) = self.entry(name) {
            let _ = entry.delete_credential();
        }
    }
}
