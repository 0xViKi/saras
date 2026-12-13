// Every IPC command is declared here so that it becomes a permission
// (`allow-<command>`) that must be granted explicitly in `capabilities/`.
const COMMANDS: &[&str] = &[
    "bootstrap",
    "open_folder_dialog",
    "open_recent_folder",
    "close_folder",
    "open_file_dialog",
    "save_as_dialog",
    "read_text_file",
    "write_text_file",
    "stat_file",
    "list_dir",
    "create_file",
    "create_dir",
    "rename_path",
    "delete_path",
    "list_workspace_files",
    "search_workspace",
    "cancel_search",
    "replace_in_files",
    "get_settings",
    "put_settings",
    "save_session",
    "list_recent",
    "remove_recent",
    "put_recovery",
    "delete_recovery",
    "list_shells",
    "terminal_spawn",
    "terminal_write",
    "terminal_resize",
    "terminal_kill",
    "large_open",
    "large_read",
    "large_replace",
    "large_save",
    "large_search",
    "large_cancel",
    "large_close",
    "read_bytes",
    "inspect_file",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
