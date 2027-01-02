//! What the page may ask for. Each command is one small, checked step.
use crate::{shell, views, App};
use andy_core::{error::{Error, Result}, files::{Folder, Item, Text}, loopback, plans::{Turn, MARK}, providers::Ask, settings::write_private};
use serde_json::{json, Value};
use tauri::{ipc::{Channel, InvokeBody, Request, Response}, AppHandle, Manager, State, Window};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

type Handler = dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync;

/// Choices the page may keep between visits. Never keys, never addresses.
const KEPT: &[&str] = &["look", "tone", "voice", "speed", "modelUse", "cache", "sidebar", "pane", "zoom", "previewUrl", "sentNotes", "putAway", "speakReplies", "sounds", "glow", "drafts"];

#[tauri::command]
fn boot(state: State<'_, App>) -> Value {
    let kept: serde_json::Map<String, Value> = KEPT.iter().map(|name| (name.to_string(), state.settings.get(name))).collect();
    json!({
        "platform": std::env::consts::OS, "glass": shell::has_glass(), "version": env!("CARGO_PKG_VERSION"), "paired": state.client.paired(),
        "server": state.client.server(), "device": state.settings.get("device"), "sample": state.sample, "kept": kept,
        "name": std::env::var("COMPUTERNAME").or(std::env::var("HOSTNAME")).unwrap_or_else(|_| "This computer".into()),
    })
}
#[tauri::command]
fn ready(window: Window, state: State<'_, App>) {
    if std::env::var_os("ANDY_TIMING").is_some() { eprintln!("ready after {} ms", state.started.elapsed().as_millis()); }
    if !shell::quiet_start() { let _ = window.show(); let _ = window.set_focus(); }
    shell::say_window(&window);
}
#[tauri::command]
fn listen(state: State<'_, App>, news: Channel<Value>) { *state.news.lock().unwrap() = Some(news); }

#[tauri::command]
async fn pair(state: State<'_, App>, server: String, code: String, name: String) -> Result<Value> {
    let model = match std::env::consts::OS { "macos" => "Mac", "windows" => "Windows PC", _ => "Linux PC" };
    state.client.pair(&server, &code, name.chars().take(60).collect::<String>().trim(), model).await
}
#[tauri::command]
async fn sign_out(state: State<'_, App>) -> Result<()> { state.client.sign_out().await; Ok(()) }
#[tauri::command]
async fn api(state: State<'_, App>, method: String, path: String, body: Option<Value>, query: Option<Value>, key: Option<String>) -> Result<Value> { state.client.api(&method, &path, body, query, key.as_deref()).await }
#[tauri::command]
async fn upload(state: State<'_, App>, request: Request<'_>) -> Result<Value> {
    let kind = request.headers().get("x-kind").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let InvokeBody::Raw(bytes) = request.body() else { return Err(Error::refused("Add a picture.")) };
    state.client.upload(bytes.clone(), &kind).await
}
#[tauri::command]
async fn speech(state: State<'_, App>, text: String, voice: String, speed: f64) -> Result<Response> { state.client.speech(&text, &voice, speed).await.map(Response::new) }
#[tauri::command]
async fn transcribe(state: State<'_, App>, request: Request<'_>) -> Result<Value> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err(Error::refused("There was nothing to hear.")) };
    state.client.transcribe(bytes.clone()).await
}
#[tauri::command]
async fn follow(state: State<'_, App>, id: String) -> Result<()> { state.client.follow(&id); Ok(()) }
#[tauri::command]
async fn unfollow(state: State<'_, App>, id: String) -> Result<()> { state.client.unfollow(&id); Ok(()) }

/// Approving something with consequences is confirmed in a window of the
/// system's own, which nothing drawn in the page can press.
#[tauri::command]
async fn decide(app: AppHandle, state: State<'_, App>, id: String, choice: String) -> Result<Value> {
    let approval = state.client.pending_approval(&id).await?;
    let picked = approval["choices"].as_array().into_iter().flatten().find(|c| c["id"] == choice.as_str()).ok_or_else(|| Error::new(409, "approval_changed", "This changed while you were reading. Look again."))?;
    if picked["requiresUnlock"] == true && state.sample.is_none() {
        let (tell, told) = tokio::sync::oneshot::channel();
        app.dialog().message(approval["summary"].as_str().unwrap_or_default()).title(approval["title"].as_str().unwrap_or("Approve this?"))
            .buttons(MessageDialogButtons::OkCancelCustom(picked["label"].as_str().unwrap_or("Approve").into(), "Cancel".into()))
            .show(move |yes| { let _ = tell.send(yes); });
        if !told.await.unwrap_or(false) { return Err(Error::new(0, "cancelled", "Nothing was approved.")); }
    }
    let revision = match &approval["revision"] { Value::String(text) => text.clone(), other => other.to_string() };
    state.client.respond(&id, &choice, &revision).await
}

#[tauri::command(async)]
fn keep(state: State<'_, App>, name: String, value: Value) -> Result<()> {
    if !KEPT.contains(&name.as_str()) || value.to_string().len() > 2 * 1024 * 1024 { return Err(Error::refused("That cannot be kept.")); }
    state.settings.set(&name, value);
    Ok(())
}
#[tauri::command]
fn set_look(app: AppHandle, state: State<'_, App>, look: String) {
    state.settings.set("look", if look == "system" { Value::Null } else { json!(look) });
    let theme = shell::theme(&app);
    app.set_theme(theme);
    for window in app.webview_windows().values() { let _ = window.set_theme(theme); }
}
#[tauri::command]
fn open_link(app: AppHandle, url: String) -> Result<()> {
    let parsed = url::Url::parse(&url).ok().filter(|u| {
        let host = u.host_str().unwrap_or("");
        (u.scheme() == "https" && !host.is_empty())
            || (u.scheme() == "http" && matches!(host, "127.0.0.1" | "localhost"))
    }).ok_or_else(|| Error::refused("Only secure web links or localhost previews open from here."))?;
    app.opener().open_url(parsed.as_str(), None::<&str>).map_err(|_| Error::refused("The browser did not open."))
}
#[tauri::command]
fn context_menu(app: AppHandle, window: Window, items: Vec<Value>) -> Result<()> { shell::context_menu(&app, &window, &items).map_err(|_| Error::refused("The menu did not open.")) }
#[tauri::command]
fn notify(app: AppHandle, window: Window, title: String, body: String) {
    if window.is_focused().unwrap_or(false) { return; }
    let _ = app.notification().builder().title(title.chars().take(80).collect::<String>()).body(body.chars().take(200).collect::<String>()).show();
}
/// How many things wait on the owner, on the tray and the app's icon.
#[tauri::command]
fn attention(app: AppHandle, window: Window, count: i64) {
    if let Some(tray) = app.tray_by_id("andy") {
        let _ = tray.set_tooltip(Some(match count { 0 => "Andy".to_string(), 1 => "Andy: one thing needs you".into(), n => format!("Andy: {n} things need you") }));
        #[cfg(target_os = "macos")]
        { let _ = tray.set_title((count > 0).then(|| count.to_string())); }
    }
    let _ = window.set_badge_count((count > 0).then_some(count));
}
#[tauri::command]
fn window_do(app: AppHandle, window: Window, what: String) {
    let _ = match what.as_str() {
        "minimize" => window.minimize(),
        "maximize" => if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() },
        "fullscreen" => {
            let leaving = window.is_fullscreen().unwrap_or(false);
            let done = window.set_fullscreen(!leaving);
            if leaving { shell::wipe_frame(&window); }
            done
        }
        "close" => window.close(),
        "quit" => { app.exit(0); Ok(()) }
        "quick" => { shell::quick(&app); Ok(()) }
        _ => Ok(()),
    };
}

// Folders ---------------------------------------------------------------------

#[tauri::command]
fn folders(state: State<'_, App>) -> Vec<Folder> { state.folders.list() }
#[tauri::command]
async fn folder_open(app: AppHandle, state: State<'_, App>) -> Result<Option<Folder>> {
    if state.sample.is_some() { if let Some(dir) = std::env::var_os("ANDY_SAMPLE_FOLDER") { return state.folders.grant(std::path::Path::new(&dir)).map(Some); } }
    let (tell, told) = tokio::sync::oneshot::channel();
    app.dialog().file().set_title("Open a folder").pick_folder(move |picked| { let _ = tell.send(picked); });
    match told.await.ok().flatten().and_then(|p| p.into_path().ok()) { Some(dir) => state.folders.grant(&dir).map(Some), None => Ok(None) }
}
#[tauri::command]
fn folder_close(state: State<'_, App>, folder: String) { state.folders.close(&folder) }
#[tauri::command(async)]
fn entries(state: State<'_, App>, folder: String, path: String) -> Result<Vec<Item>> { state.folders.entries(&folder, &path) }
#[tauri::command(async)]
fn read_file(state: State<'_, App>, folder: String, path: String) -> Result<Text> { state.folders.read(&folder, &path) }
#[tauri::command(async)]
fn write_file(state: State<'_, App>, folder: String, path: String, text: String, stamp: Option<String>) -> Result<String> { state.folders.write(&folder, &path, &text, stamp.as_deref()) }
#[tauri::command(async)]
fn find_files(state: State<'_, App>, folder: String, query: String) -> Vec<String> { state.folders.find(&folder, &query) }

// Views -------------------------------------------------------------------------

#[tauri::command]
async fn ports() -> Vec<u16> { loopback::running().await }
#[tauri::command]
async fn view_open(app: AppHandle, view: String, url: String) -> Result<String> { views::open(&app, &view, &url).await }
#[tauri::command]
async fn view_place(app: AppHandle, view: String, at: Option<[f64; 4]>) -> Result<()> { views::place(&app, &view, at) }
#[tauri::command]
async fn view_do(app: AppHandle, view: String, what: String) -> Result<()> { views::act(&app, &view, &what) }

// Local models --------------------------------------------------------------------

#[tauri::command]
async fn local_models(state: State<'_, App>) -> Result<Value> { Ok(state.providers.models().await) }
#[tauri::command]
fn provider_save(state: State<'_, App>, id: Option<String>, name: String, base: String, key: Option<String>) -> Result<Value> { state.providers.save(id, &name, &base, key.as_deref()) }
#[tauri::command]
fn provider_remove(state: State<'_, App>, id: String) { state.providers.remove(&id) }
#[tauri::command]
fn ollama_set(state: State<'_, App>, base: String) -> Result<()> { state.providers.set_ollama(&base) }
#[tauri::command]
async fn local_chat(state: State<'_, App>, ask: Value) -> Result<()> {
    let wrong = |_| Error::refused("That could not be sent.");
    if ask["provider"].as_str().is_some_and(|p| p.starts_with(MARK)) { state.plans.chat(serde_json::from_value::<Turn>(ask).map_err(wrong)?) } else { state.providers.chat(serde_json::from_value::<Ask>(ask).map_err(wrong)?) }
    Ok(())
}
#[tauri::command]
fn local_stop(state: State<'_, App>, chat: String) { state.providers.stop(&chat); state.plans.stop(&chat) }
#[tauri::command]
fn local_answer(state: State<'_, App>, call: String, yes: bool) { state.providers.answer(&call, yes); state.plans.answer(&call, yes) }
/// The owner's own Claude, ChatGPT, Gemini and OpenCode on this computer.
#[tauri::command]
async fn plans_state(state: State<'_, App>) -> Result<Value> { Ok(state.plans.state().await) }
#[tauri::command(async)]
fn plan_set_up(state: State<'_, App>, id: String, what: String) -> Result<()> { state.plans.set_up(&id, &what) }

fn chats_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    if app.state::<App>().sample.is_some() { return None; }
    app.path().app_data_dir().ok().map(|dir| dir.join("chats.json"))
}
#[tauri::command(async)]
fn chats_load(app: AppHandle) -> Value {
    chats_file(&app).and_then(|file| std::fs::read_to_string(file).ok()).and_then(|text| serde_json::from_str(&text).ok()).unwrap_or(json!([]))
}
#[tauri::command(async)]
fn chats_save(app: AppHandle, chats: Value) -> Result<()> {
    let text = chats.to_string();
    if text.len() > 32 * 1024 * 1024 { return Err(Error::refused("There are too many chats to keep. Remove some.")); }
    match chats_file(&app) { Some(file) => write_private(&file, &text).map_err(|_| Error::refused("Your chats could not be saved.")), None => Ok(()) }
}

// Studio tools -----------------------------------------------------------------------

#[tauri::command]
async fn tools_state(state: State<'_, App>) -> Result<Value> {
    let mut value = state.tools.state().await;
    value["relay"] = state.relay.state();
    Ok(value)
}
#[tauri::command]
async fn tools_connect(state: State<'_, App>, key: String, gateway: Option<String>) -> Result<Value> { state.tools.connect_key(&key, gateway.as_deref()).await }
#[tauri::command]
fn tools_disconnect(state: State<'_, App>) { state.relay.stop(); state.tools.disconnect() }
#[tauri::command]
async fn tools_list(state: State<'_, App>, server: String) -> Result<Vec<Value>> { state.tools.list(&server).await }
#[tauri::command]
async fn relay_do(app: AppHandle, state: State<'_, App>, what: String, server: Option<String>) -> Result<Value> {
    match what.as_str() {
        "start" => { state.relay.start().await?; }
        "stop" => state.relay.stop(),
        "renew" => state.relay.renew(),
        // Goes straight to the clipboard, so the page never holds the key.
        "copy" => {
            let port = state.relay.state()["port"].as_u64().ok_or_else(|| Error::refused("Turn this on first."))?;
            let server = server.filter(|s| state.tools.servers().iter().any(|known| known.key == *s)).ok_or_else(|| Error::refused("That tool server is not connected."))?;
            let line = format!("claude mcp add --transport http studio-{server} http://127.0.0.1:{port}/mcp/{server} --header \"Authorization: Bearer {}\"", state.relay.key());
            app.clipboard().write_text(line).map_err(|_| Error::refused("Nothing was copied."))?;
        }
        _ => return Err(Error::refused("That is not something this can do.")),
    }
    Ok(state.relay.state())
}

// Lending this computer --------------------------------------------------------------

#[tauri::command]
fn work_state(state: State<'_, App>) -> Value { state.worker.state() }
#[tauri::command]
fn work_set(state: State<'_, App>, on: Option<bool>, limit: Option<String>, start: Option<bool>) -> Value {
    if let Some(on) = on { state.worker.set(on); }
    if let Some(limit) = limit { state.worker.allow(&limit); }
    if let Some(start) = start { state.worker.open_at_start(start); }
    state.worker.state()
}

// The quick question ---------------------------------------------------------------------

#[tauri::command]
fn quick_send(app: AppHandle, window: Window, text: String) {
    let _ = window.hide();
    shell::show_main(&app);
    shell::say(&app, json!({"type": "quick", "text": text.chars().take(32_000).collect::<String>()}));
}
#[tauri::command]
fn quick_hide(window: Window) { let _ = window.hide(); }

pub fn all() -> Box<Handler> {
    Box::new(tauri::generate_handler![
        boot, ready, listen, pair, sign_out, api, upload, speech, transcribe, follow, unfollow, decide, keep, set_look, open_link, context_menu, notify,
        attention, window_do, folders, folder_open, folder_close, entries, read_file, write_file, find_files, ports, view_open, view_place,
        view_do, local_models, provider_save, provider_remove, ollama_set, local_chat, local_stop, local_answer, plans_state, plan_set_up, chats_load, chats_save,
        tools_state, tools_connect, tools_disconnect, tools_list, relay_do, work_state, work_set, quick_send, quick_hide,
    ])
}
