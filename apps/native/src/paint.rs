//! Painting diagrams and board shapes with GPUI paths.
//!
//! Every outline is a polygon (ellipses and rounded corners are
//! approximated with short segments), so fills, solid strokes and dashed
//! strokes all take the same route.

use gpui_kit::*;
use saras_diagram::{Anchor, Drawing, Head, Item, ShapeKind, Stroke, Theme, LINE_HEIGHT};

/// Maps drawing units to window pixels.
#[derive(Clone, Copy, Debug)]
pub struct View {
    pub origin: Point<Pixels>,
    pub scale: f32,
}

impl View {
    pub fn pt(&self, x: f32, y: f32) -> Point<Pixels> {
        point(
            self.origin.x + px(x * self.scale),
            self.origin.y + px(y * self.scale),
        )
    }

    /// Window position to drawing units.
    pub fn to_model(self, p: Point<Pixels>) -> (f32, f32) {
        (
            f32::from(p.x - self.origin.x) / self.scale,
            f32::from(p.y - self.origin.y) / self.scale,
        )
    }
}

pub fn colour(c: u32) -> Hsla {
    rgb(c).into()
}

/// Stroke a polyline (closed: back to the first point).
pub fn stroke(
    window: &mut Window,
    v: &View,
    pts: &[(f32, f32)],
    closed: bool,
    width: f32,
    colour: Hsla,
    dashed: bool,
) {
    if pts.len() < 2 {
        return;
    }
    let w = (width * v.scale).max(0.75);
    let mut b = PathBuilder::stroke(px(w));
    if dashed {
        b = b.dash_array(&[px(w * 3.0), px(w * 2.5)]);
    }
    b.move_to(v.pt(pts[0].0, pts[0].1));
    for p in &pts[1..] {
        b.line_to(v.pt(p.0, p.1));
    }
    if closed {
        b.line_to(v.pt(pts[0].0, pts[0].1));
    }
    if let Ok(path) = b.build() {
        window.paint_path(path, colour);
    }
}

pub fn fill(window: &mut Window, v: &View, pts: &[(f32, f32)], colour: Hsla) {
    if pts.len() < 3 {
        return;
    }
    let mut b = PathBuilder::fill();
    b.move_to(v.pt(pts[0].0, pts[0].1));
    for p in &pts[1..] {
        b.line_to(v.pt(p.0, p.1));
    }
    b.close();
    if let Ok(path) = b.build() {
        window.paint_path(path, colour);
    }
}

pub fn ellipse_points(x: f32, y: f32, w: f32, h: f32) -> Vec<(f32, f32)> {
    ellipse_points_at(x, y, w, h, 1.0)
}

/// An ellipse with as many segments as its size on screen needs.
pub fn ellipse_points_at(x: f32, y: f32, w: f32, h: f32, scale: f32) -> Vec<(f32, f32)> {
    let (cx, cy, rx, ry) = (x + w / 2.0, y + h / 2.0, w / 2.0, h / 2.0);
    let n = ((rx + ry) * scale / 3.0).clamp(8.0, 96.0) as usize;
    (0..n)
        .map(|i| {
            let a = i as f32 / n as f32 * std::f32::consts::TAU;
            (cx + rx * a.cos(), cy + ry * a.sin())
        })
        .collect()
}

pub fn round_rect_points(x: f32, y: f32, w: f32, h: f32, r: f32) -> Vec<(f32, f32)> {
    let r = r.min(w / 2.0).min(h / 2.0).max(0.0);
    if r < 0.5 {
        return vec![(x, y), (x + w, y), (x + w, y + h), (x, y + h)];
    }
    let mut out = Vec::with_capacity(28);
    let corners = [
        (x + w - r, y + r, -90.0f32),
        (x + w - r, y + h - r, 0.0),
        (x + r, y + h - r, 90.0),
        (x + r, y + r, 180.0),
    ];
    for (cx, cy, start) in corners {
        for i in 0..=6 {
            let a = (start + i as f32 * 15.0).to_radians();
            out.push((cx + r * a.cos(), cy + r * a.sin()));
        }
    }
    out
}

pub fn diamond_points(x: f32, y: f32, w: f32, h: f32) -> Vec<(f32, f32)> {
    vec![
        (x + w / 2.0, y),
        (x + w, y + h / 2.0),
        (x + w / 2.0, y + h),
        (x, y + h / 2.0),
    ]
}

