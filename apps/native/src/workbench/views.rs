//! Workbench side of the Markdown / Mermaid preview and the whiteboard.
//!
//! Both are views of a text tab. A preview sits beside the editor and
//! follows it. A board replaces the editor; its JSON stays the tab's text,
//! so saving and hot exit need nothing new.

use super::*;
use crate::board_view::{BoardEvent, BoardView};
use crate::preview::{Preview, PreviewEvent, PreviewKind};
use saras_board::Board;

pub(super) enum DocView {
    Preview {
        view: Entity<Preview>,
        _events: Subscription,
    },
    Board {
        view: Entity<BoardView>,
        /// Show the JSON text instead of the board.
        source: bool,
        _events: Subscription,
    },
}

/// Whether text that has no file name is a board (an untitled board
/// restored after hot exit).
fn looks_like_board(text: &ropey::Rope) -> bool {
    let head: String = text.chars().take(200).collect();
    head.trim_start().starts_with('{')
        && head.contains(&format!("\"type\": \"{}\"", saras_board::FILE_TYPE))
}

fn is_board_path(path: Option<&Path>) -> bool {
    path.and_then(|p| p.extension())
        .is_some_and(|e| e.eq_ignore_ascii_case(saras_board::EXTENSION))
}

impl Workbench {
    /// Open the board view of a board file when its tab is first shown.
    pub(super) fn ensure_view(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(doc) = self.docs.get_mut(ix) else {
            return;
        };
        let path = doc.path.clone();
        let Body::Text(t) = &mut doc.body else {
            return;
        };
        if t.view_checked {
            return;
        }
        t.view_checked = true;
        let board = match &path {
            Some(p) => is_board_path(Some(p)),
            None => looks_like_board(t.editor.read(cx).text()),
        };
        if board {
            self.open_board(ix, window, cx);
        }
    }

    fn open_board(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Body::Text(t) = &mut self.docs[ix].body else {
            return;
        };
        let text = t.editor.read(cx).text().to_string();
        let read_only = t.format.lossy || t.format.read_only;
        let (board, error) = match Board::from_json(&text) {
            Ok(b) => (b, None),
            Err(e) => (Board::new(), Some(e.to_string())),
        };
        let view = cx.new(|cx| BoardView::new(board, read_only, cx));
        let editor = t.editor.clone();
        let events = cx.subscribe_in(&view, window, move |this, view, ev, window, cx| match ev {
            BoardEvent::Changed => {
                let json = view.read(cx).json();
                editor.update(cx, |e, cx| e.set_value(json, window, cx));
                // `set_value` sends no change event: update the tab here.
                this.on_edit(&editor, window, cx);
            }
            BoardEvent::Message(m) => {
                this.flash(m.clone());
                cx.notify();
            }
        });
        t.view = Some(DocView::Board {
            view,
            source: error.is_some(),
            _events: events,
        });
        if let Some(e) = error {
            self.flash(format!("Showing the board's text: {e}"));
        }
    }

