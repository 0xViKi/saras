//! The whiteboard editor for `.sboard` files.
//!
//! The board model lives in `saras-board`. This view draws it on a GPUI
//! canvas and turns mouse and key input into edits. Each finished gesture
//! (a drag, a delete, a colour change) is one undo step and emits
//! [`BoardEvent::Changed`]; the workbench then writes the board's JSON into
//! the tab's text, so saving, the conflict check, hot exit and session
//! restore work as they do for any text file.

use crate::paint::{self, View};
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::component::ActiveTheme as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use saras_board::{Board, Colour, Element, Kind, Rect};
use std::cell::Cell;
use std::rc::Rc;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Tool {
    Select,
    Rect,
    Ellipse,
    Diamond,
    Arrow,
    Line,
    Text,
    Pen,
}

const TOOLS: [(Tool, &str, &str); 8] = [
    (Tool::Select, "Select", "V"),
    (Tool::Rect, "Rectangle", "R"),
    (Tool::Ellipse, "Ellipse", "O"),
    (Tool::Diamond, "Diamond", "D"),
    (Tool::Arrow, "Arrow", "A"),
    (Tool::Line, "Line", "L"),
    (Tool::Text, "Text", "T"),
    (Tool::Pen, "Draw", "P"),
];

/// Grab distance in screen pixels.
const TOLERANCE: f32 = 6.0;
const HANDLE: f32 = 8.0;

enum Drag {
    /// Drawing a new element.
    Create {
        id: u64,
        start: (f32, f32),
    },
    Move {
        last: (f32, f32),
        moved: bool,
    },
    /// Corner 0..4: top-left, top-right, bottom-right, bottom-left.
    Resize {
        id: u64,
        corner: usize,
        moved: bool,
    },
    Marquee {
        start: (f32, f32),
        now: (f32, f32),
    },
    Pan {
        last: Point<Pixels>,
    },
}

pub enum BoardEvent {
    /// The board changed; its JSON should be written to the document.
    Changed,
    Message(String),
}

impl EventEmitter<BoardEvent> for BoardView {}

struct TextEdit {
    id: u64,
    input: Entity<InputState>,
    /// The element was made for this edit and goes away if left empty.
    new: bool,
    _sub: Subscription,
}

pub struct BoardView {
    board: Board,
    tool: Tool,
    selected: Vec<u64>,
    /// Screen offset of the board origin, in pixels.
    pan: (f32, f32),
    zoom: f32,
    drag: Option<Drag>,
    stroke: Colour,
    filled: bool,
    read_only: bool,
    editing: Option<TextEdit>,
    focus: FocusHandle,
    bounds: Rc<Cell<Bounds<Pixels>>>,
}

impl BoardView {
    pub fn new(board: Board, read_only: bool, cx: &mut Context<Self>) -> Self {
        Self {
            board,
            tool: Tool::Select,
            selected: Vec::new(),
            pan: (40.0, 40.0),
            zoom: 1.0,
            drag: None,
            stroke: Colour::Default,
            filled: false,
            read_only,
            editing: None,
            focus: cx.focus_handle(),
            bounds: Rc::new(Cell::new(Bounds::default())),
        }
    }

    pub fn json(&self) -> String {
        self.board.to_json()
    }

    pub fn focus_handle(&self) -> &FocusHandle {
        &self.focus
    }

    /// Replace the board (the text was changed elsewhere). The view, zoom
    /// and tool stay; undo history starts again.
    pub fn set_board(&mut self, board: Board, cx: &mut Context<Self>) {
        self.board = board;
        self.selected.clear();
        self.drag = None;
        self.editing = None;
        cx.notify();
    }

    pub fn status(&self) -> String {
        let n = self.board.elements().len();
        let mut s = format!(
            "{n} element{}   {:.0}%",
            if n == 1 { "" } else { "s" },
            self.zoom * 100.0
        );
        if !self.selected.is_empty() {
            s = format!("{} selected   {s}", self.selected.len());
        }
        if self.read_only {
            s = format!("read-only   {s}");
        }
        s
    }

    fn view(&self) -> View {
        let b = self.bounds.get();
        View {
            origin: point(b.origin.x + px(self.pan.0), b.origin.y + px(self.pan.1)),
            scale: self.zoom,
        }
    }

