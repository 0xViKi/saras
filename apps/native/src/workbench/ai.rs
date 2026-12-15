//! The AI assistant in the workbench: gathering the context the user
//! attaches, the AI actions, the API key dialog, and applying answers.
//!
//! An answer changes a document only through a review: the change is shown
//! as a diff and applied when the user presses Apply, as one undoable edit
//! in the editor (never written to disk). It is refused if the document
//! changed while the review was open. An applied change can be reverted
//! from the chat while its text is still in place.

use super::*;
use crate::ai::{self, ContextItem, ContextKind, Source};
use crate::ai_panel::{AiEvent, AiPanel, Applied};
use gpui_kit::component::input::{Input, InputState};

/// Lines of terminal output attached at most.
const TERMINAL_LINES: usize = 400;

pub(super) enum AiDialog {
    Key {
        input: Entity<InputState>,
    },
    Review {
        turn: usize,
        editor: WeakEntity<EditorState>,
        range: std::ops::Range<usize>,
        old: String,
        new: String,
        what: String,
        /// Hash of the whole text when the review opened.
        stamp: u64,
        view: Entity<DiffView>,
    },
}

fn text_hash(s: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    h.write(s.as_bytes());
    h.finish()
}

/// 1-based line of byte offset `at`.
fn line_of(text: &str, at: usize) -> usize {
    text.as_bytes()[..at.min(text.len())]
        .iter()
        .filter(|b| **b == b'\n')
        .count()
        + 1
}

impl Workbench {
    pub(super) fn new_ai_panel(
        state: StateStore,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> (Entity<AiPanel>, Subscription) {
        let panel = cx.new(|cx| AiPanel::new(state, window, cx));
        let sub = cx.subscribe_in(&panel, window, |this, _, ev: &AiEvent, window, cx| {
            this.on_ai_event(ev, window, cx)
        });
        (panel, sub)
    }

    /// Give the panel the current AI settings.
    pub(super) fn configure_ai(&mut self, cx: &mut Context<Self>) {
        let provider = ai::active_provider(&self.settings.ai_providers, &self.settings.ai_provider);
        let instructions = self.settings.ai_instructions.clone();
        self.ai
            .update(cx, |p, cx| p.configure(provider, &instructions, cx));
        if !self.settings.ai_enabled && self.side_panel == SidePanel::Ai {
            self.ai.update(cx, |p, cx| p.stop(cx));
            self.side_panel = SidePanel::Explorer;
        }
    }

    fn ai_on(&mut self, cx: &mut Context<Self>) -> bool {
        if !self.settings.ai_enabled {
            self.flash("The AI assistant is off (aiEnabled in the settings).".into());
            cx.notify();
        }
        self.settings.ai_enabled
    }

    pub(super) fn show_ai(&mut self, _: &ShowAi, window: &mut Window, cx: &mut Context<Self>) {
        if !self.ai_on(cx) {
            return;
        }
        self.show_sidebar = true;
        self.side_panel = SidePanel::Ai;
        self.ai.update(cx, |p, cx| p.focus(window, cx));
        cx.notify();
    }

    pub(super) fn ai_new_chat(
        &mut self,
        _: &AiNewChat,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.ai_on(cx) {
            self.ai.update(cx, |p, cx| p.new_chat(cx));
            self.show_ai(&ShowAi, window, cx);
        }
    }

    pub(super) fn ai_stop(&mut self, _: &AiStop, _: &mut Window, cx: &mut Context<Self>) {
        self.ai.update(cx, |p, cx| p.stop(cx));
    }

    pub(super) fn ai_set_key(&mut self, _: &AiSetKey, window: &mut Window, cx: &mut Context<Self>) {
        if !self.ai_on(cx) {
            return;
        }
        let Some(p) = self.ai.read(cx).provider().cloned() else {
            self.flash("Add an AI provider to the settings first (aiProviders).".into());
            cx.notify();
            return;
        };
        let input = cx.new(|cx| {
            InputState::new(window, cx)
                .masked(true)
                .placeholder(format!("API key for {} ({})", p.name, p.host()))
        });
        input.update(cx, |i, cx| i.focus(window, cx));
        self.ai_dialog = Some(AiDialog::Key { input });
        cx.notify();
    }

    pub(super) fn ai_delete_key(
        &mut self,
        _: &AiDeleteKey,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.ai_on(cx) {
            return;
        }
        let Some(p) = self.ai.read(cx).provider().cloned() else {
            return;
        };
        let answer = window.prompt(
            PromptLevel::Warning,
            &format!("Delete the saved API key for {}?", p.name),
            None,
            &["Delete", "Cancel"],
            cx,
        );
        cx.spawn(async move |this, cx| {
            if answer.await == Ok(0) {
                let _ = this.update(cx, |this, cx| {
                    this.ai.update(cx, |p, cx| p.delete_key(cx));
                });
            }
        })
        .detach();
    }

    fn save_key(&mut self, session: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(AiDialog::Key { input }) = &self.ai_dialog else {
            return;
        };
        let key = input.read(cx).value().trim().to_string();
        if key.is_empty() {
            return;
        }
        // Clear the field before the dialog goes away.
        input.update(cx, |i, cx| i.set_value("", window, cx));
        self.ai_dialog = None;
        self.ai.update(cx, |p, cx| p.save_key(key, session, cx));
        self.side_panel = SidePanel::Ai;
        self.show_sidebar = true;
        cx.notify();
    }

    /// Focus the open dialog, if there is one.
    pub(super) fn focus_ai_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        match &self.ai_dialog {
            Some(AiDialog::Key { input }) => {
                input.update(cx, |i, cx| i.focus(window, cx));
                true
            }
            Some(AiDialog::Review { .. }) => {
                window.focus(&self.focus, cx);
                true
            }
            None => false,
        }
    }