    /// Ctrl+Shift+V: show or hide the preview of a Markdown or Mermaid tab.
    pub(super) fn toggle_preview(
        &mut self,
        _: &TogglePreview,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ix) = self.active else { return };
        let path = self.docs[ix].path.clone();
        let Body::Text(t) = &mut self.docs[ix].body else {
            return;
        };
        match &t.view {
            Some(DocView::Preview { .. }) => t.view = None,
            Some(DocView::Board { .. }) => {
                self.flash("A board has no preview. Use \"Board: Show Text\" for its JSON.".into());
            }
            None => match PreviewKind::for_path(path.as_deref(), t.language) {
                Some(kind) => {
                    let editor = t.editor.clone();
                    let preview = cx.new(|cx| Preview::new(kind, editor, path, cx));
                    let sub = cx.subscribe(&preview, |this, _, ev: &PreviewEvent, cx| {
                        let PreviewEvent::Message(m) = ev;
                        this.flash(m.clone());
                        cx.notify();
                    });
                    t.view = Some(DocView::Preview {
                        view: preview,
                        _events: sub,
                    });
                }
                None => {
                    self.flash("Preview is for Markdown (.md) and Mermaid (.mmd) files.".into())
                }
            },
        }
        self.focus_active(window, cx);
        cx.notify();
    }

    pub(super) fn export_diagram(
        &mut self,
        _: &ExportDiagram,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(Body::Text(TextDoc {
            view: Some(DocView::Preview { view: p, .. }),
            ..
        })) = self
            .active
            .and_then(|ix| self.docs.get(ix))
            .map(|d| &d.body)
        {
            let p = p.clone();
            p.update(cx, |p, cx| p.export(0, window, cx));
        } else {
            self.flash(
                "Open the preview of a Markdown or Mermaid file first (Ctrl+Shift+V).".into(),
            );
            cx.notify();
        }
    }

    pub(super) fn new_board(&mut self, _: &NewBoard, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.text_doc(
            Board::new().to_json(),
            "json",
            FileFormat {
                line_ending: saras_core::LineEnding::Lf,
                ..FileFormat::default()
            },
            None,
            window,
            cx,
        );
        let untitled = self.next_untitled;
        self.next_untitled += 1;
        self.docs.push(Doc {
            path: None,
            untitled,
            body: Body::Text(text),
            pinned: false,
        });
        let ix = self.docs.len() - 1;
        if let Body::Text(t) = &mut self.docs[ix].body {
            t.view_checked = true;
        }
        self.open_board(ix, window, cx);
        self.activate(ix, window, cx);
    }

    fn active_board(&self) -> Option<(usize, Entity<BoardView>, bool)> {
        let ix = self.active?;
        match &self.docs.get(ix)?.body {
            Body::Text(TextDoc {
                view: Some(DocView::Board { view, source, .. }),
                ..
            }) => Some((ix, view.clone(), *source)),
            _ => None,
        }
    }

    /// Switch a board tab between the board and its JSON text. Going back
    /// to the board reads the text again, so edits to it are kept.
    pub(super) fn toggle_board_source(
        &mut self,
        _: &ToggleBoardSource,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((ix, view, source)) = self.active_board() else {
            self.flash("The active tab is not a board.".into());
            cx.notify();
            return;
        };
        if source {
            let Body::Text(t) = &self.docs[ix].body else {
                return;
            };
            let text = t.editor.read(cx).text().to_string();
            match Board::from_json(&text) {
                Ok(b) => view.update(cx, |v, cx| v.set_board(b, cx)),
                Err(e) => {
                    self.flash(format!("The text is not a valid board: {e}"));
                    cx.notify();
                    return;
                }
            }
        }
        if let Body::Text(TextDoc {
            view: Some(DocView::Board { source: s, .. }),
            ..
        }) = &mut self.docs[ix].body
        {
            *s = !source;
        }
        self.focus_active(window, cx);
        cx.notify();
    }

    pub(super) fn board_insert_mermaid(
        &mut self,
        _: &BoardInsertMermaid,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((_, view, source)) = self.active_board() else {
            self.flash("Open a board first (File: New Board).".into());
            cx.notify();
            return;
        };
        if source {
            self.flash("Show the board first (Board: Show Board).".into());
            cx.notify();
            return;
        }
        let text = cx
            .read_from_clipboard()
            .and_then(|c| c.text())
            .unwrap_or_default();
        if text.trim().is_empty() {
            self.flash("Copy a Mermaid flowchart or sequence diagram first.".into());
            cx.notify();
            return;
        }
        view.update(cx, |v, cx| v.insert_mermaid(&text, cx));
    }

    pub(super) fn board_zoom_fit(
        &mut self,
        _: &BoardZoomFit,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some((_, view, _)) = self.active_board() {
            view.update(cx, |v, cx| v.zoom_to_fit(cx));
        }
    }

    /// After the text was replaced from disk, show the new board.
    pub(super) fn reload_view(&mut self, ix: usize, cx: &mut Context<Self>) {
        let Body::Text(t) = &self.docs[ix].body else {
            return;
        };
        if let Some(DocView::Board { view, .. }) = &t.view {
            let text = t.editor.read(cx).text().to_string();
            if let Ok(b) = Board::from_json(&text) {
                view.update(cx, |v, cx| v.set_board(b, cx));
            }
        }
    }

    /// The focus handle of the active board, when the board is shown.
    pub(super) fn board_focus(&self, t: &TextDoc, cx: &App) -> Option<FocusHandle> {
        match &t.view {
            Some(DocView::Board {
                view,
                source: false,
                ..
            }) => Some(view.read(cx).focus_handle().clone()),
            _ => None,
        }
    }

    pub(super) fn board_status(&self, t: &TextDoc, cx: &App) -> Option<String> {
        match &t.view {
            Some(DocView::Board {
                view,
                source: false,
                ..
            }) => Some(view.read(cx).status()),
            _ => None,
        }
    }

    /// The suggested name for saving an untitled tab.
    pub(super) fn untitled_name(&self, ix: usize) -> Option<String> {
        let doc = self.docs.get(ix)?;
        match &doc.body {
            Body::Text(TextDoc {
                view: Some(DocView::Board { .. }),
                ..
            }) if doc.path.is_none() => Some(format!(
                "Untitled-{}.{}",
                doc.untitled,
                saras_board::EXTENSION
            )),
            _ => None,
        }
    }

    pub(super) fn render_text_body(&self, t: &TextDoc) -> AnyElement {
        let font_size = px(self.settings.font_size);
        let editor = || {
            Editor::new(&t.editor)
                .bordered(false)
                // Saving a file decoded with replacement characters would
                // not reproduce its bytes, and an unwritable file can't be
                // saved at all, so neither accepts edits.
                .readonly(t.format.lossy || t.format.read_only)
                .text_size(font_size)
                .h_full()
        };
        match &t.view {
            None | Some(DocView::Board { source: true, .. }) => editor().into_any_element(),
            Some(DocView::Board { view, .. }) => view.clone().into_any_element(),
            Some(DocView::Preview { view: p, .. }) => div()
                .size_full()
                .flex()
                .child(div().w_1_2().h_full().min_w_0().child(editor()))
                .child(div().w_1_2().h_full().min_w_0().child(p.clone()))
                .into_any_element(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::prelude::v1::test;

    #[test]
    fn boards_are_found_by_name_or_content() {
        assert!(is_board_path(Some(Path::new("/a/plan.sboard"))));
        assert!(is_board_path(Some(Path::new("/a/PLAN.SBOARD"))));
        assert!(!is_board_path(Some(Path::new("/a/plan.json"))));
        assert!(looks_like_board(&ropey::Rope::from_str(
            &Board::new().to_json()
        )));
        assert!(!looks_like_board(&ropey::Rope::from_str(
            "{\"type\": \"x\"}"
        )));
    }
}
