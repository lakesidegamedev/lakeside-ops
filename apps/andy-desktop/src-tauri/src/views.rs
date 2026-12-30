//! Web pages that are not Andy: a site running on this computer, and Andy's own
//! screen. Each lives in a webview that no capability names, so it cannot call
//! a single command, and each may only ever go to its own address.
use crate::App;
use andy_core::{error::{Error, Result}, loopback};
use serde_json::json;
use std::sync::Mutex;
use tauri::{webview::{PageLoadEvent, WebviewBuilder}, AppHandle, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};
use url::Url;

#[derive(Default)]
pub struct Views { fence: Mutex<Option<u16>>, place: Mutex<[f64; 4]> }

const NAMES: [&str; 2] = ["preview", "screen"];

fn found(app: &AppHandle, name: &str) -> Result<Option<Webview>> {
    if NAMES.contains(&name) { Ok(app.get_webview(name)) } else { Err(Error::refused("There is no such view.")) }
}

pub async fn open(app: &AppHandle, name: &str, typed: &str) -> Result<String> {
    let failed = |_| Error::refused("That could not be opened here.");
    let url = if name == "screen" { app.state::<App>().client.desktop_link().await? } else { loopback::address(typed)? };
    let shown = if name == "screen" { String::new() } else { url.to_string() };
    if let Some(view) = found(app, name)? { view.navigate(url).map_err(failed)?; return Ok(shown); }
    let home = url.origin();
    let teller = app.clone();
    let label = name.to_string();
    let screen = name == "screen";
    let mut builder = WebviewBuilder::new(name, WebviewUrl::External(url)).incognito(true).disable_drag_drop_handler()
        .on_navigation(move |to| to.as_str() == "about:blank" || if screen { to.origin() == home && to.path().starts_with("/desktop") } else { loopback::is_loopback(to) && matches!(to.scheme(), "http" | "https") })
        .on_page_load(move |_, page| crate::shell::say(&teller, json!({"type": "view", "view": label, "loading": page.event() == PageLoadEvent::Started, "url": if screen { "" } else { page.url().as_str() }})));
    if !screen {
        let state = app.state::<App>();
        let known = *state.views.fence.lock().unwrap();
        let port = match known { Some(port) => port, None => { let port = loopback::fence().await.map_err(|_| Error::refused("The localhost view could not start."))?; *state.views.fence.lock().unwrap() = Some(port); port } };
        builder = builder.proxy_url(Url::parse(&format!("http://127.0.0.1:{port}")).expect("a valid address"));
    }
    let [x, y, width, height] = *app.state::<App>().views.place.lock().unwrap();
    let window = app.get_window("main").ok_or_else(|| Error::refused("The window is closed."))?;
    window.add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(width.max(1.0), height.max(1.0))).map_err(failed)?;
    Ok(shown)
}

/// Follows the panel it belongs to. No size means out of sight.
pub fn place(app: &AppHandle, name: &str, at: Option<[f64; 4]>) -> Result<()> {
    if let Some(at) = at { *app.state::<App>().views.place.lock().unwrap() = at; }
    let Some(view) = found(app, name)? else { return Ok(()) };
    match at {
        Some([x, y, width, height]) if width > 1.0 && height > 1.0 => {
            let _ = view.set_position(LogicalPosition::new(x, y));
            let _ = view.set_size(LogicalSize::new(width, height));
            let _ = view.show();
        }
        _ => { let _ = view.hide(); }
    }
    Ok(())
}

pub fn act(app: &AppHandle, name: &str, what: &str) -> Result<()> {
    let Some(view) = found(app, name)? else { return Ok(()) };
    let _ = match what {
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        "close" => view.close(),
        _ => Ok(()),
    };
    Ok(())
}
