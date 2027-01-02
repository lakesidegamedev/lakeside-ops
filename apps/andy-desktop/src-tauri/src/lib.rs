//! The window around Andy: what the page may ask for, and everything the
//! operating system draws (menus, tray, notifications, the quick question).
mod commands;
mod load;
mod shell;
mod views;

use andy_core::{client::Client, files::Folders, plans::Plans, providers::Providers, relay::Relay, settings::Settings, tools::Tools, vault::Vault, worker::Worker, Emit};
use serde_json::Value;
use std::{sync::{Arc, Mutex}, time::{Duration, Instant, SystemTime}};
use tauri::{ipc::Channel, webview::{PermissionKind, PermissionResponse}, Manager, RunEvent, WindowEvent};

pub struct App {
    pub client: Arc<Client>,
    pub settings: Arc<Settings>,
    pub folders: Folders,
    pub tools: Arc<Tools>,
    pub relay: Arc<Relay>,
    pub providers: Arc<Providers>,
    pub plans: Arc<Plans>,
    pub views: views::Views,
    pub worker: Arc<Worker>,
    pub news: Arc<Mutex<Option<Channel<Value>>>>,
    pub started: Instant,
    /// Invented data from a test server. Only in development builds.
    pub sample: Option<String>,
}

pub fn run() {
    let started = Instant::now();
    let sample = if cfg!(debug_assertions) || cfg!(feature = "sample") { std::env::var("ANDY_SAMPLE").ok() } else { None };
    let mut builder = tauri::Builder::default();
    if sample.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| shell::show_main(app)));
    }
    let app = builder
        .plugin(tauri_plugin_window_state::Builder::new().with_denylist(&["quick"]).with_state_flags(tauri_plugin_window_state::StateFlags::all() & !tauri_plugin_window_state::StateFlags::VISIBLE & !tauri_plugin_window_state::StateFlags::DECORATIONS).build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // Only Andy's own page may hear the microphone. A page in the localhost view asks the way it would in a browser.
        .on_permission_request(|webview, kind| match kind {
            PermissionKind::Microphone if webview.label() == "main" => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        .invoke_handler(commands::all())
        .setup(move |app| {
            let home = match &sample { Some(_) => std::env::temp_dir().join(format!("andy-sample-{}", std::process::id())), None => app.path().app_data_dir()? };
            let settings = Arc::new(Settings::load(home.join("settings.json")));
            let vault = Arc::new(if sample.is_some() { Vault::memory() } else { Vault::system() });
            let news: Arc<Mutex<Option<Channel<Value>>>> = Arc::default();
            let out = news.clone();
            let emit: Emit = Arc::new(move |value| { if let Some(channel) = out.lock().unwrap().as_ref() { let _ = channel.send(value); } });
            // Everything that waits on the network runs on Tauri's own runtime.
            let _here = tauri::async_runtime::handle();
            let _inside = _here.inner().enter();
            let client = Client::new(vault, settings.clone(), emit.clone(), &app.package_info().version.to_string());
            let tools = Tools::new(client.clone());
            let relay = Relay::new(tools.clone());
            if settings.get("relay") == true { let relay = relay.clone(); tauri::async_runtime::spawn(async move { let _ = relay.start().await; }); }
            let name = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "This computer".into());
            let work = home.join("work");
            let worker = Worker::new(client.clone(), settings.clone(), emit.clone(), load::probe(work.clone()), work, name, 1.0);
            // Only a Windows computer is lent. A Mac is somebody's laptop, and the queue already has Linux.
            if cfg!(windows) && sample.is_none() { tauri::async_runtime::spawn(worker.clone().run()); }
            let plans = Plans::new(tools.clone(), relay.clone(), emit.clone(), home.join("plans"));
            let providers = Providers::new(tools.clone(), emit);
            app.manage(App {
                plans,
                folders: Folders::new(settings.clone()), providers: providers.clone(), views: views::Views::default(),
                client: client.clone(), settings, tools: tools.clone(), relay, worker, news, started, sample,
            });
            shell::open_main(app.handle())?;
            shell::furnish(app.handle());
            tauri::async_runtime::spawn(notice_sleep(client, tools, providers));
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Closing keeps Andy in the tray, where he can still say he needs you.
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" && window.app_handle().tray_by_id("andy").is_some() => {
                api.prevent_close();
                let _ = window.hide();
                shell::still_here(window.app_handle());
            }
            WindowEvent::Resized(_) if window.label() == "main" => shell::say_window(window),
            WindowEvent::Focused(false) if window.label() == "quick" => { let _ = window.hide(); }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("Andy could not start");
    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => shell::show_main(app),
        RunEvent::Exit => { if let Some(state) = app.try_state::<App>() { if let Some(dir) = &state.sample { let _ = (dir, std::fs::remove_dir_all(std::env::temp_dir().join(format!("andy-sample-{}", std::process::id())))); } } }
        _ => {}
    });
}

/// A clock that jumps means the computer was asleep, and every open line is dead.
async fn notice_sleep(client: Arc<Client>, tools: Arc<Tools>, providers: Arc<Providers>) {
    let mut last = SystemTime::now();
    loop {
        tokio::time::sleep(Duration::from_secs(10)).await;
        let now = SystemTime::now();
        if now.duration_since(last).unwrap_or_default() > Duration::from_secs(25) {
            client.wake();
            tools.wake();
            providers.wake();
        }
        last = now;
    }
}
