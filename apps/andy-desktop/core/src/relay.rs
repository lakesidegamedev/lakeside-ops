//! Lets other programs on this computer, such as a coding agent, use the
//! studio tools without ever holding the studio credential. Off until the owner
//! turns it on, only reachable from this computer, and it asks for its own key.
//!
//! A chat on the owner's own plan comes through here too, as a guest: it gets a
//! key that lasts one answer, opens only the tools picked for that chat, and
//! waits for a yes before anything that changes something.
use crate::{error::{Error, Result}, tools::Tools};
use axum::{body::Body, extract::{Path, Request, State}, http::{HeaderMap, Method, StatusCode}, response::{IntoResponse, Response}, routing::any, Router};
use serde_json::{json, Value};
use std::{collections::HashMap, future::Future, net::Ipv4Addr, pin::Pin, sync::{Arc, Mutex}};
use tokio::{net::TcpListener, sync::oneshot};

const KEY: &str = "relay";
/// All a chat needs. Some programs ask for more and give up unless they get a plain no.
const KNOWN: &[&str] = &["initialize", "ping", "tools/list", "tools/call"];
const PASSED: &[&str] = &["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id"];

/// Asks the owner about one tool and what it was given.
pub type Gate = Arc<dyn Fn(String, Value) -> Pin<Box<dyn Future<Output = bool> + Send>> + Send + Sync>;
type Guests = Arc<Mutex<HashMap<String, Pass>>>;

pub struct Relay { tools: Arc<Tools>, open: tokio::sync::Mutex<()>, door: Mutex<Option<(u16, oneshot::Sender<()>)>>, guests: Guests }

#[derive(Clone)]
struct Pass { servers: Vec<String>, gate: Gate }
/// A chat's way in. Letting go of it closes it.
pub struct Guest { pub key: String, pub port: u16, pub servers: Vec<String>, guests: Guests }
impl Drop for Guest { fn drop(&mut self) { self.guests.lock().unwrap().remove(&self.key); } }

struct Door { tools: Arc<Tools>, port: u16, guests: Guests }

fn new_key() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the system has no randomness");
    base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes)
}
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |all, (x, y)| all | (x ^ y)) == 0
}

impl Relay {
    pub fn new(tools: Arc<Tools>) -> Arc<Self> { Arc::new(Self { tools, open: Default::default(), door: Mutex::default(), guests: Guests::default() }) }
    fn port(&self) -> Option<u16> { self.door.lock().unwrap().as_ref().map(|(port, _)| *port) }
    fn shared(&self) -> bool { self.tools.client.settings.get("relay") == true }
    /// What other programs may use. A chat's own way in is not their business.
    pub fn state(&self) -> Value { json!({"port": self.port().filter(|_| self.shared())}) }
    /// The key is only handed over when the owner asks to copy the setup.
    pub fn key(&self) -> String {
        let vault = &self.tools.client.vault;
        vault.get(KEY).unwrap_or_else(|| { let key = new_key(); vault.set(KEY, &key); key })
    }
    pub fn renew(&self) { self.tools.client.vault.set(KEY, &new_key()); }
    async fn listen(&self) -> Result<u16> {
        let _one = self.open.lock().await;
        if let Some(port) = self.port() { return Ok(port); }
        let settings = &self.tools.client.settings;
        let wanted = settings.get("relayPort").as_u64().and_then(|p| u16::try_from(p).ok()).unwrap_or(0);
        let door = match TcpListener::bind((Ipv4Addr::LOCALHOST, wanted)).await { Ok(door) => Ok(door), Err(_) => TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await };
        let door = door.map_err(|_| Error::refused("Could not open the connection on this computer."))?;
        let port = door.local_addr().map_err(|_| Error::refused("Could not open the connection on this computer."))?.port();
        let app = Router::new().route("/mcp/{server}", any(pass)).with_state(Arc::new(Door { tools: self.tools.clone(), port, guests: self.guests.clone() }));
        let (close, closed) = oneshot::channel::<()>();
        tokio::spawn(async move { tokio::select! { _ = axum::serve(door, app) => {}, _ = closed => {} } });
        settings.set("relayPort", json!(port));
        *self.door.lock().unwrap() = Some((port, close));
        Ok(port)
    }
    pub async fn start(&self) -> Result<Value> {
        self.listen().await?;
        self.key();
        self.tools.client.settings.set("relay", json!(true));
        Ok(self.state())
    }
    pub fn stop(&self) {
        self.tools.client.settings.set("relay", Value::Null);
        // A chat in the middle of an answer keeps its own way in.
        if !self.guests.lock().unwrap().is_empty() { return; }
        if let Some((_, close)) = self.door.lock().unwrap().take() { let _ = close.send(()); }
    }
    pub async fn invite(&self, servers: Vec<String>, gate: Gate) -> Result<Guest> {
        let (port, key) = (self.listen().await?, new_key());
        self.guests.lock().unwrap().insert(key.clone(), Pass { servers: servers.clone(), gate });
        Ok(Guest { key, port, servers, guests: self.guests.clone() })
    }
}

