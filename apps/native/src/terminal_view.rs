//! One integrated terminal: a shell in a PTY (saras-terminal) and a VT
//! screen (alacritty_terminal), drawn as GPUI text.
//!
//! Rules (SECURITY.md, "Running programs"): a terminal starts only on a
//! user action and is never restarted from a saved session. Programs in the
//! terminal cannot read the clipboard (OSC 52 is off).

use alacritty_terminal::event::{Event as TermEvent, EventListener};
use alacritty_terminal::grid::{Dimensions, Scroll};
use alacritty_terminal::index::{Column, Line, Point as GridPoint, Side};
use alacritty_terminal::selection::{Selection, SelectionType};
use alacritty_terminal::sync::FairMutex;
use alacritty_terminal::term::cell::Flags;
use alacritty_terminal::term::color::Colors;
use alacritty_terminal::term::test::TermSize;
use alacritty_terminal::term::{Config, Osc52, Term, TermMode};
use alacritty_terminal::vte::ansi::{Color, NamedColor, Processor, Rgb, StdSyncHandler};
use futures::channel::mpsc::{unbounded, UnboundedReceiver, UnboundedSender};
use futures::StreamExt as _;
use gpui_kit::component::ActiveTheme as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use saras_terminal::{SpawnOptions, TerminalExit, TerminalManager};
use std::borrow::Cow;
use std::cell::Cell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const SCROLLBACK: usize = 10_000;

enum Msg {
    Wakeup,
    /// The VT answers a query (cursor position, device attributes, ...).
    Reply(String),
    Title(Option<String>),
    Exit(Option<u32>),
}

#[derive(Clone)]
struct Listener(UnboundedSender<Msg>);

impl EventListener for Listener {
    fn send_event(&self, event: TermEvent) {
        let msg = match event {
            TermEvent::PtyWrite(s) => Msg::Reply(s),
            TermEvent::Title(t) => Msg::Title(Some(t)),
            TermEvent::ResetTitle => Msg::Title(None),
            // Clipboard and colour queries are not answered: a program in
            // the terminal must not read the clipboard.
            _ => return,
        };
        let _ = self.0.unbounded_send(msg);
    }
}

pub enum TerminalEvent {
    TitleChanged,
    Exited,
}

impl EventEmitter<TerminalEvent> for TerminalView {}

pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub name: String,
}

pub struct TerminalView {
    id: u32,
    manager: Arc<TerminalManager>,
    term: Arc<FairMutex<Term<Listener>>>,
    name: String,
    title: Option<String>,
    exit: Option<Option<u32>>,
    focus: FocusHandle,
    /// Columns and rows the PTY was last told.
    grid: (u16, u16),
    /// Where the text area was painted last frame.
    bounds: Rc<Cell<Bounds<Pixels>>>,
    cell: Size<Pixels>,
    selecting: bool,
    _reader: Task<()>,
}

/// A shell that is running, before its view exists.
pub struct Started {
    id: u32,
    manager: Arc<TerminalManager>,
    term: Arc<FairMutex<Term<Listener>>>,
    rx: UnboundedReceiver<Msg>,
    pending: Arc<AtomicBool>,
    name: String,
    grid: (u16, u16),
}

/// Start the shell. The view is made from the result with
/// [`TerminalView::new`].
pub fn start(manager: Arc<TerminalManager>, launch: Launch) -> Result<Started, String> {
    let (tx, rx) = unbounded();
    let config = Config {
        scrolling_history: SCROLLBACK,
        osc52: Osc52::Disabled,
        ..Config::default()
    };
    let (cols, rows) = (80u16, 24u16);
    let term = Arc::new(FairMutex::new(Term::new(
        config,
        &TermSize::new(cols as usize, rows as usize),
        Listener(tx.clone()),
    )));

    let data_term = term.clone();
    let data_tx = tx.clone();
    let pending = Arc::new(AtomicBool::new(false));
    let data_pending = pending.clone();
    let mut parser: Processor<StdSyncHandler> = Processor::new();
    let id = manager
        .spawn(
            SpawnOptions {
                program: launch.program,
                args: launch.args,
                cwd: launch.cwd,
                env: Vec::new(),
                cols,
                rows,
            },
            move |data| {
                parser.advance(&mut *data_term.lock(), data.as_bytes());
                // One wake-up per frame is enough; skip if one waits.
                if !data_pending.swap(true, Ordering::AcqRel) {
                    let _ = data_tx.unbounded_send(Msg::Wakeup);
                }
            },
            move |TerminalExit { code }| {
                let _ = tx.unbounded_send(Msg::Exit(code));
            },
        )
        .map_err(|e| e.to_string())?;
    Ok(Started {
        id,
        manager,
        term,
        rx,
        pending,
        name: launch.name,
        grid: (cols, rows),
    })
}

