//! SVG output: a standalone document with no scripts, links or external
//! resources.

use crate::{Anchor, Drawing, Fill, Head, Item, ShapeKind, Stroke, FONT_SIZE, LINE_HEIGHT};
use std::fmt::Write as _;

/// Colours as 0xRRGGBB.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Theme {
    pub background: u32,
    pub text: u32,
    pub line: u32,
    pub node_fill: u32,
    pub node_stroke: u32,
    pub cluster_fill: u32,
    pub cluster_stroke: u32,
    pub note_fill: u32,
    pub note_stroke: u32,
    pub actor_fill: u32,
    pub activation_fill: u32,
    pub label_fill: u32,
}

impl Theme {
    pub const LIGHT: Theme = Theme {
        background: 0xffffff,
        text: 0x1f2328,
        line: 0x57606a,
        node_fill: 0xeef2ff,
        node_stroke: 0x6366f1,
        cluster_fill: 0xfafaf0,
        cluster_stroke: 0xb8b88a,
        note_fill: 0xfff5c2,
        note_stroke: 0xc9a227,
        actor_fill: 0xeef2ff,
        activation_fill: 0xe5e7eb,
        label_fill: 0xffffff,
    };

    pub const DARK: Theme = Theme {
        background: 0x1e1e1e,
        text: 0xe6e6e6,
        line: 0xa0a0a0,
        node_fill: 0x2b2f45,
        node_stroke: 0x8b8ff0,
        cluster_fill: 0x26261e,
        cluster_stroke: 0x77775a,
        note_fill: 0x4a4220,
        note_stroke: 0xb89a35,
        actor_fill: 0x2b2f45,
        activation_fill: 0x3a3a3a,
        label_fill: 0x1e1e1e,
    };

    /// (fill, stroke) for a shape; `None` is not painted.
    pub fn shape_colours(&self, fill: Fill) -> (Option<u32>, u32) {
        match fill {
            Fill::Node => (Some(self.node_fill), self.node_stroke),
            Fill::Cluster => (Some(self.cluster_fill), self.cluster_stroke),
            Fill::Note => (Some(self.note_fill), self.note_stroke),
            Fill::Actor => (Some(self.actor_fill), self.node_stroke),
            Fill::Activation => (Some(self.activation_fill), self.line),
            Fill::Label => (Some(self.label_fill), self.label_fill),
            Fill::None => (None, self.line),
        }
    }
}

/// The outline of a shape as a polygon, for shapes drawn as one.
/// Rectangles, rounded shapes, circles and cylinders return `None`.
pub fn polygon(kind: ShapeKind, x: f32, y: f32, w: f32, h: f32) -> Option<Vec<(f32, f32)>> {
    let (r, b) = (x + w, y + h);
    let s = (h * 0.3).min(w * 0.25);
    Some(match kind {
        ShapeKind::Diamond => vec![
            (x + w / 2.0, y),
            (r, y + h / 2.0),
            (x + w / 2.0, b),
            (x, y + h / 2.0),
        ],
        ShapeKind::Hexagon => vec![
            (x + s, y),
            (r - s, y),
            (r, y + h / 2.0),
            (r - s, b),
            (x + s, b),
            (x, y + h / 2.0),
        ],
        ShapeKind::Flag => vec![(x, y), (r, y), (r, b), (x, b), (x + s, y + h / 2.0)],
        ShapeKind::Parallelogram => vec![(x + s, y), (r, y), (r - s, b), (x, b)],
        ShapeKind::ParallelogramAlt => vec![(x, y), (r - s, y), (r, b), (x + s, b)],
        ShapeKind::Trapezoid => vec![(x + s, y), (r - s, y), (r, b), (x, b)],
        ShapeKind::TrapezoidAlt => vec![(x, y), (r, y), (r - s, b), (x + s, b)],
        _ => return None,
    })
}

/// Corner radius of a rectangle-like shape.
pub fn corner_radius(kind: ShapeKind, h: f32) -> f32 {
    match kind {
        ShapeKind::Round => 8.0,
        ShapeKind::Stadium => h / 2.0,
        ShapeKind::Rect | ShapeKind::Subroutine | ShapeKind::Cylinder => 2.0,
        _ => 0.0,
    }
}

