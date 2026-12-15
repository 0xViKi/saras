//! A subset of Mermaid, drawn without JavaScript.
//!
//! [`render`] parses a Mermaid source and lays it out as a [`Drawing`]: a
//! list of shapes, lines and text in pixels, with colours given as roles
//! ([`Fill`], [`Stroke`]) so that the caller applies its own theme. The
//! desktop app paints a `Drawing` with GPUI; [`to_svg`] writes it as SVG
//! (for export, and for the web client, which builds this crate for
//! WebAssembly so both show the same drawing).
//!
//! Supported: flowcharts (`flowchart` / `graph`) and sequence diagrams
//! (`sequenceDiagram`). Other diagram types give
//! [`ErrorKind::Unsupported`]. Interaction (`click`, links, scripts) is
//! never supported: such lines are ignored. Styling statements (`style`,
//! `classDef`, ...) are ignored too.
//!
//! Text is measured with a fixed table of character widths
//! ([`text_width`]), so the layout is the same everywhere; the painter
//! centres each line in the space it was given.

mod flowchart;
mod sequence;
mod svg;

pub use svg::{arrow_head, corner_radius, polygon, to_svg, Theme};

/// Largest source accepted.
pub const MAX_SOURCE_BYTES: usize = 256 * 1024;

/// Font size of labels, in pixels.
pub const FONT_SIZE: f32 = 14.0;
/// Height of one line of text.
pub const LINE_HEIGHT: f32 = 20.0;

