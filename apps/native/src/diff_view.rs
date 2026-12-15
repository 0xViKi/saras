//! A read-only, unified view of the changes in one file.

use gpui_kit::component::ActiveTheme as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use similar::{ChangeTag, TextDiff};

/// Unchanged lines kept around each change.
const CONTEXT: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Hunk,
    Same,
    Added,
    Removed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub kind: Kind,
    pub old: Option<usize>,
    pub new: Option<usize>,
    pub text: SharedString,
}

/// Unified-diff rows (1-based line numbers) from `old` to `new`.
pub fn diff_rows(old: &str, new: &str) -> Vec<Row> {
    let diff = TextDiff::from_lines(old, new);
    let mut rows = Vec::new();
    for group in diff.grouped_ops(CONTEXT) {
        let (Some(first), Some(last)) = (group.first(), group.last()) else {
            continue;
        };
        let (o, n) = (first.old_range().start, first.new_range().start);
        let (oe, ne) = (last.old_range().end, last.new_range().end);
        rows.push(Row {
            kind: Kind::Hunk,
            old: None,
            new: None,
            text: format!("@@ -{},{} +{},{} @@", o + 1, oe - o, n + 1, ne - n).into(),
        });
        for op in &group {
            for change in diff.iter_changes(op) {
                let kind = match change.tag() {
                    ChangeTag::Equal => Kind::Same,
                    ChangeTag::Insert => Kind::Added,
                    ChangeTag::Delete => Kind::Removed,
                };
                let text = change.value().trim_end_matches(['\n', '\r']);
                rows.push(Row {
                    kind,
                    old: change.old_index().map(|i| i + 1),
                    new: change.new_index().map(|i| i + 1),
                    text: text.replace('\t', "    ").into(),
                });
            }
        }
    }
    rows
}

pub struct DiffView {
    /// What is compared, e.g. "Index ↔ Working Tree".
    pub label: String,
    rows: Vec<Row>,
    /// Shown instead of rows (binary file, too large, no changes).
    note: Option<String>,
    added: usize,
    removed: usize,
    pub focus: FocusHandle,
    scroll: UniformListScrollHandle,
}

impl DiffView {
    pub fn new(
        label: String,
        old: Result<String, String>,
        new: Result<String, String>,
        cx: &mut Context<Self>,
    ) -> Self {
        let (rows, note) = match (old, new) {
            (Ok(o), Ok(n)) => {
                let rows = diff_rows(&o, &n);
                let note = rows.is_empty().then(|| "No text changes.".to_string());
                (rows, note)
            }
            (Err(e), _) | (_, Err(e)) => (Vec::new(), Some(e)),
        };
        let added = rows.iter().filter(|r| r.kind == Kind::Added).count();
        let removed = rows.iter().filter(|r| r.kind == Kind::Removed).count();
        Self {
            label,
            rows,
            note,
            added,
            removed,
            focus: cx.focus_handle(),
            scroll: UniformListScrollHandle::new(),
        }
    }

    pub fn status(&self) -> String {
        format!("{} · +{} −{}", self.label, self.added, self.removed)
    }
}

impl Render for DiffView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let (fg, muted, bg) = (theme.foreground, theme.muted_foreground, theme.background);
        let (green, red, blue) = (theme.green, theme.red, theme.blue);
        let mono = theme.mono_font_family.clone();
        let base = div()
            .id("diff")
            .track_focus(&self.focus)
            .size_full()
            .bg(bg)
            .font_family(mono)
            .text_size(px(13.0));
        if let Some(note) = &self.note {
            return base.p_4().text_color(muted).child(note.clone());
        }
        let rows = self.rows.clone();
        let width = rows
            .iter()
            .filter_map(|r| r.old.max(r.new))
            .max()
            .unwrap_or(1)
            .to_string()
            .len()
            .max(3);
        let num = move |n: Option<usize>| match n {
            Some(n) => format!("{n:>width$}"),
            None => " ".repeat(width),
        };
        base.child(
            uniform_list("diff-rows", rows.len(), move |range, _, _| {
                range
                    .map(|ix| {
                        let r = &rows[ix];
                        let (sign, color, tint) = match r.kind {
                            Kind::Hunk => ("", blue, Some(blue.opacity(0.08))),
                            Kind::Same => (" ", fg, None),
                            Kind::Added => ("+", fg, Some(green.opacity(0.16))),
                            Kind::Removed => ("-", fg, Some(red.opacity(0.16))),
                        };
                        div()
                            .id(ix)
                            .w_full()
                            .h(px(20.0))
                            .flex()
                            .whitespace_nowrap()
                            .when_some(tint, |d, t| d.bg(t))
                            .child(div().flex_none().px_2().text_color(muted).child(format!(
                                "{} {}",
                                num(r.old),
                                num(r.new)
                            )))
                            .child(div().flex_none().w(px(16.0)).text_color(color).child(sign))
                            .child(div().text_color(color).child(r.text.clone()))
                    })
                    .collect()
            })
            .track_scroll(&self.scroll)
            .size_full(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // `gpui_kit::*` brings GPUI's own `test` attribute into scope.
    use core::prelude::v1::test;

    #[test]
    fn rows_have_hunks_and_line_numbers() {
        let rows = diff_rows("a\nb\nc\n", "a\nB\nc\nd\n");
        let kinds: Vec<Kind> = rows.iter().map(|r| r.kind).collect();
        assert_eq!(
            kinds,
            [
                Kind::Hunk,
                Kind::Same,
                Kind::Removed,
                Kind::Added,
                Kind::Same,
                Kind::Added
            ]
        );
        assert_eq!(rows[0].text.as_ref(), "@@ -1,3 +1,4 @@");
        assert_eq!((rows[2].old, rows[2].new), (Some(2), None));
        assert_eq!((rows[5].old, rows[5].new), (None, Some(4)));
        assert!(diff_rows("same\n", "same\n").is_empty());
    }
}
