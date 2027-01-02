//! Models that are not Andy's: Ollama on this computer, and any service that
//! speaks the OpenAI chat format. These chats never pass through Andy's server.
use crate::{client, error::{Error, Result}, sse::{Lines, Parser}, tools::Tools, Emit};
use futures_util::StreamExt;
use reqwest::Response;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{collections::HashMap, sync::{Arc, Mutex}, time::Duration};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use url::Url;

const OLLAMA: &str = "http://127.0.0.1:11434";
const ROUNDS: usize = 12;
const MOST_TOOLS: usize = 80;

#[derive(Clone, Serialize, Deserialize)]
pub struct Provider { pub id: String, pub name: String, pub base: String }

#[derive(Deserialize)]
pub struct Said { pub role: String, pub text: String }

#[derive(Deserialize)]
pub struct Ask { pub chat: String, pub provider: String, pub model: String, pub messages: Vec<Said>, #[serde(default)] pub servers: Vec<String> }

struct Call { id: String, name: String, arguments: Value }
struct Offer { server: String, tool: String, reads: bool }

pub struct Providers {
    http: Mutex<reqwest::Client>,
    tools: Arc<Tools>,
    emit: Emit,
    running: Mutex<HashMap<String, CancellationToken>>,
    asked: Mutex<HashMap<String, oneshot::Sender<bool>>>,
}

fn base_url(typed: &str) -> Result<String> {
    let url = Url::parse(typed.trim().trim_end_matches('/')).map_err(|_| Error::refused("Enter the full address, such as https://api.example.com/v1."))?;
    let safe = url.scheme() == "https" || (url.scheme() == "http" && crate::loopback::is_loopback(&url));
    if !safe || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err(Error::refused("Use an https address, or one on this computer."));
    }
    Ok(url.as_str().trim_end_matches('/').into())
}

impl Providers {
    pub fn new(tools: Arc<Tools>, emit: Emit) -> Arc<Self> {
        Arc::new(Self { http: Mutex::new(client::http()), tools, emit, running: Mutex::default(), asked: Mutex::default() })
    }
    pub fn wake(&self) {
        *self.http.lock().unwrap() = client::http();
    }
    fn http(&self) -> reqwest::Client {
        self.http.lock().unwrap().clone()
    }
    fn saved(&self) -> Vec<Provider> { serde_json::from_value(self.tools.client.settings.get("providers")).unwrap_or_default() }
    fn key_name(id: &str) -> String { format!("provider:{id}") }
    fn ollama(&self) -> String { self.tools.client.settings.text("ollama").unwrap_or_else(|| OLLAMA.into()) }

    pub fn set_ollama(&self, typed: &str) -> Result<()> {
        let base = if typed.trim().is_empty() { OLLAMA.into() } else { base_url(typed)? };
        self.tools.client.settings.set("ollama", if base == OLLAMA { Value::Null } else { json!(base) });
        Ok(())
    }
    pub fn save(&self, id: Option<String>, name: &str, base: &str, key: Option<&str>) -> Result<Value> {
        let base = base_url(base)?;
        let name = name.trim().chars().take(40).collect::<String>();
        if name.is_empty() { return Err(Error::refused("Give it a name.")); }
        let mut all = self.saved();
        let id = id.filter(|id| all.iter().any(|p| p.id == *id)).unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        // A key belongs to the address it was typed for. A new address needs it again.
        if all.iter().any(|p| p.id == id && p.base != base) { self.tools.client.vault.delete(&Self::key_name(&id)); }
        let lasting = match key.map(str::trim).filter(|k| !k.is_empty()) { Some(key) => self.tools.client.vault.set(&Self::key_name(&id), key), None => true };
        all.retain(|p| p.id != id);
        all.push(Provider { id: id.clone(), name, base });
        self.tools.client.settings.set("providers", json!(all));
        Ok(json!({"id": id, "lasting": lasting}))
    }
    pub fn remove(&self, id: &str) {
        let mut all = self.saved();
        all.retain(|p| p.id != id);
        self.tools.client.vault.delete(&Self::key_name(id));
        self.tools.client.settings.set("providers", json!(all));
    }

