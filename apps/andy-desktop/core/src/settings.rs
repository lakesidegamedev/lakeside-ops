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

/// Plain choices and small caches. Nothing secret belongs here.
pub struct Settings {
    file: PathBuf,
    values: Mutex<Map<String, Value>>,
}

impl Settings {
    pub fn load(file: PathBuf) -> Self {
        let values = fs::read_to_string(&file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        Self { file, values: Mutex::new(values) }
    }
    pub fn get(&self, name: &str) -> Value {
        self.values.lock().unwrap().get(name).cloned().unwrap_or(Value::Null)
    }
    pub fn text(&self, name: &str) -> Option<String> {
        self.get(name).as_str().map(String::from)
    }
    pub fn set(&self, name: &str, value: Value) {
        let mut values = self.values.lock().unwrap();
        if value.is_null() { values.remove(name); } else { values.insert(name.into(), value); }
        let text = serde_json::to_string(&*values).unwrap_or_default();
        let _ = write_private(&self.file, &text);
    }
}
