//! The studio's tools, reached over HTTPS from this computer.
//!
//! There are two ways in, and neither opens a port to the network:
//! * through Andy, with the token this device got when it was paired;
//! * with a tool key of the owner's own, issued in Lakeside Ops.
//!
//! What a device may do is decided at the far end, on every single call. This
//! code never widens it and never sees anybody else's key.
use crate::{client::{self, Client}, error::{Error, Result}, sse::Parser};
use futures_util::StreamExt;
use reqwest::RequestBuilder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex}, time::Duration};

pub const GATEWAY: &str = "https://mcp.lakesidegames.net";
const PROTOCOL: &str = "2025-06-18";
const KEY: &str = "studio-tools";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Server {
    pub key: String,
    #[serde(default)]
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub about: String,
}

pub struct Tools {
    pub client: Arc<Client>,
    http: Mutex<reqwest::Client>,
    /// The servers Andy offers this device, once he has said so.
    offered: Mutex<Option<Vec<Server>>>,
    sessions: Mutex<HashMap<String, Option<String>>>,
    serial: AtomicU64,
    /// Tools that say they only read, by server.
    readers: Mutex<HashMap<String, Vec<String>>>,
}

impl Tools {
    pub fn new(client: Arc<Client>) -> Arc<Self> {
        Arc::new(Self { client, http: Mutex::new(client::http()), offered: Mutex::default(), sessions: Mutex::default(), serial: AtomicU64::new(1), readers: Mutex::default() })
    }
    pub fn wake(&self) {
        *self.http.lock().unwrap() = client::http();
    }
    fn http(&self) -> reqwest::Client {
        self.http.lock().unwrap().clone()
    }
    fn key(&self) -> Option<String> { self.client.vault.get(KEY) }
    fn gateway(&self) -> String { self.client.settings.text("gateway").unwrap_or_else(|| GATEWAY.into()) }

    pub async fn connect_key(&self, key: &str, gateway: Option<&str>) -> Result<Value> {
        let key = key.trim();
        if key.len() < 16 || !key.bytes().all(|b| b.is_ascii_graphic()) { return Err(Error::refused("That does not look like a tool key.")); }
        let base = match gateway.map(str::trim).filter(|g| !g.is_empty()) { Some(given) => client::origin(given)?, None => GATEWAY.into() };
        let answer = self.http().post(format!("{base}/mcp")).bearer_auth(key).header("accept", "application/json, text/event-stream")
            .json(&hello(1)).timeout(Duration::from_secs(20)).send().await.map_err(|_| Error::new(0, "network", "Could not reach the studio tools."))?;
        match answer.status().as_u16() {
            200..=299 => {}
            401 | 403 => return Err(Error::new(403, "refused", "That key was not accepted. It may have been turned off.")),
            _ => return Err(Error::new(502, "tools", "The studio tools did not answer. Try again in a moment.")),
        }
        self.client.settings.set("gateway", if base == GATEWAY { Value::Null } else { json!(base) });
        let lasting = self.client.vault.set(KEY, key);
        self.sessions.lock().unwrap().clear();
        Ok(json!({"lasting": lasting}))
    }
    pub fn disconnect(&self) {
        self.client.vault.delete(KEY);
        self.sessions.lock().unwrap().clear();
    }
    /// Asks Andy whether he can carry tool calls for this device.
    pub async fn state(&self) -> Value {
        if self.client.paired() {
            if let Ok(value) = self.client_tools().await { *self.offered.lock().unwrap() = Some(value); }
        }
        let way = if self.offered.lock().unwrap().is_some() { "andy" } else if self.key().is_some() { "key" } else { "none" };
        json!({"way": way, "servers": self.servers()})
    }
    async fn client_tools(&self) -> Result<Vec<Server>> {
        let missing = || Error::new(404, "not_found", "Not offered.");
        let (base, token) = (self.client.server().ok_or_else(missing)?, self.client.token().ok_or_else(missing)?);
        let answer = self.http().get(format!("{base}/app/v1/tools")).bearer_auth(token).timeout(Duration::from_secs(10)).send().await.map_err(|_| Error::network())?;
        if !answer.status().is_success() { *self.offered.lock().unwrap() = None; return Err(missing()); }
        let value: Value = answer.json().await.map_err(|_| missing())?;
        let servers: Vec<Server> = serde_json::from_value(value["servers"].clone()).map_err(|_| missing())?;
        Ok(servers.into_iter().filter(|s| crate::routes::plain_id(&s.key)).collect())
    }
    pub fn servers(&self) -> Vec<Server> {
        if let Some(offered) = self.offered.lock().unwrap().clone() { return offered; }
        if self.key().is_none() { return Vec::new(); }
        serde_json::from_str(include_str!("studio-servers.json")).unwrap_or_default()
    }
    /// The one place a credential is put on a tool call, so it can only ever
    /// go to the address it belongs to.
    pub fn door(&self, method: reqwest::Method, server: &str) -> Result<RequestBuilder> {
        let found = self.servers().into_iter().find(|s| s.key == server).ok_or_else(|| Error::new(404, "not_found", "That tool server is not connected."))?;
        let (url, secret) = if self.offered.lock().unwrap().is_some() {
            (format!("{}/app/v1/tools/{}/mcp", self.client.server().unwrap_or_default(), found.key), self.client.token())
        } else {
            (format!("{}{}", self.gateway(), found.path), self.key())
        };
        let secret = secret.ok_or_else(|| Error::new(401, "unauthorized", "Connect the studio tools first."))?;
        Ok(self.http().request(method, url).bearer_auth(secret))
    }