impl TerminalView {
    pub fn new(started: Started, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let Started {
            id,
            manager,
            term,
            mut rx,
            pending,
            name,
            grid,
        } = started;
        let reader = cx.spawn(async move |this, cx| {
            while let Some(first) = rx.next().await {
                let mut batch = vec![first];
                while let Ok(m) = rx.try_recv() {
                    batch.push(m);
                }
                pending.store(false, Ordering::Release);
                if this.update(cx, |v, cx| v.handle(batch, cx)).is_err() {
                    break;
                }
            }
        });

        let font = Font {
            family: cx.theme().mono_font_family.clone(),
            ..Font::default()
        };
        let font_size = px(14.0);
        let font_id = window.text_system().resolve_font(&font);
        let width = window
            .text_system()
            .advance(font_id, font_size, 'm')
            .map(|s| s.width)
            .unwrap_or(px(8.4));
        Self {
            id,
            manager,
            term,
            name,
            title: None,
            exit: None,
            focus: cx.focus_handle(),
            grid,
            bounds: Rc::new(Cell::new(Bounds::default())),
            cell: size(width, (font_size * 1.35).round()),
            selecting: false,
            _reader: reader,
        }
    }

    pub fn title(&self) -> String {
        let base = self.title.clone().unwrap_or_else(|| self.name.clone());
        match self.exit {
            Some(_) => format!("{base} (exited)"),
            None => base,
        }
    }

    /// The last `max_lines` lines of output (scrollback and screen), with
    /// trailing blank lines removed. Read only when the user attaches the
    /// terminal to an AI message.
    pub fn recent_text(&self, max_lines: usize) -> String {
        let t = self.term.lock();
        let grid = t.grid();
        let top = -(grid.history_size() as i32);
        let bottom = grid.screen_lines() as i32 - 1;
        let start = top.max(bottom - max_lines as i32 + 1);
        let last_col = Column(grid.columns().saturating_sub(1));
        let text = t.bounds_to_string(
            GridPoint::new(Line(start), Column(0)),
            GridPoint::new(Line(bottom), last_col),
        );
        drop(t);
        let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
        let end = lines
            .iter()
            .rposition(|l| !l.is_empty())
            .map_or(0, |i| i + 1);
        lines[..end].join("\n")
    }

    pub fn exited(&self) -> Option<Option<u32>> {
        self.exit
    }

    pub fn focus_handle(&self) -> &FocusHandle {
        &self.focus
    }

    pub fn kill(&self) {
        let _ = self.manager.kill(self.id);
    }

    fn handle(&mut self, batch: Vec<Msg>, cx: &mut Context<Self>) {
        for m in batch {
            match m {
                Msg::Wakeup => {}
                Msg::Reply(s) => self.send(&s),
                Msg::Title(t) => {
                    self.title = t.filter(|t| !t.trim().is_empty());
                    cx.emit(TerminalEvent::TitleChanged);
                }
                Msg::Exit(code) => {
                    self.exit = Some(code);
                    cx.emit(TerminalEvent::Exited);
                }
            }
        }
        cx.notify();
    }

    fn send(&self, s: &str) {
        if self.exit.is_none() {
            let _ = self.manager.write(self.id, s);
        }
    }

