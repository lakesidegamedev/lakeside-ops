// Naming every command here makes each one refuse any window whose capability
// file does not list it.
const COMMANDS: &[&str] = &[
    "boot", "ready", "listen", "pair", "sign_out", "api", "upload", "speech", "transcribe", "follow", "unfollow", "decide", "keep", "set_look",
    "open_link", "context_menu", "notify", "attention", "window_do", "folders", "folder_open", "folder_close", "entries", "read_file",
    "write_file", "find_files", "ports", "view_open", "view_place", "view_do", "local_models", "provider_save", "provider_remove",
    "ollama_set", "local_chat", "local_stop", "local_answer", "plans_state", "plan_set_up", "chats_load", "chats_save", "tools_state", "tools_connect",
    "tools_disconnect", "tools_list", "relay_do", "work_state", "work_set", "quick_send", "quick_hide",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS))).expect("the app could not be prepared");
}
