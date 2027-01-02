use crate::App;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{menu::{Menu, MenuBuilder, MenuItemBuilder}, tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent}, window::{Color, Effect, EffectsBuilder}, AppHandle, Manager, Theme, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// The one shortcut that works from any program.
pub const QUICK: &str = "CmdOrCtrl+Shift+Space";

pub fn say(app: &AppHandle, news: Value) {
    if let Some(channel) = app.state::<App>().news.lock().unwrap().as_ref() { let _ = channel.send(news); }
}

/// Whether the window fills the screen, because the glass behind the page is gone then.
pub fn say_window(window: &tauri::Window) {
    say(window.app_handle(), json!({"type": "window", "full": window.is_fullscreen().unwrap_or(false), "max": window.is_maximized().unwrap_or(false), "closed": !window.is_visible().unwrap_or(true)}));
}

/// Windows paints its own title bar behind the page on the way back from the
/// full screen, and the glass lets it show through. The frame is asked for again
/// and what was painted is wiped.
#[cfg(windows)]
pub fn wipe_frame(window: &tauri::Window) {
    use windows::Win32::{Foundation::RECT, Graphics::Gdi::{GetDC, PatBlt, ReleaseDC, BLACKNESS}, UI::WindowsAndMessaging::GetClientRect};
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;
        let _ = window.set_shadow(false);
        let _ = window.set_shadow(true);
        for wait in [30, 400] {
            tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
            let shown = window.clone();
            let _ = window.run_on_main_thread(move || {
                let Ok(handle) = shown.hwnd() else { return };
                let mut area = RECT::default();
                // Black with no alpha is clear glass.
                unsafe {
                    if GetClientRect(handle, &mut area).is_err() { return; }
                    let canvas = GetDC(Some(handle));
                    let _ = PatBlt(canvas, 0, 0, area.right, area.bottom, BLACKNESS);
                    ReleaseDC(Some(handle), canvas);
                }
            });
        }
    });
}
#[cfg(not(windows))]
pub fn wipe_frame(_: &tauri::Window) {}

pub fn theme(app: &AppHandle) -> Option<Theme> {
    match app.state::<App>().settings.text("look").as_deref() { Some("light") => Some(Theme::Light), Some("dark") => Some(Theme::Dark), _ => None }
}

/// The page draws over real window glass where the system has it.
pub fn has_glass() -> bool { cfg!(any(target_os = "macos", windows)) }

pub fn open_main(app: &AppHandle) -> tauri::Result<()> {
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Andy").inner_size(1240.0, 820.0).min_inner_size(760.0, 560.0).visible(false).theme(theme(app))
        .disable_drag_drop_handler()
        // The page is its own files and nothing else, whatever a link says.
        .on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"));
    if has_glass() {
        builder = builder.transparent(true).effects(EffectsBuilder::new().effects([Effect::UnderWindowBackground, Effect::Mica]).build());
    } else {
        builder = builder.background_color(Color(7, 8, 12, 255));
    }
    #[cfg(target_os = "macos")]
    { builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).traffic_light_position(tauri::LogicalPosition::new(18.0, 24.0)); }
    #[cfg(not(target_os = "macos"))]
    { builder = builder.decorations(false).shadow(true); }
    let window = builder.build()?;
    // Shown by the page once it has drawn, or after a moment if it never does.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        if !quiet_start() && !window.is_visible().unwrap_or(true) { let _ = window.show(); if let Some(shown) = window.app_handle().get_window("main") { say_window(&shown); } }
    });
    Ok(())
}

/// Windows opened Andy, not the owner. He waits by the clock until he is asked for.
pub fn quiet_start() -> bool { !SHOWN.load(Ordering::Relaxed) && std::env::args().any(|word| word == "--quiet") }
static SHOWN: AtomicBool = AtomicBool::new(false);

pub fn show_main(app: &AppHandle) {
    SHOWN.store(true, Ordering::Relaxed);
    if let Some(window) = app.get_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        say_window(&window);
    }
}

/// Said once, the first time the window is closed, because the app is still open after that.
pub fn still_here(app: &AppHandle) {
    let state = app.state::<App>();
    if state.settings.get("toldTray") == true { return; }
    state.settings.set("toldTray", json!(true));
    let place = if cfg!(target_os = "macos") { "in the menu bar" } else { "by the clock" };
    let _ = app.notification().builder().title("Andy is still open").body(format!("He stays {place} without a sound or a message until you open him again. Right click his icon there to quit.")).show();
}