    /// Type text into the shell as one paste (used for "Run Selection").
    pub fn paste(&mut self, text: &str, run: bool, cx: &mut Context<Self>) {
        let mode = *self.term.lock().mode();
        let mut s = paste_bytes(text, mode.contains(TermMode::BRACKETED_PASTE));
        if run {
            s.push('\r');
        }
        self.scroll_to_bottom();
        self.send(&s);
        cx.notify();
    }

    fn scroll_to_bottom(&self) {
        self.term.lock().scroll_display(Scroll::Bottom);
    }

    fn copy(&self, cx: &mut App) -> bool {
        let text = self.term.lock().selection_to_string();
        match text {
            Some(t) if !t.is_empty() => {
                cx.write_to_clipboard(ClipboardItem::new_string(t));
                true
            }
            _ => false,
        }
    }

    fn on_key(&mut self, ev: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let ks = &ev.keystroke;
        let m = ks.modifiers;
        if m.control && m.shift && !m.alt {
            match ks.key.as_str() {
                "c" => {
                    self.copy(cx);
                    cx.stop_propagation();
                    return;
                }
                "v" => {
                    if let Some(t) = cx.read_from_clipboard().and_then(|c| c.text()) {
                        self.paste(&t, false, cx);
                    }
                    cx.stop_propagation();
                    return;
                }
                _ => {}
            }
        }
        if m.shift && !m.control && !m.alt {
            let scroll = match ks.key.as_str() {
                "pageup" => Some(Scroll::PageUp),
                "pagedown" => Some(Scroll::PageDown),
                _ => None,
            };
            if let Some(s) = scroll {
                self.term.lock().scroll_display(s);
                cx.stop_propagation();
                cx.notify();
                return;
            }
        }
        let mode = *self.term.lock().mode();
        if let Some(bytes) = key_bytes(ks, mode) {
            {
                let mut t = self.term.lock();
                t.selection = None;
                t.scroll_display(Scroll::Bottom);
            }
            self.send(&bytes);
            cx.stop_propagation();
            cx.notify();
        }
    }

    fn point_at(&self, pos: Point<Pixels>) -> (GridPoint, Side) {
        let b = self.bounds.get();
        let x = (pos.x - b.origin.x).max(px(0.0));
        let y = (pos.y - b.origin.y).max(px(0.0));
        let col = (x / self.cell.width) as usize;
        let row = (y / self.cell.height) as usize;
        let side = if (x / self.cell.width).fract() < 0.5 {
            Side::Left
        } else {
            Side::Right
        };
        let t = self.term.lock();
        let col = col.min(t.columns().saturating_sub(1));
        let row = row.min(t.screen_lines().saturating_sub(1));
        let line = Line(row as i32 - t.grid().display_offset() as i32);
        (GridPoint::new(line, Column(col)), side)
    }

    fn on_mouse_down(&mut self, ev: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        let (p, side) = self.point_at(ev.position);
        let ty = match ev.click_count {
            2 => SelectionType::Semantic,
            3 => SelectionType::Lines,
            _ => SelectionType::Simple,
        };
        self.term.lock().selection = Some(Selection::new(ty, p, side));
        self.selecting = true;
        cx.notify();
    }

    fn on_mouse_move(&mut self, ev: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        if !self.selecting || ev.pressed_button != Some(MouseButton::Left) {
            return;
        }
        let (p, side) = self.point_at(ev.position);
        if let Some(sel) = self.term.lock().selection.as_mut() {
            sel.update(p, side);
        }
        cx.notify();
    }

    fn on_mouse_up(&mut self, _: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        self.selecting = false;
        let mut t = self.term.lock();
        if t.selection.as_ref().is_some_and(|s| s.is_empty()) {
            t.selection = None;
        }
        cx.notify();
    }

