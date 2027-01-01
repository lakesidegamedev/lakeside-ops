//! A small invented server that every test here talks to.
#![allow(dead_code)]
use andy_core::{client::Client, settings::Settings, tools::Tools, vault::Vault, Emit};
use axum::{body::Body, extract::{Path, State}, http::HeaderMap, response::{IntoResponse, Response}, routing::{get, post}, Json, Router};
use serde_json::{json, Value};
use std::{sync::{Arc, Mutex}, time::Duration};
use tokio::{net::TcpListener, sync::mpsc::{unbounded_channel, UnboundedReceiver}, time::timeout};

pub const TOKEN: &str = "an-invented-device-token";

#[derive(Default)]
pub struct Fake { pub opened: Mutex<Vec<Option<String>>>, pub keys: Mutex<Vec<String>>, pub called: Mutex<Vec<String>>, pub asked: Mutex<Vec<Value>> }

fn event(id: u32, name: &str, data: Value) -> String { format!("id: {id}\nevent: {name}\ndata: {data}\n\n") }
fn text(headers: &HeaderMap, name: &str) -> Option<String> { headers.get(name).and_then(|v| v.to_str().ok()).map(String::from) }
fn events(body: String) -> Response { ([("content-type", "text/event-stream")], body).into_response() }

/// The first line breaks half way. The next one picks up after the last event seen.
async fn run(State(fake): State<Arc<Fake>>, headers: HeaderMap) -> Response {
    assert_eq!(text(&headers, "authorization").unwrap(), format!("Bearer {TOKEN}"));
    let last = text(&headers, "last-event-id");
    let mut opened = fake.opened.lock().unwrap();
    opened.push(last.clone());
    if opened.len() == 1 {
        return events(event(1, "message.started", json!({"messageId": "m1"})) + &event(2, "message.delta", json!({"messageId": "m1", "delta": "Hel"})) + &event(3, "message.delta", json!({"messageId": "m1", "delta": "lo"})));
    }
    events(event(4, "message.delta", json!({"messageId": "m1", "delta": " there"})) + &event(5, "run.completed", json!({"messageId": "m1"})) + "event: done\ndata: {}\n\n")
}
async fn note(State(fake): State<Arc<Fake>>, headers: HeaderMap) -> Json<Value> { fake.keys.lock().unwrap().push(text(&headers, "idempotency-key").unwrap()); Json(json!({"sent": true})) }
async fn tool(State(fake): State<Arc<Fake>>, Path(server): Path<String>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    assert_eq!(text(&headers, "authorization").unwrap(), format!("Bearer {TOKEN}"));
    let method = body["method"].as_str().unwrap().to_string();
    if method == "tools/call" { fake.called.lock().unwrap().push(format!("{server}:{}", body["params"]["name"].as_str().unwrap())); }
    let result = match method.as_str() {
        "initialize" => json!({"protocolVersion": body["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "sample", "version": "1"}}),
        "tools/list" => json!({"tools": [{"name": "recent_turns", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": true}}, {"name": "send_note", "inputSchema": {"type": "object"}}]}),
        "tools/call" => json!({"content": [{"type": "text", "text": "Turn 12 took 39 seconds."}]}),
        other if !body["id"].is_null() => return Json(json!({"jsonrpc": "2.0", "id": body["id"], "error": {"code": -32601, "message": format!("No {other} here")}})).into_response(),
        _ => return Response::builder().status(202).body(Body::empty()).unwrap(),
    };
    Json(json!({"jsonrpc": "2.0", "id": body["id"], "result": result})).into_response()
}
/// A model that uses one tool that reads, one that writes, then answers.
async fn model(State(fake): State<Arc<Fake>>, Json(body): Json<Value>) -> String {
    let mut asked = fake.asked.lock().unwrap();
    asked.push(body.clone());
    let line = |message: Value| json!({"message": message}).to_string() + "\n";
    let names: Vec<String> = body["tools"].as_array().into_iter().flatten().map(|t| t["function"]["name"].as_str().unwrap().to_string()).collect();
    match asked.len() {
        1 => line(json!({"content": "Let me look."})) + &line(json!({"content": "", "tool_calls": [{"function": {"name": names[0], "arguments": {}}}, {"function": {"name": names[1], "arguments": {"text": "hi"}}}]})),
        _ => line(json!({"content": "All "})) + &line(json!({"content": "good."})),
    }
}

pub struct Desk { pub client: Arc<Client>, pub tools: Arc<Tools>, pub emit: Emit, pub news: UnboundedReceiver<Value>, pub fake: Arc<Fake>, pub url: String, pub dir: tempfile::TempDir }

pub async fn desk() -> Desk {
    let fake = Arc::new(Fake::default());
    let app = Router::new()
        .route("/app/v1/pair", post(|| async { Json(json!({"token": TOKEN, "device": {"name": "Test computer"}, "server": {"name": "Andy"}})) }))
        .route("/app/v1/me", get(|| async { Json(json!({})) }))
        .route("/app/v1/runs/{id}/events", get(run)).route("/app/v1/player-messages", post(note))
        .route("/app/v1/tools", get(|| async { Json(json!({"servers": [{"key": "engine", "name": "Game engine"}]})) })).route("/app/v1/tools/{server}/mcp", post(tool))
        .route("/api/chat", post(model)).with_state(fake.clone());
    let door = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", door.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(door, app).await.unwrap() });
    let (tell, news) = unbounded_channel();
    let emit: Emit = Arc::new(move |value| { let _ = tell.send(value); });
    let dir = tempfile::tempdir().unwrap();
    let client = Client::paced(Arc::new(Vault::memory()), Arc::new(Settings::load(dir.path().join("settings.json"))), emit.clone(), "test", 0.01);
    client.pair(&url, " ABCD-EFGH ", "Test computer", "test").await.unwrap();
    Desk { tools: Tools::new(client.clone()), client, emit, news, fake, url, dir }
}
pub async fn until(news: &mut UnboundedReceiver<Value>, done: impl Fn(&Value) -> bool) -> Vec<Value> {
    let mut seen = Vec::new();
    loop {
        let next = timeout(Duration::from_secs(if std::env::var_os("ANDY_REAL").is_some() { 120 } else { 10 }), news.recv()).await.expect("nothing more arrived").unwrap();
        let end = done(&next);
        seen.push(next);
        if end { return seen; }
    }
}
