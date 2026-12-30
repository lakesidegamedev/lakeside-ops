//! Lets other programs on this computer, such as a coding agent, use the
//! studio tools without ever holding the studio credential. Off until the owner
//! turns it on, only reachable from this computer, and it asks for its own key.
use crate::{error::{Error, Result}, tools::Tools};
use axum::{body::Body, extract::{Path, Request, State}, http::{HeaderMap, Method, StatusCode}, response::{IntoResponse, Response}, routing::any, Router};
use serde_json::{json, Value};
use std::{net::Ipv4Addr, sync::{Arc, Mutex}};
use tokio::{net::TcpListener, sync::oneshot};

const KEY: &str = "relay";
const PASSED: &[&str] = &["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id"];

pub struct Relay { tools: Arc<Tools>, open: Mutex<Option<(u16, oneshot::Sender<()>)>> }

struct Door { tools: Arc<Tools>, port: u16 }

fn new_key() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the system has no randomness");
    base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes)
}
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |all, (x, y)| all | (x ^ y)) == 0
}

impl Relay {
    pub fn new(tools: Arc<Tools>) -> Arc<Self> { Arc::new(Self { tools, open: Mutex::default() }) }
    pub fn state(&self) -> Value {
        json!({"port": self.open.lock().unwrap().as_ref().map(|(port, _)| *port)})
    }
    /// The key is only handed over when the owner asks to copy the setup.
    pub fn key(&self) -> String {
        let vault = &self.tools.client.vault;
        vault.get(KEY).unwrap_or_else(|| { let key = new_key(); vault.set(KEY, &key); key })
    }
    pub fn renew(&self) { self.tools.client.vault.set(KEY, &new_key()); }
    pub async fn start(&self) -> Result<Value> {
        if self.open.lock().unwrap().is_some() { return Ok(self.state()); }
        let settings = &self.tools.client.settings;
        let wanted = settings.get("relayPort").as_u64().and_then(|p| u16::try_from(p).ok()).unwrap_or(0);
        let door = match TcpListener::bind((Ipv4Addr::LOCALHOST, wanted)).await { Ok(door) => Ok(door), Err(_) => TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await };
        let door = door.map_err(|_| Error::refused("Could not open the connection on this computer."))?;
        let port = door.local_addr().map_err(|_| Error::refused("Could not open the connection on this computer."))?.port();
        self.key();
        let app = Router::new().route("/mcp/{server}", any(pass)).with_state(Arc::new(Door { tools: self.tools.clone(), port }));
        let (close, closed) = oneshot::channel::<()>();
        tokio::spawn(async move { tokio::select! { _ = axum::serve(door, app) => {}, _ = closed => {} } });
        settings.set("relayPort", json!(port));
        settings.set("relay", json!(true));
        *self.open.lock().unwrap() = Some((port, close));
        Ok(self.state())
    }
    pub fn stop(&self) {
        self.tools.client.settings.set("relay", Value::Null);
        if let Some((_, close)) = self.open.lock().unwrap().take() { let _ = close.send(()); }
    }
}

fn welcome(headers: &HeaderMap, port: u16, key: Option<String>) -> bool {
    let text = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    // Web pages send an Origin, programs do not. No page has business here.
    let here = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
    text("origin").is_none()
        && text("host").is_some_and(|host| here.iter().any(|h| h == host))
        && matches!((text("authorization").and_then(|a| a.strip_prefix("Bearer ")), key), (Some(given), Some(key)) if same(given, &key))
}

async fn pass(State(door): State<Arc<Door>>, Path(server): Path<String>, request: Request) -> Response {
    let refuse = |status: StatusCode, message: &str| (status, axum::response::AppendHeaders([("content-type", "application/json")]), json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32001, "message": message}}).to_string()).into_response();
    if !welcome(request.headers(), door.port, door.tools.client.vault.get(KEY)) { return refuse(StatusCode::UNAUTHORIZED, "Copy the connection from Andy again."); }
    let method = request.method().clone();
    if ![Method::GET, Method::POST, Method::DELETE].contains(&method) { return refuse(StatusCode::METHOD_NOT_ALLOWED, "Not supported."); }
    let mut onward = match door.tools.door(method, &server) { Ok(onward) => onward, Err(error) => return refuse(StatusCode::NOT_FOUND, &error.message) };
    for name in PASSED { if let Some(value) = request.headers().get(*name) { onward = onward.header(*name, value); } }
    let Ok(body) = axum::body::to_bytes(request.into_body(), 1024 * 1024).await else { return refuse(StatusCode::PAYLOAD_TOO_LARGE, "Too large.") };
    let Ok(answer) = onward.body(body).send().await else { return refuse(StatusCode::BAD_GATEWAY, "The studio tools did not answer.") };
    let mut out = Response::builder().status(answer.status());
    for name in ["content-type", "mcp-session-id"] { if let Some(value) = answer.headers().get(name) { out = out.header(name, value); } }
    out.body(Body::from_stream(answer.bytes_stream())).unwrap_or_else(|_| refuse(StatusCode::BAD_GATEWAY, "The studio tools did not answer."))
}
