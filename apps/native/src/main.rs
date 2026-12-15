//! Saras, drawn natively with GPUI.
//!
//!   saras-native [FILE|FOLDER]...
//!
//! Files open in tabs; a folder opens in the explorer.

mod ai;
mod ai_panel;
mod board_view;
mod diff_view;
mod document;
mod fuzzy;
mod git_panel;
mod large_view;
mod lsp_client;
mod markdown;
mod paint;
mod palette;
mod perf;
mod preview;
mod search_panel;
mod session;
mod settings;
mod terminal_view;
mod workbench;

use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::*;
use settings::{Settings, ThemeChoice};
use workbench::{Startup, Workbench};

fn main() {
    perf::init();
    let cwd = std::env::current_dir().unwrap_or_default();
    let paths = document::parse_args(std::env::args_os().skip(1), &cwd);
    let (settings, settings_error) = match Settings::load(&settings::settings_path()) {
        Ok(s) => (s, None),
        Err(e) => (
            Settings::default(),
            Some(format!("Settings not applied: {e}")),
        ),
    };
    let (state, state_error) = session::StateStore::open(&settings::state_db_path());
    let mut startup = Some(Startup {
        paths,
        settings,
        settings_error,
        state,
        state_error,
    });

    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx: &mut App| {
            perf::mark(perf::Mark::AppReady);
            gpui_kit::init(cx);
            let theme = startup.as_ref().map(|s| s.settings.theme);
            // "System" is resolved against the window once it exists.
            let mode = match theme {
                Some(ThemeChoice::Light) => ThemeMode::Light,
                _ => ThemeMode::Dark,
            };
            Theme::change(mode, None, cx);
            workbench::bind_keys(cx);

            let bounds = Bounds::centered(None, size(px(1360.0), px(860.0)), cx);
            let options = WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitlebarOptions {
                    title: Some("Saras".into()),
                    ..Default::default()
                }),
                ..Default::default()
            };
            gpui_kit::open_window(options, cx, move |window, cx| {
                let startup = startup.take().expect("one window");
                let system = startup.settings.theme == ThemeChoice::System;
                if system {
                    Theme::change(ThemeMode::from(window.appearance()), Some(window), cx);
                }
                let view = cx.new(|cx| Workbench::new(startup, window, cx));
                perf::mark(perf::Mark::WindowOpen);
                view
            })
            .detach_and_log_err(cx);

            cx.on_window_closed(|cx, _| {
                if cx.windows().is_empty() {
                    cx.quit();
                }
            })
            .detach();
        });
}
