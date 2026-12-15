//! The terminal panel under the editor.
//!
//! Terminals start only when the user asks (Toggle Terminal, New Terminal,
//! Run Selection). They are not saved in the session, so a restart never
//! starts a shell. Every shell is killed when the window closes.

use super::*;
use crate::terminal_view::{self, Launch, TerminalEvent, TerminalView};
use saras_terminal::{detect_shells, find_in_path};

pub(super) struct TerminalPanel {
    pub(super) manager: Arc<TerminalManager>,
    pub(super) terms: Vec<Entity<TerminalView>>,
    pub(super) active: usize,
    pub(super) visible: bool,
    subscriptions: Vec<Subscription>,
}

impl TerminalPanel {
    pub(super) fn new() -> Self {
        Self {
            manager: Arc::new(TerminalManager::new()),
            terms: Vec::new(),
            active: 0,
            visible: false,
            subscriptions: Vec::new(),
        }
    }

    pub(super) fn active(&self) -> Option<&Entity<TerminalView>> {
        self.terms.get(self.active)
    }
}

/// The program, arguments and tab name for a new terminal.
fn shell_for(settings: &Settings) -> Result<(String, Vec<String>, String), String> {
    let choice = settings.terminal_shell.trim();
    let shells = detect_shells();
    if choice.is_empty() {
        return shells
            .into_iter()
            .next()
            .map(|s| (s.path, s.args, s.name))
            .ok_or_else(|| "No shell was found on this computer.".to_string());
    }
    let path = Path::new(choice);
    if path.is_absolute() {
        if !path.is_file() {
            return Err(format!("terminalShell {choice} does not exist."));
        }
        let name = path
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| choice.to_string());
        return Ok((
            choice.to_string(),
            settings.terminal_shell_args.clone(),
            name,
        ));
    }
    if let Some(s) = shells.into_iter().find(|s| s.id == choice) {
        return Ok((s.path, s.args, s.name));
    }
    // A shell id that is not in the system list, but is on PATH.
    find_in_path(choice)
        .map(|p| {
            (
                p.to_string_lossy().into_owned(),
                Vec::new(),
                choice.to_string(),
            )
        })
        .ok_or_else(|| format!("terminalShell {choice} was not found."))
}

impl Workbench {
    pub(super) fn toggle_terminal(
        &mut self,
        _: &ToggleTerminal,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let focused = self
            .terminal
            .active()
            .is_some_and(|t| t.read(cx).focus_handle().contains_focused(window, cx));
        if self.terminal.visible && focused {
            self.terminal.visible = false;
            self.focus_active(window, cx);
        } else if self.terminal.terms.is_empty() {
            self.spawn_terminal(window, cx);
        } else {
            self.terminal.visible = true;
            self.focus_terminal(window, cx);
        }
        cx.notify();
    }

    pub(super) fn new_terminal(
        &mut self,
        _: &NewTerminal,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.spawn_terminal(window, cx);
    }

    pub(super) fn kill_terminal(
        &mut self,
        _: &KillTerminal,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let ix = self.terminal.active;
        self.close_terminal(ix, window, cx);
    }

    pub(super) fn run_selection(
        &mut self,
        _: &RunSelectionInTerminal,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(t) = self.active_text() else {
            self.flash("Run Selection needs a text tab with selected text.".into());
            cx.notify();
            return;
        };
        let text = t.editor.read(cx).selected_value().to_string();
        if text.trim().is_empty() {
            self.flash("Select the text to run first.".into());
            cx.notify();
            return;
        }
        let live = self
            .terminal
            .active()
            .is_some_and(|t| t.read(cx).exited().is_none());
        if !live && !self.spawn_terminal(window, cx) {
            return;
        }
        if let Some(term) = self.terminal.active().cloned() {
            self.terminal.visible = true;
            term.update(cx, |t, cx| t.paste(text.trim_end_matches('\n'), true, cx));
            // Keep editing where the user was.
            self.focus_active(window, cx);
        }
        cx.notify();
    }

