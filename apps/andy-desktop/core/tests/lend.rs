//! Lending this computer: a job arrives with its files, runs, and is answered.
use andy_core::{client::Client, settings::Settings, vault::Vault, worker::{Load, Probe, Worker}, Emit};
use axum::{extract::{Path, State}, http::{HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::{get, post}, Json, Router};
use serde_json::{json, Value};
use std::{path::Path as File, process::Command, sync::{Arc, Mutex}, time::{Duration, Instant}};
use tokio::net::TcpListener;

const TOKEN: &str = "an-invented-device-token";
const GB: u64 = 1024 * 1024 * 1024;

#[derive(Default)]
struct Queue { jobs: Mutex<Vec<Value>>, bundle: Mutex<Vec<u8>>, hellos: Mutex<Vec<Value>>, said: Mutex<Vec<Value>>, refuse: Mutex<bool> }

async fn hello(State(queue): State<Arc<Queue>>, Json(body): Json<Value>) -> Response {
    if *queue.refuse.lock().unwrap() { return (StatusCode::NOT_FOUND, Json(json!({"error": {"code": "not_found", "message": "Not found."}}))).into_response(); }
    let ready = body["ready"] == true;
    queue.hellos.lock().unwrap().push(body);
    let job = if ready { queue.jobs.lock().unwrap().pop() } else { None };
    Json(json!({"job": job})).into_response()
}
async fn source(State(queue): State<Arc<Queue>>, headers: HeaderMap) -> Vec<u8> {
    assert_eq!(headers["authorization"], format!("Bearer {TOKEN}").as_str());
    queue.bundle.lock().unwrap().clone()
}
async fn said(State(queue): State<Arc<Queue>>, Path(id): Path<String>, Json(mut body): Json<Value>) -> Json<Value> { body["id"] = json!(id); queue.said.lock().unwrap().push(body); Json(json!({"ok": true})) }

fn git(dir: &File, args: &[&str]) -> String {
    let done = Command::new("git").current_dir(dir).args(["-c", "user.name=t", "-c", "user.email=t@localhost"]).args(args).output().unwrap();
    assert!(done.status.success(), "{args:?} {}", String::from_utf8_lossy(&done.stderr));
    String::from_utf8_lossy(&done.stdout).trim().to_string()
}
/// The way the queue packs a worktree: one commit without history, on top of what was sent before.
fn pack(dir: &File, base: Option<&str>) -> (String, Vec<u8>) {
    git(dir, &["add", "-A"]);
    let tree = git(dir, &["write-tree"]);
    let sha = git(dir, &["commit-tree", &tree, "-m", "check"]);
    git(dir, &["update-ref", "refs/lakeside-pc/sent", &sha]);
    let without = base.map(|b| format!("^{b}"));
    let mut args = vec!["bundle", "create", "--quiet", ".git/out.bundle", "refs/lakeside-pc/sent"];
    args.extend(without.as_deref());
    git(dir, &args);
    (sha, std::fs::read(dir.join(".git/out.bundle")).unwrap())
}

async fn until(what: &str, ready: impl Fn() -> bool) {
    let start = Instant::now();
    while !ready() { assert!(start.elapsed() < Duration::from_secs(40), "{what} never happened"); tokio::time::sleep(Duration::from_millis(20)).await; }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_job_runs_and_is_answered_and_stops_when_the_owner_is_back() {
    let queue = Arc::new(Queue::default());
    let app = Router::new()
        .route("/app/v1/pair", post(|| async { Json(json!({"token": TOKEN, "device": {"name": "Test"}, "server": {"name": "Andy"}})) }))
        .route("/app/v1/pc", post(hello)).route("/app/v1/pc/{id}", post(said)).route("/app/v1/pc/{id}/source", get(source)).with_state(queue.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("project");
    std::fs::create_dir_all(&project).unwrap();
    git(&project, &["init", "-q"]);
    let script = |body: &str| json!({"name": "p", "version": "1.0.0", "scripts": {"check": body}}).to_string();
    std::fs::write(project.join("package.json"), script("node check.js")).unwrap();
    std::fs::write(project.join("check.js"), "console.log('checked', process.env.CI, String(process.env.ANDY_LEAK)); process.exit(require('fs').existsSync('broken') ? 3 : 0)").unwrap();
    let (first, bundle) = pack(&project, None);
    *queue.bundle.lock().unwrap() = bundle;
    let job = |id: &str, sha: &str, base: Value, script: &str| json!({"id": id, "repo": "project", "sha": sha, "base": base, "command": ["npm", "run", script], "timeout": 120, "label": "Check"});
    queue.jobs.lock().unwrap().push(job("one", &first, Value::Null, "check"));

    std::env::set_var("ANDY_LEAK", "a secret");
    let settings = Arc::new(Settings::load(dir.path().join("settings.json")));
    let emit: Emit = Arc::new(|_| {});
    let client = Client::new(Arc::new(Vault::memory()), settings.clone(), emit.clone(), "test");
    client.pair(&url, "ABCD-EFGH", "Test", "Test").await.unwrap();
    let busy = Arc::new(Mutex::new(0.02f64));
    let seen = busy.clone();
    let probe: Probe = Arc::new(move || Load { idle: Some(3), full_screen: false, cpu: *seen.lock().unwrap(), gpu: None, ram: 64 * GB, ram_free: 40 * GB, disk_free: 400 * GB, cores: 8 });
    let worker = Worker::new(client, settings, emit, probe, dir.path().join("work"), "Test".into(), 0.01);
    tokio::spawn(worker.clone().run());

    let answers = || queue.said.lock().unwrap().clone();
    until("the first answer", || answers().len() == 1).await;
    let one = answers()[0].clone();
    assert_eq!((one["id"].as_str(), one["state"].as_str(), one["exit"].as_i64()), (Some("one"), Some("passed"), Some(0)), "{one}");
    assert!(one["log"].as_str().unwrap().contains("checked 1 undefined"), "{one}");

    // The next one builds on what is already there, and a failing check says so.
    std::fs::write(project.join("broken"), "x").unwrap();
    let (second, bundle) = pack(&project, Some(&first));
    until("telling what is here", || queue.hellos.lock().unwrap().last().unwrap()["have"]["project"] == first.as_str()).await;
    *queue.bundle.lock().unwrap() = bundle;
    queue.jobs.lock().unwrap().push(job("two", &second, json!(first), "check"));
    until("the second answer", || answers().len() == 2).await;
    assert_eq!((answers()[1]["state"].as_str(), answers()[1]["exit"].as_i64()), (Some("failed"), Some(3)), "{}", answers()[1]);

    // The owner needs the processor half way through a long one. It is handed back and nothing keeps running.
    std::fs::write(project.join("package.json"), script("node -e \"require('fs').writeFileSync('started', String(process.pid)); setInterval(() => {}, 1000)\"")).unwrap();
    let (third, bundle) = pack(&project, Some(&second));
    *queue.bundle.lock().unwrap() = bundle;
    queue.jobs.lock().unwrap().push(job("three", &third, json!(second), "check"));
    let started = dir.path().join("work/project/started");
    until("the long one", || std::fs::read_to_string(&started).is_ok_and(|t| !t.is_empty())).await;
    assert_eq!((worker.state()["busy"].as_bool(), worker.state()["state"].as_str()), (Some(true), Some("Running Check")));
    let process = std::fs::read_to_string(&started).unwrap();
    *busy.lock().unwrap() = 0.95;
    until("handing it back", || answers().len() == 3).await;
    assert_eq!(answers()[2]["state"], "handed_back");
    if cfg!(target_os = "linux") { until("the end of its process", || !File::new("/proc").join(process.trim()).exists()).await; }

    // Without room it takes nothing. Switched off, it says so once and then nothing at all.
    queue.jobs.lock().unwrap().push(job("four", &third, json!(third), "check"));
    until("saying it is in use", || queue.hellos.lock().unwrap().last().unwrap()["why"] == "You need the processor").await;
    worker.set(false);
    until("saying it is off", || queue.hellos.lock().unwrap().last().unwrap()["on"] == false).await;
    // One more may be on its way when the switch turned in the middle of asking.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let count = queue.hellos.lock().unwrap().len();
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!((queue.hellos.lock().unwrap().len(), answers().len()), (count, 3));
}
