//! Text files, only inside folders the owner picked. Every path is followed to
//! its real place first, so a link cannot lead out of the folder.
use crate::{error::{Error, Result}, settings::Settings};
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, VecDeque}, fs, io, path::{Component, Path, PathBuf}, sync::{Arc, Mutex}, time::UNIX_EPOCH};

const HIDDEN: &[&str] = &[".git", "node_modules", ".DS_Store", ".next", ".turbo", "__pycache__", ".cache", "target"];
const LIMIT: u64 = 2 * 1024 * 1024;
const OUTSIDE: &str = "That file is outside the folder.";

#[derive(Serialize)]
pub struct Folder { pub id: String, pub name: String, pub path: String }
#[derive(Serialize)]
pub struct Item { pub name: String, pub folder: bool }
#[derive(Serialize)]
pub struct Text { pub text: String, pub stamp: String }

pub struct Folders { settings: Arc<Settings>, roots: Mutex<BTreeMap<String, PathBuf>> }

fn stamp(info: &fs::Metadata) -> String {
    let at = info.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    format!("{at}-{}", info.len())
}

impl Folders {
    pub fn new(settings: Arc<Settings>) -> Self {
        let mut roots = BTreeMap::new();
        for dir in settings.get("folders").as_array().into_iter().flatten().filter_map(|v| v.as_str()) {
            roots.insert(Self::id(Path::new(dir)), PathBuf::from(dir));
        }
        Self { settings, roots: Mutex::new(roots) }
    }
    fn id(dir: &Path) -> String {
        Sha256::digest(dir.to_string_lossy().as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect()
    }
    fn describe(id: &str, dir: &Path) -> Folder {
        Folder { id: id.into(), name: dir.file_name().unwrap_or_default().to_string_lossy().into(), path: dir.to_string_lossy().into() }
    }
    fn save(&self, roots: &BTreeMap<String, PathBuf>) {
        self.settings.set("folders", json!(roots.values().map(|p| p.to_string_lossy()).collect::<Vec<_>>()));
    }
    /// Only ever called with a folder chosen in the system's own dialog.
    pub fn grant(&self, dir: &Path) -> Result<Folder> {
        let real = fs::canonicalize(dir).map_err(|_| Error::refused("That folder is no longer there."))?;
        if !real.is_dir() { return Err(Error::refused("Pick a folder.")); }
        if real.parent().is_none() { return Err(Error::refused("Pick a folder inside the disk, not the whole disk.")); }
        let id = Self::id(&real);
        let mut roots = self.roots.lock().unwrap();
        roots.insert(id.clone(), real.clone());
        self.save(&roots);
        Ok(Self::describe(&id, &real))
    }
    pub fn close(&self, id: &str) {
        let mut roots = self.roots.lock().unwrap();
        roots.remove(id);
        self.save(&roots);
    }
    pub fn list(&self) -> Vec<Folder> {
        self.roots.lock().unwrap().iter().map(|(id, dir)| Self::describe(id, dir)).collect()
    }
    fn place(&self, id: &str, relative: &str, new: bool) -> Result<PathBuf> {
        let root = self.roots.lock().unwrap().get(id).cloned().ok_or_else(|| Error::refused("Open that folder again."))?;
        let path = Path::new(relative);
        if relative.contains('\0') || path.components().any(|part| !matches!(part, Component::Normal(_) | Component::CurDir)) {
            return Err(Error::refused(OUTSIDE));
        }
        let wanted = root.join(path);
        let real = match fs::canonicalize(&wanted) {
            Ok(real) => real,
            Err(error) if new && error.kind() == io::ErrorKind::NotFound && fs::symlink_metadata(&wanted).is_err() => {
                let dir = wanted.parent().and_then(|dir| fs::canonicalize(dir).ok()).ok_or_else(|| Error::refused("That folder is no longer there."))?;
                dir.join(wanted.file_name().ok_or_else(|| Error::refused(OUTSIDE))?)
            }
            Err(_) => return Err(Error::refused("That file is no longer there.")),
        };
        if real.starts_with(&root) { Ok(real) } else { Err(Error::refused(OUTSIDE)) }
    }
    pub fn read(&self, id: &str, relative: &str) -> Result<Text> {
        let file = self.place(id, relative, false)?;
        let info = fs::metadata(&file).map_err(|_| Error::refused("That file is no longer there."))?;
        if !info.is_file() { return Err(Error::refused("That is not a file.")); }
        if info.len() > LIMIT { return Err(Error::refused("That file is too large to edit here.")); }
        let bytes = fs::read(&file).map_err(|_| Error::refused("That file could not be read."))?;
        if bytes.contains(&0) { return Err(Error::refused("That is not a text file.")); }
        let text = String::from_utf8(bytes).map_err(|_| Error::refused("That is not a text file."))?;
        Ok(Text { text, stamp: stamp(&info) })
    }
    /// `known` is the stamp from reading it. Without one the file must be new.
    pub fn write(&self, id: &str, relative: &str, text: &str, known: Option<&str>) -> Result<String> {
        if text.len() as u64 > LIMIT { return Err(Error::refused("That file is too large to save here.")); }
        let file = self.place(id, relative, known.is_none())?;
        let before = fs::metadata(&file).ok();
        match (&before, known) {
            (Some(_), None) => return Err(Error::refused("There is already a file with that name.")),
            (None, Some(_)) => return Err(Error::refused("That file is no longer there.")),
            (Some(info), Some(known)) if stamp(info) != known => return Err(Error::new(409, "changed", "This file changed on disk since you opened it.")),
            _ => {}
        }
        let failed = |_| Error::refused("That file could not be saved.");
        let next = file.with_file_name(format!(".{}.tmp", uuid::Uuid::new_v4().simple()));
        fs::write(&next, text).map_err(failed)?;
        if let Some(info) = before { let _ = fs::set_permissions(&next, info.permissions()); }
        fs::rename(&next, &file).inspect_err(|_| { let _ = fs::remove_file(&next); }).map_err(failed)?;
        fs::metadata(&file).map(|info| stamp(&info)).map_err(failed)
    }
    pub fn entries(&self, id: &str, relative: &str) -> Result<Vec<Item>> {
        let dir = self.place(id, relative, false)?;
        let mut out: Vec<Item> = fs::read_dir(dir).map_err(|_| Error::refused("That folder could not be read."))?.flatten().filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let kind = entry.file_type().ok()?;
            (!HIDDEN.contains(&name.as_str()) && (kind.is_dir() || kind.is_file())).then(|| Item { name, folder: kind.is_dir() })
        }).collect();
        out.sort_by_cached_key(|item| (!item.folder, item.name.to_lowercase()));
        out.truncate(3000);
        Ok(out)
    }
    pub fn find(&self, id: &str, query: &str) -> Vec<String> {
        let needle = query.trim().to_lowercase();
        let mut out = Vec::new();
        let mut waiting = VecDeque::from([String::new()]);
        let mut seen = 0;
        while let Some(dir) = waiting.pop_front() {
            if needle.is_empty() || seen > 40_000 || out.len() >= 200 { break; }
            for item in self.entries(id, &dir).unwrap_or_default() {
                seen += 1;
                let at = if dir.is_empty() { item.name } else { format!("{dir}/{}", item.name) };
                if item.folder { waiting.push_back(at) } else if at.to_lowercase().contains(&needle) { out.push(at) }
            }
        }
        out.sort_by_key(|at| at.len());
        out.truncate(40);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folders(dir: &Path) -> Folders { Folders::new(Arc::new(Settings::load(dir.join("settings.json")))) }

    #[test]
    fn stays_inside_the_opened_folder() {
        let temp = tempfile::tempdir().unwrap();
        let inside = temp.path().join("site");
        fs::create_dir(&inside).unwrap();
        fs::write(temp.path().join("private.txt"), "no").unwrap();
        fs::write(inside.join("a.txt"), "yes").unwrap();
        let all = folders(temp.path());
        let id = all.grant(&inside).unwrap().id;
        assert_eq!(all.read(&id, "a.txt").unwrap().text, "yes");
        for path in ["../private.txt", "/etc/passwd", "x/../../private.txt"] {
            assert!(all.read(&id, path).is_err(), "{path}");
            assert!(all.write(&id, path, "x", None).is_err(), "{path}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path().join("private.txt"), inside.join("link")).unwrap();
            std::os::unix::fs::symlink(temp.path().join("not-yet"), inside.join("dangling")).unwrap();
            std::os::unix::fs::symlink(temp.path(), inside.join("up")).unwrap();
            assert!(all.read(&id, "link").is_err());
            assert!(all.write(&id, "dangling", "x", None).is_err());
            assert!(all.write(&id, "up/new.txt", "x", None).is_err());
            assert!(!temp.path().join("not-yet").exists());
        }
        assert!(all.read("0000", "a.txt").is_err());
    }

    #[test]
    fn never_overwrites_a_newer_copy() {
        let temp = tempfile::tempdir().unwrap();
        let all = folders(&temp.path().join("state"));
        let site = temp.path().join("site");
        fs::create_dir(&site).unwrap();
        fs::write(site.join("a.txt"), "one").unwrap();
        let id = all.grant(&site).unwrap().id;
        let read = all.read(&id, "a.txt").unwrap();
        let next = all.write(&id, "a.txt", "two", Some(&read.stamp)).unwrap();
        fs::write(site.join("a.txt"), "someone else").unwrap();
        assert_eq!(all.write(&id, "a.txt", "three", Some(&next)).unwrap_err().code, "changed");
        assert_eq!(fs::read_to_string(site.join("a.txt")).unwrap(), "someone else");
        assert!(all.write(&id, "a.txt", "x", None).is_err());
        assert_eq!(all.find(&id, "A.T"), vec!["a.txt"]);
        assert_eq!(folders(&temp.path().join("state")).list().len(), 1);
    }
}
