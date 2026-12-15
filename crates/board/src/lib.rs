//! Whiteboards: the model, the `.sboard` file format and editing.
//!
//! A board is a list of elements in paint order: rectangles, ellipses,
//! diamonds, text, lines, arrows and free drawing. Colours are names from
//! a small palette ([`Colour`]) so that each app maps them to its own light
//! or dark theme. The desktop app edits boards with GPUI; the web client
//! will use this crate through WebAssembly, so both read and write the
//! same files.
//!
//! The file is JSON:
//! `{ "type": "saras-board", "version": 1, "elements": [ ... ] }`.
//! [`Board::from_json`] checks every value and size limit, so a damaged or
//! hostile file is refused with a message instead of being half loaded.

use serde::{Deserialize, Serialize};

pub const FILE_TYPE: &str = "saras-board";
pub const VERSION: u32 = 1;
/// File extension, without the dot.
pub const EXTENSION: &str = "sboard";

pub const MAX_FILE_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_ELEMENTS: usize = 20_000;
pub const MAX_POINTS: usize = 10_000;
pub const MAX_TOTAL_POINTS: usize = 500_000;
pub const MAX_TEXT: usize = 10_000;
/// Coordinates are kept within ± this.
pub const MAX_COORD: f32 = 1_000_000.0;
const UNDO_DEPTH: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Rect,
    Ellipse,
    Diamond,
    Text,
    Line,
    Arrow,
    /// Free drawing.
    Pen,
}

impl Kind {
    /// Drawn from `points` rather than from the box.
    pub fn is_path(self) -> bool {
        matches!(self, Kind::Line | Kind::Arrow | Kind::Pen)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Colour {
    /// The theme's text colour.
    #[default]
    Default,
    Grey,
    Red,
    Orange,
    Yellow,
    Green,
    Blue,
    Purple,
}

impl Colour {
    pub const ALL: [Colour; 8] = [
        Colour::Default,
        Colour::Grey,
        Colour::Red,
        Colour::Orange,
        Colour::Yellow,
        Colour::Green,
        Colour::Blue,
        Colour::Purple,
    ];

    /// 0xRRGGBB for a light or dark background.
    pub fn rgb(self, dark: bool) -> u32 {
        match (self, dark) {
            (Colour::Default, false) => 0x1f2328,
            (Colour::Default, true) => 0xe6e6e6,
            (Colour::Grey, false) => 0x6e7781,
            (Colour::Grey, true) => 0x9da5ae,
            (Colour::Red, false) => 0xcf222e,
            (Colour::Red, true) => 0xff7b72,
            (Colour::Orange, false) => 0xbc4c00,
            (Colour::Orange, true) => 0xffa657,
            (Colour::Yellow, false) => 0x9a6700,
            (Colour::Yellow, true) => 0xe3b341,
            (Colour::Green, false) => 0x1a7f37,
            (Colour::Green, true) => 0x56d364,
            (Colour::Blue, false) => 0x0969da,
            (Colour::Blue, true) => 0x79c0ff,
            (Colour::Purple, false) => 0x8250df,
            (Colour::Purple, true) => 0xd2a8ff,
        }
    }

    /// A pale version for fills.
    pub fn fill_rgb(self, dark: bool) -> u32 {
        let c = self.rgb(dark);
        let bg: u32 = if dark { 0x1e1e1e } else { 0xffffff };
        let mix = |s: u32| {
            let (a, b) = ((c >> s) & 0xff, (bg >> s) & 0xff);
            ((a * 25 + b * 75) / 100) << s
        };
        mix(16) | mix(8) | mix(0)
    }
}

fn default_width() -> f32 {
    2.0
}

fn default_font() -> f32 {
    20.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Element {
    pub id: u64,
    pub kind: Kind,
    /// Box of shapes and text. Path elements keep the box of their points.
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default)]
    pub w: f32,
    #[serde(default)]
    pub h: f32,
    /// Absolute points of lines, arrows and free drawing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub points: Vec<[f32; 2]>,
    /// The text of a text element, or a shape's label.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(default)]
    pub stroke: Colour,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<Colour>,
    #[serde(default = "default_width")]
    pub width: f32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dashed: bool,
    #[serde(default = "default_font")]
    pub font_size: f32,
}

impl Element {
    pub fn new(kind: Kind, x: f32, y: f32, w: f32, h: f32) -> Self {
        Self {
            id: 0,
            kind,
            x,
            y,
            w,
            h,
            points: Vec::new(),
            text: String::new(),
            stroke: Colour::Default,
            fill: None,
            width: default_width(),
            dashed: false,
            font_size: default_font(),
        }
    }