#[derive(Debug, Clone, PartialEq)]
pub struct Drawing {
    pub width: f32,
    pub height: f32,
    /// In paint order.
    pub items: Vec<Item>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShapeKind {
    Rect,
    Round,
    Stadium,
    Subroutine,
    Cylinder,
    Circle,
    /// `>text]`
    Flag,
    Diamond,
    Hexagon,
    /// `[/text/]`
    Parallelogram,
    /// `[\text\]`
    ParallelogramAlt,
    /// `[/text\]`
    Trapezoid,
    /// `[\text/]`
    TrapezoidAlt,
}

/// What a shape is, for its colours.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fill {
    Node,
    /// A subgraph or a sequence block (loop, alt, ...).
    Cluster,
    Note,
    Actor,
    Activation,
    /// Background behind an edge label.
    Label,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stroke {
    Normal,
    Dotted,
    Thick,
    /// Not drawn.
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Head {
    None,
    Arrow,
    /// Two lines, not filled (sequence `-)`).
    Open,
    Cross,
    Circle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Anchor {
    Start,
    Middle,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Item {
    Shape {
        kind: ShapeKind,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        fill: Fill,
        stroke: Stroke,
    },
    Line {
        points: Vec<(f32, f32)>,
        stroke: Stroke,
        start: Head,
        end: Head,
    },
    /// Lines of text. With [`Anchor::Middle`] the block is centred on
    /// (`x`, `y`); with [`Anchor::Start`] `x` is its left edge and `y` its
    /// vertical centre.
    Text {
        x: f32,
        y: f32,
        lines: Vec<String>,
        anchor: Anchor,
        bold: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    /// Not a diagram type this crate draws (the name is in the message).
    Unsupported,
    Syntax,
    /// Over a size limit.
    TooLarge,
    Empty,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiagramError {
    pub kind: ErrorKind,
    /// 1-based source line, when known.
    pub line: Option<usize>,
    pub message: String,
}

impl DiagramError {
    pub(crate) fn syntax(line: usize, message: impl Into<String>) -> Self {
        Self {
            kind: ErrorKind::Syntax,
            line: Some(line),
            message: message.into(),
        }
    }

    pub(crate) fn too_large(message: impl Into<String>) -> Self {
        Self {
            kind: ErrorKind::TooLarge,
            line: None,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for DiagramError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.line {
            Some(l) => write!(f, "line {l}: {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}

impl std::error::Error for DiagramError {}

/// The diagram type named on the first line, if any.
pub fn diagram_type(source: &str) -> Option<&str> {
    meaningful_lines(source)
        .next()
        .and_then(|(_, l)| l.split_whitespace().next())
}

/// Parse and lay out `source`.
pub fn render(source: &str) -> Result<Drawing, DiagramError> {
    if source.len() > MAX_SOURCE_BYTES {
        return Err(DiagramError::too_large(format!(
            "the diagram is larger than {} KB",
            MAX_SOURCE_BYTES / 1024
        )));
    }
    let Some(kind) = diagram_type(source) else {
        return Err(DiagramError {
            kind: ErrorKind::Empty,
            line: None,
            message: "the diagram is empty".into(),
        });
    };
    match kind {
        "flowchart" | "flowchart-elk" | "graph" => flowchart::render(source),
        "sequenceDiagram" => sequence::render(source),
        other => Err(DiagramError {
            kind: ErrorKind::Unsupported,
            line: Some(1),
            message: format!(
                "\"{other}\" diagrams are not supported yet; Saras draws flowcharts and sequence diagrams"
            ),
        }),
    }
}

/// Non-empty lines without comments (`%%`) and front matter, with their
/// 1-based numbers.
pub(crate) fn meaningful_lines(source: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut in_front = false;
    let mut first = true;
    source.lines().enumerate().filter_map(move |(i, raw)| {
        let line = raw.trim();
        // YAML front matter (`---` ... `---`) holds a title or config.
        if first && line == "---" {
            in_front = true;
            first = false;
            return None;
        }
        if in_front {
            if line == "---" {
                in_front = false;
            }
            return None;
        }
        if line.is_empty() || line.starts_with("%%") {
            return None;
        }
        first = false;
        Some((i + 1, line))
    })
}

/// Width of `text` in pixels at [`FONT_SIZE`], from a fixed table of
/// average character widths of a sans-serif font.
pub fn text_width(text: &str) -> f32 {
    text.chars()
        .map(|c| {
            let em = match c {
                'i' | 'l' | 'j' | '.' | ',' | ':' | ';' | '\'' | '|' | '!' | 'I' => 0.28,
                'f' | 't' | 'r' | '(' | ')' | '[' | ']' | ' ' | '-' | '"' => 0.36,
                'm' | 'w' | 'M' | 'W' | '@' | '%' => 0.86,
                'A'..='Z' | '#' | '&' => 0.66,
                c if c.is_ascii() => 0.55,
                // CJK and other wide characters.
                c if (c as u32) >= 0x1100 => 1.0,
                _ => 0.6,
            };
            em * FONT_SIZE
        })
        .sum()
}

/// Split a label into lines at `<br>` (any form) and `\n`.
pub(crate) fn label_lines(text: &str) -> Vec<String> {
    let mut s = text.replace("\\n", "\n");
    for br in ["<br/>", "<br />", "<BR>", "<br>", "<BR/>"] {
        s = s.replace(br, "\n");
    }
    s.lines().map(|l| decode_entities(l.trim())).collect()
}

/// The few HTML entities Mermaid labels use. Everything else stays text.
fn decode_entities(s: &str) -> String {
    s.replace("#quot;", "\"")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

/// Bounds of an item: (x0, y0, x1, y1).
fn bounds(item: &Item) -> (f32, f32, f32, f32) {
    match item {
        Item::Shape { x, y, w, h, .. } => (*x, *y, x + w, y + h),
        Item::Line { points, .. } => points.iter().fold(
            (f32::MAX, f32::MAX, f32::MIN, f32::MIN),
            |(a, b, c, d), &(x, y)| {
                (
                    a.min(x - 6.0),
                    b.min(y - 6.0),
                    c.max(x + 6.0),
                    d.max(y + 6.0),
                )
            },
        ),
        Item::Text {
            x,
            y,
            lines,
            anchor,
            ..
        } => {
            let (w, h) = block_size(lines);
            let x0 = match anchor {
                Anchor::Middle => x - w / 2.0,
                Anchor::Start => *x,
            };
            (x0, y - h / 2.0, x0 + w, y + h / 2.0)
        }
    }
}

/// Move the items so that they start at `margin`, and size the drawing.
pub(crate) fn finish(mut items: Vec<Item>, margin: f32) -> Drawing {
    let (x0, y0, x1, y1) = items.iter().map(bounds).fold(
        (f32::MAX, f32::MAX, f32::MIN, f32::MIN),
        |(a, b, c, d), (e, f, g, h)| (a.min(e), b.min(f), c.max(g), d.max(h)),
    );
    if items.is_empty() {
        return Drawing {
            width: 2.0 * margin,
            height: 2.0 * margin,
            items,
        };
    }
    let (dx, dy) = (margin - x0, margin - y0);
    for item in &mut items {
        match item {
            Item::Shape { x, y, .. } | Item::Text { x, y, .. } => {
                *x += dx;
                *y += dy;
            }
            Item::Line { points, .. } => {
                for p in points {
                    p.0 += dx;
                    p.1 += dy;
                }
            }
        }
    }
    Drawing {
        width: x1 - x0 + 2.0 * margin,
        height: y1 - y0 + 2.0 * margin,
        items,
    }
}

/// Width and height of a block of lines.
pub(crate) fn block_size(lines: &[String]) -> (f32, f32) {
    let w = lines.iter().map(|l| text_width(l)).fold(0.0, f32::max);
    (w, lines.len().max(1) as f32 * LINE_HEIGHT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn types_are_detected_and_unsupported_ones_refused() {
        assert_eq!(diagram_type("%% c\n\ngraph TD\nA-->B"), Some("graph"));
        assert_eq!(
            diagram_type("---\ntitle: x\n---\nsequenceDiagram"),
            Some("sequenceDiagram")
        );
        let e = render("classDiagram\nA <|-- B").unwrap_err();
        assert_eq!(e.kind, ErrorKind::Unsupported);
        assert!(e.message.contains("classDiagram"));
        assert_eq!(render("  \n%% only\n").unwrap_err().kind, ErrorKind::Empty);
        let big = format!("graph TD\n{}", "A-->B\n".repeat(60_000));
        assert_eq!(render(&big).unwrap_err().kind, ErrorKind::TooLarge);
    }

    #[test]
    fn labels_split_and_measure() {
        assert_eq!(label_lines("a<br>b<br/>c"), vec!["a", "b", "c"]);
        assert_eq!(label_lines("x &amp; y"), vec!["x & y"]);
        assert!(text_width("WWW") > text_width("iii"));
        assert_eq!(block_size(&["ab".into(), "c".into()]).1, 2.0 * LINE_HEIGHT);
    }
}