fn given(headers: &HeaderMap) -> Option<&str> { headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|a| a.strip_prefix("Bearer ")) }
fn from_here(headers: &HeaderMap, port: u16) -> bool {
    let text = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    // Web pages send an Origin, programs do not. No page has business here.
    let here = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
    text("origin").is_none()
        && text("host").is_some_and(|host| here.iter().any(|h| h == host))
}

async fn pass(State(door): State<Arc<Door>>, Path(server): Path<String>, request: Request) -> Response {
    let refuse = |status: StatusCode, message: &str| (status, axum::response::AppendHeaders([("content-type", "application/json")]), json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32001, "message": message}}).to_string()).into_response();
    let key = given(request.headers()).unwrap_or_default().to_string();
    let guest = door.guests.lock().unwrap().iter().find(|(known, _)| same(known, &key)).map(|(_, pass)| pass.clone());
    let shared = || door.tools.client.settings.get("relay") == true && door.tools.client.vault.get(KEY).is_some_and(|known| same(&known, &key));
    if !from_here(request.headers(), door.port) || (guest.is_none() && !shared()) { return refuse(StatusCode::UNAUTHORIZED, "Copy the connection from Andy again."); }
    if guest.as_ref().is_some_and(|g| !g.servers.contains(&server)) { return refuse(StatusCode::NOT_FOUND, "That tool server is not connected."); }
    let method = request.method().clone();
    if ![Method::GET, Method::POST, Method::DELETE].contains(&method) { return refuse(StatusCode::METHOD_NOT_ALLOWED, "Not supported."); }
    let mut onward = match door.tools.door(method, &server) { Ok(onward) => onward, Err(error) => return refuse(StatusCode::NOT_FOUND, &error.message) };
    for name in PASSED { if let Some(value) = request.headers().get(*name) { onward = onward.header(*name, value); } }
    let Ok(mut body) = axum::body::to_bytes(request.into_body(), 1024 * 1024).await else { return refuse(StatusCode::PAYLOAD_TOO_LARGE, "Too large.") };
    if let Some(guest) = guest.filter(|_| !body.is_empty()) {
        // One call at a time, and what is sent on is exactly what was checked.
        let Ok(asked) = serde_json::from_slice::<Value>(&body) else { return refuse(StatusCode::BAD_REQUEST, "Not understood.") };
        if !asked.is_object() { return refuse(StatusCode::BAD_REQUEST, "Send one call at a time."); }
        if !asked["id"].is_null() && !KNOWN.iter().any(|known| asked["method"] == *known) {
            let no = json!({"jsonrpc": "2.0", "id": asked["id"], "error": {"code": -32601, "message": "Not offered."}});
            return ([("content-type", "application/json")], no.to_string()).into_response();
        }
        if asked["method"] == "tools/call" {
            let tool = asked["params"]["name"].as_str().unwrap_or_default();
            if !door.tools.only_reads(&server, tool).await {
                let yes = (guest.gate)(tool.into(), asked["params"]["arguments"].clone()).await;
                // The chat may have been stopped while the card was up.
                if !yes || !door.guests.lock().unwrap().contains_key(&key) {
                    let no = json!({"jsonrpc": "2.0", "id": asked["id"], "result": {"isError": true, "content": [{"type": "text", "text": "The person said no to this. Do not try it again."}]}});
                    return ([("content-type", "application/json")], no.to_string()).into_response();
                }
            }
        }
        body = asked.to_string().into();
    }
    let Ok(answer) = onward.body(body).send().await else { return refuse(StatusCode::BAD_GATEWAY, "The studio tools did not answer.") };
    let mut out = Response::builder().status(answer.status());
    for name in ["content-type", "mcp-session-id"] { if let Some(value) = answer.headers().get(name) { out = out.header(name, value); } }
    out.body(Body::from_stream(answer.bytes_stream())).unwrap_or_else(|_| refuse(StatusCode::BAD_GATEWAY, "The studio tools did not answer."))
}
