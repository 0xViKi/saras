//! Live preview beside a Markdown or Mermaid editor.
//!
//! The preview follows the editor: after an edit stops for a moment it
//! parses the text on a background thread and shows the result. Markdown
//! is shown as a virtual list of blocks, so long documents stay fast;
//! Mermaid blocks and `.mmd` files are drawn with `saras-diagram`.

use crate::document::{self, FileFormat};
use crate::markdown::{self, Align, Block, Diagram, Inline};
use crate::paint;
use gpui_kit::component::input::{EditorState, InputEvent};
use gpui_kit::component::ActiveTheme as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use saras_core::LineEnding;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

const DEBOUNCE: Duration = Duration::from_millis(150);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PreviewKind {
    Markdown,
    Mermaid,
}

impl PreviewKind {
    /// The preview for a file name, if it has one.
    pub fn for_path(path: Option<&std::path::Path>, language: &str) -> Option<Self> {
        let ext = path
            .and_then(|p| p.extension())
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase());
        match ext.as_deref() {
            Some("mmd" | "mermaid") => Some(Self::Mermaid),
            Some("md" | "markdown" | "mdown" | "mkd") => Some(Self::Markdown),
            _ if language == "markdown" => Some(Self::Markdown),
            _ => None,
        }
    }
}

enum Content {
    Waiting,
    Markdown(Arc<Vec<Block>>),
    Mermaid(Diagram),
}

pub enum PreviewEvent {
    Message(String),
}

impl EventEmitter<PreviewEvent> for Preview {}

pub struct Preview {
    kind: PreviewKind,
    editor: Entity<EditorState>,
    content: Content,
    list: ListState,
    zoom: f32,
    /// Folder for the export dialog.
    dir: Option<PathBuf>,
    /// Name the diagram is exported as, without extension.
    stem: String,
    task: Option<Task<()>>,
    _changes: Subscription,
}

impl Preview {
    pub fn new(
        kind: PreviewKind,
        editor: Entity<EditorState>,
        path: Option<PathBuf>,
        cx: &mut Context<Self>,
    ) -> Self {
        let changes = cx.subscribe(&editor, |this, _, ev: &InputEvent, cx| {
            if matches!(ev, InputEvent::Change) {
                this.schedule(DEBOUNCE, cx);
            }
        });
        let mut this = Self {
            kind,
            editor,
            content: Content::Waiting,
            list: ListState::new(0, ListAlignment::Top, px(800.0)),
            zoom: 1.0,
            dir: path.as_ref().and_then(|p| p.parent()).map(PathBuf::from),
            stem: path
                .as_ref()
                .and_then(|p| p.file_stem())
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "diagram".into()),
            task: None,
            _changes: changes,
        };
        this.schedule(Duration::ZERO, cx);
        this
    }

    /// Parse again after `delay`; a newer edit restarts the wait.
    fn schedule(&mut self, delay: Duration, cx: &mut Context<Self>) {
        let kind = self.kind;
        self.task = Some(cx.spawn(async move |this, cx| {
            if !delay.is_zero() {
                cx.background_executor().timer(delay).await;
            }
            let Ok(text) = this.update(cx, |this, cx| this.editor.read(cx).text().to_string())
            else {
                return;
            };
            let content = cx
                .background_spawn(async move {
                    match kind {
                        PreviewKind::Markdown => {
                            Content::Markdown(Arc::new(markdown::parse(&text)))
                        }
                        PreviewKind::Mermaid => Content::Mermaid(markdown::diagram(&text)),
                    }
                })
                .await;
            let _ = this.update(cx, |this, cx| {
                if let Content::Markdown(blocks) = &content {
                    let old = match &this.content {
                        Content::Markdown(b) => b.len(),
                        _ => 0,
                    };
                    // Keep the scroll position when only text changed.
                    if old == blocks.len() {
                        this.list.splice(0..old, blocks.len());
                    } else {
                        let top = this.list.logical_scroll_top();
                        this.list.reset(blocks.len());
                        this.list.scroll_to(top);
                    }
                }
                this.content = content;
                this.task = None;
                cx.notify();
            });
        }));
    }

    fn sources(&self) -> Vec<(String, Diagram)> {
        match &self.content {
            Content::Markdown(blocks) => markdown::diagrams(blocks)
                .into_iter()
                .map(|(s, d)| (s.to_string(), d.clone()))
                .collect(),
            Content::Mermaid(d) => vec![(String::new(), d.clone())],
            Content::Waiting => Vec::new(),
        }
    }

    /// Export the `n`th diagram as SVG, through a save dialog.
    pub fn export(&mut self, n: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some((_, diagram)) = self.sources().into_iter().nth(n) else {
            cx.emit(PreviewEvent::Message(
                "There is no diagram to export.".into(),
            ));
            return;
        };
        let Diagram::Drawn(d) = diagram else {
            cx.emit(PreviewEvent::Message(
                "This diagram could not be drawn, so it cannot be exported.".into(),
            ));
            return;
        };
        let svg = saras_diagram::to_svg(&d, &saras_diagram::Theme::LIGHT);
        let dir = self
            .dir
            .clone()
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."));
        let name = if n == 0 {
            format!("{}.svg", self.stem)
        } else {
            format!("{}-{}.svg", self.stem, n + 1)
        };
        let picked = cx.prompt_for_new_path(&dir, Some(&name));
        cx.spawn_in(window, async move |this, cx| {
            let path = match picked.await {
                Ok(Ok(Some(p))) => p,
                Ok(Err(e)) => {
                    let _ = this.update(cx, |_, cx| {
                        cx.emit(PreviewEvent::Message(format!(
                            "Could not show the file dialog: {e}"
                        )))
                    });
                    return;
                }
                _ => return,
            };
            let format = FileFormat {
                line_ending: LineEnding::Lf,
                ..FileFormat::default()
            };
            // The user chose the path in the dialog, which already asked
            // about replacing an existing file.
            let msg = match document::save(&path, &svg, &format, None, true) {
                Ok(_) => format!("Exported {}", path.display()),
                Err(e) => format!("Could not export the diagram: {e:?}"),
            };
            let _ = this.update(cx, |_, cx| cx.emit(PreviewEvent::Message(msg)));
        })
        .detach();
    }

    fn zoom_by(&mut self, f: f32, cx: &mut Context<Self>) {
        self.zoom = (self.zoom * f).clamp(0.2, 5.0);
        cx.notify();
    }
}

