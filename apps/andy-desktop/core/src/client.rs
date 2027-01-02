//! Holds the device token and does all the talking to Andy's server. The
//! window only ever sees answers.
use crate::{error::{Error, Result}, routes::{allowed, plain_id}, settings::Settings, sse::Parser, vault::Vault, Emit};
use futures_util::StreamExt;
use reqwest::{header::{HeaderMap, HeaderName, HeaderValue}, Method, RequestBuilder};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Arc, Mutex}, time::Duration};
use tokio::{sync::watch, time::{sleep, timeout}};
use tokio_util::sync::CancellationToken;
use url::Url;

/// Words that arrive within one screen frame of each other travel together.
const GATHER: Duration = Duration::from_millis(16);

pub enum Body { None, Json(Value), Bytes(Vec<u8>, String) }

pub struct Client {
    http: Mutex<reqwest::Client>,
    pub vault: Arc<Vault>,
    pub settings: Arc<Settings>,
    emit: Emit,
    version: String,
    pace: f64,
    following: Mutex<HashMap<String, (u64, CancellationToken)>>,
    round: AtomicU64,
    /// Bumped on waking, which ends every open line at once.
    woke: watch::Sender<u64>,
    probing: AtomicBool,
    offline: AtomicBool,
}

/// Exactly one HTTPS origin, or this computer for development.
pub fn origin(typed: &str) -> Result<String> {
    let typed = typed.trim().trim_end_matches('/');
    let full = if typed.contains("://") { typed.to_string() } else { format!("https://{typed}") };
    let wrong = || Error::refused("Enter Andy's address, such as andy.example.com.");
    let url = Url::parse(&full).map_err(|_| wrong())?;
    let safe = url.scheme() == "https" || (url.scheme() == "http" && crate::loopback::is_loopback(&url));
    if !safe || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() || url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err(wrong());
    }
    Ok(url.origin().ascii_serialization())
}

fn tail(query: Option<&Value>) -> String {
    let mut tail = url::form_urlencoded::Serializer::new(String::new());
    for (name, value) in query.and_then(Value::as_object).into_iter().flatten() {
        if let Some(text) = value.as_str() { tail.append_pair(name, text); } else if !value.is_null() { tail.append_pair(name, &value.to_string()); }
    }
    tail.finish()
}

pub fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(12))
        .http2_keep_alive_interval(Duration::from_secs(20))
        .http2_keep_alive_timeout(Duration::from_secs(10))
        .http2_keep_alive_while_idle(true)
        .pool_idle_timeout(Duration::from_secs(80))
        .build()
        .expect("the network could not start")
}

impl Client {
    pub fn new(vault: Arc<Vault>, settings: Arc<Settings>, emit: Emit, version: &str) -> Arc<Self> {
        Self::paced(vault, settings, emit, version, 1.0)
    }
    pub fn paced(vault: Arc<Vault>, settings: Arc<Settings>, emit: Emit, version: &str, pace: f64) -> Arc<Self> {
        Arc::new(Self { http: Mutex::new(http()), vault, settings, emit, version: version.into(), pace, following: Mutex::default(), round: AtomicU64::new(0), woke: watch::channel(0).0, probing: AtomicBool::new(false), offline: AtomicBool::new(false) })
    }
    pub fn server(&self) -> Option<String> { self.settings.text("server") }
    pub fn token(&self) -> Option<String> { self.vault.get(&format!("device:{}", self.server()?)) }
    pub fn paired(&self) -> bool { self.token().is_some() }