    /// Everything that can be picked right now, and whether each is answering.
    pub async fn models(&self) -> Value {
        let ollama = async {
            let base = self.ollama();
            let found: Option<Value> = async { self.http().get(format!("{base}/api/tags")).timeout(Duration::from_secs(3)).send().await.ok()?.json().await.ok() }.await;
            let here = Url::parse(&base).is_ok_and(|url| crate::loopback::is_loopback(&url));
            let models: Vec<Value> = found.iter().flat_map(|v| v["models"].as_array().into_iter().flatten()).filter(|model| {
                model["capabilities"].as_array().is_none_or(|can| can.iter().any(|c| c == "completion"))
            }).map(|model| json!({"id": model["name"], "away": !here || model["remote_host"].as_str().is_some_and(|h| !h.is_empty())})).collect();
            json!({"id": "ollama", "name": "Ollama", "base": base, "online": found.is_some(), "models": models})
        };
        let others = futures_util::future::join_all(self.saved().into_iter().map(|provider| async move {
            let key = self.tools.client.vault.get(&Self::key_name(&provider.id));
            let mut request = self.http().get(format!("{}/models", provider.base)).timeout(Duration::from_secs(8));
            if let Some(key) = &key { request = request.bearer_auth(key); }
            // Claude's list of models wants the key its own way.
            if let Some(key) = key.as_ref().filter(|_| provider.base == "https://api.anthropic.com/v1") { request = request.header("x-api-key", key).header("anthropic-version", "2023-06-01"); }
            let answer = request.send().await.ok();
            let refused = answer.as_ref().is_some_and(|a| matches!(a.status().as_u16(), 400 | 401 | 403));
            let found: Option<Value> = match answer.filter(|a| a.status().is_success()) { Some(answer) => answer.json().await.ok(), None => None };
            let here = Url::parse(&provider.base).is_ok_and(|url| crate::loopback::is_loopback(&url));
            let models: Vec<Value> = found.iter().flat_map(|v| v["data"].as_array().into_iter().flatten()).filter(|m| m["id"].is_string()).take(400).map(|m| json!({"id": m["id"], "away": !here})).collect();
            json!({"id": provider.id, "name": provider.name, "base": provider.base, "online": found.is_some(), "keyed": key.is_some(), "refused": refused, "models": models})
        }));
        let (ollama, others) = tokio::join!(ollama, others);
        json!(std::iter::once(ollama).chain(others).collect::<Vec<_>>())
    }

    pub fn stop(&self, chat: &str) { if let Some(stop) = self.running.lock().unwrap().remove(chat) { stop.cancel(); } }
    /// The owner's answer to "may this model use this tool?"
    pub fn answer(&self, call: &str, yes: bool) { if let Some(waiting) = self.asked.lock().unwrap().remove(call) { let _ = waiting.send(yes); } }

    pub fn chat(self: &Arc<Self>, ask: Ask) {
        let (me, stop, chat) = (self.clone(), CancellationToken::new(), ask.chat.clone());
        if let Some(before) = self.running.lock().unwrap().insert(chat.clone(), stop.clone()) { before.cancel(); }
        tokio::spawn(async move {
            let end = tokio::select! {
                _ = stop.cancelled() => json!({"kind": "stopped"}),
                done = me.converse(&ask) => match done { Ok(()) => json!({"kind": "done"}), Err(error) => json!({"kind": "failed", "message": error.message}) },
            };
            if !stop.is_cancelled() { me.running.lock().unwrap().remove(&chat); }
            me.say(&chat, end);
        });
    }
    fn say(&self, chat: &str, mut news: Value) {
        news["type"] = json!("local");
        news["chat"] = json!(chat);
        (self.emit)(news);
    }

