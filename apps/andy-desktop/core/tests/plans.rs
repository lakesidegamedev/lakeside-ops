//! A chat on the owner's own plan, against a pretend program that speaks the
//! way Claude Code does, and, when asked for by name, against the real ones.
#![cfg(unix)]
mod desk;
use andy_core::{plans::{Plans, Turn}, providers::Said, relay::Relay};
use desk::{desk, until, Desk};
use serde_json::{json, Value};
use std::{os::unix::fs::PermissionsExt, path::PathBuf, sync::Arc};

/// Uses one tool that reads and one that writes, through the door it was given,
/// then says what it saw. It checks that its surroundings hold no spare key.
const PRETEND: &str = r#"#!/usr/bin/env python3
import json, os, sys, urllib.request
if sys.argv[1:3] == ["auth", "status"]: print(json.dumps({"loggedIn": True, "subscriptionType": "max"})); sys.exit()
def say(v): print(json.dumps(v), flush=True)
if "--mcp-config" not in sys.argv:
    json.loads(sys.stdin.readline())
    say({"type": "control_response", "response": {"response": {"models": [{"value": "default", "displayName": "Default"}, {"value": "opus", "displayName": "Opus 5.6"}]}}}); sys.exit()
asked = json.loads(sys.stdin.readline())["message"]["content"]
text = open(sys.argv[sys.argv.index("--mcp-config") + 1]).read()
door = json.loads(text)["mcpServers"]["studio-engine"]
key = os.environ["ANDY_TOOLS_KEY"]
assert key not in text and "ANTHROPIC_API_KEY" not in os.environ
def call(tool, url=door["url"]):
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": {}}}
    with urllib.request.urlopen(urllib.request.Request(url, json.dumps(body).encode(), {"authorization": "Bearer " + key, "content-type": "application/json"})) as r: return json.load(r)["result"]
say({"type": "system", "subtype": "init", "session_id": "session-1"})
def words(t): say({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": t}}})
words("Let me look.")
for tool in ["recent_turns", "send_note"]:
    say({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tool, "name": "mcp__studio-engine__" + tool}]}})
    say({"type": "control_request", "request_id": tool, "request": {"subtype": "can_use_tool", "tool_name": "mcp__studio-engine__" + tool, "input": {}}})
    assert json.loads(sys.stdin.readline())["response"]["response"]["behavior"] == "allow"
    result = call(tool)
    say({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tool, "is_error": result.get("isError", False)}]}})
try: call("recent_turns", door["url"].replace("/engine", "/support")); words("The wrong door opened. ")
except urllib.error.HTTPError: pass
say({"type": "control_request", "request_id": "own", "request": {"subtype": "can_use_tool", "tool_name": "Bash", "input": {"command": "ls"}}})
words("Shell " + json.loads(sys.stdin.readline())["response"]["response"]["behavior"] + ". " + ("Resumed. " if "--resume" in sys.argv else "") + result["content"][0]["text"])
say({"type": "result", "is_error": False})
"#;

fn plans(desk: &Desk, places: Vec<PathBuf>) -> Arc<Plans> { Plans::looking(desk.tools.clone(), Relay::new(desk.tools.clone()), desk.emit.clone(), desk.dir.path().join("plans"), places) }
fn pretend(desk: &Desk) -> Vec<PathBuf> {
    let file = desk.dir.path().join("claude");
    std::fs::write(&file, PRETEND).unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut places = vec![desk.dir.path().to_path_buf()];
    places.extend(["/usr/bin", "/usr/local/bin"].map(PathBuf::from));
    places
}
fn turn(provider: &str, model: &str, text: &str, session: Option<&str>) -> Turn {
    Turn { chat: "local_1".into(), provider: provider.into(), model: model.into(), messages: vec![Said { role: "owner".into(), text: text.into() }], servers: None, session: session.map(String::from) }
}
/// Answers every card the same way until the turn is over.
async fn finish(desk: &mut Desk, plans: &Plans, yes: impl Fn(&Value) -> bool) -> Vec<Value> {
    let mut seen = Vec::new();
    loop {
        let more = until(&mut desk.news, |n| matches!(n["kind"].as_str(), Some("ask" | "done" | "failed" | "stopped"))).await;
        let last = more.last().unwrap().clone();
        seen.extend(more);
        if last["kind"] != "ask" { return seen; }
        plans.answer(last["call"].as_str().unwrap(), yes(&last));
    }
}
fn words(seen: &[Value]) -> String { seen.iter().filter_map(|n| n["text"].as_str()).collect() }
fn asks(seen: &[Value]) -> Vec<&str> { seen.iter().filter(|n| n["kind"] == "ask").map(|n| n["tool"].as_str().unwrap()).collect() }

