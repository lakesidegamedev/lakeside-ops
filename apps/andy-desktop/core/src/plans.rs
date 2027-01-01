//! The owner's own Claude, ChatGPT, Gemini and OpenCode plans.
//!
//! Each one is the maker's own program, installed and signed in on this
//! computer by the person using it. Andy starts it, hands it the question and
//! the studio tools, and shows what it says. He never sees a sign-in, never
//! holds one, and nothing here passes through his server.
use crate::{error::{Error, Result}, relay::{Gate, Guest, Relay}, routes::plain_id, tools::Tools, Emit};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::{HashMap, HashSet}, path::{Path, PathBuf}, process::Stdio, sync::{Arc, Mutex}, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines}, process::{Child, ChildStdin, ChildStdout, Command}, sync::oneshot, time::timeout};
use tokio_util::sync::CancellationToken;

pub const MARK: &str = "plan:";
const KEY: &str = "ANDY_TOOLS_KEY";
/// How long a program may wait for a yes on one tool.
const PATIENCE: u64 = 3600;
/// Keys and leftovers that would quietly bill something other than the plan.
const LEFT_OUT: &[&str] = &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];
const BRIEF: &str = "You are answering inside Andy, the desktop app of a small game studio. The studio's own tools are connected as MCP servers whose names start with studio. Use them for anything about the game, its players, tickets or infrastructure instead of guessing, and say so when they do not answer. When a tool or command would change something, just use it: Andy shows the person a card and waits for their yes, so never ask for permission in words. A no is final. Lead with the answer, in plain words, and keep it short.";
/// OpenCode allows everything unless it is told otherwise.
const OPENCODE: &str = r#"{"permission":{"*":"ask","read":"allow","glob":"allow","grep":"allow","list":"allow","todowrite":"allow","todoread":"allow","skill":"allow","websearch":"allow","execute":"allow","studio*":"allow"},"experimental":{"mcp_timeout":3600000}}"#;

#[derive(Clone, Copy, PartialEq)]
enum Speaks { Claude, Codex, Acp }