/// Points of an arrow head at `tip`, coming from `from`: (left, tip, right).
pub fn arrow_head(from: (f32, f32), tip: (f32, f32), len: f32) -> [(f32, f32); 3] {
    let (dx, dy) = (tip.0 - from.0, tip.1 - from.1);
    let d = (dx * dx + dy * dy).sqrt().max(1e-3);
    let (ux, uy) = (dx / d, dy / d);
    let (bx, by) = (tip.0 - ux * len, tip.1 - uy * len);
    let half = len * 0.45;
    [
        (bx - uy * half, by + ux * half),
        tip,
        (bx + uy * half, by - ux * half),
    ]
}

fn hex(c: u32) -> String {
    format!("#{c:06x}")
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn dash(stroke: Stroke) -> (&'static str, f32) {
    match stroke {
        Stroke::Dotted => (" stroke-dasharray=\"4 4\"", 1.5),
        Stroke::Thick => ("", 3.0),
        _ => ("", 1.5),
    }
}

/// The drawing as an SVG document.
pub fn to_svg(d: &Drawing, t: &Theme) -> String {
    let mut o = String::new();
    let _ = write!(
        o,
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w:.0}\" height=\"{h:.0}\" viewBox=\"0 0 {w:.1} {h:.1}\" font-family=\"sans-serif\" font-size=\"{FONT_SIZE}\">\n<rect width=\"100%\" height=\"100%\" fill=\"{}\"/>\n",
        hex(t.background),
        w = d.width,
        h = d.height
    );
    for item in &d.items {
        match item {
            Item::Shape {
                kind,
                x,
                y,
                w,
                h,
                fill,
                stroke,
            } => {
                let (f, s) = t.shape_colours(*fill);
                let fill_attr = f.map_or("none".to_string(), hex);
                let stroke_attr = if *stroke == Stroke::None {
                    "none".to_string()
                } else {
                    hex(s)
                };
                let (da, sw) = dash(*stroke);
                let common = format!(
                    "fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw}\"{da}"
                );
                if let Some(pts) = polygon(*kind, *x, *y, *w, *h) {
                    let p: Vec<String> =
                        pts.iter().map(|(a, b)| format!("{a:.1},{b:.1}")).collect();
                    let _ = writeln!(o, "<polygon points=\"{}\" {common}/>", p.join(" "));
                } else if *kind == ShapeKind::Circle {
                    let _ = writeln!(
                        o,
                        "<circle cx=\"{:.1}\" cy=\"{:.1}\" r=\"{:.1}\" {common}/>",
                        x + w / 2.0,
                        y + h / 2.0,
                        w / 2.0
                    );
                } else {
                    let r = corner_radius(*kind, *h);
                    let _ = writeln!(o, "<rect x=\"{x:.1}\" y=\"{y:.1}\" width=\"{w:.1}\" height=\"{h:.1}\" rx=\"{r:.1}\" {common}/>");
                    if *kind == ShapeKind::Subroutine {
                        for lx in [x + 8.0, x + w - 8.0] {
                            let _ = writeln!(o, "<line x1=\"{lx:.1}\" y1=\"{y:.1}\" x2=\"{lx:.1}\" y2=\"{:.1}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw}\"/>", y + h);
                        }
                    }
                    if *kind == ShapeKind::Cylinder {
                        let _ = writeln!(o, "<path d=\"M{x:.1},{:.1} Q{:.1},{:.1} {:.1},{:.1}\" fill=\"none\" stroke=\"{stroke_attr}\" stroke-width=\"{sw}\"/>", y + 8.0, x + w / 2.0, y + 18.0, x + w, y + 8.0);
                    }
                }
            }
            Item::Line {
                points,
                stroke,
                start,
                end,
            } => {
                if points.len() < 2 || *stroke == Stroke::None {
                    continue;
                }
                let (da, sw) = dash(*stroke);
                let p: Vec<String> = points
                    .iter()
                    .map(|(a, b)| format!("{a:.1},{b:.1}"))
                    .collect();
                let _ = writeln!(o, "<polyline points=\"{}\" fill=\"none\" stroke=\"{}\" stroke-width=\"{sw}\"{da}/>", p.join(" "), hex(t.line));
                let n = points.len();
                for (head, from, tip) in [
                    (*end, points[n - 2], points[n - 1]),
                    (*start, points[1], points[0]),
                ] {
                    head_svg(&mut o, head, from, tip, t.line, t.background);
                }
            }
            Item::Text {
                x,
                y,
                lines,
                anchor,
                bold,
            } => {
                let a = match anchor {
                    Anchor::Middle => "middle",
                    Anchor::Start => "start",
                };
                let top = y - (lines.len() as f32 - 1.0) * LINE_HEIGHT / 2.0;
                for (i, l) in lines.iter().enumerate() {
                    let _ = writeln!(
                        o,
                        "<text x=\"{x:.1}\" y=\"{:.1}\" text-anchor=\"{a}\" dominant-baseline=\"central\" fill=\"{}\"{}>{}</text>",
                        top + i as f32 * LINE_HEIGHT,
                        hex(t.text),
                        if *bold { " font-weight=\"bold\"" } else { "" },
                        esc(l)
                    );
                }
            }
        }
    }
    o.push_str("</svg>\n");
    o
}