#[derive(Clone, Copy)]
struct Colours {
    fg: Hsla,
    muted: Hsla,
    border: Hsla,
    code_bg: Hsla,
    link: Hsla,
    hover: Hsla,
    danger: Hsla,
    dark: bool,
}

fn colours(cx: &App) -> Colours {
    let t = cx.theme();
    Colours {
        fg: t.foreground,
        muted: t.muted_foreground,
        border: t.border,
        code_bg: t.muted,
        link: t.link,
        hover: t.accent,
        danger: t.danger,
        dark: t.is_dark(),
    }
}

fn styled(inline: &Inline, c: &Colours) -> StyledText {
    let mut text = String::new();
    let mut runs = Vec::new();
    for s in &inline.0 {
        let start = text.len();
        text.push_str(&s.text);
        let st = s.style;
        if st == markdown::Style::default() {
            continue;
        }
        let mut h = HighlightStyle::default();
        if st.bold {
            h.font_weight = Some(FontWeight::BOLD);
        }
        if st.italic {
            h.font_style = Some(FontStyle::Italic);
        }
        if st.code {
            h.background_color = Some(c.code_bg);
        }
        if st.strike {
            h.strikethrough = Some(StrikethroughStyle {
                thickness: px(1.0),
                color: None,
            });
        }
        if st.link {
            h.color = Some(c.link);
            h.underline = Some(UnderlineStyle {
                thickness: px(1.0),
                color: None,
                wavy: false,
            });
        }
        runs.push((start..text.len(), h));
    }
    StyledText::new(text).with_highlights(runs)
}

fn small_button(id: impl Into<ElementId>, label: &'static str, c: &Colours) -> Stateful<Div> {
    div()
        .id(id.into())
        .px_2()
        .rounded_sm()
        .border_1()
        .border_color(c.border)
        .text_xs()
        .text_color(c.fg)
        .cursor_pointer()
        .hover(|s| s.bg(c.hover))
        .child(label)
}

/// A drawn diagram at `scale`, in a horizontally scrolling box.
fn diagram_canvas(d: Arc<saras_diagram::Drawing>, scale: f32, dark: bool) -> Div {
    let (w, h) = (d.width * scale, d.height * scale);
    div().w(px(w)).h(px(h)).flex_none().child(
        canvas(
            |_, _, _| {},
            move |bounds, _, window, cx| {
                let theme = if dark {
                    saras_diagram::Theme::DARK
                } else {
                    saras_diagram::Theme::LIGHT
                };
                let view = paint::View {
                    origin: bounds.origin,
                    scale,
                };
                paint::drawing(&d, &theme, &view, window, cx);
            },
        )
        .size_full(),
    )
}