pub fn quick(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("quick") {
        if window.is_visible().unwrap_or(false) { let _ = window.hide(); return; }
        let _ = window.center();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let mut builder = WebviewWindowBuilder::new(app, "quick", WebviewUrl::App("quick.html".into()))
        .title("Ask Andy").inner_size(640.0, 92.0).resizable(false).decorations(false).always_on_top(true).skip_taskbar(true).center().theme(theme(app))
        .on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"));
    if has_glass() { builder = builder.transparent(true).effects(EffectsBuilder::new().effects([Effect::Popover, Effect::Acrylic]).radius(24.0).build()); }
    else { builder = builder.background_color(Color(20, 22, 29, 255)); }
    if let Ok(window) = builder.build() { let _ = window.set_focus(); }
}

/// The tray, the menu bar and the shortcut. Each is a comfort: one that the
/// system refuses is left out and the app carries on.
pub fn furnish(app: &AppHandle) {
    let _ = tray(app);
    #[cfg(target_os = "macos")]
    { if let Ok(menu) = menu_bar(app) { let _ = app.set_menu(menu); } }
    let _ = app.global_shortcut().on_shortcut(QUICK, |app, _, event| { if event.state == ShortcutState::Pressed { quick(app) } });
    app.on_menu_event(|app, event| {
        let id = event.id().as_ref();
        match id {
            "tray-open" => show_main(app),
            "tray-quick" | "app-quick" => quick(app),
            "tray-quit" => app.exit(0),
            _ => { if let Some(picked) = id.strip_prefix("app-").or(id.strip_prefix("context-")) { say(app, json!({"type": "menu", "id": picked})); } }
        }
    });
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app).text("tray-open", "Open Andy").item(&MenuItemBuilder::with_id("tray-quick", "Quick question").accelerator(QUICK).build(app)?).separator().text("tray-quit", "Quit Andy").build()?;
    let mut tray = TrayIconBuilder::with_id("andy").tooltip("Andy").menu(&menu).show_menu_on_left_click(false).on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event { show_main(tray.app_handle()) }
    });
    if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
    tray.build(app)?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn menu_bar(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use tauri::menu::SubmenuBuilder;
    let item = |id: &str, title: &str, keys: &str| MenuItemBuilder::with_id(id, title).accelerator(keys).build(app);
    let andy = SubmenuBuilder::new(app, "Andy").about(None).separator().item(&item("app-settings", "Settings", "Cmd+,")?).separator().services().separator().hide().hide_others().show_all().separator().quit().build()?;
    let file = SubmenuBuilder::new(app, "File").item(&item("app-new", "New Conversation", "Cmd+N")?).item(&item("app-quick", "Quick Question", QUICK)?).item(&item("app-folder", "Open Folder", "Cmd+O")?).separator().close_window().build()?;
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let view = SubmenuBuilder::new(app, "View").item(&item("app-palette", "Go To Anything", "Cmd+K")?).item(&item("app-dashboard", "Dashboard", "Cmd+D")?).item(&item("app-code", "Code", "Cmd+E")?).item(&item("app-preview", "Localhost", "Cmd+L")?).separator().fullscreen().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().build()?;
    MenuBuilder::new(app).items(&[&andy, &file, &edit, &view, &window]).build()
}

/// A native menu where the owner clicked. The answer comes back as news.
pub fn context_menu(app: &AppHandle, window: &tauri::Window, items: &[Value]) -> tauri::Result<()> {
    let mut menu = MenuBuilder::new(app);
    for item in items.iter().take(24) {
        match (item["id"].as_str(), item["title"].as_str()) {
            (Some(id), Some(title)) => {
                let id = format!("context-{id}");
                if item["on"].is_boolean() { menu = menu.item(&tauri::menu::CheckMenuItemBuilder::with_id(id, title).checked(item["on"] == true).build(app)?); }
                else { menu = menu.item(&MenuItemBuilder::with_id(id, title).enabled(item["off"] != true).build(app)?); }
            }
            _ => menu = menu.separator(),
        }
    }
    let menu: Menu<tauri::Wry> = menu.build()?;
    window.popup_menu(&menu)
}