fn head_svg(o: &mut String, head: Head, from: (f32, f32), tip: (f32, f32), line: u32, bg: u32) {
    match head {
        Head::None => {}
        Head::Arrow => {
            let [a, b, c] = arrow_head(from, tip, 10.0);
            let _ = writeln!(
                o,
                "<polygon points=\"{:.1},{:.1} {:.1},{:.1} {:.1},{:.1}\" fill=\"{}\"/>",
                a.0,
                a.1,
                b.0,
                b.1,
                c.0,
                c.1,
                hex(line)
            );
        }
        Head::Open => {
            let [a, b, c] = arrow_head(from, tip, 10.0);
            let _ = writeln!(o, "<polyline points=\"{:.1},{:.1} {:.1},{:.1} {:.1},{:.1}\" fill=\"none\" stroke=\"{}\" stroke-width=\"1.5\"/>", a.0, a.1, b.0, b.1, c.0, c.1, hex(line));
        }
        Head::Cross => {
            let [a, _, c] = arrow_head(from, tip, 8.0);
            let [a2, _, c2] = arrow_head((2.0 * tip.0 - from.0, 2.0 * tip.1 - from.1), tip, 8.0);
            let _ = writeln!(o, "<path d=\"M{:.1},{:.1} L{:.1},{:.1} M{:.1},{:.1} L{:.1},{:.1}\" stroke=\"{}\" stroke-width=\"2\"/>", a.0, a.1, a2.0, a2.1, c.0, c.1, c2.0, c2.1, hex(line));
        }
        Head::Circle => {
            let _ = writeln!(o, "<circle cx=\"{:.1}\" cy=\"{:.1}\" r=\"4\" fill=\"{}\" stroke=\"{}\" stroke-width=\"1.5\"/>", tip.0, tip.1, hex(bg), hex(line));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn svg_is_escaped_and_has_no_active_content() {
        let d = crate::render("graph TD\nA[\"<script>alert(1)</script>\"] --> B[a & b]\nclick A \"javascript:alert(1)\"").unwrap();
        let s = to_svg(&d, &Theme::LIGHT);
        assert!(s.starts_with("<svg "));
        assert!(!s.contains("<script"));
        assert!(s.contains("&lt;script&gt;"));
        assert!(s.contains("a &amp; b"));
        assert!(!s.contains("javascript"));
        assert!(!s.contains("href"));
        assert_eq!(s.matches("<text").count(), 2);
    }

    #[test]
    fn arrow_heads_point_along_the_line() {
        let [a, tip, c] = arrow_head((0.0, 0.0), (10.0, 0.0), 10.0);
        assert_eq!(tip, (10.0, 0.0));
        assert!((a.0 - 0.0).abs() < 1e-3 && (c.0 - 0.0).abs() < 1e-3);
        assert!(a.1 * c.1 < 0.0);
    }
}