    fn on_scroll(&mut self, ev: &ScrollEvent, _: &mut Window, cx: &mut Context<Self>) {
        let dy = ev.delta.pixel_delta(self.cell.height).y;
        let lines = (dy / self.cell.height).round() as i32;
        if lines == 0 {
            return;
        }
        let mode = *self.term.lock().mode();
        if mode.contains(TermMode::ALT_SCREEN | TermMode::ALTERNATE_SCROLL)
            && !mode.intersects(TermMode::MOUSE_MODE)
        {
            // Full-screen programs (less, vim) get arrow keys instead.
            let key = match (lines > 0, mode.contains(TermMode::APP_CURSOR)) {
                (true, true) => "\x1bOA",
                (true, false) => "\x1b[A",
                (false, true) => "\x1bOB",
                (false, false) => "\x1b[B",
            };
            self.send(&key.repeat(lines.unsigned_abs() as usize));
        } else {
            self.term.lock().scroll_display(Scroll::Delta(lines));
        }
        cx.notify();
    }

    /// Fit the VT and the PTY to the space painted last frame.
    fn fit(&mut self) {
        let b = self.bounds.get();
        if b.size.width <= px(0.0) || b.size.height <= px(0.0) {
            return;
        }
        let cols = ((b.size.width / self.cell.width) as u16).clamp(2, 1000);
        let rows = ((b.size.height / self.cell.height) as u16).clamp(1, 500);
        if (cols, rows) == self.grid {
            return;
        }
        self.grid = (cols, rows);
        self.term
            .lock()
            .resize(TermSize::new(cols as usize, rows as usize));
        if self.exit.is_none() {
            let _ = self.manager.resize(self.id, cols, rows);
        }
    }
}

impl Focusable for TerminalView {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

/// Text for a paste: line ends become CR, and a bracketed paste cannot be
/// ended early by the pasted text itself.
fn paste_bytes(text: &str, bracketed: bool) -> String {
    let body = text.replace("\r\n", "\r").replace('\n', "\r");
    if bracketed {
        format!("\x1b[200~{}\x1b[201~", body.replace('\x1b', ""))
    } else {
        body
    }
}

/// The bytes a key sends to the shell, or `None` for keys it ignores.
fn key_bytes(ks: &Keystroke, mode: TermMode) -> Option<Cow<'static, str>> {
    let m = ks.modifiers;
    let app = mode.contains(TermMode::APP_CURSOR);
    let arrow = |c: char| -> Cow<'static, str> {
        let n = modifier_param(m);
        if n > 1 {
            format!("\x1b[1;{n}{c}").into()
        } else if app {
            format!("\x1bO{c}").into()
        } else {
            format!("\x1b[{c}").into()
        }
    };
    let tilde = |code: u8| -> Cow<'static, str> {
        let n = modifier_param(m);
        if n > 1 {
            format!("\x1b[{code};{n}~").into()
        } else {
            format!("\x1b[{code}~").into()
        }
    };
    let s: Cow<'static, str> = match ks.key.as_str() {
        "enter" => {
            if m.alt {
                "\x1b\r".into()
            } else {
                "\r".into()
            }
        }
        "backspace" => {
            if m.control {
                "\x08".into()
            } else if m.alt {
                "\x1b\x7f".into()
            } else {
                "\x7f".into()
            }
        }
        "tab" => {
            if m.shift {
                "\x1b[Z".into()
            } else {
                "\t".into()
            }
        }
        "escape" => "\x1b".into(),
        "up" => arrow('A'),
        "down" => arrow('B'),
        "right" => arrow('C'),
        "left" => arrow('D'),
        "home" => arrow('H'),
        "end" => arrow('F'),
        "insert" => tilde(2),
        "delete" => tilde(3),
        "pageup" => tilde(5),
        "pagedown" => tilde(6),
        "f1" => "\x1bOP".into(),
        "f2" => "\x1bOQ".into(),
        "f3" => "\x1bOR".into(),
        "f4" => "\x1bOS".into(),
        "f5" => tilde(15),
        "f6" => tilde(17),
        "f7" => tilde(18),
        "f8" => tilde(19),
        "f9" => tilde(20),
        "f10" => tilde(21),
        "f11" => tilde(23),
        "f12" => tilde(24),
        key => {
            if m.platform || m.function {
                return None;
            }
            if m.control {
                let c = control_byte(key)?;
                let s = (c as char).to_string();
                return Some(if m.alt { format!("\x1b{s}") } else { s }.into());
            }
            let text = match &ks.key_char {
                Some(t) => t.clone(),
                None if key == "space" => " ".to_string(),
                None if key.chars().count() == 1 => key.to_string(),
                None => return None,
            };
            return Some(if m.alt { format!("\x1b{text}") } else { text }.into());
        }
    };
    Some(s)
}