    pub(super) fn close_ai_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(AiDialog::Key { input }) = &self.ai_dialog {
            input.update(cx, |i, cx| i.set_value("", window, cx));
        }
        self.ai_dialog = None;
        self.focus_active(window, cx);
        cx.notify();
    }

    // ---- context ----

    fn display_path(&self, path: &Path) -> String {
        match &self.explorer {
            Some(e) => path.strip_prefix(&e.root).unwrap_or(path),
            None => path,
        }
        .display()
        .to_string()
    }

    /// Context of `kind` from the active editor or terminal, or why not.
    fn gather(&self, kind: ContextKind, cx: &App) -> Result<ContextItem, String> {
        match kind {
            ContextKind::Selection | ContextKind::File => {
                let doc = self
                    .active
                    .and_then(|ix| self.docs.get(ix))
                    .ok_or("Open a file first.")?;
                let t = doc.text().ok_or("The active tab is not a text editor.")?;
                let e = t.editor.read(cx);
                let text = e.value().to_string();
                let path = doc.path.as_deref().map(|p| self.display_path(p));
                let title = doc.title();
                let language = Some(t.language.to_string()).filter(|l| !l.is_empty());
                let range = if kind == ContextKind::Selection {
                    let r = e.selections().first().map(|s| s.0.clone()).unwrap_or(0..0);
                    if r.is_empty() {
                        return Err("Select some text first.".into());
                    }
                    r
                } else {
                    0..text.len()
                };
                let body = text
                    .get(range.clone())
                    .ok_or("The selection is not valid.")?
                    .to_string();
                let label = if kind == ContextKind::Selection {
                    let (a, b) = (
                        line_of(&text, range.start),
                        line_of(&text, range.end.saturating_sub(1)),
                    );
                    if a == b {
                        format!("{title}:{a}")
                    } else {
                        format!("{title}:{a}-{b}")
                    }
                } else {
                    title
                };
                Ok(ContextItem {
                    kind,
                    label,
                    path,
                    language,
                    text: body,
                    source: Some(Source {
                        editor: t.editor.downgrade(),
                        range,
                    }),
                })
            }
            ContextKind::Problems => {
                let doc = self
                    .active
                    .and_then(|ix| self.docs.get(ix))
                    .ok_or("Open a file first.")?;
                let path = doc.path.as_ref().ok_or("The active tab has no file.")?;
                let items = self
                    .problems()
                    .into_iter()
                    .filter(|p| p.path == *path)
                    .collect::<Vec<_>>();
                if items.is_empty() {
                    return Err(format!(
                        "No problems are reported for {}. Start its language server first.",
                        doc.title()
                    ));
                }
                let shown = self.display_path(path);
                let text = items
                    .iter()
                    .map(|p| lsp::problem_line(p, &shown))
                    .collect::<Vec<_>>()
                    .join("\n");
                Ok(ContextItem {
                    kind,
                    label: format!("Problems in {}", doc.title()),
                    path: Some(shown),
                    language: None,
                    text,
                    source: None,
                })
            }
            ContextKind::Terminal => {
                let term = self.terminal.active().ok_or("Open a terminal first.")?;
                let t = term.read(cx);
                let text = t.recent_text(TERMINAL_LINES);
                if text.trim().is_empty() {
                    return Err("The terminal has no output.".into());
                }
                Ok(ContextItem {
                    kind,
                    label: format!("Terminal: {}", t.title()),
                    path: None,
                    language: None,
                    text,
                    source: None,
                })
            }
        }
    }

    fn ai_attach(&mut self, kind: ContextKind, cx: &mut Context<Self>) {
        match self.gather(kind, cx) {
            Ok(item) => self.ai.update(cx, |p, cx| p.attach(item, cx)),
            Err(e) => self.ai.update(cx, |p, cx| p.show_note(e, cx)),
        }
    }

    pub(super) fn ai_attach_selection(
        &mut self,
        _: &AiAttachSelection,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.ai_attach_and_show(ContextKind::Selection, w, cx);
    }
    pub(super) fn ai_attach_file(
        &mut self,
        _: &AiAttachFile,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.ai_attach_and_show(ContextKind::File, w, cx);
    }
    pub(super) fn ai_attach_problems(
        &mut self,
        _: &AiAttachProblems,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.ai_attach_and_show(ContextKind::Problems, w, cx);
    }
    pub(super) fn ai_attach_terminal(
        &mut self,
        _: &AiAttachTerminal,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.ai_attach_and_show(ContextKind::Terminal, w, cx);
    }

    fn ai_attach_and_show(
        &mut self,
        kind: ContextKind,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.ai_on(cx) {
            return;
        }
        self.ai_attach(kind, cx);
        self.show_ai(&ShowAi, window, cx);
    }

    /// Run AI action `id`: attach its context and put its prompt in the
    /// composer. Nothing is sent until the user presses Send.
    pub(super) fn ai_action(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if !self.ai_on(cx) {
            return;
        }
        let Some(action) = ai::action(id) else {
            return;
        };
        let mut errors = Vec::new();
        let mut attached = false;
        for kind in action.context {
            match self.gather(*kind, cx) {
                Ok(item) => {
                    self.ai.update(cx, |p, cx| {
                        p.clear_context(cx);
                        p.attach(item, cx)
                    });
                    attached = true;
                    break;
                }
                Err(e) => errors.push(e),
            }
        }
        self.show_ai(&ShowAi, window, cx);
        self.ai.update(cx, |p, cx| {
            p.set_prompt(action.prompt, window, cx);
            match errors.first() {
                Some(e) if !attached && !action.context.is_empty() => {
                    p.show_note(format!("{}: nothing attached. {e}", action.title), cx)
                }
                _ => p.show_note(
                    format!(
                        "{}: change the request if you like, then press Send.",
                        action.title
                    ),
                    cx,
                ),
            }
        });
    }

    // ---- events ----

    fn on_ai_event(&mut self, ev: &AiEvent, window: &mut Window, cx: &mut Context<Self>) {
        match ev {
            AiEvent::Attach(kind) => self.ai_attach(*kind, cx),
            AiEvent::OpenSettings => self.open_settings(&OpenSettings, window, cx),
            AiEvent::SetKey => self.ai_set_key(&AiSetKey, window, cx),
            AiEvent::Apply { turn, block } => self.review_block(*turn, *block, window, cx),
            AiEvent::Revert { turn, edit } => self.revert_applied(*turn, *edit, window, cx),
        }
    }

    /// The text an answer replaces: the attached selection or file if it is
    /// still there, else the active editor's selection, else its whole text.
    fn target_for(
        &self,
        source: Option<crate::ai_panel::BlockSource>,
        cx: &App,
    ) -> Option<(Entity<EditorState>, std::ops::Range<usize>, String)> {
        if let Some((src, text, label)) = source {
            if let Some(editor) = src.editor.upgrade() {
                let now = editor.read(cx).value().to_string();
                if now.get(src.range.clone()) == Some(text.as_str()) {
                    return Some((editor, src.range, label));
                }
                // The document changed: find the original text again.
                if !text.is_empty() {
                    let mut found = now.match_indices(text.as_str());
                    if let (Some((at, _)), None) = (found.next(), found.next()) {
                        return Some((
                            editor,
                            at..at + text.len(),
                            format!("the original text in {label}"),
                        ));
                    }
                }
            }
        }
        let ix = self.active?;
        let doc = self.docs.get(ix)?;
        let t = doc.text()?;
        let e = t.editor.read(cx);
        let sel = e.selections().first().map(|s| s.0.clone()).unwrap_or(0..0);
        if sel.is_empty() {
            Some((t.editor.clone(), 0..e.value().len(), doc.title()))
        } else {
            Some((
                t.editor.clone(),
                sel,
                format!("the selection in {}", doc.title()),
            ))
        }
    }

    fn review_block(
        &mut self,
        turn: usize,
        block: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((code, source)) = self.ai.read(cx).block(turn, block) else {
            return;
        };
        let Some((editor, range, what)) = self.target_for(source, cx) else {
            self.flash("Open the file to apply the change to.".into());
            cx.notify();
            return;
        };
        let text = editor.read(cx).value().to_string();
        let Some(old) = text.get(range.clone()).map(str::to_string) else {
            return;
        };
        // Keep a final newline the replaced text had.
        let mut new = code;
        if old.ends_with('\n') && !new.ends_with('\n') {
            new.push('\n');
        }
        if old == new {
            self.flash("The answer is the same as the current text.".into());
            cx.notify();
            return;
        }
        let view = cx.new(|cx| DiffView::new(what.clone(), Ok(old.clone()), Ok(new.clone()), cx));
        // Keys go to the dialog, not to the document under review.
        window.focus(&self.focus, cx);
        self.ai_dialog = Some(AiDialog::Review {
            turn,
            editor: editor.downgrade(),
            range,
            old,
            new,
            what,
            stamp: text_hash(&text),
            view,
        });
        cx.notify();
    }

    fn apply_review(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(AiDialog::Review {
            turn,
            editor,
            range,
            old,
            new,
            what,
            stamp,
            ..
        }) = self.ai_dialog.take()
        else {
            return;
        };
        let Some(editor) = editor.upgrade() else {
            self.flash("The document is closed; nothing was changed.".into());
            cx.notify();
            return;
        };
        if text_hash(&editor.read(cx).value()) != stamp {
            self.flash(
                "The document changed during the review; nothing was changed. Apply again.".into(),
            );
            cx.notify();
            return;
        }
        let ix = self
            .docs
            .iter()
            .position(|d| d.text().is_some_and(|t| t.editor == editor));
        if let Some(ix) = ix {
            self.activate(ix, window, cx);
        }
        editor.update(cx, |e, cx| {
            e.set_selections(vec![(range.clone(), false)], cx);
            e.replace(new.clone(), window, cx);
        });
        let applied = Applied {
            editor: editor.downgrade(),
            start: range.start,
            old,
            new,
            what,
            reverted: false,
        };
        self.ai
            .update(cx, |p, cx| p.record_applied(turn, applied, cx));
        self.flash("Change applied. Undo (Ctrl+Z) or Revert in the chat takes it back.".into());
        cx.notify();
    }

    fn revert_applied(
        &mut self,
        turn: usize,
        edit: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((editor, start, old, new)) = self
            .ai
            .read(cx)
            .applied(turn, edit)
            .filter(|a| !a.reverted)
            .map(|a| (a.editor.clone(), a.start, a.old.clone(), a.new.clone()))
        else {
            return;
        };
        let Some(editor) = editor.upgrade() else {
            self.flash("The document is closed; it cannot be reverted.".into());
            cx.notify();
            return;
        };
        let range = start..start + new.len();
        if editor.read(cx).value().get(range.clone()) != Some(new.as_str()) {
            self.flash("The text changed after the change was applied, so Revert cannot find it. Use Undo.".into());
            cx.notify();
            return;
        }
        if let Some(ix) = self
            .docs
            .iter()
            .position(|d| d.text().is_some_and(|t| t.editor == editor))
        {
            self.activate(ix, window, cx);
        }
        editor.update(cx, |e, cx| {
            e.set_selections(vec![(range, false)], cx);
            e.replace(old, window, cx);
        });
        self.ai.update(cx, |p, cx| p.mark_reverted(turn, edit, cx));
        cx.notify();
    }

    // ---- rendering ----

    pub(super) fn render_ai_dialog(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let dialog = self.ai_dialog.as_ref()?;
        let theme = cx.theme();
        let (border, muted, fg, hover, popover) = (
            theme.border,
            theme.muted_foreground,
            theme.foreground,
            theme.list_hover,
            theme.popover,
        );
        let button = |id: &'static str, label: &'static str| {
            div()
                .id(id)
                .px_2()
                .py_0p5()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .hover(|s| s.bg(hover))
                .child(label)
        };
        let (width, body) = match dialog {
            AiDialog::Key { input } => {
                let provider = self.ai.read(cx).provider().cloned();
                let where_ = provider
                    .as_ref()
                    .map(|p| format!("It is used only for requests to {}.", p.origin()))
                    .unwrap_or_default();
                (
                    480.0,
                    div()
                        .p_3()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(div().text_color(fg).child("Set API Key"))
                        .child(div().text_xs().text_color(muted).child(format!(
                            "Saras keeps the key in the system credential store, not in the settings. {where_}"
                        )))
                        .child(
                            div()
                                .border_1()
                                .border_color(border)
                                .rounded_sm()
                                .px_1()
                                .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                                    match ev.keystroke.key.as_str() {
                                        "enter" => this.save_key(false, window, cx),
                                        "escape" => this.close_ai_dialog(window, cx),
                                        _ => {}
                                    }
                                }))
                                .child(Input::new(input)),
                        )
                        .child(
                            div()
                                .flex()
                                .gap_2()
                                .justify_end()
                                .text_xs()
                                .child(button("ai-key-cancel", "Cancel").on_click(
                                    cx.listener(|this, _, window, cx| this.close_ai_dialog(window, cx)),
                                ))
                                .child(button("ai-key-session", "Keep for This Session").on_click(
                                    cx.listener(|this, _, window, cx| this.save_key(true, window, cx)),
                                ))
                                .child(button("ai-key-save", "Save").text_color(fg).on_click(
                                    cx.listener(|this, _, window, cx| this.save_key(false, window, cx)),
                                )),
                        )
                        .into_any_element(),
                )
            }
            AiDialog::Review { view, what, .. } => (
                760.0,
                div()
                    .p_3()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(
                        div()
                            .text_color(fg)
                            .child(format!("Review the change to {what}")),
                    )
                    .child(div().text_xs().text_color(muted).child(
                        "Apply changes the text in the editor only (not the file on disk). \
                         Undo takes it back.",
                    ))
                    .child(
                        div()
                            .h(px(420.0))
                            .border_1()
                            .border_color(border)
                            .child(view.clone()),
                    )
                    .child(
                        div()
                            .flex()
                            .gap_2()
                            .justify_end()
                            .text_xs()
                            .child(button("ai-review-cancel", "Cancel").on_click(
                                cx.listener(|this, _, window, cx| this.close_ai_dialog(window, cx)),
                            ))
                            .child(button("ai-review-apply", "Apply").text_color(fg).on_click(
                                cx.listener(|this, _, window, cx| this.apply_review(window, cx)),
                            )),
                    )
                    .into_any_element(),
            ),
        };
        Some(
            div()
                .absolute()
                .top_0()
                .left_0()
                .size_full()
                .bg(gpui_kit::hsla(0.0, 0.0, 0.0, 0.3))
                .occlude()
                .child(
                    div()
                        .absolute()
                        .top(px(48.0))
                        .left_0()
                        .right_0()
                        .flex()
                        .justify_center()
                        .child(
                            div()
                                .w(px(width))
                                .bg(popover)
                                .border_1()
                                .border_color(border)
                                .rounded_md()
                                .shadow_lg()
                                .child(body),
                        ),
                )
                .into_any_element(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::prelude::v1::test;

    #[test]
    fn lines_are_counted_from_one() {
        assert_eq!(line_of("a\nb\nc", 0), 1);
        assert_eq!(line_of("a\nb\nc", 2), 2);
        assert_eq!(line_of("a\nb\nc", 99), 3);
    }
}