/// One line of text; (`x`, `y`) is the left or centre of the line's middle.
#[allow(clippy::too_many_arguments)]
pub fn text_line(
    window: &mut Window,
    cx: &mut App,
    v: &View,
    x: f32,
    y: f32,
    text: &str,
    size: f32,
    centre: bool,
    bold: bool,
    colour: Hsla,
) {
    if text.is_empty() {
        return;
    }
    let mut font = window.text_style().font();
    if bold {
        font.weight = FontWeight::BOLD;
    }
    let run = TextRun {
        len: text.len(),
        font,
        color: colour,
        background_color: None,
        underline: None,
        strikethrough: None,
    };
    let size = px(size * v.scale);
    let line =
        window
            .text_system()
            .shape_line(SharedString::from(text.to_string()), size, &[run], None);
    let line_h = size * 1.3;
    let mut origin = v.pt(x, y);
    if centre {
        origin.x -= line.width() / 2.0;
    }
    origin.y -= line_h / 2.0;
    let _ = line.paint(origin, line_h, TextAlign::Left, None, window, cx);
}

/// Paint a Mermaid drawing.
pub fn drawing(d: &Drawing, t: &Theme, v: &View, window: &mut Window, cx: &mut App) {
    let line = colour(t.line);
    for item in &d.items {
        match item {
            Item::Shape {
                kind,
                x,
                y,
                w,
                h,
                fill: f,
                stroke: s,
            } => {
                let (fc, sc) = t.shape_colours(*f);
                let pts = if let Some(p) = saras_diagram::polygon(*kind, *x, *y, *w, *h) {
                    p
                } else if *kind == ShapeKind::Circle {
                    ellipse_points(*x, *y, *w, *h)
                } else {
                    let r = saras_diagram::corner_radius(*kind, *h);
                    round_rect_points(*x, *y, *w, *h, r)
                };
                if let Some(fc) = fc {
                    fill(window, v, &pts, colour(fc));
                }
                if *s != Stroke::None {
                    let sw = if *s == Stroke::Thick { 3.0 } else { 1.5 };
                    let sc = colour(sc);
                    stroke(window, v, &pts, true, sw, sc, *s == Stroke::Dotted);
                    if *kind == ShapeKind::Subroutine {
                        for lx in [x + 8.0, x + w - 8.0] {
                            stroke(window, v, &[(lx, *y), (lx, y + h)], false, sw, sc, false);
                        }
                    }
                    if *kind == ShapeKind::Cylinder {
                        let arc: Vec<(f32, f32)> = (0..=12)
                            .map(|i| {
                                let t = i as f32 / 12.0;
                                (x + w * t, y + 8.0 + 10.0 * 4.0 * t * (1.0 - t) * 0.5)
                            })
                            .collect();
                        stroke(window, v, &arc, false, sw, sc, false);
                    }
                }
            }
            Item::Line {
                points,
                stroke: s,
                start,
                end,
            } => {
                if points.len() < 2 || *s == Stroke::None {
                    continue;
                }
                let sw = if *s == Stroke::Thick { 3.0 } else { 1.5 };
                stroke(window, v, points, false, sw, line, *s == Stroke::Dotted);
                let n = points.len();
                head(
                    window,
                    v,
                    *end,
                    points[n - 2],
                    points[n - 1],
                    line,
                    colour(t.background),
                );
                head(
                    window,
                    v,
                    *start,
                    points[1],
                    points[0],
                    line,
                    colour(t.background),
                );
            }
            Item::Text {
                x,
                y,
                lines,
                anchor,
                bold,
            } => {
                let top = y - (lines.len() as f32 - 1.0) * LINE_HEIGHT / 2.0;
                for (i, l) in lines.iter().enumerate() {
                    text_line(
                        window,
                        cx,
                        v,
                        *x,
                        top + i as f32 * LINE_HEIGHT,
                        l,
                        saras_diagram::FONT_SIZE,
                        *anchor == Anchor::Middle,
                        *bold,
                        colour(t.text),
                    );
                }
            }
        }
    }
}

pub fn head(
    window: &mut Window,
    v: &View,
    head: Head,
    from: (f32, f32),
    tip: (f32, f32),
    line: Hsla,
    bg: Hsla,
) {
    match head {
        Head::None => {}
        Head::Arrow => fill(window, v, &saras_diagram::arrow_head(from, tip, 10.0), line),
        Head::Open => stroke(
            window,
            v,
            &saras_diagram::arrow_head(from, tip, 10.0),
            false,
            1.5,
            line,
            false,
        ),
        Head::Cross => {
            let [a, _, c] = saras_diagram::arrow_head(from, tip, 8.0);
            let [a2, _, c2] =
                saras_diagram::arrow_head((2.0 * tip.0 - from.0, 2.0 * tip.1 - from.1), tip, 8.0);
            stroke(window, v, &[a, a2], false, 2.0, line, false);
            stroke(window, v, &[c, c2], false, 2.0, line, false);
        }
        Head::Circle => {
            let pts = ellipse_points(tip.0 - 4.0, tip.1 - 4.0, 8.0, 8.0);
            fill(window, v, &pts, bg);
            stroke(window, v, &pts, true, 1.5, line, false);
        }
    }
}