    pub fn path(kind: Kind, points: Vec<[f32; 2]>) -> Self {
        let mut e = Self::new(kind, 0.0, 0.0, 0.0, 0.0);
        e.points = points;
        e.fit_points();
        e
    }

    /// Set the box from the points (path elements).
    pub fn fit_points(&mut self) {
        if !self.kind.is_path() || self.points.is_empty() {
            return;
        }
        let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
        for [x, y] in &self.points {
            x0 = x0.min(*x);
            y0 = y0.min(*y);
            x1 = x1.max(*x);
            y1 = y1.max(*y);
        }
        (self.x, self.y, self.w, self.h) = (x0, y0, x1 - x0, y1 - y0);
    }

    /// (x, y, w, h), including the stroke.
    pub fn bounds(&self) -> Rect {
        let pad = self.width / 2.0 + if self.kind == Kind::Arrow { 8.0 } else { 0.0 };
        Rect {
            x: self.x - pad,
            y: self.y - pad,
            w: self.w + 2.0 * pad,
            h: self.h + 2.0 * pad,
        }
    }

    pub fn translate(&mut self, dx: f32, dy: f32) {
        self.x += dx;
        self.y += dy;
        for p in &mut self.points {
            p[0] += dx;
            p[1] += dy;
        }
    }

    /// Fit the element into `r`, scaling points of path elements.
    pub fn set_box(&mut self, r: Rect) {
        let r = r.normalised();
        if self.kind.is_path() && !self.points.is_empty() {
            let sx = if self.w > 0.0 { r.w / self.w } else { 1.0 };
            let sy = if self.h > 0.0 { r.h / self.h } else { 1.0 };
            for p in &mut self.points {
                p[0] = r.x + (p[0] - self.x) * sx;
                p[1] = r.y + (p[1] - self.y) * sy;
            }
        }
        (self.x, self.y, self.w, self.h) = (r.x, r.y, r.w, r.h);
    }

