//! The core against a small invented server: what goes over the wire, and what
//! happens when the wire breaks.
mod desk;
use andy_core::{loopback, providers::{Ask, Providers, Said}, relay::Relay};
use desk::{desk, until, TOKEN};
use serde_json::{json, Value};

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

#[tokio::test]
async fn fast_sse_delta_burst_flushes_without_waiting_for_stream_end() {
    use axum::{body::Body, response::Response, routing::get, Router};
    use std::time::{Duration, Instant};
    use tokio::net::TcpListener;

    let (tx, rx) = tokio::sync::mpsc::channel::<Result<String, std::io::Error>>(16);
    tokio::spawn(async move {
        let _ = tx.send(Ok("id: 1\nevent: message.started\ndata: {\"messageId\":\"m1\"}\n\n".into())).await;
        for i in 0..5 {
            let _ = tx.send(Ok(format!("id: {}\nevent: message.delta\ndata: {{\"messageId\":\"m1\",\"delta\":\"w{i} \"}}\n\n", i + 2))).await;
            tokio::time::sleep(Duration::from_millis(4)).await;
        }
        // Keep the stream open long enough to prove GATHER flushes even while chunks keep arriving or idle briefly.
        tokio::time::sleep(Duration::from_millis(120)).await;
        let _ = tx.send(Ok("event: done\ndata: {}\n\n".into())).await;
    });
    let rx_slot = std::sync::Arc::new(std::sync::Mutex::new(Some(rx)));
    let app = Router::new().route("/app/v1/runs/{id}/events", get(move || {
        let rx = rx_slot.lock().unwrap().take();
        let stream = futures_util::stream::unfold(rx, |state| async move {
            let mut rx = state?;
            let item = rx.recv().await?;
            Some((item, Some(rx)))
        });
        async move {
            Response::builder()
                .header("content-type", "text/event-stream")
                .body(Body::from_stream(stream))
                .unwrap()
        }
    }));
    let door = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", door.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(door, app).await.unwrap() });
    let (tell, mut news) = tokio::sync::mpsc::unbounded_channel();
    let emit: andy_core::Emit = std::sync::Arc::new(move |v| { let _ = tell.send(v); });
    let dir = tempfile::tempdir().unwrap();
    let client = andy_core::client::Client::paced(
        std::sync::Arc::new(andy_core::vault::Vault::memory()),
        std::sync::Arc::new(andy_core::settings::Settings::load(dir.path().join("settings.json"))),
        emit,
        "test",
        0.01,
    );
    client.vault.set(&format!("device:{url}"), TOKEN);
    client.settings.set("server", json!(url));
    let started = Instant::now();
    client.follow("run_burst");
    let first_delta = until(&mut news, |n| n["name"] == "message.delta").await;
    assert!(started.elapsed() < Duration::from_millis(110), "coalesced delta arrived too late: {:?}", started.elapsed());
    assert!(first_delta.iter().any(|n| n["data"]["delta"].as_str().is_some_and(|d| d.contains("w0 "))));
    let rest = until(&mut news, |n| n["type"] == "run-done").await;
    let combined: String = first_delta.into_iter().chain(rest).filter(|n| n["name"] == "message.delta").filter_map(|n| n["data"]["delta"].as_str().map(String::from)).collect();
    assert_eq!(combined, "w0 w1 w2 w3 w4 ");
}