    fn spawn_terminal(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let (program, args, name) = match shell_for(&self.settings) {
            Ok(s) => s,
            Err(e) => {
                self.flash(format!("Could not start a terminal: {e}"));
                cx.notify();
                return false;
            }
        };
        let launch = Launch {
            program,
            args,
            cwd: self.explorer.as_ref().map(|e| e.root.clone()),
            name,
        };
        let started = match terminal_view::start(self.terminal.manager.clone(), launch) {
            Ok(s) => s,
            Err(e) => {
                self.flash(format!("Could not start a terminal: {e}"));
                cx.notify();
                return false;
            }
        };
        let view = cx.new(|cx| TerminalView::new(started, window, cx));
        self.terminal.subscriptions.push(cx.subscribe(
            &view,
            |_, _, ev: &TerminalEvent, cx| match ev {
                TerminalEvent::TitleChanged | TerminalEvent::Exited => cx.notify(),
            },
        ));
        self.terminal.terms.push(view);
        self.terminal.active = self.terminal.terms.len() - 1;
        self.terminal.visible = true;
        self.focus_terminal(window, cx);
        cx.notify();
        true
    }

    pub(super) fn focus_terminal(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(t) = self.terminal.active() {
            let handle = t.read(cx).focus_handle().clone();
            window.focus(&handle, cx);
        }
    }

    fn close_terminal(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        if ix >= self.terminal.terms.len() {
            return;
        }
        let term = self.terminal.terms.remove(ix);
        term.read(cx).kill();
        drop(self.terminal.subscriptions.remove(ix));
        if self.terminal.active >= self.terminal.terms.len() {
            self.terminal.active = self.terminal.terms.len().saturating_sub(1);
        }
        if self.terminal.terms.is_empty() {
            self.terminal.visible = false;
            self.focus_active(window, cx);
        } else {
            self.focus_terminal(window, cx);
        }
        cx.notify();
    }

    /// Stop every shell and language server. Called when the window closes.
    pub(super) fn kill_children(&mut self) {
        self.terminal.manager.kill_all();
        self.kill_language_servers();
    }

    pub(super) fn render_terminal_panel(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.terminal.visible {
            return None;
        }
        let active = self.terminal.active().cloned()?;
        let theme = cx.theme();
        let (border, muted, fg, bar) = (
            theme.border,
            theme.muted_foreground,
            theme.foreground,
            theme.title_bar,
        );
        let tabs = self.terminal.terms.iter().enumerate().map(|(ix, t)| {
            let current = ix == self.terminal.active;
            div()
                .id(("term-tab", ix))
                .flex()
                .items_center()
                .gap_1()
                .px_2()
                .h_full()
                .when(current, |d| d.border_b_1().border_color(fg))
                .text_color(if current { fg } else { muted })
                .child(t.read(cx).title())
                .child(
                    div()
                        .id(("term-close", ix))
                        .px_1()
                        .rounded_sm()
                        .hover(|s| s.bg(border))
                        .child("×")
                        .on_click(cx.listener(move |this, _, window, cx| {
                            cx.stop_propagation();
                            this.close_terminal(ix, window, cx);
                        })),
                )
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.terminal.active = ix;
                    this.focus_terminal(window, cx);
                    cx.notify();
                }))
        });
        let button = |id: &'static str, label: &'static str| {
            div()
                .id(id)
                .px_2()
                .rounded_sm()
                .text_color(muted)
                .hover(|s| s.bg(border).text_color(fg))
                .child(label)
        };
        Some(
            div()
                .h(px(280.0))
                .flex_none()
                .flex()
                .flex_col()
                .border_t_1()
                .border_color(border)
                .child(
                    div()
                        .h(px(28.0))
                        .flex_none()
                        .flex()
                        .items_center()
                        .justify_between()
                        .bg(bar)
                        .text_size(px(12.0))
                        .child(
                            div()
                                .id("term-tabs")
                                .flex()
                                .h_full()
                                .overflow_x_scroll()
                                .children(tabs),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_none()
                                .child(button("term-new", "+").on_click(cx.listener(
                                    |this, _, window, cx| {
                                        this.spawn_terminal(window, cx);
                                    },
                                )))
                                .child(button("term-hide", "Hide").on_click(cx.listener(
                                    |this, _, window, cx| {
                                        this.terminal.visible = false;
                                        this.focus_active(window, cx);
                                        cx.notify();
                                    },
                                ))),
                        ),
                )
                .child(div().flex_1().min_h_0().child(active))
                .into_any_element(),
        )
    }
}
