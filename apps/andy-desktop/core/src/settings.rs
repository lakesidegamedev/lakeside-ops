use serde_json::{Map, Value};
use std::{fs, io::Write, path::{Path, PathBuf}, sync::Mutex};

/// Writes a private file in one step, so a crash never leaves half of one.
pub fn write_private(file: &Path, text: &str) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let next = file.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut open = options.open(&next)?;
    open.write_all(text.as_bytes())?;
    drop(open);
    fs::rename(&next, file).inspect_err(|_| {
        let _ = fs::remove_file(&next);
    })
}

/// The picture the window opens with. It is large, so it has a file of its own and a small choice never rewrites it.
const CACHE: &str = "cache";

/// Plain choices and small caches. Nothing secret belongs here.
pub struct Settings {
    file: PathBuf,
    values: Mutex<Map<String, Value>>,
}

impl Settings {
    pub fn load(file: PathBuf) -> Self {
        let mut values: Map<String, Value> = fs::read_to_string(&file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        if let Some(cache) = fs::read_to_string(file.with_extension("cache.json")).ok().and_then(|text| serde_json::from_str(&text).ok()) {
            values.insert(CACHE.into(), cache);
        }
        Self { file, values: Mutex::new(values) }
    }
    pub fn get(&self, name: &str) -> Value {
        self.values.lock().unwrap().get(name).cloned().unwrap_or(Value::Null)
    }
    pub fn text(&self, name: &str) -> Option<String> {
        self.get(name).as_str().map(String::from)
    }
    pub fn set(&self, name: &str, value: Value) {
        let (target, payload) = {
            let mut values = self.values.lock().unwrap();
            if name == CACHE {
                let file = self.file.with_extension("cache.json");
                let text = if value.is_null() { None } else { Some(value.to_string()) };
                if value.is_null() { values.remove(name); } else { values.insert(name.into(), value); }
                (file, text)
            } else {
                if value.is_null() { values.remove(name); } else { values.insert(name.into(), value); }
                let rest: std::collections::BTreeMap<&str, &Value> = values.iter().filter(|(key, _)| *key != CACHE).map(|(key, value)| (key.as_str(), value)).collect();
                (self.file.clone(), Some(serde_json::to_string(&rest).unwrap_or_default()))
            }
        };
        let _ = match payload {
            None => fs::remove_file(target),
            Some(text) => write_private(&target, &text),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_large_cache_has_its_own_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        // The way it was kept before.
        fs::write(&file, r#"{"look":"dark","cache":{"old":1}}"#).unwrap();
        let settings = Settings::load(file.clone());
        assert_eq!(settings.get("cache"), json!({"old": 1}));
        settings.set("cache", json!({"new": 2}));
        settings.set("look", json!("light"));
        assert!(!fs::read_to_string(&file).unwrap().contains("cache"));
        let again = Settings::load(file.clone());
        assert_eq!((again.get("cache"), again.get("look")), (json!({"new": 2}), json!("light")));
        again.set("cache", Value::Null);
        assert_eq!(Settings::load(file).get("cache"), Value::Null);
    }
}
