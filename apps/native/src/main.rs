//! Saras, drawn natively with GPUI.
//!
//!   saras-native [FILE|FOLDER]...
//!
//! Files open in tabs; a folder opens in the explorer.

mod document;
mod large_view;
mod perf;
mod workbench;

use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::*;
use workbench::Workbench;

fn main() {
    perf::init();
    let cwd = std::env::current_dir().unwrap_or_default();
    let paths = document::parse_args(std::env::args_os().skip(1), &cwd);

    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx: &mut App| {
            perf::mark(perf::Mark::AppReady);
            gpui_kit::init(cx);
            Theme::change(ThemeMode::Dark, None, cx);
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
                let view = cx.new(|cx| Workbench::new(paths, window, cx));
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