    fn changed(&mut self, cx: &mut Context<Self>) {
        cx.emit(BoardEvent::Changed);
        cx.notify();
    }

    fn edit(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut Board, &[u64])) {
        if self.read_only {
            cx.emit(BoardEvent::Message("This board is read-only.".into()));
            return;
        }
        self.board.checkpoint();
        let sel = self.selected.clone();
        f(&mut self.board, &sel);
        self.changed(cx);
    }

    pub fn undo(&mut self, cx: &mut Context<Self>) {
        if !self.read_only && self.board.undo() {
            self.selected.retain(|id| self.board.get(*id).is_some());
            self.changed(cx);
        }
    }

    pub fn redo(&mut self, cx: &mut Context<Self>) {
        if !self.read_only && self.board.redo() {
            self.selected.retain(|id| self.board.get(*id).is_some());
            self.changed(cx);
        }
    }

    pub fn delete_selected(&mut self, cx: &mut Context<Self>) {
        if self.selected.is_empty() {
            return;
        }
        self.edit(cx, |b, sel| b.remove(sel));
        self.selected.clear();
    }

    fn set_tool(&mut self, tool: Tool, cx: &mut Context<Self>) {
        self.tool = tool;
        if tool != Tool::Select {
            self.selected.clear();
        }
        cx.notify();
    }

    fn set_colour(&mut self, c: Colour, cx: &mut Context<Self>) {
        self.stroke = c;
        if !self.selected.is_empty() {
            let filled = self.filled;
            self.edit(cx, |b, sel| {
                for id in sel {
                    b.update(*id, |e| {
                        e.stroke = c;
                        if e.fill.is_some() || (filled && !e.kind.is_path()) {
                            e.fill = Some(c);
                        }
                    });
                }
            });
        }
        cx.notify();
    }

    fn toggle_fill(&mut self, cx: &mut Context<Self>) {
        self.filled = !self.filled;
        if !self.selected.is_empty() {
            let fill = self.filled.then_some(self.stroke);
            self.edit(cx, |b, sel| {
                for id in sel {
                    b.update(*id, |e| {
                        if matches!(e.kind, Kind::Rect | Kind::Ellipse | Kind::Diamond) {
                            e.fill = fill.map(|_| e.stroke);
                        }
                    });
                }
            });
        }
        cx.notify();
    }

    /// Add a Mermaid diagram (flowchart or sequence) as editable shapes,
    /// in the middle of the view.
    pub fn insert_mermaid(&mut self, source: &str, cx: &mut Context<Self>) {
        let d = match saras_diagram::render(source) {
            Ok(d) => d,
            Err(e) => {
                cx.emit(BoardEvent::Message(format!("Diagram not drawn: {e}")));
                return;
            }
        };
        let b = self.bounds.get();
        let v = self.view();
        let (cx0, cy0) = v.to_model(b.center());
        let (x, y) = (cx0 - d.width / 2.0, cy0 - d.height / 2.0);
        let mut ids = Vec::new();
        self.edit(cx, |b, _| ids = b.add_drawing(&d, x, y));
        self.selected = ids;
        self.tool = Tool::Select;
    }

    pub fn zoom_to(&mut self, zoom: f32, anchor: Option<Point<Pixels>>, cx: &mut Context<Self>) {
        let zoom = zoom.clamp(0.1, 8.0);
        let b = self.bounds.get();
        let a = anchor.unwrap_or_else(|| b.center());
        let (mx, my) = self.view().to_model(a);
        self.zoom = zoom;
        self.pan.0 = f32::from(a.x - b.origin.x) - mx * zoom;
        self.pan.1 = f32::from(a.y - b.origin.y) - my * zoom;
        cx.notify();
    }

    pub fn zoom_to_fit(&mut self, cx: &mut Context<Self>) {
        let b = self.bounds.get();
        let Some(r) = self.board.extent() else {
            self.zoom = 1.0;
            self.pan = (40.0, 40.0);
            cx.notify();
            return;
        };
        let (bw, bh) = (f32::from(b.size.width), f32::from(b.size.height));
        let z = ((bw - 80.0) / r.w.max(1.0))
            .min((bh - 80.0) / r.h.max(1.0))
            .clamp(0.1, 2.0);
        self.zoom = z;
        self.pan = (
            bw / 2.0 - (r.x + r.w / 2.0) * z,
            bh / 2.0 - (r.y + r.h / 2.0) * z,
        );
        cx.notify();
    }

    // ---- text editing ----

    fn start_text(&mut self, id: u64, new: bool, window: &mut Window, cx: &mut Context<Self>) {
        let text = self
            .board
            .get(id)
            .map(|e| e.text.clone())
            .unwrap_or_default();
        let input = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("Text")
                .default_value(text)
        });
        let sub = cx.subscribe_in(
            &input,
            window,
            |this, _, ev: &InputEvent, window, cx| match ev {
                InputEvent::PressEnter { .. } | InputEvent::Blur => this.finish_text(window, cx),
                _ => {}
            },
        );
        input.update(cx, |i, cx| i.focus(window, cx));
        // The board takes focus on mouse down after this handler unless
        // told not to; the text field must keep it.
        window.prevent_default();
        self.selected = vec![id];
        self.editing = Some(TextEdit {
            id,
            input,
            new,
            _sub: sub,
        });
        cx.notify();
    }

    fn finish_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(edit) = self.editing.take() else {
            return;
        };
        let text = edit.input.read(cx).value().to_string();
        let text: String = text.chars().take(saras_board::MAX_TEXT).collect();
        let old = self.board.get(edit.id).map(|e| e.text.clone());
        if edit.new {
            // The element was added with its own checkpoint.
            if text.trim().is_empty() {
                self.board.remove(&[edit.id]);
                self.board.discard_checkpoint();
                self.selected.clear();
            } else {
                self.board.update(edit.id, |e| set_text(e, &text));
                self.changed(cx);
            }
        } else if old.as_deref() != Some(text.as_str()) {
            let id = edit.id;
            self.edit(cx, |b, _| b.update(id, |e| set_text(e, &text)));
        }
        window.focus(&self.focus, cx);
        cx.notify();
    }

    /// A new text element at `p`, ready for typing.
    fn create_text(&mut self, p: (f32, f32), window: &mut Window, cx: &mut Context<Self>) {
        let mut e = Element::new(Kind::Text, p.0, p.1, 0.0, 0.0);
        e.stroke = self.stroke;
        e.y -= e.font_size * 0.65;
        set_text(&mut e, "");
        self.board.checkpoint();
        match self.board.add(e) {
            Some(id) => self.start_text(id, true, window, cx),
            None => {
                self.board.discard_checkpoint();
                cx.emit(BoardEvent::Message("The board is full.".into()));
            }
        }
    }

    // ---- mouse ----

    fn handle_at(&self, p: (f32, f32)) -> Option<(u64, usize)> {
        let [id] = self.selected[..] else {
            return None;
        };
        let e = self.board.get(id)?;
        let tol = HANDLE / self.zoom;
        corners(e)
            .iter()
            .position(|c| (c.0 - p.0).abs() <= tol && (c.1 - p.1).abs() <= tol)
            .map(|i| (id, i))
    }

    fn on_down(&mut self, ev: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        if self.editing.is_some() {
            self.finish_text(window, cx);
        }
        if ev.button == MouseButton::Middle {
            self.drag = Some(Drag::Pan { last: ev.position });
            return;
        }
        if ev.button != MouseButton::Left {
            return;
        }
        let p = self.view().to_model(ev.position);
        let tol = TOLERANCE / self.zoom;
        if self.tool == Tool::Select || self.read_only {
            if !self.read_only {
                if let Some((id, corner)) = self.handle_at(p) {
                    self.drag = Some(Drag::Resize {
                        id,
                        corner,
                        moved: false,
                    });
                    return;
                }
            }
            match self.board.hit(p.0, p.1, tol) {
                Some(id) => {
                    if ev.click_count >= 2 && !self.read_only {
                        if self.board.get(id).is_some_and(|e| !e.kind.is_path()) {
                            self.start_text(id, false, window, cx);
                        }
                        return;
                    }
                    if ev.modifiers.shift {
                        if let Some(i) = self.selected.iter().position(|s| *s == id) {
                            self.selected.remove(i);
                        } else {
                            self.selected.push(id);
                        }
                    } else if !self.selected.contains(&id) {
                        self.selected = vec![id];
                    }
                    self.drag = Some(Drag::Move {
                        last: p,
                        moved: false,
                    });
                }
                None if ev.click_count >= 2 && !self.read_only => {
                    // Double-click inside a shape edits its label; on
                    // empty space it adds text.
                    let inside = self.board.elements().iter().rev().find(|e| {
                        matches!(e.kind, Kind::Rect | Kind::Ellipse | Kind::Diamond)
                            && Rect {
                                x: e.x,
                                y: e.y,
                                w: e.w,
                                h: e.h,
                            }
                            .contains(p.0, p.1)
                    });
                    match inside.map(|e| e.id) {
                        Some(id) => self.start_text(id, false, window, cx),
                        None => self.create_text(p, window, cx),
                    }
                    return;
                }
                None => {
                    if !ev.modifiers.shift {
                        self.selected.clear();
                    }
                    self.drag = Some(Drag::Marquee { start: p, now: p });
                }
            }
            cx.notify();
            return;
        }
        let kind = match self.tool {
            Tool::Rect => Kind::Rect,
            Tool::Ellipse => Kind::Ellipse,
            Tool::Diamond => Kind::Diamond,
            Tool::Arrow => Kind::Arrow,
            Tool::Line => Kind::Line,
            Tool::Pen => Kind::Pen,
            Tool::Text => {
                self.create_text(p, window, cx);
                return;
            }
            Tool::Select => return,
        };
        let mut e = if kind.is_path() {
            Element::path(kind, vec![[p.0, p.1], [p.0, p.1]])
        } else {
            Element::new(kind, p.0, p.1, 0.0, 0.0)
        };
        e.stroke = self.stroke;
        if self.filled && matches!(kind, Kind::Rect | Kind::Ellipse | Kind::Diamond) {
            e.fill = Some(self.stroke);
        }
        if kind == Kind::Pen {
            e.points.truncate(1);
        }
        self.board.checkpoint();
        let Some(id) = self.board.add(e) else {
            self.board.discard_checkpoint();
            cx.emit(BoardEvent::Message("The board is full.".into()));
            return;
        };
        self.selected = vec![id];
        self.drag = Some(Drag::Create { id, start: p });
        cx.notify();
    }

    fn on_move(&mut self, ev: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        let Some(drag) = &mut self.drag else {
            return;
        };
        let p = {
            let b = self.bounds.get();
            View {
                origin: point(b.origin.x + px(self.pan.0), b.origin.y + px(self.pan.1)),
                scale: self.zoom,
            }
            .to_model(ev.position)
        };
        match drag {
            Drag::Pan { last } => {
                self.pan.0 += f32::from(ev.position.x - last.x);
                self.pan.1 += f32::from(ev.position.y - last.y);
                *last = ev.position;
            }
            Drag::Marquee { now, .. } => *now = p,
            Drag::Move { last, moved } => {
                if self.read_only {
                    return;
                }
                let (dx, dy) = (p.0 - last.0, p.1 - last.1);
                if dx == 0.0 && dy == 0.0 {
                    return;
                }
                if !*moved {
                    self.board.checkpoint();
                    *moved = true;
                }
                *last = p;
                self.board.move_by(&self.selected, dx, dy);
            }
            Drag::Resize { id, corner, moved } => {
                if !*moved {
                    self.board.checkpoint();
                    *moved = true;
                }
                let (id, corner) = (*id, *corner);
                self.board.update(id, |e| {
                    let (x0, y0, x1, y1) = (e.x, e.y, e.x + e.w, e.y + e.h);
                    let (a, b) = match corner {
                        0 => ((x1, y1), p),
                        1 => ((x0, y1), p),
                        2 => ((x0, y0), p),
                        _ => ((x1, y0), p),
                    };
                    e.set_box(Rect::from_corners(a, b));
                });
            }
            Drag::Create { id, start } => {
                let (id, start) = (*id, *start);
                let shift = ev.modifiers.shift;
                self.board.update(id, |e| match e.kind {
                    Kind::Pen => {
                        let last = e.points.last().copied().unwrap_or([p.0, p.1]);
                        let min = 1.5;
                        if ((last[0] - p.0).powi(2) + (last[1] - p.1).powi(2)).sqrt() >= min
                            && e.points.len() < saras_board::MAX_POINTS
                        {
                            e.points.push([p.0, p.1]);
                        }
                    }
                    Kind::Line | Kind::Arrow => {
                        e.points = vec![[start.0, start.1], [p.0, p.1]];
                    }
                    _ => {
                        let mut q = p;
                        if shift {
                            let s = (p.0 - start.0).abs().max((p.1 - start.1).abs());
                            q = (
                                start.0 + s * (p.0 - start.0).signum(),
                                start.1 + s * (p.1 - start.1).signum(),
                            );
                        }
                        e.set_box(Rect::from_corners(start, q));
                    }
                });
            }
        }
        cx.notify();
    }

    fn on_up(&mut self, _: &MouseUpEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Some(drag) = self.drag.take() else {
            return;
        };
        match drag {
            Drag::Pan { .. } => {}
            Drag::Marquee { start, now } => {
                let r = Rect::from_corners(start, now);
                if r.w > 2.0 || r.h > 2.0 {
                    for id in self.board.inside(r) {
                        if !self.selected.contains(&id) {
                            self.selected.push(id);
                        }
                    }
                }
            }
            Drag::Move { moved, .. } | Drag::Resize { moved, .. } => {
                if moved {
                    self.changed(cx);
                }
            }
            Drag::Create { id, .. } => {
                let Some(e) = self.board.get(id) else {
                    return;
                };
                let tiny = e.w < 4.0 && e.h < 4.0;
                match e.kind {
                    Kind::Line | Kind::Arrow if tiny => {
                        self.board.remove(&[id]);
                        self.board.discard_checkpoint();
                        self.selected.clear();
                    }
                    Kind::Rect | Kind::Ellipse | Kind::Diamond if tiny => {
                        // A click makes a shape of the usual size.
                        let (x, y) = (e.x, e.y);
                        self.board.update(id, |e| {
                            e.set_box(Rect {
                                x: x - 60.0,
                                y: y - 35.0,
                                w: 120.0,
                                h: 70.0,
                            })
                        });
                        self.tool = Tool::Select;
                        self.changed(cx);
                    }
                    Kind::Pen => self.changed(cx),
                    _ => {
                        self.tool = Tool::Select;
                        self.changed(cx);
                    }
                }
            }
        }
        let _ = window;
        cx.notify();
    }

    fn on_wheel(&mut self, ev: &ScrollEvent, _: &mut Window, cx: &mut Context<Self>) {
        let d = ev.delta.pixel_delta(px(20.0));
        if ev.modifiers.control {
            let f = if d.y > px(0.0) { 1.1 } else { 1.0 / 1.1 };
            self.zoom_to(self.zoom * f, Some(ev.position), cx);
        } else {
            self.pan.0 += f32::from(d.x);
            self.pan.1 += f32::from(d.y);
            cx.notify();
        }
    }

    // ---- keys ----

    fn on_key(&mut self, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.editing.is_some() {
            if ev.keystroke.key == "escape" {
                self.finish_text(window, cx);
            }
            return;
        }
        let m = &ev.keystroke.modifiers;
        let key = ev.keystroke.key.as_str();
        let plain = !m.control && !m.alt && !m.platform;
        let handled = match (m.control, m.shift, key) {
            (true, false, "z") => {
                self.undo(cx);
                true
            }
            (true, true, "z") | (true, false, "y") => {
                self.redo(cx);
                true
            }
            (true, false, "a") => {
                self.selected = self.board.elements().iter().map(|e| e.id).collect();
                cx.notify();
                true
            }
            (true, false, "d") => {
                if !self.selected.is_empty() {
                    let mut new = Vec::new();
                    self.edit(cx, |b, sel| new = b.duplicate(sel, 16.0, 16.0));
                    self.selected = new;
                }
                true
            }
            (true, false, "0") => {
                self.zoom_to(1.0, None, cx);
                true
            }
            (true, false, "=" | "+") => {
                self.zoom_to(self.zoom * 1.25, None, cx);
                true
            }
            (true, false, "-") => {
                self.zoom_to(self.zoom / 1.25, None, cx);
                true
            }
            (false, _, "!") if plain => {
                self.zoom_to_fit(cx);
                true
            }
            (false, _, "delete" | "backspace") if plain => {
                self.delete_selected(cx);
                true
            }
            (false, _, "escape") => {
                self.selected.clear();
                self.tool = Tool::Select;
                cx.notify();
                true
            }
            (false, _, "up" | "down" | "left" | "right") if plain => {
                let step = if m.shift { 10.0 } else { 1.0 };
                let (dx, dy) = match key {
                    "up" => (0.0, -step),
                    "down" => (0.0, step),
                    "left" => (-step, 0.0),
                    _ => (step, 0.0),
                };
                if !self.selected.is_empty() {
                    self.edit(cx, |b, sel| b.move_by(sel, dx, dy));
                }
                true
            }
            (false, false, "]") if plain => {
                self.edit(cx, |b, sel| b.bring_to_front(sel));
                true
            }
            (false, false, "[") if plain => {
                self.edit(cx, |b, sel| b.send_to_back(sel));
                true
            }
            (false, false, k) if plain && !self.read_only => {
                match TOOLS.iter().find(|t| t.2.eq_ignore_ascii_case(k)) {
                    Some((tool, ..)) => {
                        self.set_tool(*tool, cx);
                        true
                    }
                    None => false,
                }
            }
            _ => false,
        };
        if handled {
            cx.stop_propagation();
        }
    }
}