/// xterm modifier parameter: 1 + shift(1) + alt(2) + ctrl(4).
fn modifier_param(m: Modifiers) -> u8 {
    1 + m.shift as u8 + 2 * m.alt as u8 + 4 * m.control as u8
}

fn control_byte(key: &str) -> Option<u8> {
    let b = match key {
        "space" | "@" | "2" => 0,
        "[" | "3" => 0x1b,
        "\\" | "4" => 0x1c,
        "]" | "5" => 0x1d,
        "^" | "6" => 0x1e,
        "_" | "-" | "7" => 0x1f,
        "8" | "?" => 0x7f,
        k if k.len() == 1 && k.as_bytes()[0].is_ascii_alphabetic() => {
            k.as_bytes()[0].to_ascii_lowercase() - b'a' + 1
        }
        _ => return None,
    };
    Some(b)
}

// ---- colours ----

struct Palette {
    ansi: [Rgb; 16],
    fg: Hsla,
    bg: Hsla,
}

const DARK: [u32; 16] = [
    0x1e1e1e, 0xf14c4c, 0x23d18b, 0xe5e510, 0x3b8eea, 0xd670d6, 0x29b8db, 0xcccccc, 0x666666,
    0xf14c4c, 0x23d18b, 0xf5f543, 0x3b8eea, 0xd670d6, 0x29b8db, 0xe5e5e5,
];
const LIGHT: [u32; 16] = [
    0x000000, 0xcd3131, 0x107c10, 0x949800, 0x0451a5, 0xbc05bc, 0x0598bc, 0x555555, 0x666666,
    0xcd3131, 0x14ce14, 0xb5ba00, 0x0451a5, 0xbc05bc, 0x0598bc, 0xa5a5a5,
];

fn rgb_of(v: u32) -> Rgb {
    Rgb {
        r: (v >> 16) as u8,
        g: (v >> 8) as u8,
        b: v as u8,
    }
}

fn hsla(c: Rgb) -> Hsla {
    Rgba {
        r: c.r as f32 / 255.0,
        g: c.g as f32 / 255.0,
        b: c.b as f32 / 255.0,
        a: 1.0,
    }
    .into()
}

/// xterm 256-colour table entry (16..=255).
fn indexed(ix: u8) -> Rgb {
    if ix >= 232 {
        let v = 8 + (ix - 232) * 10;
        return Rgb { r: v, g: v, b: v };
    }
    let i = ix - 16;
    let step = |n: u8| if n == 0 { 0 } else { 55 + n * 40 };
    Rgb {
        r: step(i / 36),
        g: step((i / 6) % 6),
        b: step(i % 6),
    }
}

impl Palette {
    fn resolve(&self, c: Color, colors: &Colors, bold: bool) -> Hsla {
        match c {
            Color::Spec(rgb) => hsla(rgb),
            Color::Indexed(i) => {
                let i = if bold && i < 8 { i + 8 } else { i };
                if let Some(o) = colors[i as usize] {
                    return hsla(o);
                }
                if i < 16 {
                    hsla(self.ansi[i as usize])
                } else {
                    hsla(indexed(i))
                }
            }
            Color::Named(n) => {
                if let Some(o) = colors[n as usize] {
                    return hsla(o);
                }
                let ix = n as usize;
                match n {
                    NamedColor::Foreground | NamedColor::BrightForeground => self.fg,
                    NamedColor::Background => self.bg,
                    NamedColor::Cursor => self.fg,
                    NamedColor::DimForeground => self.fg.opacity(0.66),
                    _ if ix < 16 => {
                        let ix = if bold && ix < 8 { ix + 8 } else { ix };
                        hsla(self.ansi[ix])
                    }
                    _ => {
                        // Dim colours: DimBlack.. follow Cursor in order.
                        let base = ix.saturating_sub(NamedColor::DimBlack as usize) % 8;
                        hsla(self.ansi[base]).opacity(0.66)
                    }
                }
            }
        }
    }
}