fn diagram_block(
    id: usize,
    diagram: &Diagram,
    source: &str,
    entity: &WeakEntity<Preview>,
    c: &Colours,
    mono: &SharedString,
) -> AnyElement {
    match diagram {
        Diagram::Drawn(d) => {
            let entity = entity.clone();
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(
                    div()
                        .id(("diagram", id))
                        .overflow_x_scroll()
                        .child(diagram_canvas(d.clone(), 1.0, c.dark)),
                )
                .child(
                    div()
                        .flex()
                        .child(small_button(("export", id), "Export SVG…", c).on_click(
                            move |_, window, cx| {
                                let _ = entity.update(cx, |p, cx| p.export(id, window, cx));
                            },
                        )),
                )
                .into_any_element()
        }
        Diagram::Failed(e) => div()
            .flex()
            .flex_col()
            .gap_1()
            .child(
                div()
                    .text_sm()
                    .text_color(if e.kind == saras_diagram::ErrorKind::Unsupported {
                        c.muted
                    } else {
                        c.danger
                    })
                    .child(format!("Diagram not drawn: {e}")),
            )
            .when(!source.is_empty(), |d| {
                d.child(code_box(source.trim_end(), c, mono))
            })
            .into_any_element(),
    }
}

fn code_box(text: &str, c: &Colours, mono: &SharedString) -> Div {
    div()
        .p_2()
        .rounded_md()
        .bg(c.code_bg)
        .font_family(mono.clone())
        .text_sm()
        .whitespace_nowrap()
        .overflow_hidden()
        .flex()
        .flex_col()
        .children(
            text.split('\n')
                .map(|l| div().min_h(px(18.0)).child(l.to_string())),
        )
}

struct Ctx<'a> {
    c: Colours,
    mono: SharedString,
    entity: &'a WeakEntity<Preview>,
    /// Number of the next diagram, for export.
    diagram: usize,
}

fn block(b: &Block, x: &mut Ctx) -> AnyElement {
    let c = x.c;
    match b {
        Block::Heading(level, inline) => {
            let size = match level {
                1 => 28.0,
                2 => 22.0,
                3 => 18.0,
                _ => 16.0,
            };
            div()
                .text_size(px(size))
                .font_weight(FontWeight::BOLD)
                .text_color(c.fg)
                .when(*level <= 2, |d| {
                    d.pb_1().border_b_1().border_color(c.border)
                })
                .child(styled(inline, &c))
                .into_any_element()
        }
        Block::Paragraph(inline) => div().child(styled(inline, &c)).into_any_element(),
        Block::Code { language, text } => div()
            .flex()
            .flex_col()
            .when(!language.is_empty(), |d| {
                d.child(div().text_xs().text_color(c.muted).child(language.clone()))
            })
            .child(code_box(text, &c, &x.mono))
            .into_any_element(),
        Block::Html(text) => code_box(text, &c, &x.mono).into_any_element(),
        Block::Diagram { source, diagram } => {
            let n = x.diagram;
            x.diagram += 1;
            diagram_block(n, diagram, source, x.entity, &c, &x.mono)
        }
        Block::Quote(blocks) => div()
            .pl_3()
            .border_l_4()
            .border_color(c.border)
            .text_color(c.muted)
            .flex()
            .flex_col()
            .gap_2()
            .children(blocks.iter().map(|b| block(b, x)).collect::<Vec<_>>())
            .into_any_element(),
        Block::List { start, items } => {
            let mut rows = Vec::new();
            for (i, item) in items.iter().enumerate() {
                let marker = match (item.task, start) {
                    (Some(true), _) => "☑".to_string(),
                    (Some(false), _) => "☐".to_string(),
                    (None, Some(s)) => format!("{}.", s + i as u64),
                    (None, None) => "•".to_string(),
                };
                let body: Vec<AnyElement> = item.blocks.iter().map(|b| block(b, x)).collect();
                rows.push(
                    div()
                        .flex()
                        .gap_2()
                        .child(
                            div()
                                .flex_none()
                                .min_w(px(18.0))
                                .text_color(c.muted)
                                .child(marker),
                        )
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap_1()
                                .children(body),
                        ),
                );
            }
            div()
                .flex()
                .flex_col()
                .gap_1()
                .children(rows)
                .into_any_element()
        }
        Block::Table { align, head, rows } => {
            let cols = head.len().max(rows.iter().map(Vec::len).max().unwrap_or(0));
            let cell = |inline: Option<&Inline>, a: Align, bold: bool| {
                let d = div()
                    .flex_1()
                    .min_w(px(60.0))
                    .px_2()
                    .py_1()
                    .border_r_1()
                    .border_color(c.border)
                    .flex();
                let d = match a {
                    Align::Left => d.justify_start(),
                    Align::Centre => d.justify_center(),
                    Align::Right => d.justify_end(),
                };
                let d = if bold {
                    d.font_weight(FontWeight::BOLD)
                } else {
                    d
                };
                match inline {
                    Some(i) => d.child(styled(i, &c)),
                    None => d,
                }
            };
            let row = |cells: &[Inline], bold: bool| {
                div()
                    .flex()
                    .border_b_1()
                    .border_color(c.border)
                    .children((0..cols).map(|i| {
                        cell(
                            cells.get(i),
                            align.get(i).copied().unwrap_or(Align::Left),
                            bold,
                        )
                    }))
            };
            div()
                .flex()
                .flex_col()
                .border_t_1()
                .border_l_1()
                .border_color(c.border)
                .child(row(head, true).bg(c.code_bg))
                .children(rows.iter().map(|r| row(r, false)))
                .into_any_element()
        }
        Block::Rule => div().h(px(1.0)).my_2().bg(c.border).into_any_element(),
    }
}