fn set_text(e: &mut Element, text: &str) {
    e.text = text.to_string();
    if e.kind == Kind::Text {
        let scale = e.font_size / saras_diagram::FONT_SIZE;
        let lines: Vec<&str> = text.split('\n').collect();
        let w = lines
            .iter()
            .map(|l| saras_diagram::text_width(l))
            .fold(0.0f32, f32::max);
        e.w = (w * scale).max(e.font_size);
        e.h = lines.len() as f32 * e.font_size * 1.3;
    }
}

fn corners(e: &Element) -> [(f32, f32); 4] {
    [
        (e.x, e.y),
        (e.x + e.w, e.y),
        (e.x + e.w, e.y + e.h),
        (e.x, e.y + e.h),
    ]
}

fn outline(e: &Element, scale: f32) -> Vec<(f32, f32)> {
    match e.kind {
        Kind::Ellipse => paint::ellipse_points_at(e.x, e.y, e.w, e.h, scale),
        Kind::Diamond => paint::diamond_points(e.x, e.y, e.w, e.h),
        _ => paint::round_rect_points(e.x, e.y, e.w, e.h, 4.0_f32.min(e.w / 4.0)),
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_element(
    e: &Element,
    v: &View,
    dark: bool,
    bg: Hsla,
    hide_text: bool,
    window: &mut Window,
    cx: &mut App,
) {
    let stroke = paint::colour(e.stroke.rgb(dark));
    match e.kind {
        Kind::Rect | Kind::Ellipse | Kind::Diamond => {
            let pts = outline(e, v.scale);
            if let Some(f) = e.fill {
                paint::fill(window, v, &pts, paint::colour(f.fill_rgb(dark)));
            }
            paint::stroke(window, v, &pts, true, e.width, stroke, e.dashed);
        }
        Kind::Line | Kind::Arrow | Kind::Pen => {
            let pts: Vec<(f32, f32)> = e.points.iter().map(|p| (p[0], p[1])).collect();
            if pts.len() == 1 {
                let r = e.width.max(1.0);
                let dot = paint::ellipse_points(pts[0].0 - r / 2.0, pts[0].1 - r / 2.0, r, r);
                paint::fill(window, v, &dot, stroke);
            }
            paint::stroke(window, v, &pts, false, e.width, stroke, e.dashed);
            if e.kind == Kind::Arrow && pts.len() >= 2 {
                let n = pts.len();
                let len = (8.0 + e.width * 2.5).min(24.0);
                paint::fill(
                    window,
                    v,
                    &saras_diagram::arrow_head(pts[n - 2], pts[n - 1], len),
                    stroke,
                );
            }
        }
        Kind::Text => {}
    }
    // Text too small to read is not drawn: shaping it is the slowest part
    // of a zoomed-out board.
    if hide_text || e.text.is_empty() || e.font_size * v.scale < 4.0 {
        return;
    }
    let lines: Vec<&str> = e.text.split('\n').collect();
    let lh = e.font_size * 1.3;
    let text_colour = if e.kind == Kind::Text {
        stroke
    } else {
        paint::colour(Colour::Default.rgb(dark))
    };
    let _ = bg;
    let (centre, x, top) = if e.kind == Kind::Text {
        (false, e.x, e.y + lh / 2.0)
    } else {
        (
            true,
            e.x + e.w / 2.0,
            e.y + e.h / 2.0 - (lines.len() as f32 - 1.0) * lh / 2.0,
        )
    };
    for (i, l) in lines.iter().enumerate() {
        paint::text_line(
            window,
            cx,
            v,
            x,
            top + i as f32 * lh,
            l,
            e.font_size,
            centre,
            false,
            text_colour,
        );
    }
}

#[derive(Clone, Copy)]
struct Look {
    dark: bool,
    bg: Hsla,
    accent: Hsla,
    grid: Hsla,
}

impl Render for BoardView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let (fg, muted, border, hover, sel_bg) = (
            theme.foreground,
            theme.muted_foreground,
            theme.border,
            theme.accent,
            theme.selection,
        );
        let look = Look {
            dark: theme.is_dark(),
            bg: theme.background,
            accent: theme.primary,
            grid: theme.border.opacity(0.5),
        };

        // ---- toolbar ----
        let mut bar = div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap_1()
            .px_2()
            .py_1()
            .border_b_1()
            .border_color(border)
            .text_xs();
        if !self.read_only {
            for (tool, name, key) in TOOLS {
                let active = self.tool == tool;
                bar = bar.child(
                    div()
                        .id(SharedString::from(format!("tool-{name}")))
                        .px_2()
                        .rounded_sm()
                        .border_1()
                        .border_color(if active { look.accent } else { border })
                        .when(active, |d| d.bg(sel_bg))
                        .text_color(fg)
                        .cursor_pointer()
                        .hover(|s| s.bg(hover))
                        .child(format!("{name} {key}"))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.set_tool(tool, cx);
                            window.focus(&this.focus, cx);
                        })),
                );
            }
            bar = bar.child(div().w(px(8.0)));
            for c in Colour::ALL {
                let active = self.stroke == c;
                bar = bar.child(
                    div()
                        .id(SharedString::from(format!("colour-{c:?}")))
                        .size(px(16.0))
                        .rounded_full()
                        .bg(paint::colour(c.rgb(look.dark)))
                        .border_2()
                        .border_color(if active { look.accent } else { look.bg })
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.set_colour(c, cx);
                            window.focus(&this.focus, cx);
                        })),
                );
            }
            bar = bar.child(
                div()
                    .id("fill")
                    .px_2()
                    .rounded_sm()
                    .border_1()
                    .border_color(if self.filled { look.accent } else { border })
                    .text_color(fg)
                    .cursor_pointer()
                    .hover(|s| s.bg(hover))
                    .child(if self.filled { "Fill: on" } else { "Fill: off" })
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.toggle_fill(cx);
                        window.focus(&this.focus, cx);
                    })),
            );
        }
        bar = bar.child(div().flex_1()).child(
            div()
                .text_color(muted)
                .child("Wheel: pan · Ctrl+Wheel: zoom · Shift+1: fit"),
        );

        // ---- canvas ----
        let elements: Vec<Element> = self.board.elements().to_vec();
        let selected = self.selected.clone();
        let editing = self.editing.as_ref().map(|e| e.id);
        let marquee = match &self.drag {
            Some(Drag::Marquee { start, now }) => Some(Rect::from_corners(*start, *now)),
            _ => None,
        };
        let bounds = self.bounds.clone();
        let entity = cx.entity().downgrade();
        let pan = self.pan;
        let zoom = self.zoom;
        let show_handles = selected.len() == 1 && !self.read_only;
        let canvas_el = canvas(
            move |b, window, cx| {
                if bounds.get() != b {
                    bounds.set(b);
                    // Handlers need the size; draw again with it.
                    let entity = entity.clone();
                    window.defer(cx, move |_, cx| {
                        let _ = entity.update(cx, |_, cx| cx.notify());
                    });
                }
            },
            move |b, _, window, cx| {
                let v = View {
                    origin: point(b.origin.x + px(pan.0), b.origin.y + px(pan.1)),
                    scale: zoom,
                };
                window.with_content_mask(Some(ContentMask { bounds: b }), |window| {
                    window.paint_quad(fill(b, look.bg));
                    // Dot grid.
                    let step = 24.0 * zoom;
                    if step >= 8.0 {
                        let (ox, oy) = (pan.0.rem_euclid(step), pan.1.rem_euclid(step));
                        let (w, h) = (f32::from(b.size.width), f32::from(b.size.height));
                        let mut y = oy;
                        while y < h {
                            let mut x = ox;
                            while x < w {
                                window.paint_quad(fill(
                                    Bounds::new(
                                        point(b.origin.x + px(x), b.origin.y + px(y)),
                                        size(px(1.5), px(1.5)),
                                    ),
                                    look.grid,
                                ));
                                x += step;
                            }
                            y += step;
                        }
                    }
                    let (vx0, vy0) = v.to_model(b.origin);
                    let (vx1, vy1) = v.to_model(b.bottom_right());
                    let visible = Rect::from_corners((vx0, vy0), (vx1, vy1)).grow(50.0);
                    for e in &elements {
                        let eb = e.bounds();
                        if eb.x > visible.x + visible.w
                            || eb.y > visible.y + visible.h
                            || eb.x + eb.w < visible.x
                            || eb.y + eb.h < visible.y
                        {
                            continue;
                        }
                        paint_element(e, &v, look.dark, look.bg, editing == Some(e.id), window, cx);
                    }
                    for e in elements.iter().filter(|e| selected.contains(&e.id)) {
                        let r = e.bounds().grow(3.0 / zoom);
                        let pts = [
                            (r.x, r.y),
                            (r.x + r.w, r.y),
                            (r.x + r.w, r.y + r.h),
                            (r.x, r.y + r.h),
                        ];
                        paint::stroke(window, &v, &pts, true, 1.0 / zoom, look.accent, true);
                        if show_handles {
                            let hs = HANDLE / zoom;
                            for c in corners(e) {
                                let sq = [
                                    (c.0 - hs / 2.0, c.1 - hs / 2.0),
                                    (c.0 + hs / 2.0, c.1 - hs / 2.0),
                                    (c.0 + hs / 2.0, c.1 + hs / 2.0),
                                    (c.0 - hs / 2.0, c.1 + hs / 2.0),
                                ];
                                paint::fill(window, &v, &sq, look.bg);
                                paint::stroke(
                                    window,
                                    &v,
                                    &sq,
                                    true,
                                    1.0 / zoom,
                                    look.accent,
                                    false,
                                );
                            }
                        }
                    }
                    if let Some(r) = marquee {
                        let pts = [
                            (r.x, r.y),
                            (r.x + r.w, r.y),
                            (r.x + r.w, r.y + r.h),
                            (r.x, r.y + r.h),
                        ];
                        paint::fill(window, &v, &pts, look.accent.opacity(0.08));
                        paint::stroke(window, &v, &pts, true, 1.0 / zoom, look.accent, false);
                    }
                });
            },
        )
        .size_full();

        let mut area = div()
            .id("board-canvas")
            .relative()
            .flex_1()
            .min_h_0()
            .overflow_hidden()
            .cursor(match self.tool {
                Tool::Select => CursorStyle::Arrow,
                Tool::Text => CursorStyle::IBeam,
                _ => CursorStyle::Crosshair,
            })
            .on_mouse_down(MouseButton::Left, cx.listener(Self::on_down))
            .on_mouse_down(MouseButton::Middle, cx.listener(Self::on_down))
            .on_mouse_move(cx.listener(Self::on_move))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::on_up))
            .on_mouse_up(MouseButton::Middle, cx.listener(Self::on_up))
            .on_scroll(cx.listener(Self::on_wheel))
            .child(canvas_el);
        if let Some(edit) = &self.editing {
            if let Some(e) = self.board.get(edit.id) {
                let (x, y) = (e.x * self.zoom + self.pan.0, e.y * self.zoom + self.pan.1);
                let w = (e.w * self.zoom).max(160.0);
                area = area.child(
                    div()
                        .absolute()
                        .left(px(x))
                        .top(px(y))
                        .w(px(w))
                        .bg(look.bg)
                        .child(
                            Input::new(&edit.input)
                                .text_size(px((e.font_size * self.zoom).clamp(10.0, 40.0))),
                        ),
                );
            }
        }
        div()
            .id("board")
            .key_context("Board")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .size_full()
            .flex()
            .flex_col()
            .bg(look.bg)
            .text_color(fg)
            .child(bar)
            .child(area)
    }
}