    fn request(&self, method: Method, base: &str, path: &str, token: Option<&str>) -> RequestBuilder {
        let request = self.http.lock().unwrap().request(method, format!("{base}{path}"))
            .header("User-Agent", format!("Andy (desktop {})", self.version))
            .header("X-Andy-Draws", "people,next,next_do,updates,message,thread,watch,ask_multi");
        match token { Some(token) => request.bearer_auth(token), None => request }
    }
    async fn send(&self, method: Method, path: &str, body: Body, accept: &str, patience: u64, key: Option<&str>) -> Result<reqwest::Response> {
        let base = self.server().ok_or_else(|| Error::new(401, "unauthorized", "Connect to Andy first."))?;
        let token = self.token().ok_or_else(|| Error::new(401, "unauthorized", "Connect to Andy first."))?;
        self.send_to(&base, Some(&token), method, path, body, accept, patience, key).await
    }
    #[allow(clippy::too_many_arguments)]
    async fn send_to(&self, base: &str, token: Option<&str>, method: Method, path: &str, body: Body, accept: &str, patience: u64, key: Option<&str>) -> Result<reqwest::Response> {
        let mut headers = HeaderMap::new();
        headers.insert("accept", HeaderValue::from_str(accept).unwrap_or(HeaderValue::from_static("*/*")));
        if method != Method::GET {
            let key = key.map(String::from).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            headers.insert(HeaderName::from_static("idempotency-key"), HeaderValue::from_str(&key).map_err(|_| Error::refused("That request is not allowed."))?);
        }
        let mut again = true;
        let response = loop {
            let mut request = self.request(method.clone(), base, path, token).headers(headers.clone()).timeout(Duration::from_secs(patience));
            request = match &body {
                Body::None => request,
                Body::Json(value) => request.json(value),
                Body::Bytes(bytes, kind) => request.header("content-type", kind).body(bytes.clone()),
            };
            match request.send().await {
                Ok(response) => break response,
                // Every change carries a key the server recognises, so one repeat is safe.
                Err(error) if again && !error.is_timeout() => again = false,
                Err(_) => { return Err(Error::network()); }
            }
        };
        if response.status().is_success() { return Ok(response); }
        let status = response.status().as_u16();
        let given = response.json::<Value>().await.unwrap_or_default();
        let given = &given["error"];
        let text = |name: &str, other: &str| given[name].as_str().filter(|t| !t.is_empty()).unwrap_or(other).to_string();
        Err(Error::new(status, &text("code", "request_failed"), text("message", "Andy could not complete that request.")))
    }
    /// Notices a lost connection or a device that was signed out elsewhere.
    fn noted<T>(self: &Arc<Self>, answer: Result<T>) -> Result<T> {
        if let Err(error) = &answer {
            if error.status == 401 { self.forget(); }
            if error.code == "network" { self.lost(); }
        }
        answer
    }
    async fn json(self: &Arc<Self>, method: Method, path: &str, body: Body, patience: u64) -> Result<Value> { self.keyed(method, path, body, patience, None).await }
    async fn keyed(self: &Arc<Self>, method: Method, path: &str, body: Body, patience: u64, key: Option<&str>) -> Result<Value> {
        let answer = async {
            let response = self.send(method, path, body, "application/json", patience, key).await?;
            response.json::<Value>().await.map_err(|_| Error::new(502, "invalid_response", "Andy returned an unexpected response."))
        }.await;
        self.noted(answer)
    }

    pub async fn pair(self: &Arc<Self>, server: &str, code: &str, name: &str, model: &str) -> Result<Value> {
        let base = origin(server)?;
        let body = json!({"code": code.trim(), "deviceName": name, "deviceModel": model, "appVersion": self.version});
        let response = self.send_to(&base, None, Method::POST, "/app/v1/pair", Body::Json(body), "application/json", 20, None).await?;
        let value = response.json::<Value>().await.unwrap_or_default();
        let token = value["token"].as_str().filter(|t| !t.is_empty()).ok_or_else(|| Error::new(502, "invalid_response", "Andy returned an unexpected response."))?;
        let lasting = self.vault.set(&format!("device:{base}"), token);
        self.settings.set("server", json!(base));
        self.settings.set("device", value["device"]["name"].clone());
        Ok(json!({"lasting": lasting, "device": value["device"], "server": value["server"]}))
    }
    pub fn forget(self: &Arc<Self>) {
        let Some(server) = self.server().filter(|_| self.paired()) else { return };
        for (_, (_, stop)) in self.following.lock().unwrap().drain() { stop.cancel(); }
        self.vault.delete(&format!("device:{server}"));
        self.settings.set("cache", Value::Null);
        self.offline.store(false, Ordering::SeqCst);
        (self.emit)(json!({"type": "signed-out"}));
    }
    pub async fn sign_out(self: &Arc<Self>) {
        let _ = self.send(Method::POST, "/app/v1/auth/revoke", Body::None, "application/json", 10, None).await;
        self.forget();
    }