/// Number of diagrams in blocks before `ix`, so export buttons count from
/// the top of the document.
fn diagrams_before(blocks: &[Block], ix: usize) -> usize {
    markdown::diagrams(&blocks[..ix]).len()
}

impl Render for Preview {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let c = colours(cx);
        let mono = cx.theme().mono_font_family.clone();
        let entity = cx.entity().downgrade();
        let base = div()
            .size_full()
            .border_l_1()
            .border_color(c.border)
            .text_color(c.fg)
            .text_size(px(15.0))
            .line_height(px(22.0));
        match &self.content {
            Content::Waiting => base,
            Content::Markdown(blocks) if blocks.is_empty() => base
                .p_4()
                .text_color(c.muted)
                .child("Nothing to preview yet. Type Markdown on the left."),
            Content::Markdown(blocks) => {
                let blocks = blocks.clone();
                base.child(
                    list(self.list.clone(), move |ix, _, cx| {
                        let mut x = Ctx {
                            c: colours(cx),
                            mono: mono.clone(),
                            entity: &entity,
                            diagram: diagrams_before(&blocks, ix),
                        };
                        div()
                            .px_5()
                            .pt_3()
                            .child(block(&blocks[ix], &mut x))
                            .into_any_element()
                    })
                    .size_full(),
                )
            }
            Content::Mermaid(diagram) => {
                let toolbar = div()
                    .flex()
                    .items_center()
                    .gap_1()
                    .px_2()
                    .py_1()
                    .border_b_1()
                    .border_color(c.border)
                    .child(
                        small_button("zoom-out", "−", &c)
                            .on_click(cx.listener(|this, _, _, cx| this.zoom_by(1.0 / 1.25, cx))),
                    )
                    .child(
                        div()
                            .text_xs()
                            .w(px(44.0))
                            .flex()
                            .justify_center()
                            .child(format!("{:.0}%", self.zoom * 100.0)),
                    )
                    .child(
                        small_button("zoom-in", "+", &c)
                            .on_click(cx.listener(|this, _, _, cx| this.zoom_by(1.25, cx))),
                    )
                    .child(small_button("zoom-reset", "100%", &c).on_click(cx.listener(
                        |this, _, _, cx| {
                            this.zoom = 1.0;
                            cx.notify();
                        },
                    )))
                    .child(div().flex_1())
                    .child(
                        small_button("export-svg", "Export SVG…", &c).on_click(
                            cx.listener(|this, _, window, cx| this.export(0, window, cx)),
                        ),
                    );
                let body = match diagram {
                    Diagram::Drawn(d) => div()
                        .id("mermaid-scroll")
                        .flex_1()
                        .min_h_0()
                        .overflow_scroll()
                        .p_4()
                        .on_scroll(cx.listener(|this, ev: &ScrollEvent, _, cx| {
                            if ev.modifiers.control {
                                let dy = ev.delta.pixel_delta(px(20.0)).y;
                                this.zoom_by(if dy > px(0.0) { 1.1 } else { 1.0 / 1.1 }, cx);
                                cx.stop_propagation();
                            }
                        }))
                        .child(diagram_canvas(d.clone(), self.zoom, c.dark))
                        .into_any_element(),
                    Diagram::Failed(e) => div()
                        .p_4()
                        .text_color(if e.kind == saras_diagram::ErrorKind::Empty {
                            c.muted
                        } else {
                            c.danger
                        })
                        .child(format!("Diagram not drawn: {e}"))
                        .into_any_element(),
                };
                base.flex().flex_col().child(toolbar).child(body)
            }
        }
    }
}