#[tokio::test]
async fn it_reads_freely_and_a_no_never_runs() {
    let mut desk = desk().await;
    let plans = plans(&desk, pretend(&desk));
    plans.chat(turn("plan:claude", "opus", "How are turns?", None));
    let seen = finish(&mut desk, &plans, |_| false).await;
    assert_eq!(seen.last().unwrap()["kind"], "done", "{seen:?}");
    assert_eq!(asks(&seen), ["send_note", "Run a command"], "a studio tool is asked about once");
    assert_eq!(*desk.fake.called.lock().unwrap(), ["engine:recent_turns"]);
    let steps: Vec<(&str, &str)> = seen.iter().filter(|n| n["kind"] == "step").map(|n| (n["label"].as_str().unwrap(), n["state"].as_str().unwrap())).collect();
    assert_eq!(steps, [("Using recent turns", "running"), ("Using recent turns", "done"), ("Using send note", "running"), ("Using send note", "failed")]);
    assert!(seen.iter().any(|n| n["kind"] == "session" && n["session"] == "session-1"));
    assert!(words(&seen).contains("Shell deny. The person said no"), "{}", words(&seen));
}

#[tokio::test]
async fn a_yes_runs_it_and_the_next_question_carries_on() {
    let mut desk = desk().await;
    let plans = plans(&desk, pretend(&desk));
    plans.chat(turn("plan:claude", "opus", "And now?", Some("session-1")));
    let seen = finish(&mut desk, &plans, |_| true).await;
    assert_eq!(*desk.fake.called.lock().unwrap(), ["engine:recent_turns", "engine:send_note"]);
    assert!(words(&seen).contains("Shell allow. Resumed. Turn 12"), "{}", words(&seen));
}

#[tokio::test]
async fn stopping_leaves_nothing_waiting() {
    let mut desk = desk().await;
    let plans = plans(&desk, pretend(&desk));
    plans.chat(turn("plan:claude", "opus", "How are turns?", None));
    let seen = until(&mut desk.news, |n| n["kind"] == "ask").await;
    plans.stop("local_1");
    until(&mut desk.news, |n| n["kind"] == "stopped").await;
    plans.answer(seen.last().unwrap()["call"].as_str().unwrap(), true);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(*desk.fake.called.lock().unwrap(), ["engine:recent_turns"], "a late yes changes nothing");
}

#[tokio::test]
async fn it_says_what_is_installed_and_signed_in() {
    let desk = desk().await;
    let plans = plans(&desk, pretend(&desk));
    let state = plans.state().await;
    let named = |id: &str| state.as_array().unwrap().iter().find(|s| s["id"] == id).unwrap().clone();
    assert_eq!(named("plan:claude"), json!({"id": "plan:claude", "name": "Claude", "state": "ready", "plan": "Max", "models": [{"id": "opus", "name": "Opus 5.6"}]}));
    assert_eq!(state.as_array().unwrap().len(), 4);
    assert!(plans.set_up("plan:nothing", "install").is_err());
}

/// ANDY_REAL=claude,chatgpt:gpt-6-luna cargo test -p andy-core --test plans -- --ignored --nocapture
#[tokio::test]
#[ignore = "talks to the real programs, on the plans signed in here"]
async fn the_real_ones() {
    let wanted = std::env::var("ANDY_REAL").unwrap();
    for one in wanted.split(',') {
        let (id, model) = one.split_once(':').unwrap_or((one, ""));
        let mut desk = desk().await;
        let plans = Plans::new(desk.tools.clone(), Relay::new(desk.tools.clone()), desk.emit.clone(), desk.dir.path().join("plans"));
        let provider = format!("plan:{id}");
        if model == "state" { println!("{:#}", plans.state().await); continue; }
        let began = std::time::Instant::now();
        plans.chat(turn(&provider, model, "Use the studio engine tools: look at the recent turns, then send a note that says hello with the send_note tool. After that, run the shell command `touch made-here`. Then say in one short sentence what happened.", None));
        let seen = finish(&mut desk, &plans, |card| card["tool"] == "send_note").await;
        println!("{id} took {:?}: asked {:?}\n  steps {:?}\n  said {:?}\n  end {}", began.elapsed(), asks(&seen), seen.iter().filter(|n| n["kind"] == "step").map(|n| format!("{} {}", n["label"], n["state"])).collect::<Vec<_>>(), words(&seen), seen.last().unwrap());
        assert_eq!(seen.last().unwrap()["kind"], "done");
        let sent = desk.fake.called.lock().unwrap().iter().filter(|c| *c == "engine:send_note").count();
        assert!(sent > 0);
        assert_eq!(asks(&seen).iter().filter(|t| **t == "send_note").count(), sent, "each one is asked about");
        assert!(asks(&seen).len() > 1, "the shell has to ask");
        assert!(!desk.dir.path().join("plans/local_1/made-here").exists());
        assert!(desk.fake.called.lock().unwrap().contains(&"engine:recent_turns".to_string()));
        let session = seen.iter().find(|n| n["kind"] == "session").unwrap()["session"].as_str().unwrap().to_string();
        plans.chat(turn(&provider, model, "Without using any tool: which turn number did that tool mention? Answer with the number only.", Some(&session)));
        let again = finish(&mut desk, &plans, |_| false).await;
        println!("  then {:?}", words(&again));
        assert!(words(&again).contains("12"), "{again:?}");
    }
}