    /// A `key` makes a repeat of the same request harmless.
    pub async fn api(self: &Arc<Self>, method: &str, path: &str, body: Option<Value>, query: Option<Value>, key: Option<&str>) -> Result<Value> {
        if !allowed(method, path) || !key.is_none_or(plain_id) { return Err(Error::refused("That request is not allowed.")); }
        let tail = tail(query.as_ref());
        let full = if tail.is_empty() { path.to_string() } else { format!("{path}?{tail}") };
        let method = Method::from_bytes(method.as_bytes()).map_err(|_| Error::refused("That request is not allowed."))?;
        let body = match body { Some(value) if !value.is_null() && method != Method::GET => Body::Json(value), _ => Body::None };
        self.keyed(method, &full, body, 90, key).await
    }
    pub async fn upload(self: &Arc<Self>, bytes: Vec<u8>, kind: &str) -> Result<Value> {
        if !matches!(kind, "image/png" | "image/jpeg" | "image/webp") { return Err(Error::refused("Add a PNG, JPEG or WebP picture.")); }
        if bytes.is_empty() || bytes.len() > 8 * 1024 * 1024 { return Err(Error::refused("That picture is too large. Keep it under 8 MB.")); }
        self.json(Method::POST, "/app/v1/media", Body::Bytes(bytes, kind.into()), 120).await
    }
    pub async fn speech(self: &Arc<Self>, text: &str, voice: &str, speed: f64) -> Result<Vec<u8>> {
        let response = self.send(Method::POST, "/app/v1/voice/speech", Body::Json(json!({"text": text, "voice": voice, "speed": speed})), "audio/mpeg", 25, None).await?;
        response.bytes().await.map(|b| b.to_vec()).map_err(|_| Error::network())
    }
    /// What was said, for a spoken conversation. The sound is 16 kHz, one channel, 16 bit.
    pub async fn transcribe(self: &Arc<Self>, sound: Vec<u8>) -> Result<Value> {
        if sound.len() < 3200 || sound.len() > 1_920_000 || sound.len() % 2 != 0 { return Err(Error::refused("That was too short or too long to hear.")); }
        self.json(Method::POST, "/app/v1/voice/listen", Body::Bytes(sound, "audio/pcm".into()), 30).await
    }
    /// What the build queue is told about this computer, and what it answers.
    pub async fn lend(&self, tail: &str, body: Value) -> Result<Value> {
        let response = self.send(Method::POST, &format!("/app/v1/pc{tail}"), Body::Json(body), "application/json", 30, None).await?;
        response.json::<Value>().await.map_err(|_| Error::new(502, "invalid_response", "Andy returned an unexpected response."))
    }
    /// A large file, straight to disk.
    pub async fn fetch(&self, path: &str, to: &std::path::Path) -> Result<()> {
        use tokio::io::AsyncWriteExt;
        let mut response = self.send(Method::GET, path, Body::None, "application/octet-stream", 1200, None).await?;
        let kept = |_| Error::refused("The file could not be kept on this computer.");
        let mut file = tokio::fs::File::create(to).await.map_err(kept)?;
        while let Some(part) = response.chunk().await.map_err(|_| Error::network())? { file.write_all(&part).await.map_err(kept)?; }
        file.flush().await.map_err(kept)
    }
    /// A short-lived address for Andy's own screen, checked to be his.
    pub async fn desktop_link(self: &Arc<Self>) -> Result<Url> {
        let value = self.json(Method::POST, "/app/v1/desktop/link", Body::Json(json!({"ttlSeconds": 3600})), 30).await?;
        let wrong = || Error::new(502, "invalid_response", "The desktop did not answer.");
        let mut url = Url::parse(value["url"].as_str().unwrap_or_default()).map_err(|_| wrong())?;
        if Some(url.origin().ascii_serialization()) != self.server() { return Err(wrong()); }
        url.query_pairs_mut().append_pair("view", "live");
        Ok(url)
    }
    /// Read again from the server, so what the owner confirms is what is really
    /// waiting and not what the window says is waiting.
    pub async fn pending_approval(self: &Arc<Self>, id: &str) -> Result<Value> {
        if !plain_id(id) { return Err(Error::refused("Invalid approval.")); }
        let value = self.json(Method::GET, "/app/v1/runs?status=active&limit=50", Body::None, 30).await?;
        if let Some(found) = value["items"].as_array().into_iter().flatten().map(|run| &run["approval"]).find(|a| a["id"] == id && a["status"] == "pending") { return Ok(found.clone()); }
        // A question from a chat has no step behind it. It only stands on the Workboard.
        let board = self.json(Method::GET, "/app/v1/board", Body::None, 30).await?;
        board["decisions"].as_array().into_iter().flatten()
            .find(|a| a["id"] == id && a["status"] == "pending").cloned()
            .ok_or_else(|| Error::new(409, "approval_not_pending", "This is already settled."))
    }
    pub async fn respond(self: &Arc<Self>, id: &str, choice: &str, revision: &str) -> Result<Value> {
        if !plain_id(id) { return Err(Error::refused("Invalid approval.")); }
        self.json(Method::POST, &format!("/app/v1/approvals/{id}/respond"), Body::Json(json!({"choice": choice, "expectedRevision": revision})), 60).await
    }

