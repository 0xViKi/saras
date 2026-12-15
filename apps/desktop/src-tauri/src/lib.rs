//! Saras desktop shell: wires the service crates to the webview through
//! Tauri commands and events. Business logic lives in the `crates/`; this
//! crate only adapts it (argument validation, access checks, threading).

mod commands;
mod error;
mod navigation;
mod perf;
mod startup;
mod state;

use state::AppState;
use tauri::{Emitter, Manager};

pub use error::CommandError;

pub fn run() {
    perf::init();
    init_logging();
    tauri::Builder::default()
        .plugin(navigation::guard())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let state = AppState::open(&data_dir.join("saras.db"))?;
            tracing::info!(dir = %data_dir.display(), "application data directory");
            // Paths named on the command line, granted like dialog choices.
            let cwd = std::env::current_dir().unwrap_or_default();
            let paths = startup::parse_args(std::env::args_os().skip(1), &cwd);
            state.set_startup(startup::grant(&state, &paths));
            app.manage(state);
            perf::mark(perf::PerfMark::Setup);
            Ok(())
        })
        .on_page_load(|_webview, payload| {
            perf::mark(match payload.event() {
                tauri::webview::PageLoadEvent::Started => perf::PerfMark::PageLoadStarted,
                tauri::webview::PageLoadEvent::Finished => perf::PerfMark::PageLoadFinished,
            });
        })
        .on_window_event(|window, event| {
            // Files dropped from the OS: the drop is the user's choice, so
            // grant them before telling the front-end.
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                let state = window.state::<AppState>();
                let granted = state.grant_dropped(paths);
                if !granted.is_empty() {
                    let _ = window.emit("open-paths", granted);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap,
            perf::perf_mark,
            commands::workspace::open_folder_dialog,
            commands::workspace::open_recent_folder,
            commands::workspace::close_folder,
            commands::workspace::list_dir,
            commands::workspace::create_file,
            commands::workspace::create_dir,
            commands::workspace::rename_path,
            commands::workspace::delete_path,
            commands::workspace::list_workspace_files,
            commands::files::open_file_dialog,
            commands::files::save_as_dialog,
            commands::files::read_text_file,
            commands::files::write_text_file,
            commands::files::stat_file,
            commands::search::search_workspace,
            commands::search::cancel_search,
            commands::search::replace_in_files,
            commands::store::get_settings,
            commands::store::put_settings,
            commands::store::save_session,
            commands::store::list_recent,
            commands::store::remove_recent,
            commands::store::put_recovery,
            commands::store::delete_recovery,
            commands::terminal::list_shells,
            commands::terminal::terminal_spawn,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_kill,
            commands::large::large_open,
            commands::large::large_read,
            commands::large::large_replace,
            commands::large::large_save,
            commands::large::large_search,
            commands::large::large_cancel,
            commands::large::large_close,
            commands::large::read_bytes,
            commands::large::inspect_file,
            commands::git::git_locate,
            commands::git::git_open,
            commands::git::git_trust,
            commands::git::git_close,
            commands::git::git_status,
            commands::git::git_file,
            commands::git::git_stage,
            commands::git::git_unstage,
            commands::git::git_discard,
            commands::git::git_commit,
            commands::git::git_head_message,
            commands::git::git_log,
            commands::git::git_commit_files,
            commands::git::git_branches,
            commands::git::git_remotes,
            commands::git::git_checkout,
            commands::git::git_create_branch,
            commands::git::git_remote,
            commands::git::git_cancel,
            commands::git::git_index_ids,
            commands::lsp::lsp_resolve,
            commands::lsp::lsp_start,
            commands::lsp::lsp_send,
            commands::lsp::lsp_stop,
            commands::lsp::lsp_log,
            commands::tools::tools_hash_text,
            commands::tools::tools_hash_file,
            commands::tools::tools_cancel,
            commands::ai::ai_keychain_status,
            commands::ai::ai_key_status,
            commands::ai::ai_set_key,
            commands::ai::ai_delete_key,
            commands::ai::ai_chat,
            commands::ai::ai_cancel,
            commands::ai::ai_list_models,
            commands::export::export_dialog,
            commands::export::write_binary_file,
            commands::export::export_pdf,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Saras")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Shells must not outlive the window that started them.
                app.state::<AppState>().terminals.kill_all();
                app.state::<AppState>().lsp.kill_all();
            }
        });
}

fn init_logging() {
    use tracing_subscriber::EnvFilter;
    let filter = EnvFilter::try_from_env("SARAS_LOG").unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .try_init();
}