    async fn offers(&self, servers: &[String]) -> (Vec<Value>, HashMap<String, Offer>) {
        let (mut specs, mut offers) = (Vec::new(), HashMap::new());
        for server in servers {
            for tool in self.tools.list(server).await.unwrap_or_default() {
                let Some(name) = tool["name"].as_str() else { continue };
                if specs.len() >= MOST_TOOLS { break; }
                let known: String = format!("{server}__{name}").chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).take(64).collect();
                specs.push(json!({"type": "function", "function": {"name": known, "description": tool["description"].as_str().unwrap_or_default().chars().take(600).collect::<String>(), "parameters": tool["inputSchema"]}}));
                offers.insert(known, Offer { server: server.clone(), tool: name.into(), reads: tool["annotations"]["readOnlyHint"] == true });
            }
        }
        (specs, offers)
    }

    async fn converse(&self, ask: &Ask) -> Result<()> {
        let ollama = ask.provider == "ollama";
        let (base, key) = if ollama { (self.ollama(), None) } else {
            let found = self.saved().into_iter().find(|p| p.id == ask.provider).ok_or_else(|| Error::refused("That provider was removed. Pick another model."))?;
            (found.base, self.tools.client.vault.get(&Self::key_name(&ask.provider)))
        };
        let (specs, offers) = self.offers(&ask.servers).await;
        let mut messages: Vec<Value> = ask.messages.iter().map(|m| json!({"role": if m.role == "owner" { "user" } else { "assistant" }, "content": m.text})).collect();
        for _ in 0..ROUNDS {
            let mut body = json!({"model": ask.model, "messages": messages, "stream": true});
            if !specs.is_empty() { body["tools"] = json!(specs); }
            let path = if ollama { "/api/chat" } else { "/chat/completions" };
            let mut request = self.http().post(format!("{base}{path}")).json(&body);
            if let Some(key) = &key { request = request.bearer_auth(key); }
            let answer = request.send().await.map_err(|_| Error::new(0, "network", if ollama { "Ollama is not answering. Is it running?" } else { "That provider is not answering." }))?;
            if !answer.status().is_success() { return Err(trouble(answer).await); }
            let (text, calls) = if ollama { self.read_ollama(&ask.chat, answer).await? } else { self.read_openai(&ask.chat, answer).await? };
            if calls.is_empty() { return Ok(()); }
            let shaped: Vec<Value> = calls.iter().map(|call| if ollama {
                json!({"function": {"name": call.name, "arguments": call.arguments}})
            } else {
                json!({"id": call.id, "type": "function", "function": {"name": call.name, "arguments": call.arguments.to_string()}})
            }).collect();
            messages.push(json!({"role": "assistant", "content": text, "tool_calls": shaped}));
            if !text.trim().is_empty() { self.say(&ask.chat, json!({"kind": "update"})); }
            for call in calls {
                let content = self.use_tool(&ask.chat, &call, &offers).await;
                messages.push(if ollama { json!({"role": "tool", "tool_name": call.name, "content": content}) } else { json!({"role": "tool", "tool_call_id": call.id, "content": content}) });
            }
        }
        Err(Error::refused("It kept using tools without answering, so it was stopped."))
    }
    async fn use_tool(&self, chat: &str, call: &Call, offers: &HashMap<String, Offer>) -> String {
        let Some(offer) = offers.get(&call.name) else { return "There is no tool with that name.".into() };
        let id = uuid::Uuid::new_v4().to_string();
        // Tools that only read go ahead. Anything else waits for a yes.
        if !offer.reads {
            let (yes, answer) = oneshot::channel();
            self.asked.lock().unwrap().insert(id.clone(), yes);
            self.say(chat, json!({"kind": "ask", "call": id, "server": offer.server, "tool": offer.tool, "arguments": call.arguments}));
            if !answer.await.unwrap_or(false) { return "The owner said no to this. Do not try it again.".into(); }
        }
        let step = |state: &str| json!({"kind": "step", "id": id, "label": format!("Using {}", offer.tool.replace('_', " ")), "state": state});
        self.say(chat, step("running"));
        let (text, failed) = self.tools.call(&offer.server, &offer.tool, call.arguments.clone()).await.unwrap_or_else(|error| (error.message, true));
        self.say(chat, step(if failed { "failed" } else { "done" }));
        text.chars().take(24_000).collect()
    }
    async fn read_ollama(&self, chat: &str, answer: Response) -> Result<(String, Vec<Call>)> {
        let (mut lines, mut body, mut text, mut calls) = (Lines::default(), answer.bytes_stream(), String::new(), Vec::new());
        let lost = || Error::new(0, "network", "The model stopped answering.");
        loop {
            let piece = body.next().await;
            let ready = match &piece { Some(Ok(bytes)) => lines.feed(bytes).map_err(|_| lost())?, Some(Err(_)) => return Err(lost()), None => vec![lines.rest()] };
            for line in ready {
                let Ok(value) = serde_json::from_str::<Value>(&line) else { continue };
                if let Some(problem) = value["error"].as_str() { return Err(Error::new(502, "model", problem.chars().take(300).collect::<String>())); }
                self.words(chat, &value["message"]["content"], &value["message"]["thinking"], &mut text);
                for call in value["message"]["tool_calls"].as_array().into_iter().flatten() {
                    calls.push(Call { id: String::new(), name: call["function"]["name"].as_str().unwrap_or_default().into(), arguments: call["function"]["arguments"].clone() });
                }
            }
            if piece.is_none() { return Ok((text, calls)); }
        }
    }
    async fn read_openai(&self, chat: &str, answer: Response) -> Result<(String, Vec<Call>)> {
        let (mut parser, mut body, mut text) = (Parser::default(), answer.bytes_stream(), String::new());
        let mut parts: Vec<(String, String, String)> = Vec::new();
        let lost = || Error::new(0, "network", "The model stopped answering.");
        'read: while let Some(piece) = body.next().await {
            for event in parser.feed(&piece.map_err(|_| lost())?).map_err(|_| lost())? {
                if event.data == "[DONE]" { break 'read; }
                let Ok(value) = serde_json::from_str::<Value>(&event.data) else { continue };
                if let Some(problem) = value["error"]["message"].as_str() { return Err(Error::new(502, "model", problem.chars().take(300).collect::<String>())); }
                let delta = &value["choices"][0]["delta"];
                self.words(chat, &delta["content"], &delta["reasoning_content"], &mut text);
                for call in delta["tool_calls"].as_array().into_iter().flatten() {
                    let at = call["index"].as_u64().unwrap_or(0) as usize;
                    if at > 63 { continue; }
                    while parts.len() <= at { parts.push(Default::default()); }
                    let part = &mut parts[at];
                    if let Some(id) = call["id"].as_str() { part.0 = id.into(); }
                    part.1.push_str(call["function"]["name"].as_str().unwrap_or_default());
                    part.2.push_str(call["function"]["arguments"].as_str().unwrap_or_default());
                }
            }
        }
        let calls = parts.into_iter().filter(|p| !p.1.is_empty()).map(|(id, name, arguments)| Call { id, name, arguments: serde_json::from_str(&arguments).unwrap_or(Value::Object(Map::new())) }).collect();
        Ok((text, calls))
    }
    fn words(&self, chat: &str, said: &Value, thought: &Value, text: &mut String) {
        if let Some(more) = said.as_str().filter(|t| !t.is_empty()) {
            text.push_str(more);
            self.say(chat, json!({"kind": "delta", "text": more}));
        } else if thought.as_str().is_some_and(|t| !t.is_empty()) {
            self.say(chat, json!({"kind": "thinking"}));
        }
    }
}

async fn trouble(answer: Response) -> Error {
    let status = answer.status().as_u16();
    if status == 401 || status == 403 { return Error::new(status, "refused", "That provider did not accept the key."); }
    let value = answer.json::<Value>().await.unwrap_or_default();
    let said = value["error"]["message"].as_str().or(value["error"].as_str()).unwrap_or("That model could not answer.");
    Error::new(status, "model", said.chars().take(300).collect::<String>())
}