// ---- rendering ----

/// One screen row: its text and the styled byte ranges in it.
type StyledLine = (String, Vec<(std::ops::Range<usize>, HighlightStyle)>);

impl Render for TerminalView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.fit();
        let theme = cx.theme();
        let dark = theme.is_dark();
        let palette = Palette {
            ansi: (if dark { DARK } else { LIGHT }).map(rgb_of),
            fg: theme.foreground,
            bg: theme.background,
        };
        let select_bg = theme.selection;
        let focused = self.focus.is_focused(window);
        let mono = theme.mono_font_family.clone();

        let t = self.term.lock();
        let content = t.renderable_content();
        let offset = content.display_offset as i32;
        let colors = content.colors;
        let selection = content.selection;
        let mode = content.mode;
        let cursor = content.cursor;
        let rows = t.screen_lines();
        let mut lines: Vec<StyledLine> = (0..rows).map(|_| (String::new(), Vec::new())).collect();

        for item in content.display_iter {
            let row = (item.point.line.0 + offset) as usize;
            let Some((text, runs)) = lines.get_mut(row) else {
                continue;
            };
            let cell = &item.cell;
            if cell.flags.contains(Flags::WIDE_CHAR_SPACER) {
                continue;
            }
            let bold = cell.flags.contains(Flags::BOLD);
            let mut fg = palette.resolve(cell.fg, colors, bold);
            let mut bg = palette.resolve(cell.bg, colors, false);
            if cell.flags.contains(Flags::INVERSE) {
                std::mem::swap(&mut fg, &mut bg);
            }
            if cell.flags.contains(Flags::DIM) {
                fg = fg.opacity(0.66);
            }
            if cell.flags.contains(Flags::HIDDEN) {
                fg = bg;
            }
            let selected = selection.is_some_and(|s| s.contains(item.point));
            let background = if selected {
                Some(select_bg)
            } else if bg != palette.bg {
                Some(bg)
            } else {
                None
            };
            let style =
                HighlightStyle {
                    color: (fg != palette.fg).then_some(fg),
                    background_color: background,
                    font_weight: bold.then_some(FontWeight::BOLD),
                    font_style: cell
                        .flags
                        .contains(Flags::ITALIC)
                        .then_some(FontStyle::Italic),
                    underline: cell.flags.intersects(Flags::ALL_UNDERLINES).then(|| {
                        UnderlineStyle {
                            thickness: px(1.0),
                            color: Some(fg),
                            wavy: cell.flags.contains(Flags::UNDERCURL),
                        }
                    }),
                    strikethrough: cell.flags.contains(Flags::STRIKEOUT).then(|| {
                        StrikethroughStyle {
                            thickness: px(1.0),
                            color: Some(fg),
                        }
                    }),
                    ..HighlightStyle::default()
                };
            let start = text.len();
            text.push(if cell.c == '\0' || cell.c == '\t' {
                ' '
            } else {
                cell.c
            });
            if let Some(extra) = cell.zerowidth() {
                text.extend(extra);
            }
            let end = text.len();
            if style == HighlightStyle::default() {
                continue;
            }
            match runs.last_mut() {
                Some((r, s)) if r.end == start && *s == style => r.end = end,
                _ => runs.push((start..end, style)),
            }
        }

        let cursor_row = cursor.point.line.0 + offset;
        let show_cursor = mode.contains(TermMode::SHOW_CURSOR)
            && cursor_row >= 0
            && (cursor_row as usize) < rows
            && self.exit.is_none();
        let cursor_pos = point(
            self.cell.width * cursor.point.column.0 as f32,
            self.cell.height * cursor_row as f32,
        );
        drop(t);

        let line_h = self.cell.height;
        let fg = palette.fg;
        let bounds = self.bounds.clone();
        let entity = cx.entity().downgrade();
        let text_lines = lines.into_iter().map(move |(text, runs)| {
            div()
                .h(line_h)
                .whitespace_nowrap()
                .child(StyledText::new(text).with_highlights(runs))
        });

        div()
            .id("terminal")
            .key_context("Terminal")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::on_mouse_down))
            .on_mouse_move(cx.listener(Self::on_mouse_move))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_scroll(cx.listener(Self::on_scroll))
            .size_full()
            .px_2()
            .py_1()
            .bg(palette.bg)
            .cursor(CursorStyle::IBeam)
            .child(
                div()
                    .relative()
                    .size_full()
                    .overflow_hidden()
                    .font_family(mono)
                    .text_size(px(14.0))
                    .line_height(line_h)
                    .text_color(fg)
                    .child(
                        canvas(
                            move |b, window, cx| {
                                if bounds.get() != b {
                                    bounds.set(b);
                                    let entity = entity.clone();
                                    window.defer(cx, move |_, cx| {
                                        let _ = entity.update(cx, |_, cx| cx.notify());
                                    });
                                }
                            },
                            |_, _, _, _| {},
                        )
                        .absolute()
                        .size_full(),
                    )
                    .children(text_lines)
                    .when(show_cursor, |d| {
                        let c = div()
                            .absolute()
                            .left(cursor_pos.x)
                            .top(cursor_pos.y)
                            .w(self.cell.width)
                            .h(line_h);
                        d.child(if focused {
                            c.bg(fg.opacity(0.55))
                        } else {
                            c.border_1().border_color(fg.opacity(0.7))
                        })
                    }),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // `gpui_kit::*` brings GPUI's own `test` attribute into scope.
    use core::prelude::v1::test;

    fn ks(s: &'static str) -> Keystroke {
        Keystroke::parse(s).unwrap()
    }

    #[test]
    fn keys_map_to_vt_sequences() {
        let n = TermMode::empty();
        let k = |s: &'static str, m| key_bytes(&ks(s), m).map(|c| c.into_owned());
        assert_eq!(k("enter", n).as_deref(), Some("\r"));
        assert_eq!(k("ctrl-c", n).as_deref(), Some("\x03"));
        assert_eq!(k("ctrl-alt-b", n).as_deref(), Some("\x1b\x02"));
        assert_eq!(k("up", n).as_deref(), Some("\x1b[A"));
        assert_eq!(k("up", TermMode::APP_CURSOR).as_deref(), Some("\x1bOA"));
        assert_eq!(k("ctrl-right", n).as_deref(), Some("\x1b[1;5C"));
        assert_eq!(k("delete", n).as_deref(), Some("\x1b[3~"));
        assert_eq!(k("f5", n).as_deref(), Some("\x1b[15~"));
        assert_eq!(k("shift-tab", n).as_deref(), Some("\x1b[Z"));
        assert_eq!(k("alt-x", n).as_deref(), Some("\x1bx"));
        assert_eq!(k("space", n).as_deref(), Some(" "));
        assert_eq!(k("shift", n), None);
    }

    #[test]
    fn paste_converts_line_ends_and_strips_escapes() {
        assert_eq!(paste_bytes("a\nb\r\nc", false), "a\rb\rc");
        assert_eq!(
            paste_bytes("x\x1b[201~y", true),
            "\x1b[200~x[201~y\x1b[201~"
        );
    }

    #[test]
    fn indexed_colours_follow_xterm() {
        assert_eq!(indexed(16), Rgb { r: 0, g: 0, b: 0 });
        assert_eq!(
            indexed(231),
            Rgb {
                r: 255,
                g: 255,
                b: 255
            }
        );
        assert_eq!(indexed(232), Rgb { r: 8, g: 8, b: 8 });
        assert_eq!(indexed(196), Rgb { r: 255, g: 0, b: 0 });
    }
}