struct Service { id: &'static str, name: &'static str, program: &'static str, speaks: Speaks, login: &'static [&'static str], windows: &'static str, unix: &'static str }

/// The makers' own installers, as their own pages give them.
const SERVICES: &[Service] = &[
    Service { id: "claude", name: "Claude", program: "claude", speaks: Speaks::Claude, login: &["auth", "login"], windows: "irm https://claude.ai/install.ps1 | iex", unix: "curl -fsSL https://claude.ai/install.sh | bash" },
    Service { id: "chatgpt", name: "ChatGPT", program: "codex", speaks: Speaks::Codex, login: &["login"], windows: "irm https://chatgpt.com/codex/install.ps1 | iex", unix: "curl -fsSL https://chatgpt.com/codex/install.sh | sh" },
    Service { id: "gemini", name: "Gemini", program: "agy", speaks: Speaks::Acp, login: &["login"], windows: "irm https://antigravity.google/cli/install.ps1 | iex", unix: "curl -fsSL https://antigravity.google/cli/install.sh | bash" },
    Service { id: "opencode", name: "OpenCode", program: "opencode", speaks: Speaks::Acp, login: &["auth", "login"], windows: "winget install --id Anomaly.OpenCode --exact", unix: "curl -fsSL https://opencode.ai/install | bash" },
];
fn service(id: &str) -> Result<&'static Service> { SERVICES.iter().find(|s| s.id == id).ok_or_else(|| Error::refused("That is not a service Andy knows.")) }

#[derive(Deserialize)]
pub struct Turn {
    pub chat: String,
    pub provider: String,
    pub model: String,
    pub messages: Vec<crate::providers::Said>,
    /// None is every studio tool this person has.
    #[serde(default)]
    pub servers: Option<Vec<String>>,
    /// Where the program left off, so it remembers without being told again.
    #[serde(default)]
    pub session: Option<String>,
}

pub struct Plans {
    tools: Arc<Tools>,
    relay: Arc<Relay>,
    emit: Emit,
    home: PathBuf,
    running: Mutex<HashMap<String, CancellationToken>>,
    asked: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    /// Extra places to look, for tests.
    places: Vec<PathBuf>,
}

/// An app opened from the Dock or the Start menu does not see what a terminal
/// sees, so the makers' usual folders are looked in as well.
fn places() -> Vec<PathBuf> {
    let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let mut all: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        all.extend([".local/bin", ".opencode/bin", ".npm-global/bin", ".bun/bin", ".volta/bin", "scoop/shims"].map(|end| home.join(end)));
    }
    if cfg!(windows) {
        if let Some(app) = var("LOCALAPPDATA") { all.extend(["agy/bin", "Programs/OpenAI/Codex/bin", "Microsoft/WinGet/Links", "Programs/OpenCode", "pnpm"].map(|end| app.join(end))); }
        if let Some(app) = var("APPDATA") { all.push(app.join("npm")); }
    } else {
        all.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    all
}
fn find(program: &str, places: &[PathBuf]) -> Option<PathBuf> {
    let endings: &[&str] = if cfg!(windows) { &[".exe", ".cmd"] } else { &[""] };
    places.iter().filter(|p| p.is_absolute()).flat_map(|dir| endings.iter().map(move |end| dir.join(format!("{program}{end}")))).find(|path| path.is_file())
}
fn start(path: &Path, dir: &Path, places: &[PathBuf]) -> Command {
    let mut command = Command::new(path);
    command.current_dir(dir).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if let Ok(path) = std::env::join_paths(places) { command.env("PATH", path); }
    for name in LEFT_OUT { command.env_remove(name); }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    #[cfg(unix)]
    command.process_group(0);
    command
}

/// One running program, spoken to a line of JSON at a time.
struct Line { child: Child, tell: ChildStdin, hear: Lines<BufReader<ChildStdout>>, last: Arc<Mutex<String>>, serial: u64 }
impl Line {
    fn open(mut command: Command) -> Result<Self> {
        let mut child = command.spawn().map_err(|_| Error::refused("That program did not start. Try installing it again."))?;
        let (tell, hear, mut wrong) = (child.stdin.take().unwrap(), child.stdout.take().unwrap(), child.stderr.take().unwrap());
        let last = Arc::new(Mutex::new(String::new()));
        let kept = last.clone();
        tokio::spawn(async move {
            let mut bytes = [0u8; 4096];
            while let Ok(n @ 1..) = wrong.read(&mut bytes).await {
                let mut last = kept.lock().unwrap();
                last.push_str(&String::from_utf8_lossy(&bytes[..n]));
                if last.len() > 8000 { *last = last.chars().rev().take(2000).collect::<Vec<_>>().into_iter().rev().collect(); }
            }
        });
        Ok(Self { child, tell, hear: BufReader::with_capacity(64 * 1024, hear).lines(), last, serial: 0 })
    }
    async fn say(&mut self, value: &Value) -> Result<()> {
        let sent = async { self.tell.write_all(format!("{value}\n").as_bytes()).await?; self.tell.flush().await }.await;
        if sent.is_err() { return Err(self.lost()); }
        Ok(())
    }
    /// The next thing it says. Anything that is not JSON is chatter.
    async fn next(&mut self) -> Result<Value> {
        loop {
            match self.hear.next_line().await {
                Ok(Some(line)) => if let Ok(value) = serde_json::from_str(&line) { return Ok(value); },
                _ => { tokio::time::sleep(Duration::from_millis(50)).await; return Err(self.lost()); }
            }
        }
    }
    fn lost(&self) -> Error {
        let last = self.last.lock().unwrap();
        let words = last.lines().rev().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
        Error::new(502, "model", if words.is_empty() { "It stopped before it answered.".into() } else { words.chars().filter(|c| !c.is_control()).take(300).collect::<String>() })
    }
    async fn request(&mut self, method: &str, params: Value) -> Result<u64> {
        self.serial += 1;
        self.say(&json!({"jsonrpc": "2.0", "id": self.serial, "method": method, "params": params})).await?;
        Ok(self.serial)
    }
    /// Asks and waits, for the steps before a conversation starts.
    async fn ask(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.request(method, params).await?;
        loop {
            let value = timeout(Duration::from_secs(60), self.next()).await.map_err(|_| Error::new(504, "model", "It took too long to start."))??;
            if value["method"].is_null() && value["id"] == id { return settled(value); }
            if value["method"].is_string() && !value["id"].is_null() { self.refuse(&value["id"]).await?; }
        }
    }
    async fn reply(&mut self, id: &Value, result: Value) -> Result<()> { self.say(&json!({"jsonrpc": "2.0", "id": id, "result": result})).await }
    async fn refuse(&mut self, id: &Value) -> Result<()> { self.say(&json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Andy does not offer that."}})).await }
}
impl Drop for Line {
    /// These programs start others, and all of them have to go.
    fn drop(&mut self) {
        if let Some(id) = self.child.id() {
            #[cfg(windows)]
            { use std::os::windows::process::CommandExt; let _ = std::process::Command::new("taskkill").args(["/T", "/F", "/PID", &id.to_string()]).creation_flags(0x0800_0000).stdout(Stdio::null()).stderr(Stdio::null()).spawn(); }
            #[cfg(unix)]
            { let _ = std::process::Command::new("kill").args(["-KILL", "--", &format!("-{id}")]).stdout(Stdio::null()).stderr(Stdio::null()).status(); }
        }
    }
}
fn settled(value: Value) -> Result<Value> {
    if value["error"].is_null() { return Ok(value["result"].clone()); }
    let said = value["error"]["data"]["message"].as_str().or(value["error"]["message"].as_str()).unwrap_or("It could not answer.");
    Err(Error::new(502, "model", said.chars().take(300).collect::<String>()))
}

/// "studio-engine" from a tool the program names its own way.
fn ours(name: &str) -> bool { name.starts_with("studio-") }
fn doing(tool: &str) -> String { format!("Using {}", tool.rsplit("__").next().unwrap_or(tool).replace(['_', '-'], " ")) }
fn action(name: &str) -> &'static str {
    match name {
        "Bash" | "PowerShell" | "execute" | "command" => "Running a command",
        "Read" | "Glob" | "Grep" | "read" | "search" => "Reading files",
        "Edit" | "Write" | "NotebookEdit" | "edit" | "delete" | "move" | "files" => "Changing files",
        "WebSearch" | "WebFetch" | "fetch" | "web" => "Looking on the web",
        "ToolSearch" => "Finding the right tool",
        "Task" | "Agent" => "Handing off a part",
        _ => "Working",
    }
}

/// What one turn has shown so far, in the window's own words.
struct Show<'a> { plans: &'a Plans, chat: &'a str, said: bool, refused: bool, steps: HashMap<String, (String, bool)> }
impl Show<'_> {
    fn tell(&self, news: Value) { self.plans.say(self.chat, news); }
    fn words(&mut self, text: &str) { if !text.is_empty() { self.said = true; self.tell(json!({"kind": "delta", "text": text})); } }
    fn thinking(&self) { self.tell(json!({"kind": "thinking"})); }
    /// What was said before a tool was an update, not the answer.
    fn update(&mut self) { if std::mem::take(&mut self.said) { self.tell(json!({"kind": "update"})); } }
    fn step(&mut self, id: &str, label: &str, state: &str) {
        let done = state != "running";
        if self.steps.get(id).is_some_and(|(before, over)| *over || (!done && before == label)) { return; }
        if !self.steps.contains_key(id) { self.update(); }
        self.steps.insert(id.into(), (label.into(), done));
        self.tell(json!({"kind": "step", "id": id, "label": label, "state": state}));
    }
    fn finish(&mut self, id: &str, failed: bool) {
        if let Some((label, false)) = self.steps.get(id).cloned() { self.step(id, &label, if failed { "failed" } else { "done" }); }
    }
    async fn may(&mut self, what: Value) -> bool {
        let yes = self.plans.may(self.chat, what).await;
        self.refused |= !yes;
        yes
    }
    fn session(&self, id: &str) { self.tell(json!({"kind": "session", "session": id})); }
}

impl Plans {
    pub fn new(tools: Arc<Tools>, relay: Arc<Relay>, emit: Emit, home: PathBuf) -> Arc<Self> { Self::looking(tools, relay, emit, home, places()) }
    pub fn looking(tools: Arc<Tools>, relay: Arc<Relay>, emit: Emit, home: PathBuf, places: Vec<PathBuf>) -> Arc<Self> {
        Arc::new(Self { tools, relay, emit, home, running: Mutex::default(), asked: Mutex::default(), places })
    }
    fn say(&self, chat: &str, mut news: Value) {
        news["type"] = json!("local");
        news["chat"] = json!(chat);
        (self.emit)(news);
    }
    fn room(&self, name: &str) -> Result<PathBuf> {
        let dir = self.home.join(name);
        std::fs::create_dir_all(&dir).map_err(|_| Error::refused("Andy could not make a folder for this chat."))?;
        Ok(dir)
    }

    // Who is here -------------------------------------------------------------------

    /// Each service: missing, signed out or ready, and what it can run.
    pub async fn state(&self) -> Value {
        json!(futures_util::future::join_all(SERVICES.iter().map(|service| async move {
            let mut out = json!({"id": format!("{MARK}{}", service.id), "name": service.name, "state": "missing", "plan": null, "models": []});
            let Some(path) = find(service.program, &self.places) else { return out };
            out["state"] = json!("out");
            if let Ok(Ok((plan, models))) = timeout(Duration::from_secs(45), self.look(service, &path)).await {
                if !models.is_empty() { out["state"] = json!("ready"); out["plan"] = json!(plan); out["models"] = json!(models); }
            }
            out
        })).await)
    }
    async fn look(&self, service: &Service, path: &Path) -> Result<(Option<String>, Vec<Value>)> {
        let dir = self.room("looking")?;
        let model = |id: &str, name: &str| json!({"id": id, "name": name});
        match service.speaks {
            Speaks::Claude => {
                let said: Value = serde_json::from_str(&self.run(path, &dir, &["auth", "status"]).await?).unwrap_or_default();
                if said["loggedIn"] != true { return Ok((None, vec![])); }
                let mut command = start(path, &dir, &self.places);
                command.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config"]);
                let mut line = Line::open(command)?;
                line.say(&json!({"type": "control_request", "request_id": "models", "request": {"subtype": "initialize"}})).await?;
                let answer = loop { let v = line.next().await?; if v["type"] == "control_response" { break v; } };
                let models = answer["response"]["response"]["models"].as_array().into_iter().flatten().filter(|m| m["value"] != "default" && m["overflow"] != true)
                    .filter_map(|m| Some(model(m["value"].as_str()?, m["displayName"].as_str()?))).collect();
                Ok((said["subscriptionType"].as_str().map(tidy), models))
            }
            Speaks::Codex => {
                let mut command = start(path, &dir, &self.places);
                command.arg("app-server");
                let mut line = self.greet_codex(command).await?;
                let account = line.ask("account/read", json!({"refreshToken": false})).await?["account"].clone();
                if account.is_null() { return Ok((None, vec![])); }
                let models = line.ask("model/list", json!({})).await?["data"].as_array().into_iter().flatten().filter(|m| m["hidden"] != true)
                    .filter_map(|m| Some(model(m["id"].as_str()?, m["displayName"].as_str()?))).collect();
                Ok((account["planType"].as_str().map(tidy), models))
            }
            Speaks::Acp => {
                let said = self.run(path, &dir, &["models"]).await?;
                let models = said.lines().filter_map(|row| {
                    let (id, name) = row.split_once('\t').unwrap_or((row, row));
                    let id = id.trim();
                    // Other lines are the program talking, and other makers' models have their own row.
                    let real = !id.is_empty() && !id.contains(' ') && id.contains(['/', '-']) && (service.id != "gemini" || id.starts_with("gemini"));
                    real.then(|| model(id, name.trim()))
                }).collect();
                Ok((None, models))
            }
        }
    }
    async fn run(&self, path: &Path, dir: &Path, words: &[&str]) -> Result<String> {
        let done = start(path, dir, &self.places).args(words).stdin(Stdio::null()).output().await.map_err(|_| Error::refused("That program did not start. Try installing it again."))?;
        Ok(String::from_utf8_lossy(&done.stdout).into_owned())
    }

    /// Opens a terminal the owner can see, running the maker's own installer or
    /// sign-in. Whatever they type there stays between them and the maker.
    pub fn set_up(&self, id: &str, what: &str) -> Result<()> {
        let service = service(id.strip_prefix(MARK).unwrap_or(id))?;
        let failed = |_| Error::refused("The terminal did not open.");
        let dir = self.room("looking")?;
        let mut command = match what {
            "install" => terminal(if cfg!(windows) { service.windows } else { service.unix }, &dir).map_err(failed)?,
            "signin" => {
                let path = find(service.program, &self.places).ok_or_else(|| Error::refused("Install it first."))?;
                terminal(&sign_in(&path, service.login), &dir).map_err(failed)?
            }
            _ => return Err(Error::refused("That is not something this can do.")),
        };
        for name in LEFT_OUT { command.env_remove(name); }
        command.spawn().map(drop).map_err(failed)
    }

    // Talking ------------------------------------------------------------------------

    pub fn stop(&self, chat: &str) { if let Some(stop) = self.running.lock().unwrap().remove(chat) { stop.cancel(); } }
    pub fn answer(&self, call: &str, yes: bool) { if let Some(waiting) = self.asked.lock().unwrap().remove(call) { let _ = waiting.send(yes); } }

    pub fn chat(self: &Arc<Self>, turn: Turn) {
        let (me, stop, chat) = (self.clone(), CancellationToken::new(), turn.chat.clone());
        if let Some(before) = self.running.lock().unwrap().insert(chat.clone(), stop.clone()) { before.cancel(); }
        tokio::spawn(async move {
            let end = tokio::select! {
                _ = stop.cancelled() => json!({"kind": "stopped"}),
                done = me.converse(&turn) => match done { Ok(()) => json!({"kind": "done"}), Err(error) => json!({"kind": "failed", "message": error.message}) },
            };
            if !stop.is_cancelled() { me.running.lock().unwrap().remove(&chat); }
            me.say(&chat, end);
        });
    }
    async fn converse(self: &Arc<Self>, turn: &Turn) -> Result<()> {
        let service = service(turn.provider.strip_prefix(MARK).unwrap_or_default())?;
        if !plain_id(&turn.chat) { return Err(Error::refused("That chat could not be opened.")); }
        if turn.model.starts_with('-') { return Err(Error::refused("Pick a model first.")); }
        let path = find(service.program, &self.places).ok_or_else(|| Error::refused(format!("{} is not installed on this computer. Set it up in Settings, under Your models.", service.name)))?;
        let dir = self.room(&turn.chat)?;
        if self.tools.servers().is_empty() { self.tools.state().await; }
        let known: Vec<String> = self.tools.servers().into_iter().map(|s| s.key).filter(|key| turn.servers.as_ref().is_none_or(|only| only.contains(key))).collect();
        let (me, chat) = (self.clone(), turn.chat.clone());
        // Whatever the program itself allows, a studio tool that changes something waits here.
        let gate: Gate = Arc::new(move |tool, arguments| { let (me, chat) = (me.clone(), chat.clone()); Box::pin(async move { me.may(&chat, json!({"tool": tool, "arguments": arguments})).await }) });
        let guest = if known.is_empty() { None } else { Some(self.relay.invite(known, gate).await?) };
        let mut show = Show { plans: self, chat: &turn.chat, said: false, refused: false, steps: HashMap::new() };
        match service.speaks {
            Speaks::Claude => self.claude(&path, &dir, turn, guest.as_ref(), &mut show).await,
            Speaks::Codex => self.codex(&path, &dir, turn, guest.as_ref(), &mut show).await,
            Speaks::Acp => self.acp(service, &path, &dir, turn, guest.as_ref(), &mut show).await,
        }?;
        // Some of them simply stop at a no.
        if !show.said && show.refused { show.words("It stopped there, because you said no."); }
        Ok(())
    }
    /// Shows a card and waits for the owner.
    async fn may(&self, chat: &str, mut what: Value) -> bool {
        let (call, (yes, answer)) = (uuid::Uuid::new_v4().to_string(), oneshot::channel());
        self.asked.lock().unwrap().insert(call.clone(), yes);
        what["kind"] = json!("ask");
        what["call"] = json!(call);
        self.say(chat, what);
        answer.await.unwrap_or(false)
    }

    async fn claude(&self, path: &Path, dir: &Path, turn: &Turn, guest: Option<&Guest>, show: &mut Show<'_>) -> Result<()> {
        let servers: serde_json::Map<String, Value> = doors(guest).map(|(name, url)| (name, json!({"type": "http", "url": url, "headers": {"Authorization": format!("Bearer ${{{KEY}}}")}}))).collect();
        // The file names the key and never holds it.
        let setup = dir.join("tools.json");
        std::fs::write(&setup, json!({"mcpServers": servers}).to_string()).map_err(|_| Error::refused("Andy could not set up this chat."))?;
        let mut command = start(path, dir, &self.places);
        command.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose", "--permission-mode", "manual", "--permission-prompt-tool", "stdio", "--strict-mcp-config", "--mcp-config"]).arg(&setup).args(["--append-system-prompt", BRIEF]);
        if !turn.model.is_empty() { command.args(["--model", &turn.model]); }
        if let Some(session) = kept(turn) { command.args(["--resume", session]); }
        command.env("MCP_TOOL_TIMEOUT", (PATIENCE * 1000).to_string());
        if let Some(guest) = guest { command.env(KEY, &guest.key); }
        let mut line = Line::open(command)?;
        line.say(&json!({"type": "user", "message": {"role": "user", "content": question(turn)}})).await?;
        loop {
            let news = line.next().await?;
            // A part handed to a helper is not this conversation.
            if news["parent_tool_use_id"].is_string() { continue; }
            match news["type"].as_str().unwrap_or_default() {
                "system" if news["subtype"] == "init" => if let Some(id) = news["session_id"].as_str() { show.session(id); },
                "stream_event" => match news["event"]["delta"]["type"].as_str() {
                    Some("text_delta") => show.words(news["event"]["delta"]["text"].as_str().unwrap_or_default()),
                    Some("thinking_delta") => show.thinking(),
                    _ => {}
                },
                "assistant" => for part in parts(&news) {
                    if let (Some(id), Some(name)) = (part["id"].as_str(), part["name"].as_str()) { show.step(id, &if name.starts_with("mcp__") { doing(name) } else { action(name).into() }, "running"); }
                },
                "user" => for part in parts(&news) { if let Some(id) = part["tool_use_id"].as_str() { show.finish(id, part["is_error"] == true); } },
                "control_request" => {
                    let (id, request) = (news["request_id"].clone(), &news["request"]);
                    let answer = if request["subtype"] == "can_use_tool" {
                        let name = request["tool_name"].as_str().unwrap_or_default();
                        let yes = name.starts_with("mcp__studio-") || show.may(own(action(name), &request["input"])).await;
                        if yes { json!({"behavior": "allow", "updatedInput": request["input"]}) } else { json!({"behavior": "deny", "message": "The person said no to this. Do not try it again."}) }
                    } else { json!({}) };
                    line.say(&json!({"type": "control_response", "response": {"subtype": "success", "request_id": id, "response": answer}})).await?;
                }
                "result" => return if news["is_error"] == true { Err(Error::new(502, "model", first(&news["result"], &news["errors"][0]))) } else { Ok(()) },
                _ => {}
            }
        }
    }

    async fn greet_codex(&self, command: Command) -> Result<Line> {
        let mut line = Line::open(command)?;
        line.ask("initialize", json!({"clientInfo": {"name": "andy_desktop", "title": "Andy", "version": env!("CARGO_PKG_VERSION")}})).await?;
        line.say(&json!({"method": "initialized", "params": {}})).await?;
        Ok(line)
    }
    async fn codex(&self, path: &Path, dir: &Path, turn: &Turn, guest: Option<&Guest>, show: &mut Show<'_>) -> Result<()> {
        let mut command = start(path, dir, &self.places);
        command.arg("app-server");
        for (name, url) in doors(guest) {
            for setting in [format!("url='{url}'"), format!("bearer_token_env_var='{KEY}'"), format!("tool_timeout_sec={PATIENCE}")] { command.args(["-c", &format!("mcp_servers.{name}.{setting}")]); }
        }
        if let Some(guest) = guest { command.env(KEY, &guest.key); }
        let mut line = self.greet_codex(command).await?;
        let mut setup = json!({"cwd": dir, "approvalPolicy": "on-request", "sandbox": "read-only", "developerInstructions": BRIEF});
        if !turn.model.is_empty() { setup["model"] = json!(turn.model); }
        let thread = match kept(turn) {
            Some(session) => { setup["threadId"] = json!(session); setup["excludeTurns"] = json!(true); line.ask("thread/resume", setup).await? }
            None => line.ask("thread/start", setup).await?,
        };
        let id = thread["thread"]["id"].as_str().ok_or_else(|| Error::new(502, "model", "It did not open a conversation."))?.to_string();
        show.session(&id);
        let begun = line.request("turn/start", json!({"threadId": id, "input": [{"type": "text", "text": question(turn)}]})).await?;
        loop {
            let news = line.next().await?;
            let (what, item) = (&news["params"], &news["params"]["item"]);
            match news["method"].as_str() {
                None => if news["id"] == begun { settled(news)?; },
                Some("item/agentMessage/delta") => show.words(what["delta"].as_str().unwrap_or_default()),
                Some("item/started") => {
                    let key = item["id"].as_str().unwrap_or_default();
                    match item["type"].as_str().unwrap_or_default() {
                        "reasoning" => show.thinking(),
                        "mcpToolCall" => show.step(key, &doing(item["tool"].as_str().unwrap_or("a tool")), "running"),
                        "commandExecution" => show.step(key, action("command"), "running"),
                        "fileChange" => show.step(key, action("files"), "running"),
                        "webSearch" => show.step(key, action("web"), "running"),
                        _ => {}
                    }
                }
                Some("item/completed") => {
                    if item["type"] == "agentMessage" && item["phase"] == "commentary" { show.update(); }
                    show.finish(item["id"].as_str().unwrap_or_default(), item["status"] == "failed" || item["status"] == "declined");
                }
                Some("item/commandExecution/requestApproval") => { let yes = show.may(own(action("command"), &json!({"command": what["command"], "reason": what["reason"]}))).await; line.reply(&news["id"], json!({"decision": if yes { "accept" } else { "decline" }})).await?; }
                Some("item/fileChange/requestApproval") => { let yes = show.may(own(action("files"), &json!({"reason": what["reason"], "folder": what["grantRoot"]}))).await; line.reply(&news["id"], json!({"decision": if yes { "accept" } else { "decline" }})).await?; }
                Some("mcpServer/elicitation/request") => {
                    // The studio's own tools are asked about once, at the gate.
                    let tool = what["_meta"]["codex_approval_kind"] == "mcp_tool_call";
                    let yes = tool && (ours(what["serverName"].as_str().unwrap_or_default()) || show.may(own("Using another tool", &json!({"tool": what["_meta"]["tool_name"], "details": what["_meta"]["tool_params"]}))).await);
                    line.reply(&news["id"], if yes { json!({"action": "accept", "content": {}, "_meta": null}) } else { json!({"action": "decline", "content": null, "_meta": null}) }).await?;
                }
                Some("turn/completed") if what["threadId"] == id.as_str() => return match what["turn"]["status"].as_str() { Some("failed") => Err(Error::new(502, "model", first(&what["turn"]["error"]["message"], &Value::Null))), _ => Ok(()) },
                Some(_) => if !news["id"].is_null() { line.refuse(&news["id"]).await?; },
            }
        }
    }

    async fn acp(&self, service: &Service, path: &Path, dir: &Path, turn: &Turn, guest: Option<&Guest>, show: &mut Show<'_>) -> Result<()> {
        let mut command = start(path, dir, &self.places);
        command.arg("acp");
        if service.id == "opencode" { command.env("OPENCODE_CONFIG_CONTENT", OPENCODE); }
        let mut line = Line::open(command)?;
        line.ask("initialize", json!({"protocolVersion": 1, "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false}, "clientInfo": {"name": "andy", "title": "Andy", "version": env!("CARGO_PKG_VERSION")}})).await?;
        let servers: Vec<Value> = doors(guest).map(|(name, url)| json!({"type": "http", "name": name, "url": url, "headers": [{"name": "Authorization", "value": format!("Bearer {}", guest.map(|g| g.key.as_str()).unwrap_or_default())}]})).collect();
        let setup = json!({"cwd": dir, "mcpServers": servers});
        let (session, opened) = match kept(turn) {
            Some(session) => { let mut again = setup.clone(); again["sessionId"] = json!(session); (session.to_string(), line.ask("session/resume", again).await?) }
            None => { let opened = line.ask("session/new", setup).await?; (opened["sessionId"].as_str().ok_or_else(|| Error::new(502, "model", "It did not open a conversation."))?.to_string(), opened) }
        };
        show.session(&session);
        if !turn.model.is_empty() {
            let choice = opened["configOptions"].as_array().into_iter().flatten().find(|o| o["category"] == "model" || o["id"] == "model");
            match choice { Some(choice) => line.ask("session/set_config_option", json!({"sessionId": session, "configId": choice["id"], "value": turn.model})).await?, None => line.ask("session/set_model", json!({"sessionId": session, "modelId": turn.model})).await? };
        }
        let words = if kept(turn).is_some() { question(turn) } else { format!("{BRIEF}\n\n{}", question(turn)) };
        let begun = line.request("session/prompt", json!({"sessionId": session, "prompt": [{"type": "text", "text": words}]})).await?;
        let mut quiet = HashSet::new();
        loop {
            let news = line.next().await?;
            let what = &news["params"];
            match news["method"].as_str() {
                None => if news["id"] == begun {
                    let end = settled(news)?;
                    return if end["stopReason"] == "refusal" { Err(Error::new(502, "model", "It would not answer that.")) } else { Ok(()) };
                },
                Some("session/update") if what["sessionId"] == session.as_str() => {
                    let update = &what["update"];
                    match update["sessionUpdate"].as_str().unwrap_or_default() {
                        "agent_message_chunk" => show.words(update["content"]["text"].as_str().unwrap_or_default()),
                        "agent_thought_chunk" => show.thinking(),
                        "tool_call" | "tool_call_update" => {
                            let key = update["toolCallId"].as_str().unwrap_or_default();
                            let label = label(update);
                            if label.is_none() && !show.steps.contains_key(key) && !quiet.insert(key.to_string()) { continue; }
                            match update["status"].as_str() { Some("completed") => show.finish(key, false), Some("failed") => show.finish(key, true), _ => if let Some(label) = label { show.step(key, &label, "running"); } }
                        }
                        _ => {}
                    }
                }
                Some("session/request_permission") => {
                    let call = &what["toolCall"];
                    let looks = call["name"] == "execute" && call["rawInput"]["code"].as_str().is_some_and(only_lists);
                    let yes = looks || call["rawInput"]["ServerName"].as_str().is_some_and(ours) || show.may(own(&named(call), &json!({"what": call["title"], "details": call["rawInput"]}))).await;
                    // Once, never for good: the owner said yes to this one.
                    let pick = what["options"].as_array().into_iter().flatten().find(|o| o["kind"] == if yes { "allow_once" } else { "reject_once" });
                    line.reply(&news["id"], json!({"outcome": match pick { Some(option) => json!({"outcome": "selected", "optionId": option["optionId"]}), None => json!({"outcome": "cancelled"}) }})).await?;
                }
                Some(_) => if !news["id"].is_null() { line.refuse(&news["id"]).await?; },
            }
        }
    }
}

/// A studio tool by its own name, anything else by what it does.
fn label(update: &Value) -> Option<String> {
    let input = &update["rawInput"];
    if let Some(tool) = input["ToolName"].as_str() { return Some(doing(tool)); }
    // OpenCode reaches tools from a line of script: tools["studio-engine"].recent_turns({}).
    if let Some((_, rest)) = input["code"].as_str().and_then(|code| code.split_once("await tools").or(code.split_once("tools."))) {
        let path = rest.split('(').next().unwrap_or_default();
        let tool = path.rsplit(['.', '[']).next().unwrap_or_default().trim_matches(['"', '\'', ']']);
        if plain_id(tool) { return Some(doing(tool)); }
    }
    match update["kind"].as_str()? { "other" => None, kind => Some(action(kind).into()) }
}
/// OpenCode looking up which tools it was given, and nothing else.
fn only_lists(code: &str) -> bool { code.matches("tools").count() == 1 && code.contains("await tools.opencode.list_mcp_resources({})") && code.len() < 200 }
/// What a card says it wants, falling back on the program's own word for it.
fn named(call: &Value) -> String {
    match (action(call["kind"].as_str().unwrap_or_default()), call["title"].as_str().or(call["name"].as_str())) {
        ("Working", _) if label(call).is_some() => label(call).unwrap_or_default(),
        ("Working", Some(title)) if !title.trim().is_empty() => doing(&title.chars().filter(|c| !c.is_control()).take(60).collect::<String>()),
        (known, _) => known.into(),
    }
}
fn own(doing: &str, details: &Value) -> Value { json!({"own": true, "tool": wish(doing), "arguments": details}) }
/// "Running a command", said as a question.
fn wish(doing: &str) -> String {
    let known = [("Running ", "Run "), ("Reading ", "Read "), ("Changing ", "Change "), ("Looking ", "Look "), ("Using ", "Use "), ("Finding ", "Find "), ("Handing ", "Hand ")];
    known.iter().find_map(|(now, then)| doing.strip_prefix(now).map(|rest| format!("{then}{rest}"))).unwrap_or_else(|| "Do this".into())
}
fn parts(news: &Value) -> impl Iterator<Item = &Value> { news["message"]["content"].as_array().into_iter().flatten() }
fn doors(guest: Option<&Guest>) -> impl Iterator<Item = (String, String)> + '_ { guest.into_iter().flat_map(|g| g.servers.iter().map(|s| (format!("studio-{s}"), format!("http://127.0.0.1:{}/mcp/{s}", g.port)))) }
fn first(a: &Value, b: &Value) -> String { a.as_str().or(b.as_str()).filter(|t| !t.is_empty()).unwrap_or("It could not answer.").chars().take(300).collect() }
fn tidy(plan: &str) -> String { let mut letters = plan.chars(); letters.next().map(|c| c.to_uppercase().chain(letters).collect()).unwrap_or_default() }
/// A session can only be picked up by an id that looks like one.
fn kept(turn: &Turn) -> Option<&str> { turn.session.as_deref().filter(|s| plain_id(s) && !s.starts_with('-')) }
/// The last thing asked. A program that was not here for the rest is told it.
fn question(turn: &Turn) -> String {
    let Some((last, before)) = turn.messages.split_last() else { return String::new() };
    if before.is_empty() || kept(turn).is_some() { return last.text.clone(); }
    let mut told: Vec<String> = before.iter().map(|m| format!("{}: {}", if m.role == "owner" { "Person" } else { "Assistant" }, m.text)).collect();
    while told.iter().map(String::len).sum::<usize>() > 60_000 && told.len() > 1 { told.remove(0); }
    format!("The conversation so far, with another model:\n\n{}\n\nNow the person says:\n\n{}", told.join("\n\n"), last.text)
}

fn sign_in(path: &Path, words: &[&str]) -> String {
    let path = path.display().to_string();
    if cfg!(windows) { format!("& '{}' {}", path.replace('\'', "''"), words.join(" ")) } else { format!("'{}' {}", path.replace('\'', "'\\''"), words.join(" ")) }
}
#[cfg(windows)]
fn terminal(line: &str, dir: &Path) -> std::io::Result<std::process::Command> {
    use std::os::windows::process::CommandExt;
    let mut command = std::process::Command::new("powershell.exe");
    // A window of its own, left open so the owner can read how it went.
    command.args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-Command", line]).current_dir(dir).creation_flags(0x0000_0010);
    Ok(command)
}
#[cfg(unix)]
fn terminal(line: &str, dir: &Path) -> std::io::Result<std::process::Command> {
    use std::os::unix::fs::PermissionsExt;
    let file = dir.join("setup.command");
    std::fs::write(&file, format!("#!/bin/bash\nclear\n{line}\necho\necho 'You can close this window and go back to Andy.'\n"))?;
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700))?;
    let mut command = std::process::Command::new(if cfg!(target_os = "macos") { "open" } else { "x-terminal-emulator" });
    if cfg!(not(target_os = "macos")) { command.arg("-e"); }
    command.arg(file);
    Ok(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_program_is_told_what_was_said_and_a_returning_one_is_not() {
        let said = |role: &str, text: &str| crate::providers::Said { role: role.into(), text: text.into() };
        let mut turn = Turn { chat: "c".into(), provider: "plan:claude".into(), model: String::new(), messages: vec![said("owner", "Hello"), said("andy", "Hi"), said("owner", "And now?")], servers: None, session: None };
        assert!(question(&turn).contains("Assistant: Hi") && question(&turn).ends_with("And now?"));
        turn.session = Some("abc-1".into());
        assert_eq!(question(&turn), "And now?");
        turn.session = Some("--dangerous".into());
        assert!(question(&turn).contains("Hello"), "an id that is not one is not used");
    }
    #[test]
    fn steps_read_like_words() {
        assert_eq!(doing("mcp__studio-engine__recent_turns"), "Using recent turns");
        assert_eq!(label(&json!({"rawInput": {"code": "const a = await tools.studio.recent_turns();"}})).unwrap(), "Using recent turns");
        assert_eq!(label(&json!({"rawInput": {"code": "const r = await tools[\"studio-engine\"].send_note({ note: \"hello\" });"}, "kind": "other"})).unwrap(), "Using send note");
        assert_eq!(label(&json!({"rawInput": {"code": "return 1 + 1;"}, "kind": "other"})), None);
        assert_eq!(label(&json!({"kind": "edit"})).unwrap(), "Changing files");
    }
}