    // Following a run ---------------------------------------------------------

    pub fn follow(self: &Arc<Self>, id: &str) {
        if !plain_id(id) { return; }
        let mut following = self.following.lock().unwrap();
        if following.contains_key(id) { return; }
        let (round, stop) = (self.round.fetch_add(1, Ordering::SeqCst), CancellationToken::new());
        following.insert(id.into(), (round, stop.clone()));
        let (me, id) = (self.clone(), id.to_string());
        tokio::spawn(async move {
            tokio::select! { _ = stop.cancelled() => {}, _ = me.track(&id) => {} }
            let mut following = me.following.lock().unwrap();
            if following.get(&id).is_some_and(|(r, _)| *r == round) { following.remove(&id); }
        });
    }
    pub fn unfollow(&self, id: &str) {
        if let Some((_, stop)) = self.following.lock().unwrap().remove(id) { stop.cancel(); }
    }
    async fn nap(&self, seconds: f64) { sleep(Duration::from_secs_f64(seconds * self.pace)).await }

    async fn track(self: &Arc<Self>, id: &str) {
        let mut last = String::new();
        let mut attempt = 0;
        let mut woke = self.woke.subscribe();
        while attempt <= 40 {
            if attempt > 0 { self.nap(f64::from(attempt.min(8))).await; }
            // After a couple of tries, ask whether it is still going.
            if attempt > 2 { last.clear(); (self.emit)(json!({"type": "run-check", "runId": id})); }
            if last.is_empty() { (self.emit)(json!({"type": "run-restart", "runId": id})); }
            woke.mark_unchanged();
            let (Some(base), Some(token)) = (self.server(), self.token()) else { return };
            let mut request = self.request(Method::GET, &base, &format!("/app/v1/runs/{id}/events"), Some(&token)).header("accept", "text/event-stream");
            if !last.is_empty() { request = request.header("last-event-id", &last); }
            let opened = tokio::select! {
                answer = timeout(Duration::from_secs(20), request.send()) => answer.ok().and_then(|r| r.ok()),
                _ = woke.changed() => { attempt = 0; continue; }
            };
            let Some(response) = opened else { attempt += 1; self.lost(); continue; };
            match response.status().as_u16() {
                200 => {}
                401 => return self.forget(),
                404 => { (self.emit)(json!({"type": "run-check", "runId": id})); return; }
                _ => { attempt += 1; continue; }
            }
            self.found();
            let mut body = response.bytes_stream();
            let mut parser = Parser::default();
            let mut held: Option<(tokio::time::Instant, Value, String)> = None;
            loop {
                // The server says something at least every 20 seconds.
                // Bound coalescing from the first buffered delta so fast bursts always flush within GATHER.
                let patience = match &held {
                    Some((since, _, _)) => GATHER.saturating_sub(since.elapsed()),
                    None => Duration::from_secs(60),
                };
                let piece = tokio::select! {
                    piece = timeout(patience, body.next()) => piece,
                    _ = woke.changed() => { attempt = 0; break; }
                };
                let bytes = match piece {
                    Err(_) if held.is_some() => { self.release(&mut held); continue; }
                    Ok(Some(Ok(bytes))) => bytes,
                    Ok(Some(Err(_))) => { attempt += 1; self.lost(); break; }
                    _ => { attempt += 1; break; }
                };
                let Ok(events) = parser.feed(&bytes) else { attempt += 1; break };
                for event in events {
                    attempt = 0;
                    if !event.id.is_empty() { last = event.id; }
                    if event.name == "done" {
                        self.release(&mut held);
                        (self.emit)(json!({"type": "run-done", "runId": id}));
                        return;
                    }
                    let Ok(data) = serde_json::from_str::<Value>(&event.data) else { continue };
                    if event.name == "message.delta" {
                        if let (Some((_, base, buf)), Some(more)) = (&mut held, data["delta"].as_str()) {
                            if base["data"]["messageId"] == data["messageId"] {
                                buf.push_str(more);
                                continue;
                            }
                        }
                        self.release(&mut held);
                        let initial = data["delta"].as_str().unwrap_or_default().to_string();
                        held = Some((tokio::time::Instant::now(), json!({"type": "run-event", "runId": id, "name": event.name, "data": data}), initial));
                    } else {
                        self.release(&mut held);
                        (self.emit)(json!({"type": "run-event", "runId": id, "name": event.name, "data": data}));
                    }
                }
                if held.as_ref().is_some_and(|(since, _, _)| since.elapsed() >= GATHER) {
                    self.release(&mut held);
                }
            }
            self.release(&mut held);
        }
        (self.emit)(json!({"type": "run-check", "runId": id}));
    }
    fn release(&self, held: &mut Option<(tokio::time::Instant, Value, String)>) {
        if let Some((_, mut event, buf)) = held.take() {
            event["data"]["delta"] = Value::String(buf);
            (self.emit)(event);
        }
    }