    async fn post(&self, server: &str, body: &Value) -> Result<(u16, Option<String>, Option<Value>)> {
        let mut request = self.door(reqwest::Method::POST, server)?.header("accept", "application/json, text/event-stream").header("mcp-protocol-version", PROTOCOL).json(body).timeout(Duration::from_secs(120));
        if let Some(Some(session)) = self.sessions.lock().unwrap().get(server) { request = request.header("mcp-session-id", session); }
        let answer = request.send().await.map_err(|_| Error::new(0, "network", "The studio tools did not answer."))?;
        let status = answer.status().as_u16();
        let session = answer.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()).map(String::from);
        if status == 401 || status == 403 { return Err(Error::new(status, "refused", "Your access does not cover that.")); }
        if status >= 400 { return Ok((status, session, None)); }
        let streamed = answer.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|t| t.starts_with("text/event-stream"));
        let lost = || Error::new(0, "network", "The studio tools stopped answering.");
        if !streamed {
            let bytes = answer.bytes().await.map_err(|_| lost())?;
            return Ok((status, session, serde_json::from_slice(&bytes).ok()));
        }
        let (mut parser, mut body_stream) = (Parser::default(), answer.bytes_stream());
        while let Some(piece) = body_stream.next().await {
            for event in parser.feed(&piece.map_err(|_| lost())?).map_err(|_| lost())? {
                if let Ok(value) = serde_json::from_str::<Value>(&event.data) {
                    if value["id"] == body["id"] { return Ok((status, session, Some(value))); }
                }
            }
        }
        Err(lost())
    }
    async fn greet(&self, server: &str) -> Result<()> {
        if self.sessions.lock().unwrap().contains_key(server) { return Ok(()); }
        let (_, session, answer) = self.post(server, &hello(self.serial.fetch_add(1, Ordering::SeqCst))).await?;
        if answer.is_none_or(|a| a["result"].is_null()) { return Err(Error::new(502, "tools", "The studio tools did not answer. Try again in a moment.")); }
        self.sessions.lock().unwrap().insert(server.into(), session);
        let _ = self.post(server, &json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).await;
        Ok(())
    }
    async fn ask(&self, server: &str, method: &str, params: Value) -> Result<Value> {
        for again in [true, false] {
            self.greet(server).await?;
            let body = json!({"jsonrpc": "2.0", "id": self.serial.fetch_add(1, Ordering::SeqCst), "method": method, "params": params});
            let (status, _, answer) = self.post(server, &body).await?;
            if status == 404 && again { self.sessions.lock().unwrap().remove(server); continue; }
            let answer = answer.ok_or_else(|| Error::new(502, "tools", "The studio tools did not answer. Try again in a moment."))?;
            if let Some(problem) = answer["error"]["message"].as_str() { return Err(Error::new(502, "tools", problem.chars().take(300).collect::<String>())); }
            return Ok(answer["result"].clone());
        }
        Err(Error::new(502, "tools", "The studio tools did not answer. Try again in a moment."))
    }
    pub async fn list(&self, server: &str) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        let mut cursor = Value::Null;
        for _ in 0..20 {
            let params = if cursor.is_null() { json!({}) } else { json!({"cursor": cursor}) };
            let page = self.ask(server, "tools/list", params).await?;
            out.extend(page["tools"].as_array().cloned().unwrap_or_default());
            cursor = page["nextCursor"].clone();
            if cursor.is_null() { break; }
        }
        let readers = out.iter().filter(|t| t["annotations"]["readOnlyHint"] == true).filter_map(|t| t["name"].as_str().map(String::from)).collect();
        self.readers.lock().unwrap().insert(server.into(), readers);
        Ok(out)
    }
    /// False whenever that is not certain, so a doubt becomes a question.
    pub async fn only_reads(&self, server: &str, tool: &str) -> bool {
        if !self.readers.lock().unwrap().contains_key(server) && self.list(server).await.is_err() { return false; }
        self.readers.lock().unwrap().get(server).is_some_and(|names| names.iter().any(|n| n == tool))
    }
    /// The text a tool answered with, and whether it says it failed.
    pub async fn call(&self, server: &str, tool: &str, arguments: Value) -> Result<(String, bool)> {
        let result = self.ask(server, "tools/call", json!({"name": tool, "arguments": arguments})).await?;
        let text = result["content"].as_array().into_iter().flatten().filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n");
        Ok((if text.is_empty() { result["structuredContent"].to_string() } else { text }, result["isError"] == true))
    }
}

fn hello(id: u64) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "method": "initialize", "params": {"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": {"name": "andy-desktop", "version": env!("CARGO_PKG_VERSION")}}})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_server_is_in_the_studio_catalogue() {
        let catalogue = include_str!("../../../web/mcp-catalog.js");
        for server in serde_json::from_str::<Vec<Server>>(include_str!("studio-servers.json")).unwrap() {
            assert!(catalogue.contains(&format!("path: \"{}\"", server.path)), "{}", server.path);
        }
    }
}
