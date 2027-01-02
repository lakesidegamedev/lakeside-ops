//! Lends this computer to the studio's build queue while it has room to spare.
//!
//! The app asks its own server for work, so nothing here listens. A job is one
//! package script or cargo command, run in a folder of its own at the lowest
//! priority, inside fixed limits for processor and memory, and without the
//! owner's keys in its surroundings. With the owner here it makes do with less,
//! and when they need the room it stops and the queue runs it somewhere else.
use crate::{client::Client, error::{Error, Result}, machine::{self, Limits}, routes::plain_id, settings::Settings, Emit};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::VecDeque, fs, path::{Path, PathBuf}, process::Stdio, sync::{Arc, Mutex}, time::{Duration, Instant}};
use tokio::{io::AsyncReadExt, process::{Child, Command}, sync::Notify};

const IDLE: u64 = 300;
/// What everything else may use before lent work makes way.
const OTHERS: f64 = 0.55;
/// Free memory to begin with, and the least to leave for the owner while it runs.
const TO_START: u64 = 10;
const TO_LEAVE: u64 = 3;
const LOG: usize = 200 * 1024;
const GB: u64 = 1024 * 1024 * 1024;
const RUNNERS: &[&str] = &["npm", "npx", "pnpm", "yarn", "bun", "cargo"];
/// What a build needs from its surroundings. Everything else, keys above all, stays out.
const SURROUNDINGS: &[&str] = &[
    "PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE", "LANG", "CARGO_HOME", "RUSTUP_HOME",
];

/// How busy the computer is.
#[derive(Clone, Copy, Default, Debug)]
pub struct Load { pub idle: Option<u64>, pub full_screen: bool, pub cpu: f64, pub gpu: Option<f64>, pub ram: u64, pub ram_free: u64, pub disk_free: u64, pub cores: usize }
/// Reads the load. The window's side knows how to ask the system.
pub type Probe = Arc<dyn Fn() -> Load + Send + Sync>;

pub struct Worker { client: Arc<Client>, settings: Arc<Settings>, emit: Emit, probe: Probe, home: PathBuf, name: String, now: Mutex<Now>, given: Mutex<Limits>, changed: Notify, pace: f64 }
#[derive(Clone, Default)]
struct Now { offered: bool, job: Option<String>, label: String, why: String, load: Load, runners: Vec<&'static str> }

/// Why this is not a moment to work, in words the owner reads. None when it is.
fn excuse(load: &Load, runners: &[&str], prepared: bool) -> Option<&'static str> {
    if runners.is_empty() { return Some("Needs Git and Node.js on this computer"); }
    // Fetching a whole project's packages would be felt in an online game. After that only small changes come in.
    if load.full_screen && !prepared { return Some("Setting up once your game is over"); }
    if load.cpu > OTHERS { return Some("You need the processor"); }
    if load.ram_free < TO_START * GB { return Some("Not enough free memory"); }
    (load.disk_free < 25 * GB).then_some("Not enough free disk space")
}

/// Somebody is at the keyboard, or plays with a controller.
fn in_use(load: &Load) -> bool { load.full_screen || load.idle.is_some_and(|s| s < IDLE) }
/// What the work may have at this moment.
fn limits(choice: &Value, load: &Load) -> Limits { let most = Limits::of(choice, load.ram); if in_use(load) { most.shared() } else { most } }

/// Only plain package scripts and cargo, however the server was talked into asking.
fn checked(job: &Value) -> Result<Vec<String>> {
    let command: Vec<String> = job["command"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect();
    let safe = |text: &str| !text.is_empty() && text.len() < 400 && !text.contains(['\0', '\n', '\r', '"', '%', '&', '|', '<', '>', '^', '!']);
    let named = |name: &str| job[name].as_str().is_some_and(plain_id);
    let commit = |v: &Value| v.as_str().is_some_and(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()));
    let fine = command.len() == job["command"].as_array().map_or(0, Vec::len) && command.len() < 60 && command.first().is_some_and(|c| RUNNERS.contains(&c.as_str()))
        && command.iter().all(|c| safe(c)) && named("id") && named("repo") && commit(&job["sha"]) && (job["base"].is_null() || commit(&job["base"]));
    if fine { Ok(command) } else { Err(Error::refused("That is not a job this computer takes.")) }
}

