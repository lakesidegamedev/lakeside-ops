//! The core against a small invented server: what goes over the wire, and what
//! happens when the wire breaks.
use andy_core::{client::Client, loopback, providers::{Ask, Providers, Said}, relay::Relay, settings::Settings, tools::Tools, vault::Vault, Emit};
use axum::{body::Body, extract::{Path, State}, http::HeaderMap, response::{IntoResponse, Response}, routing::{get, post}, Json, Router};
use serde_json::{json, Value};
use std::{sync::{Arc, Mutex}, time::Duration};
use tokio::{net::TcpListener, sync::mpsc::{unbounded_channel, UnboundedReceiver}, time::timeout};

const TOKEN: &str = "an-invented-device-token";

#[derive(Default)]
struct Fake { opened: Mutex<Vec<Option<String>>>, keys: Mutex<Vec<String>>, called: Mutex<Vec<String>>, asked: Mutex<Vec<Value>> }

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
        "initialize" => json!({"protocolVersion": "2025-06-18"}),
        "tools/list" => json!({"tools": [{"name": "recent_turns", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": true}}, {"name": "send_note", "inputSchema": {"type": "object"}}]}),
        "tools/call" => json!({"content": [{"type": "text", "text": "Turn 12 took 39 seconds."}]}),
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

struct Desk { client: Arc<Client>, tools: Arc<Tools>, emit: Emit, news: UnboundedReceiver<Value>, fake: Arc<Fake>, url: String, _dir: tempfile::TempDir }

async fn desk() -> Desk {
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
    Desk { tools: Tools::new(client.clone()), client, emit, news, fake, url, _dir: dir }
}
async fn until(news: &mut UnboundedReceiver<Value>, done: impl Fn(&Value) -> bool) -> Vec<Value> {
    let mut seen = Vec::new();
    loop {
        let next = timeout(Duration::from_secs(10), news.recv()).await.expect("nothing more arrived").unwrap();
        let end = done(&next);
        seen.push(next);
        if end { return seen; }
    }
}

#[tokio::test]
async fn a_broken_line_carries_on_where_it_stopped() {
    let mut desk = desk().await;
    desk.client.follow("run_1");
    desk.client.follow("run_1");
    let seen = until(&mut desk.news, |n| n["type"] == "run-done").await;
    let words: Vec<&str> = seen.iter().filter(|n| n["name"] == "message.delta").map(|n| n["data"]["delta"].as_str().unwrap()).collect();
    assert_eq!(words.concat(), "Hello there");
    assert_eq!(words[0], "Hello", "words that arrive together travel together");
    assert_eq!(*desk.fake.opened.lock().unwrap(), [None, Some("3".to_string())]);
}

#[tokio::test]
async fn one_message_keeps_one_key_and_other_routes_stay_shut() {
    let desk = desk().await;
    for _ in 0..2 { desk.client.api("POST", "/app/v1/player-messages", Some(json!({"to": "Riley Sampleton", "text": "Hi"})), None, Some("note-abc")).await.unwrap(); }
    assert_eq!(*desk.fake.keys.lock().unwrap(), ["note-abc", "note-abc"]);
    assert!(desk.client.api("POST", "/app/v1/player-messages", None, None, Some("bad key")).await.is_err());
    assert!(desk.client.api("GET", "/app/v1/tools", None, None, None).await.is_err());
}

#[tokio::test]
async fn a_local_model_reads_freely_but_asks_before_it_changes_anything() {
    let mut desk = desk().await;
    assert_eq!(desk.tools.state().await["way"], "andy");
    desk.client.settings.set("ollama", json!(desk.url));
    let providers = Providers::new(desk.tools.clone(), desk.emit.clone());
    providers.chat(Ask { chat: "local_1".into(), provider: "ollama".into(), model: "any".into(), messages: vec![Said { role: "owner".into(), text: "How are turns?".into() }], servers: vec!["engine".into()] });
    let seen = until(&mut desk.news, |n| n["kind"] == "ask").await;
    assert!(seen.iter().any(|n| n["kind"] == "step" && n["state"] == "done"));
    assert_eq!(*desk.fake.called.lock().unwrap(), ["engine:recent_turns"], "nothing that writes has run yet");
    providers.answer(seen.last().unwrap()["call"].as_str().unwrap(), false);
    let rest = until(&mut desk.news, |n| n["kind"] == "done").await;
    assert_eq!(rest.iter().filter_map(|n| n["text"].as_str()).collect::<String>(), "All good.");
    assert_eq!(desk.fake.called.lock().unwrap().len(), 1, "a no means it never ran");
}

#[tokio::test]
async fn the_relay_needs_its_own_key_and_turns_web_pages_away() {
    let desk = desk().await;
    desk.tools.state().await;
    let relay = Relay::new(desk.tools.clone());
    let port = relay.start().await.unwrap()["port"].as_u64().unwrap();
    let ask = |key: String, origin: Option<&'static str>| {
        let mut request = reqwest::Client::new().post(format!("http://127.0.0.1:{port}/mcp/engine")).bearer_auth(key).json(&json!({"jsonrpc": "2.0", "id": 7, "method": "tools/list"}));
        if let Some(origin) = origin { request = request.header("origin", origin); }
        async move { request.send().await.unwrap() }
    };
    let good = ask(relay.key(), None).await;
    assert_eq!(good.status(), 200);
    assert_eq!(good.json::<Value>().await.unwrap()["id"], 7);
    assert_eq!(ask("wrong".into(), None).await.status(), 401);
    assert_eq!(ask(TOKEN.into(), None).await.status(), 401);
    assert_eq!(ask(relay.key(), Some("https://example.com")).await.status(), 401);
    let old = relay.key();
    relay.renew();
    assert_eq!(ask(old, None).await.status(), 401);
}

#[tokio::test]
async fn the_localhost_view_cannot_leave_this_computer() {
    let desk = desk().await;
    let fence = loopback::fence().await.unwrap();
    let web = reqwest::Client::builder().proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{fence}")).unwrap()).build().unwrap();
    assert_eq!(web.get(format!("{}/app/v1/me", desk.url)).send().await.unwrap().status(), 200);
    assert_eq!(web.get("http://example.com/").send().await.unwrap().status(), 403);
    assert!(web.get("https://example.com/").send().await.is_err());
}