    // Staying in touch ----------------------------------------------------------

    /// Back from sleep: old lines look open, but nothing will arrive on them.
    pub fn wake(self: &Arc<Self>) {
        *self.http.lock().unwrap() = http();
        self.woke.send_modify(|n| *n += 1);
        if self.paired() { self.probe(0.0); }
    }
    fn lost(self: &Arc<Self>) { if self.paired() { self.probe(1.5); } }
    fn found(&self) {
        if self.offline.swap(false, Ordering::SeqCst) { (self.emit)(json!({"type": "online", "seen": true})); }
    }
    fn probe(self: &Arc<Self>, first: f64) {
        if self.probing.swap(true, Ordering::SeqCst) { return; }
        let me = self.clone();
        tokio::spawn(async move {
            let mut attempt = 0;
            loop {
                attempt += 1;
                let wait = if attempt == 1 { first } else if attempt == 2 { 2.0 } else if attempt == 3 { 4.0 } else if attempt == 4 { 8.0 } else { 15.0 };
                me.nap(wait).await;
                if !me.paired() { break; }
                match me.send(Method::GET, "/app/v1/me", Body::None, "application/json", 6, None).await {
                    Ok(_) => {
                        let seen = me.offline.swap(false, Ordering::SeqCst);
                        (me.emit)(json!({"type": "online", "seen": seen}));
                        break;
                    }
                    Err(error) if error.status == 401 => { me.forget(); break; }
                    Err(_) if attempt >= 2 && !me.offline.swap(true, Ordering::SeqCst) => (me.emit)(json!({"type": "offline"})),
                    Err(_) => {}
                }
            }
            me.probing.store(false, Ordering::SeqCst);
        });
    }
}