fn program(name: &str) -> String { if cfg!(windows) && matches!(name, "npm" | "npx" | "pnpm" | "yarn") { format!("{name}.cmd") } else { name.into() } }
fn found(name: &str) -> Option<PathBuf> {
    let file = if cfg!(windows) && name != "npm" && name != "npx" && name != "pnpm" && name != "yarn" { format!("{name}.exe") } else { program(name) };
    std::env::split_paths(&std::env::var_os("PATH")?).map(|dir| dir.join(&file)).find(|path| path.is_file())
}
/// The shell that comes with Git for Windows. Package scripts are written for it.
fn bash() -> Option<PathBuf> {
    if !cfg!(windows) { return None; }
    found("git").and_then(|git| git.ancestors().map(|dir| dir.join("bin").join("bash.exe")).find(|path| path.is_file()))
}

fn quiet(name: &str, dir: &Path, told: &[(&'static str, String)]) -> Command {
    let mut command = Command::new(program(name));
    command.current_dir(dir).env_clear().stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    for (key, value) in std::env::vars_os() {
        if key.to_str().is_some_and(|k| SURROUNDINGS.contains(&k.to_ascii_uppercase().as_str())) { command.env(key, value); }
    }
    command.envs([("CI", "1"), ("HUSKY", "0"), ("LAKESIDE_CHECK_SCHEDULER", "1"), ("GIT_TERMINAL_PROMPT", "0")]);
    command.envs(told.iter().map(|(key, value)| (key, value)));
    if let Some(bash) = bash() { command.env("npm_config_script_shell", bash); }
    // Lowest priority and no console window. Everything a job starts inherits both.
    #[cfg(windows)]
    command.creation_flags(0x0000_0040 | 0x0800_0000);
    #[cfg(unix)]
    command.process_group(0);
    command
}

/// A job starts others, and all of them have to go.
async fn end(child: &mut Child) {
    if let Some(id) = child.id() {
        #[cfg(windows)]
        let mut all = { let mut c = Command::new("taskkill"); c.args(["/T", "/F", "/PID", &id.to_string()]).creation_flags(0x0800_0000); c };
        #[cfg(unix)]
        let mut all = { let mut c = Command::new("kill"); c.args(["-KILL", "--", &format!("-{id}")]); c };
        let _ = all.stdout(Stdio::null()).stderr(Stdio::null()).status().await;
    }
    let _ = child.kill().await;
}

fn keep(log: &Mutex<VecDeque<u8>>, bytes: &[u8]) {
    let mut log = log.lock().unwrap();
    log.extend(bytes);
    let over = log.len().saturating_sub(LOG);
    log.drain(..over);
}

impl Worker {
    pub fn new(client: Arc<Client>, settings: Arc<Settings>, emit: Emit, probe: Probe, home: PathBuf, name: String, pace: f64) -> Arc<Self> {
        Arc::new(Self { client, settings, emit, probe, home, name, now: Mutex::default(), given: Mutex::new(Limits::of(&Value::Null, 0)), changed: Notify::new(), pace })
    }
    /// On unless the owner turned it off.
    pub fn on(&self) -> bool { self.settings.get("work") != false }
    pub fn set(self: &Arc<Self>, on: bool) { self.settings.set("work", json!(on)); self.changed.notify_one(); self.tell(); }
    /// Light, half or most. A check that is running keeps what it was given.
    pub fn allow(&self, choice: &str) { self.settings.set("workLimit", Limits::state(&json!(choice))); self.tell(); }
    /// Andy opens with Windows on a computer that is lent, unless the owner turned that off.
    fn opens(&self) -> bool { self.settings.get("workStart") != false }
    pub fn open_at_start(&self, on: bool) { self.settings.set("workStart", json!(on)); machine::open_at_start(on); self.tell(); }
    pub fn state(&self) -> Value {
        let now = self.now.lock().unwrap().clone();
        let state = if !self.on() { "Off".into() } else if now.job.is_some() { format!("Running {}", now.label) } else if now.why.is_empty() { "Ready".into() } else { now.why };
        json!({"offered": now.offered, "on": self.on(), "busy": now.job.is_some(), "state": state, "limit": Limits::state(&self.settings.get("workLimit")), "memory": Limits::of(&self.settings.get("workLimit"), now.load.ram).ram / GB, "start": self.opens()})
    }
    fn tell(&self) { let mut said = self.state(); said["type"] = json!("work"); (self.emit)(said); }
    fn wait(&self, seconds: u64) -> Duration { Duration::from_secs_f64(seconds as f64 * self.pace) }

    pub async fn run(self: Arc<Self>) {
        let mut last = Value::Null;
        loop {
            let mut pause = 60;
            if self.client.paired() {
                match self.hello(None).await {
                    Ok(answer) => {
                        let known = std::mem::replace(&mut self.now.lock().unwrap().offered, true);
                        if !known && self.opens() { machine::open_at_start(true); }
                        if self.on() && self.now.lock().unwrap().why.is_empty() { pause = 15; }
                        if answer["job"].is_object() && self.on() { self.work(&answer["job"]).await; pause = 1; }
                    }
                    // Not this person's to lend, or an older server. Ask again now and then.
                    Err(error) if error.status == 404 || error.status == 403 => { self.now.lock().unwrap().offered = false; pause = 1800; }
                    Err(_) => {}
                }
                let state = self.state();
                if state != last { self.tell(); last = state; }
            }
            // Turned off means quiet. The server was told once, above.
            if !self.on() { self.changed.notified().await; continue; }
            tokio::select! { _ = tokio::time::sleep(self.wait(pause)) => {} _ = self.changed.notified() => {} }
        }
    }

    async fn hello(&self, job: Option<&str>) -> Result<Value> {
        let probe = self.probe.clone();
        let (load, runners) = tokio::task::spawn_blocking(move || {
            let git = found("git").is_some();
            (probe(), RUNNERS.iter().copied().filter(|name| git && found(name).is_some()).collect::<Vec<_>>())
        }).await.unwrap_or_default();
        let prepared = fs::read_dir(&self.home).into_iter().flatten().flatten().any(|dir| dir.path().join(".git").join("packages").is_file());
        let why = excuse(&load, &runners, prepared).unwrap_or_default();
        { let mut now = self.now.lock().unwrap(); now.load = load; now.why = why.into(); now.runners = runners.clone(); }
        let have: serde_json::Map<String, Value> = fs::read_dir(&self.home).into_iter().flatten().flatten()
            .filter_map(|dir| Some((dir.file_name().into_string().ok()?, json!(fs::read_to_string(dir.path().join(".git").join("lent")).ok()?.trim())))).collect();
        let on = self.on();
        self.client.lend("", json!({
            "name": self.name, "on": on, "ready": on && job.is_none() && why.is_empty(), "why": why, "job": job, "cores": load.cores, "cpu": load.cpu,
            "gpu": load.gpu, "ram": load.ram, "ramFree": load.ram_free, "runners": runners, "have": have,
        })).await
    }

    async fn work(self: &Arc<Self>, job: &Value) {
        let id = job["id"].as_str().unwrap_or_default().to_string();
        { let mut now = self.now.lock().unwrap(); now.job = Some(id.clone()); now.label = job["label"].as_str().unwrap_or("a check").chars().take(80).collect(); }
        self.tell();
        let log = Arc::new(Mutex::new(VecDeque::new()));
        let (state, exit) = match checked(job) {
            Ok(command) => {
                let done = self.perform(job, &command, &log);
                tokio::pin!(done);
                let (mut crowded, limit) = (0, Instant::now() + self.wait(job["timeout"].as_u64().unwrap_or(3600).clamp(60, 14_400) + 1200));
                loop {
                    tokio::select! {
                        ended = &mut done => break match ended { Ok(0) => ("passed", Some(0)), Ok(code) => ("failed", Some(code)), Err(error) => { keep(&log, format!("\n{}\n", error.message).as_bytes()); ("handed_back", None) } },
                        // Dropping the work ends it, down to the last process.
                        _ = tokio::time::sleep(self.wait(15)) => {
                            let gone = matches!(self.hello(Some(&id)).await, Err(error) if error.status == 404 || error.status == 401);
                            let load = self.now.lock().unwrap().load;
                            // Sitting down or starting a game narrows it at once. What it was given in memory stays.
                            let mut now = limits(&self.settings.get("workLimit"), &load);
                            now.ram = self.given.lock().unwrap().ram;
                            machine::limit(now);
                            // The reading includes this work. One busy moment is nothing, two in a row is need.
                            crowded = if load.cpu > OTHERS + now.cpu { crowded + 1 } else { 0 };
                            if gone || crowded > 1 || load.ram_free < TO_LEAVE * GB || !self.on() || Instant::now() > limit { break ("handed_back", None); }
                        }
                        _ = self.changed.notified() => if !self.on() { break ("handed_back", None); },
                    }
                }
            }
            Err(error) => { keep(&log, error.message.as_bytes()); ("handed_back", None) }
        };
        let said = String::from_utf8_lossy(log.lock().unwrap().make_contiguous()).into_owned();
        let _ = self.client.lend(&format!("/{id}"), json!({"state": state, "exit": exit, "log": said})).await;
        self.now.lock().unwrap().job = None;
        self.tell();
    }

    /// Get the files, get the packages when they changed, run the command. Returns its exit code.
    async fn perform(&self, job: &Value, command: &[String], log: &Arc<Mutex<VecDeque<u8>>>) -> Result<i32> {
        let failed = |what: &str| Error::refused(format!("This computer could not {what}."));
        let (id, sha, dir) = (job["id"].as_str().unwrap_or_default(), job["sha"].as_str().unwrap_or_default(), self.home.join(job["repo"].as_str().unwrap_or_default()));
        fs::create_dir_all(&dir).map_err(|_| failed("make a folder for it"))?;
        let load = self.now.lock().unwrap().load;
        let limits = limits(&self.settings.get("workLimit"), &load);
        *self.given.lock().unwrap() = limits;
        let told = limits.told(load.cores);
        let step = |name: &str, args: &[String]| step(name.to_string(), args.to_vec(), dir.clone(), log.clone(), limits, told.clone());
        let git = |args: Vec<String>| step("git", &args);
        let words = |args: &[&str]| args.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        if !dir.join(".git").is_dir() {
            if git(words(&["init", "-q"])).await? != 0 { return Err(failed("start a copy of the project")); }
            for (key, value) in [("core.longpaths", "true"), ("core.autocrlf", "false"), ("core.fsmonitor", "false"), ("core.hooksPath", ".git/none")] { git(words(&["config", key, value])).await?; }
        }
        if job["base"] != job["sha"] {
            let bundle = dir.join(".git").join("lent.bundle");
            self.client.fetch(&format!("/app/v1/pc/{id}/source"), &bundle).await?;
            let got = git(vec!["fetch".into(), "-q".into(), "--no-tags".into(), bundle.to_string_lossy().into_owned(), "+refs/lakeside-pc/sent:refs/lakeside-pc/sent".into()]).await?;
            let _ = fs::remove_file(&bundle);
            if got != 0 { let _ = fs::remove_file(dir.join(".git").join("lent")); return Err(failed("read the project's files")); }
        }
        if git(words(&["checkout", "-q", "-f", "--detach", sha])).await? != 0 || git(words(&["clean", "-q", "-fd"])).await? != 0 {
            let _ = fs::remove_file(dir.join(".git").join("lent"));
            return Err(failed("lay out the project's files"));
        }
        let _ = fs::write(dir.join(".git").join("lent"), sha);
        if let Ok(lock) = fs::read(dir.join("package-lock.json")) {
            let mark: String = Sha256::digest(&lock).iter().map(|b| format!("{b:02x}")).collect();
            let noted = dir.join(".git").join("packages");
            if fs::read_to_string(&noted).unwrap_or_default() != mark || !dir.join("node_modules").is_dir() {
                if self.now.lock().unwrap().load.full_screen { return Err(Error::refused("New packages can wait until the game is over.")); }
                let _ = fs::remove_file(&noted);
                if step("npm", &words(&["ci", "--no-audit", "--no-fund"])).await? != 0 { return Err(failed("install the project's packages")); }
                let _ = fs::write(&noted, mark);
            }
        }
        step(&command[0], &command[1..]).await
    }
}

/// One process, its words kept, and nothing left behind when it is dropped half way.
async fn step(name: String, args: Vec<String>, dir: PathBuf, log: Arc<Mutex<VecDeque<u8>>>, limits: Limits, told: Vec<(&'static str, String)>) -> Result<i32> {
    struct Leash(Option<Child>);
    impl Drop for Leash { fn drop(&mut self) { if let Some(mut child) = self.0.take() { tokio::spawn(async move { end(&mut child).await }); } } }
    let mut child = quiet(&name, &dir, &told).args(args).spawn().map_err(|_| Error::refused(format!("This computer could not start {name}.")))?;
    let (out, err) = (child.stdout.take(), child.stderr.take());
    #[cfg(windows)]
    let held = child.raw_handle().is_some_and(|handle| machine::hold(handle, limits));
    #[cfg(not(windows))]
    let held = { let _ = limits; true };
    let mut leash = Leash(Some(child));
    if !held { return Err(Error::refused("Windows would not limit what this may use, so it did not run.")); }
    let (a, b) = (log.clone(), log.clone());
    let read = async move { if let Some(mut out) = out { let mut some = [0u8; 8192]; while let Ok(n @ 1..) = out.read(&mut some).await { keep(&a, &some[..n]); } } };
    let hear = async move { if let Some(mut err) = err { let mut some = [0u8; 8192]; while let Ok(n @ 1..) = err.read(&mut some).await { keep(&b, &some[..n]); } } };
    let ended = async { leash.0.as_mut().expect("it was just started").wait().await };
    let (ended, _, _) = tokio::join!(ended, read, hear);
    leash.0 = None;
    ended.map(|status| status.code().unwrap_or(1)).map_err(|_| Error::refused(format!("{name} could not be followed.")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_works_while_there_is_room() {
        let calm = Load { idle: Some(600), full_screen: false, cpu: 0.05, gpu: Some(0.02), ram: 64 * GB, ram_free: 40 * GB, disk_free: 500 * GB, cores: 24 };
        assert_eq!(excuse(&calm, &["npm"], false), None);
        // At the keyboard or in a game is fine while there is room.
        let playing = Load { idle: Some(2), full_screen: true, cpu: 0.4, gpu: Some(0.95), ram_free: 14 * GB, ..calm };
        assert_eq!(excuse(&playing, &["npm"], true), None);
        assert_eq!(limits(&Value::Null, &playing), Limits { cpu: 0.25, ram: 16 * GB, aside: true });
        assert_eq!(limits(&Value::Null, &calm), Limits { cpu: 0.5, ram: 16 * GB, aside: false });
        assert!(in_use(&Load { full_screen: false, ..playing }));
        assert_eq!(excuse(&playing, &["npm"], false), Some("Setting up once your game is over"));
        assert_eq!(excuse(&Load { cpu: 0.7, ..playing }, &["npm"], true), Some("You need the processor"));
        assert_eq!(excuse(&Load { ram_free: GB, ..calm }, &["npm"], true), Some("Not enough free memory"));
        assert!(excuse(&calm, &[], true).is_some());
    }

    #[test]
    fn only_plain_jobs_are_taken() {
        let job = json!({"id": "2026-ab", "repo": "AHDGame", "sha": "a".repeat(40), "base": null, "command": ["npm", "run", "typecheck"]});
        assert_eq!(checked(&job).unwrap().len(), 3);
        for (name, value) in [("command", json!(["powershell", "x"])), ("command", json!(["npm", "run", "a & del b"])), ("command", json!(["npm", 1])), ("command", json!([])), ("repo", json!("../up")), ("sha", json!("main")), ("id", json!("a/b"))] {
            let mut wrong = job.clone();
            wrong[name] = value;
            assert!(checked(&wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn no_keys_reach_a_job() {
        assert!(!SURROUNDINGS.iter().any(|name| name.contains("TOKEN") || name.contains("KEY") || name.contains("SECRET")));
    }
}