    /// Whether (`px`, `py`) is on the element, within `tol`.
    pub fn hit(&self, px: f32, py: f32, tol: f32) -> bool {
        let tol = tol + self.width / 2.0;
        match self.kind {
            Kind::Line | Kind::Arrow | Kind::Pen => {
                self.points
                    .windows(2)
                    .any(|s| seg_dist((px, py), (s[0][0], s[0][1]), (s[1][0], s[1][1])) <= tol)
                    || (self.points.len() == 1
                        && seg_dist(
                            (px, py),
                            (self.points[0][0], self.points[0][1]),
                            (self.points[0][0], self.points[0][1]),
                        ) <= tol)
            }
            Kind::Text | Kind::Rect => {
                let r = Rect {
                    x: self.x,
                    y: self.y,
                    w: self.w,
                    h: self.h,
                };
                r.grow(tol).contains(px, py)
                    && (self.fill.is_some()
                        || self.kind == Kind::Text
                        || !r.grow(-tol).contains(px, py)
                        || !self.text.is_empty())
            }
            Kind::Ellipse => {
                let (cx, cy) = (self.x + self.w / 2.0, self.y + self.h / 2.0);
                let (rx, ry) = ((self.w / 2.0).max(1.0), (self.h / 2.0).max(1.0));
                let d = ((px - cx) / rx).powi(2) + ((py - cy) / ry).powi(2);
                let outer = ((px - cx) / (rx + tol)).powi(2) + ((py - cy) / (ry + tol)).powi(2);
                outer <= 1.0
                    && (self.fill.is_some()
                        || !self.text.is_empty()
                        || d >= ((rx - tol).max(0.0) / rx).powi(2))
            }
            Kind::Diamond => {
                let (cx, cy) = (self.x + self.w / 2.0, self.y + self.h / 2.0);
                let (hw, hh) = ((self.w / 2.0).max(1.0), (self.h / 2.0).max(1.0));
                let d = (px - cx).abs() / hw + (py - cy).abs() / hh;
                let edge = tol / hw.min(hh);
                d <= 1.0 + edge && (self.fill.is_some() || !self.text.is_empty() || d >= 1.0 - edge)
            }
        }
    }
}

fn seg_dist(p: (f32, f32), a: (f32, f32), b: (f32, f32)) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let len2 = dx * dx + dy * dy;
    let t = if len2 > 0.0 {
        (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / len2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let (qx, qy) = (a.0 + t * dx, a.1 + t * dy);
    ((p.0 - qx).powi(2) + (p.1 - qy).powi(2)).sqrt()
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    /// The rectangle between two corners, in any order.
    pub fn from_corners(a: (f32, f32), b: (f32, f32)) -> Self {
        Rect {
            x: a.0.min(b.0),
            y: a.1.min(b.1),
            w: (a.0 - b.0).abs(),
            h: (a.1 - b.1).abs(),
        }
    }

    pub fn normalised(self) -> Self {
        Rect::from_corners((self.x, self.y), (self.x + self.w, self.y + self.h))
    }

    pub fn contains(&self, px: f32, py: f32) -> bool {
        px >= self.x && py >= self.y && px <= self.x + self.w && py <= self.y + self.h
    }

    pub fn contains_rect(&self, o: &Rect) -> bool {
        o.x >= self.x
            && o.y >= self.y
            && o.x + o.w <= self.x + self.w
            && o.y + o.h <= self.y + self.h
    }

    pub fn grow(&self, d: f32) -> Rect {
        Rect {
            x: self.x - d,
            y: self.y - d,
            w: (self.w + 2.0 * d).max(0.0),
            h: (self.h + 2.0 * d).max(0.0),
        }
    }

    pub fn union(&self, o: &Rect) -> Rect {
        Rect::from_corners(
            (self.x.min(o.x), self.y.min(o.y)),
            (
                (self.x + self.w).max(o.x + o.w),
                (self.y + self.h).max(o.y + o.h),
            ),
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardError(pub String);

impl std::fmt::Display for BoardError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for BoardError {}

#[derive(Serialize, Deserialize)]
struct File {
    #[serde(rename = "type")]
    kind: String,
    version: u32,
    elements: Vec<Element>,
}

/// A board with undo and redo.
#[derive(Debug, Clone, Default)]
pub struct Board {
    elements: Vec<Element>,
    next_id: u64,
    undo: Vec<Vec<Element>>,
    redo: Vec<Vec<Element>>,
}

fn check_num(v: f32, what: &str) -> Result<(), BoardError> {
    if v.is_finite() && v.abs() <= MAX_COORD {
        Ok(())
    } else {
        Err(BoardError(format!("{what} is out of range")))
    }
}

impl Board {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            ..Self::default()
        }
    }

    /// Read a board file. Every value is checked.
    pub fn from_json(text: &str) -> Result<Self, BoardError> {
        if text.len() > MAX_FILE_BYTES {
            return Err(BoardError(format!(
                "the board is larger than {} MB",
                MAX_FILE_BYTES >> 20
            )));
        }
        if text.trim().is_empty() {
            return Ok(Board::new());
        }
        let file: File = serde_json::from_str(text)
            .map_err(|e| BoardError(format!("this is not a Saras board: {e}")))?;
        if file.kind != FILE_TYPE {
            return Err(BoardError(format!(
                "this is not a Saras board (type \"{}\")",
                file.kind
            )));
        }
        if file.version > VERSION {
            return Err(BoardError(format!(
                "the board was made by a newer Saras (version {}); this one reads version {VERSION}",
                file.version
            )));
        }
        if file.elements.len() > MAX_ELEMENTS {
            return Err(BoardError(format!(
                "the board has more than {MAX_ELEMENTS} elements"
            )));
        }
        let mut total = 0;
        let mut seen = std::collections::HashSet::new();
        let mut board = Board::new();
        for (i, mut e) in file.elements.into_iter().enumerate() {
            let at = format!("element {}", i + 1);
            for (v, what) in [
                (e.x, "x"),
                (e.y, "y"),
                (e.w, "w"),
                (e.h, "h"),
                (e.width, "width"),
                (e.font_size, "fontSize"),
            ] {
                check_num(v, &format!("{at}: {what}"))?;
            }
            if e.w < 0.0 || e.h < 0.0 {
                return Err(BoardError(format!("{at}: a size is negative")));
            }
            e.width = e.width.clamp(0.5, 32.0);
            e.font_size = e.font_size.clamp(6.0, 200.0);
            if e.points.len() > MAX_POINTS {
                return Err(BoardError(format!("{at}: more than {MAX_POINTS} points")));
            }
            total += e.points.len();
            if total > MAX_TOTAL_POINTS {
                return Err(BoardError(format!(
                    "the board has more than {MAX_TOTAL_POINTS} points"
                )));
            }
            for p in &e.points {
                check_num(p[0], &format!("{at}: a point"))?;
                check_num(p[1], &format!("{at}: a point"))?;
            }
            if e.kind.is_path() {
                if e.points.is_empty() {
                    return Err(BoardError(format!("{at}: a line has no points")));
                }
                e.fit_points();
            }
            if e.text.len() > MAX_TEXT {
                return Err(BoardError(format!("{at}: the text is too long")));
            }
            // Ids must be unique; repeated ones get new ids.
            if e.id == 0 || !seen.insert(e.id) {
                e.id = 0;
            }
            board.next_id = board.next_id.max(e.id + 1);
            board.elements.push(e);
        }
        for i in 0..board.elements.len() {
            if board.elements[i].id == 0 {
                board.elements[i].id = board.next_id;
                board.next_id += 1;
            }
        }
        Ok(board)
    }

    pub fn to_json(&self) -> String {
        // Two decimals keep the file small and stable under small moves.
        let r = |v: f32| (v * 100.0).round() / 100.0;
        let elements = self
            .elements
            .iter()
            .map(|e| {
                let mut e = e.clone();
                (e.x, e.y, e.w, e.h) = (r(e.x), r(e.y), r(e.w), r(e.h));
                for p in &mut e.points {
                    *p = [r(p[0]), r(p[1])];
                }
                e
            })
            .collect();
        let file = File {
            kind: FILE_TYPE.into(),
            version: VERSION,
            elements,
        };
        let mut s = serde_json::to_string_pretty(&file).expect("serialisable");
        s.push('\n');
        s
    }

    pub fn elements(&self) -> &[Element] {
        &self.elements
    }

    pub fn get(&self, id: u64) -> Option<&Element> {
        self.elements.iter().find(|e| e.id == id)
    }

    pub fn is_empty(&self) -> bool {
        self.elements.is_empty()
    }

    /// Save the state for undo. Call once before each user edit (a drag
    /// that moves many times is one edit).
    pub fn checkpoint(&mut self) {
        self.undo.push(self.elements.clone());
        if self.undo.len() > UNDO_DEPTH {
            self.undo.remove(0);
        }
        self.redo.clear();
    }

    /// Drop the last checkpoint (an edit that changed nothing).
    pub fn discard_checkpoint(&mut self) {
        self.undo.pop();
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        match self.undo.pop() {
            Some(prev) => {
                self.redo.push(std::mem::replace(&mut self.elements, prev));
                true
            }
            None => false,
        }
    }

    pub fn redo(&mut self) -> bool {
        match self.redo.pop() {
            Some(next) => {
                self.undo.push(std::mem::replace(&mut self.elements, next));
                true
            }
            None => false,
        }
    }

    /// Add an element on top; returns its id. Refused over the size limit.
    pub fn add(&mut self, mut e: Element) -> Option<u64> {
        if self.elements.len() >= MAX_ELEMENTS {
            return None;
        }
        if self.next_id == 0 {
            self.next_id = 1;
        }
        e.id = self.next_id;
        self.next_id += 1;
        e.fit_points();
        self.elements.push(e);
        Some(self.next_id - 1)
    }

    pub fn update(&mut self, id: u64, f: impl FnOnce(&mut Element)) {
        if let Some(e) = self.elements.iter_mut().find(|e| e.id == id) {
            f(e);
            e.fit_points();
        }
    }

    pub fn remove(&mut self, ids: &[u64]) {
        self.elements.retain(|e| !ids.contains(&e.id));
    }

    pub fn move_by(&mut self, ids: &[u64], dx: f32, dy: f32) {
        for e in self.elements.iter_mut().filter(|e| ids.contains(&e.id)) {
            e.translate(dx, dy);
        }
    }

    /// Move `ids` to the top, keeping their order.
    pub fn bring_to_front(&mut self, ids: &[u64]) {
        let (mut sel, rest): (Vec<_>, Vec<_>) =
            self.elements.drain(..).partition(|e| ids.contains(&e.id));
        self.elements = rest;
        self.elements.append(&mut sel);
    }

    pub fn send_to_back(&mut self, ids: &[u64]) {
        let (mut sel, mut rest): (Vec<_>, Vec<_>) =
            self.elements.drain(..).partition(|e| ids.contains(&e.id));
        sel.append(&mut rest);
        self.elements = sel;
    }

    /// Copies of `ids`, offset; returns the new ids.
    pub fn duplicate(&mut self, ids: &[u64], dx: f32, dy: f32) -> Vec<u64> {
        let copies: Vec<Element> = self
            .elements
            .iter()
            .filter(|e| ids.contains(&e.id))
            .cloned()
            .collect();
        copies
            .into_iter()
            .filter_map(|mut e| {
                e.translate(dx, dy);
                self.add(e)
            })
            .collect()
    }

    /// The topmost element at a point.
    pub fn hit(&self, x: f32, y: f32, tol: f32) -> Option<u64> {
        self.elements
            .iter()
            .rev()
            .find(|e| e.hit(x, y, tol))
            .map(|e| e.id)
    }

    /// Elements whose whole box is inside `r`.
    pub fn inside(&self, r: Rect) -> Vec<u64> {
        let r = r.normalised();
        self.elements
            .iter()
            .filter(|e| {
                r.contains_rect(&Rect {
                    x: e.x,
                    y: e.y,
                    w: e.w,
                    h: e.h,
                })
            })
            .map(|e| e.id)
            .collect()
    }

    /// Box around all elements, if any.
    pub fn extent(&self) -> Option<Rect> {
        self.elements
            .iter()
            .map(Element::bounds)
            .reduce(|a, b| a.union(&b))
    }

    /// Add a Mermaid drawing as editable elements at (`x`, `y`); returns
    /// the new ids.
    pub fn add_drawing(&mut self, d: &saras_diagram::Drawing, x: f32, y: f32) -> Vec<u64> {
        let mut out = Vec::new();
        for e in elements_from_drawing(d) {
            let mut e = e;
            e.translate(x, y);
            match self.add(e) {
                Some(id) => out.push(id),
                None => break,
            }
        }
        out
    }
}

/// Board elements for a diagram: shapes keep their kind where the board
/// has one (rectangle, ellipse, diamond), lines become lines or arrows,
/// and text becomes text elements.
pub fn elements_from_drawing(d: &saras_diagram::Drawing) -> Vec<Element> {
    use saras_diagram::{Anchor, Fill, Head, Item, ShapeKind, Stroke, LINE_HEIGHT};
    let mut out = Vec::new();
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
                if *fill == Fill::Label {
                    continue;
                }
                let k = match kind {
                    ShapeKind::Circle => Kind::Ellipse,
                    ShapeKind::Diamond => Kind::Diamond,
                    _ => Kind::Rect,
                };
                let mut e = Element::new(k, *x, *y, *w, *h);
                e.stroke = match fill {
                    Fill::Note => Colour::Yellow,
                    Fill::Cluster => Colour::Grey,
                    _ => Colour::Blue,
                };
                e.fill = match fill {
                    Fill::Node | Fill::Actor => Some(Colour::Blue),
                    Fill::Note => Some(Colour::Yellow),
                    Fill::Activation => Some(Colour::Grey),
                    _ => None,
                };
                e.dashed = *stroke == Stroke::Dotted;
                e.width = 1.5;
                out.push(e);
            }
            Item::Line {
                points,
                stroke,
                end,
                ..
            } => {
                if *stroke == Stroke::None || points.len() < 2 {
                    continue;
                }
                let kind = if *end == Head::None {
                    Kind::Line
                } else {
                    Kind::Arrow
                };
                let mut e = Element::path(kind, points.iter().map(|&(a, b)| [a, b]).collect());
                e.dashed = *stroke == Stroke::Dotted;
                e.width = if *stroke == Stroke::Thick { 3.0 } else { 1.5 };
                e.stroke = Colour::Grey;
                out.push(e);
            }
            Item::Text {
                x,
                y,
                lines,
                anchor,
                ..
            } => {
                let (w, _) = lines
                    .iter()
                    .map(|l| saras_diagram::text_width(l))
                    .fold((0.0f32, 0), |(m, n), v| (m.max(v), n + 1));
                let h = lines.len() as f32 * LINE_HEIGHT;
                let x0 = match anchor {
                    Anchor::Middle => x - w / 2.0,
                    Anchor::Start => *x,
                };
                let mut e = Element::new(Kind::Text, x0, y - h / 2.0, w, h);
                e.text = lines.join("\n");
                e.font_size = saras_diagram::FONT_SIZE;
                out.push(e);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Board {
        let mut b = Board::new();
        b.add(Element::new(Kind::Rect, 0.0, 0.0, 100.0, 50.0));
        let mut t = Element::new(Kind::Text, 200.0, 0.0, 80.0, 24.0);
        t.text = "hello".into();
        b.add(t);
        b.add(Element::path(
            Kind::Arrow,
            vec![[0.0, 100.0], [100.0, 100.0]],
        ));
        b
    }

    #[test]
    fn json_round_trips() {
        let b = sample();
        let json = b.to_json();
        assert!(json.contains("\"type\": \"saras-board\""));
        let back = Board::from_json(&json).unwrap();
        assert_eq!(back.elements(), b.elements());
        // New ids continue after the loaded ones.
        let mut back = back;
        assert_eq!(
            back.add(Element::new(Kind::Rect, 0.0, 0.0, 1.0, 1.0)),
            Some(4)
        );
        assert!(Board::from_json("").unwrap().is_empty());
    }

    #[test]
    fn bad_files_are_refused() {
        assert!(Board::from_json("{}").is_err());
        assert!(Board::from_json(r#"{"type":"excalidraw","version":2,"elements":[]}"#).is_err());
        assert!(
            Board::from_json(r#"{"type":"saras-board","version":99,"elements":[]}"#)
                .unwrap_err()
                .0
                .contains("newer")
        );
        let el = |s: &str| format!(r#"{{"type":"saras-board","version":1,"elements":[{s}]}}"#);
        assert!(Board::from_json(&el(r#"{"id":1,"kind":"rect","x":1e9}"#)).is_err());
        assert!(Board::from_json(&el(r#"{"id":1,"kind":"rect","w":-5}"#)).is_err());
        assert!(Board::from_json(&el(r#"{"id":1,"kind":"line"}"#)).is_err());
        assert!(Board::from_json(&el(r#"{"id":1,"kind":"blob"}"#)).is_err());
        let long = "x".repeat(MAX_TEXT + 1);
        assert!(
            Board::from_json(&el(&format!(r#"{{"id":1,"kind":"text","text":"{long}"}}"#))).is_err()
        );
        // Repeated ids are renumbered rather than refused.
        let b = Board::from_json(&el(r#"{"id":5,"kind":"rect"},{"id":5,"kind":"rect"}"#)).unwrap();
        assert_ne!(b.elements()[0].id, b.elements()[1].id);
    }

    #[test]
    fn undo_and_redo() {
        let mut b = sample();
        b.checkpoint();
        b.move_by(&[1], 10.0, 5.0);
        assert_eq!((b.get(1).unwrap().x, b.get(1).unwrap().y), (10.0, 5.0));
        b.checkpoint();
        b.remove(&[2]);
        assert!(b.get(2).is_none());
        assert!(b.undo());
        assert!(b.get(2).is_some());
        assert!(b.undo());
        assert_eq!(b.get(1).unwrap().x, 0.0);
        assert!(!b.undo());
        assert!(b.redo());
        assert_eq!(b.get(1).unwrap().x, 10.0);
        // A new edit clears redo.
        b.checkpoint();
        b.move_by(&[1], 1.0, 0.0);
        assert!(!b.can_redo());
    }

    #[test]
    fn hits_and_selection() {
        let b = sample();
        // An unfilled rectangle is hit on its edge, not in the middle.
        assert_eq!(b.hit(0.5, 25.0, 3.0), Some(1));
        assert_eq!(b.hit(50.0, 25.0, 3.0), None);
        assert_eq!(b.hit(240.0, 12.0, 3.0), Some(2));
        assert_eq!(b.hit(50.0, 101.0, 3.0), Some(3));
        assert_eq!(b.hit(50.0, 120.0, 3.0), None);
        assert_eq!(
            b.inside(Rect::from_corners((-5.0, -5.0), (150.0, 150.0))),
            vec![1, 3]
        );
        let mut e = Element::new(Kind::Ellipse, 0.0, 0.0, 100.0, 100.0);
        e.fill = Some(Colour::Blue);
        assert!(e.hit(50.0, 50.0, 2.0));
        assert!(!e.hit(2.0, 2.0, 2.0));
    }

    #[test]
    fn order_duplicate_and_resize() {
        let mut b = sample();
        b.bring_to_front(&[1]);
        assert_eq!(b.elements().last().unwrap().id, 1);
        b.send_to_back(&[3]);
        assert_eq!(b.elements()[0].id, 3);
        let new = b.duplicate(&[1, 3], 10.0, 10.0);
        assert_eq!(new.len(), 2);
        assert_eq!(b.elements().len(), 5);
        b.update(3, |e| {
            e.set_box(Rect {
                x: 0.0,
                y: 100.0,
                w: 50.0,
                h: 0.0,
            })
        });
        assert_eq!(b.get(3).unwrap().points, vec![[0.0, 100.0], [50.0, 100.0]]);
    }

    #[test]
    fn diagrams_become_elements() {
        let d =
            saras_diagram::render("graph TD\nA[One] --> B{Two}\nB -->|yes| C((Three))").unwrap();
        let mut b = Board::new();
        let ids = b.add_drawing(&d, 100.0, 100.0);
        assert!(!ids.is_empty());
        let kinds: Vec<Kind> = b.elements().iter().map(|e| e.kind).collect();
        assert!(kinds.contains(&Kind::Diamond));
        assert!(kinds.contains(&Kind::Ellipse));
        assert_eq!(kinds.iter().filter(|k| **k == Kind::Arrow).count(), 2);
        assert!(b.elements().iter().any(|e| e.text == "yes"));
        assert!(b.extent().unwrap().x >= 90.0);
    }
}
