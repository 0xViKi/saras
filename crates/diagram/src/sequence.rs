//! Sequence diagrams: participants and actors, messages (`->`, `-->`,
//! `->>`, `-->>`, `-x`, `--x`, `-)`, `--)`), activations, notes, blocks
//! (`loop`, `alt`/`else`, `opt`, `par`/`and`, `critical`/`option`, `break`,
//! `rect`) and `autonumber`.

use crate::{
    block_size, label_lines, meaningful_lines, Anchor, DiagramError, Drawing, Fill, Head, Item,
    ShapeKind, Stroke, LINE_HEIGHT,
};

const MAX_PARTICIPANTS: usize = 200;
const MAX_EVENTS: usize = 5000;
const GAP: f32 = 40.0;
const MARGIN: f32 = 16.0;
const ACT_W: f32 = 10.0;

#[derive(Debug)]
struct Participant {
    id: String,
    lines: Vec<String>,
    actor: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Side {
    Left,
    Right,
    Over,
}

#[derive(Debug)]
enum Event {
    Message {
        from: usize,
        to: usize,
        lines: Vec<String>,
        stroke: Stroke,
        end: Head,
        activate: Option<bool>,
    },
    Note {
        side: Side,
        a: usize,
        b: usize,
        lines: Vec<String>,
    },
    Activate(usize, bool),
    BlockStart {
        kind: String,
        lines: Vec<String>,
        drawn: bool,
    },
    BlockElse {
        lines: Vec<String>,
    },
    BlockEnd,
}

#[derive(Debug)]
struct Seq {
    parts: Vec<Participant>,
    events: Vec<Event>,
    autonumber: bool,
    title: Option<Vec<String>>,
}

pub(crate) fn render(source: &str) -> Result<Drawing, DiagramError> {
    let s = parse(source)?;
    Ok(layout(&s))
}

const ARROWS: &[(&str, Stroke, Head)] = &[
    ("-->>", Stroke::Dotted, Head::Arrow),
    ("->>", Stroke::Normal, Head::Arrow),
    ("--x", Stroke::Dotted, Head::Cross),
    ("-x", Stroke::Normal, Head::Cross),
    ("--)", Stroke::Dotted, Head::Open),
    ("-)", Stroke::Normal, Head::Open),
    ("-->", Stroke::Dotted, Head::None),
    ("->", Stroke::Normal, Head::None),
];

fn parse(source: &str) -> Result<Seq, DiagramError> {
    let mut s = Seq {
        parts: Vec::new(),
        events: Vec::new(),
        autonumber: false,
        title: None,
    };
    let mut depth = 0usize;
    for (n, line) in meaningful_lines(source).skip(1) {
        let err = |m: String| DiagramError::syntax(n, m);
        if s.events.len() >= MAX_EVENTS {
            return Err(DiagramError::too_large("too many lines in the diagram"));
        }
        let (word, rest) = match line.split_once(char::is_whitespace) {
            Some((w, r)) => (w, r.trim()),
            None => (line, ""),
        };
        match word {
            "participant" | "actor" => {
                let (id, label) = match rest.split_once(" as ") {
                    Some((i, l)) => (i.trim(), l.trim()),
                    None => (rest, rest),
                };
                if id.is_empty() {
                    return Err(err(format!("{word} needs a name")));
                }
                let ix = participant(&mut s.parts, id)?;
                s.parts[ix].lines = label_lines(label);
                s.parts[ix].actor = word == "actor";
            }
            "create" => {}
            "destroy" => {}
            "autonumber" => s.autonumber = true,
            "title" => s.title = Some(label_lines(rest.trim_start_matches(':').trim())),
            // Links and menus are never followed or drawn.
            "link" | "links" | "properties" | "details" | "accTitle:" | "accDescr:" => {}
            "activate" | "deactivate" => {
                let ix = participant(&mut s.parts, rest)?;
                s.events.push(Event::Activate(ix, word == "activate"));
            }
            "loop" | "alt" | "opt" | "par" | "critical" | "break" | "rect" | "box" => {
                depth += 1;
                s.events.push(Event::BlockStart {
                    kind: word.to_string(),
                    lines: if word == "rect" {
                        Vec::new()
                    } else {
                        label_lines(rest)
                    },
                    drawn: word != "box",
                });
            }
            "else" | "and" | "option" => {
                if depth == 0 {
                    return Err(err(format!("\"{word}\" outside a block")));
                }
                s.events.push(Event::BlockElse {
                    lines: label_lines(rest),
                });
            }
            "end" => {
                if depth == 0 {
                    return Err(err("\"end\" without a block".into()));
                }
                depth -= 1;
                s.events.push(Event::BlockEnd);
            }
            w if w.eq_ignore_ascii_case("note") => {
                let (head, text) = rest
                    .split_once(':')
                    .ok_or_else(|| err("a note needs \": text\"".into()))?;
                let head = head.trim();
                let lower = head.to_ascii_lowercase();
                let (side, who) = if let Some(w) = lower.strip_prefix("left of") {
                    (Side::Left, &head[head.len() - w.len()..])
                } else if let Some(w) = lower.strip_prefix("right of") {
                    (Side::Right, &head[head.len() - w.len()..])
                } else if let Some(w) = lower.strip_prefix("over") {
                    (Side::Over, &head[head.len() - w.len()..])
                } else {
                    return Err(err("a note is \"left of\", \"right of\" or \"over\"".into()));
                };
                let mut names = who.split(',').map(str::trim);
                let a = participant(&mut s.parts, names.next().unwrap_or(""))?;
                let b = match names.next() {
                    Some(n) => participant(&mut s.parts, n)?,
                    None => a,
                };
                s.events.push(Event::Note {
                    side,
                    a: a.min(b),
                    b: a.max(b),
                    lines: label_lines(text.trim()),
                });
            }
            _ => {
                let (head, text) = match line.split_once(':') {
                    Some((h, t)) => (h, t.trim()),
                    None => (line, ""),
                };
                let (at, arrow) = ARROWS
                    .iter()
                    .filter_map(|a| head.find(a.0).map(|i| (i, a)))
                    .min_by_key(|(i, a)| (*i, std::cmp::Reverse(a.0.len())))
                    .ok_or_else(|| {
                        err(format!("not a message or a known statement: \"{line}\""))
                    })?;
                let from = head[..at].trim();
                let mut to = head[at + arrow.0.len()..].trim();
                let activate = if let Some(t) = to.strip_prefix('+') {
                    to = t.trim();
                    Some(true)
                } else if let Some(t) = to.strip_prefix('-') {
                    to = t.trim();
                    Some(false)
                } else {
                    None
                };
                if from.is_empty() || to.is_empty() {
                    return Err(err("a message needs a sender and a receiver".into()));
                }
                let from = participant(&mut s.parts, from)?;
                let to = participant(&mut s.parts, to)?;
                s.events.push(Event::Message {
                    from,
                    to,
                    lines: if text.is_empty() {
                        Vec::new()
                    } else {
                        label_lines(text)
                    },
                    stroke: arrow.1,
                    end: arrow.2,
                    activate,
                });
            }
        }
    }
    if depth > 0 {
        return Err(DiagramError::syntax(
            source.lines().count(),
            "a block has no \"end\"",
        ));
    }
    Ok(s)
}

fn participant(parts: &mut Vec<Participant>, id: &str) -> Result<usize, DiagramError> {
    let id = id.trim();
    if let Some(i) = parts.iter().position(|p| p.id == id) {
        return Ok(i);
    }
    if parts.len() >= MAX_PARTICIPANTS {
        return Err(DiagramError::too_large("too many participants"));
    }
    parts.push(Participant {
        id: id.to_string(),
        lines: label_lines(id),
        actor: false,
    });
    Ok(parts.len() - 1)
}

fn box_size(p: &Participant) -> (f32, f32) {
    let (w, h) = block_size(&p.lines);
    ((w + 30.0).max(80.0), (h + 20.0).max(40.0))
}

fn layout(s: &Seq) -> Drawing {
    let n = s.parts.len();
    let sizes: Vec<(f32, f32)> = s.parts.iter().map(box_size).collect();
    let box_h = sizes.iter().map(|z| z.1).fold(40.0, f32::max);

    // Message numbers, so their width counts.
    let mut numbered: Vec<Vec<String>> = Vec::new();
    let mut k = 0;
    for e in &s.events {
        if let Event::Message { lines, .. } = e {
            k += 1;
            let mut l = lines.clone();
            if s.autonumber {
                match l.first_mut() {
                    Some(first) => *first = format!("{k}. {first}"),
                    None => l.push(format!("{k}.")),
                }
            }
            numbered.push(l);
        }
    }

    // Columns: room for the boxes, and for labels between them.
    let mut x = vec![0.0f32; n];
    let mut need: Vec<Vec<(usize, f32)>> = vec![Vec::new(); n]; // (left participant, distance)
    let mut mi = 0;
    for e in &s.events {
        match e {
            Event::Message { from, to, .. } => {
                let (lw, _) = block_size(&numbered[mi]);
                mi += 1;
                let (a, b) = ((*from).min(*to), (*from).max(*to));
                if a == b {
                    if a + 1 < n {
                        need[a + 1].push((a, lw + 60.0));
                    }
                } else {
                    need[b].push((a, lw + 30.0));
                }
            }
            Event::Note { side, a, b, lines } => {
                let (w, _) = block_size(lines);
                let w = w + 20.0;
                match side {
                    Side::Right if *a + 1 < n => need[a + 1].push((*a, w + 30.0)),
                    Side::Left if *a > 0 => need[*a].push((*a - 1, w + 30.0)),
                    Side::Over if a != b => need[*b].push((*a, w - 20.0)),
                    _ => {}
                }
            }
            _ => {}
        }
    }
    for i in 0..n {
        let mut xi = if i == 0 {
            sizes[0].0 / 2.0
        } else {
            x[i - 1] + (sizes[i - 1].0 + sizes[i].0) / 2.0 + GAP
        };
        for &(a, d) in &need[i] {
            xi = xi.max(x[a] + d);
        }
        x[i] = xi;
    }

    let mut items = Vec::new();
    let mut frames = Vec::new();
    let mut lines_out = Vec::new();
    let mut acts: Vec<Item> = Vec::new();
    let mut y = 0.0f32;
    if let Some(t) = &s.title {
        let (_, h) = block_size(t);
        lines_out.push(Item::Text {
            x: x.last().copied().unwrap_or(0.0) / 2.0,
            y: y + h / 2.0,
            lines: t.clone(),
            anchor: Anchor::Middle,
            bold: true,
        });
        y += h + 16.0;
    }
    let top = y;
    y += box_h + 24.0;

    let mut active: Vec<Vec<f32>> = vec![Vec::new(); n];
    let left_edge = x.first().map_or(0.0, |x0| x0 - sizes[0].0 / 2.0);
    let right_edge = x.last().map_or(0.0, |&xl| xl + sizes[n - 1].0 / 2.0);
    // (start y, kind, label, dividers)
    let mut blocks: Vec<OpenBlock> = Vec::new();
    let mut mi = 0;
    let act_x = |active: &Vec<Vec<f32>>, p: usize, toward_right: bool| -> f32 {
        let d = active[p].len() as f32;
        if d == 0.0 {
            x[p]
        } else if toward_right {
            x[p] + ACT_W / 2.0 + (d - 1.0) * 4.0
        } else {
            x[p] - ACT_W / 2.0 + (d - 1.0) * 4.0
        }
    };
    for e in &s.events {
        match e {
            Event::Message {
                from,
                to,
                stroke,
                end,
                activate,
                ..
            } => {
                let label = &numbered[mi];
                mi += 1;
                let (lw, lh) = if label.is_empty() {
                    (0.0, 0.0)
                } else {
                    block_size(label)
                };
                if from == to {
                    let x0 = act_x(&active, *from, true);
                    let top_y = y + lh.max(LINE_HEIGHT) / 2.0;
                    if !label.is_empty() {
                        lines_out.push(Item::Text {
                            x: x0 + 34.0,
                            y: top_y,
                            lines: label.clone(),
                            anchor: Anchor::Start,
                            bold: false,
                        });
                    }
                    let ly = top_y + lh.max(LINE_HEIGHT) / 2.0 + 4.0;
                    lines_out.push(Item::Line {
                        points: vec![
                            (x0, ly),
                            (x0 + 28.0, ly),
                            (x0 + 28.0, ly + 22.0),
                            (x0, ly + 22.0),
                        ],
                        stroke: *stroke,
                        start: Head::None,
                        end: *end,
                    });
                    y = ly + 22.0 + 18.0;
                    let _ = lw;
                } else {
                    if !label.is_empty() {
                        lines_out.push(Item::Text {
                            x: (x[*from] + x[*to]) / 2.0,
                            y: y + lh / 2.0,
                            lines: label.clone(),
                            anchor: Anchor::Middle,
                            bold: false,
                        });
                        y += lh + 4.0;
                    }
                    let right = x[*to] > x[*from];
                    let x0 = act_x(&active, *from, right);
                    let x1 = act_x(&active, *to, !right);
                    lines_out.push(Item::Line {
                        points: vec![(x0, y), (x1, y)],
                        stroke: *stroke,
                        start: Head::None,
                        end: *end,
                    });
                    y += 26.0;
                }
                match activate {
                    Some(true) => active[*to].push(y - 10.0),
                    Some(false) => {
                        if let Some(start) = active[*from].pop() {
                            acts.push(activation(x[*from], start, y - 10.0, active[*from].len()));
                        }
                    }
                    None => {}
                }
            }
            Event::Activate(p, on) => {
                if *on {
                    active[*p].push(y - 8.0);
                } else if let Some(start) = active[*p].pop() {
                    acts.push(activation(x[*p], start, y - 8.0, active[*p].len()));
                }
            }
            Event::Note { side, a, b, lines } => {
                let (tw, th) = block_size(lines);
                let w = tw + 20.0;
                let h = th + 14.0;
                let x0 = match side {
                    Side::Right => x[*a] + ACT_W,
                    Side::Left => x[*a] - ACT_W - w,
                    Side::Over if a == b => x[*a] - (w.max(sizes[*a].0 * 0.7)) / 2.0,
                    Side::Over => x[*a] - 20.0,
                };
                let w = match side {
                    Side::Over if a == b => w.max(sizes[*a].0 * 0.7),
                    Side::Over => (x[*b] - x[*a] + 40.0).max(w),
                    _ => w,
                };
                lines_out.push(Item::Shape {
                    kind: ShapeKind::Rect,
                    x: x0,
                    y,
                    w,
                    h,
                    fill: Fill::Note,
                    stroke: Stroke::Normal,
                });
                lines_out.push(Item::Text {
                    x: x0 + w / 2.0,
                    y: y + h / 2.0,
                    lines: lines.clone(),
                    anchor: Anchor::Middle,
                    bold: false,
                });
                y += h + 12.0;
            }
            Event::BlockStart { kind, lines, drawn } => {
                blocks.push((y, kind.clone(), lines.clone(), *drawn, Vec::new()));
                y += if *drawn { 30.0 } else { 0.0 };
            }
            Event::BlockElse { lines, .. } => {
                if let Some(b) = blocks.last_mut() {
                    b.4.push((y, lines.clone()));
                }
                y += 30.0;
            }
            Event::BlockEnd => {
                if let Some((start, kind, label, drawn, dividers)) = blocks.pop() {
                    if drawn {
                        let inset = blocks.iter().filter(|b| b.3).count() as f32 * 8.0;
                        let (x0, x1) = (left_edge - 10.0 + inset, right_edge + 10.0 - inset);
                        frames.push(Item::Shape {
                            kind: ShapeKind::Rect,
                            x: x0,
                            y: start,
                            w: x1 - x0,
                            h: y + 4.0 - start,
                            fill: if kind == "rect" {
                                Fill::Cluster
                            } else {
                                Fill::None
                            },
                            stroke: Stroke::Normal,
                        });
                        if kind != "rect" {
                            frames.push(Item::Text {
                                x: x0 + 8.0,
                                y: start + 14.0,
                                lines: vec![kind.clone()],
                                anchor: Anchor::Start,
                                bold: true,
                            });
                            if !label.is_empty() {
                                frames.push(Item::Text {
                                    x: x0 + 8.0 + crate::text_width(&kind) + 14.0,
                                    y: start + 14.0,
                                    lines: vec![format!("[{}]", label.join(" "))],
                                    anchor: Anchor::Start,
                                    bold: false,
                                });
                            }
                        }
                        for (dy, text) in dividers {
                            frames.push(Item::Line {
                                points: vec![(x0, dy), (x1, dy)],
                                stroke: Stroke::Dotted,
                                start: Head::None,
                                end: Head::None,
                            });
                            if !text.is_empty() {
                                frames.push(Item::Text {
                                    x: x0 + 8.0,
                                    y: dy + 14.0,
                                    lines: vec![format!("[{}]", text.join(" "))],
                                    anchor: Anchor::Start,
                                    bold: false,
                                });
                            }
                        }
                        y += 14.0;
                    }
                }
            }
        }
    }
    for (p, stack) in active.iter_mut().enumerate() {
        while let Some(start) = stack.pop() {
            acts.push(activation(x[p], start, y, stack.len()));
        }
    }
    let bottom = y + 10.0;

    // Lifelines, then frames, activations, messages, and the boxes.
    for (i, _) in s.parts.iter().enumerate() {
        items.push(Item::Line {
            points: vec![(x[i], top + box_h), (x[i], bottom)],
            stroke: Stroke::Dotted,
            start: Head::None,
            end: Head::None,
        });
    }
    items.extend(frames);
    items.extend(acts);
    items.extend(lines_out);
    for (i, p) in s.parts.iter().enumerate() {
        for by in [top, bottom] {
            items.push(Item::Shape {
                kind: if p.actor {
                    ShapeKind::Stadium
                } else {
                    ShapeKind::Rect
                },
                x: x[i] - sizes[i].0 / 2.0,
                y: by,
                w: sizes[i].0,
                h: box_h,
                fill: Fill::Actor,
                stroke: Stroke::Normal,
            });
            items.push(Item::Text {
                x: x[i],
                y: by + box_h / 2.0,
                lines: p.lines.clone(),
                anchor: Anchor::Middle,
                bold: false,
            });
        }
    }
    crate::finish(items, MARGIN)
}

/// An open block: start y, kind, label, drawn, and its dividers.
type OpenBlock = (f32, String, Vec<String>, bool, Vec<(f32, Vec<String>)>);

fn activation(x: f32, start: f32, end: f32, depth: usize) -> Item {
    Item::Shape {
        kind: ShapeKind::Rect,
        x: x - ACT_W / 2.0 + depth as f32 * 4.0,
        y: start,
        w: ACT_W,
        h: (end - start).max(10.0),
        fill: Fill::Activation,
        stroke: Stroke::Normal,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type Drawn = (Vec<(f32, f32)>, Stroke, Head);

    fn line_items(d: &Drawing) -> Vec<Drawn> {
        d.items
            .iter()
            .filter_map(|i| match i {
                Item::Line {
                    points,
                    stroke,
                    end,
                    ..
                } if *stroke != Stroke::Dotted || *end != Head::None => {
                    Some((points.clone(), *stroke, *end))
                }
                _ => None,
            })
            .collect()
    }

    #[test]
    fn messages_parse_with_every_arrow() {
        let s = parse(
            "sequenceDiagram\nparticipant A as Alice\nactor B\nA->B: a\nA-->B: b\nA->>B: c\nA-->>B: d\nA-xB: e\nA--xB: f\nA-)B: g\nA--)B: h\nA->>+B: on\nB-->>-A: off",
        )
        .unwrap();
        assert_eq!(s.parts[0].lines, vec!["Alice"]);
        assert!(s.parts[1].actor);
        let got: Vec<(Stroke, Head)> = s
            .events
            .iter()
            .filter_map(|e| match e {
                Event::Message { stroke, end, .. } => Some((*stroke, *end)),
                _ => None,
            })
            .collect();
        assert_eq!(
            &got[..8],
            &[
                (Stroke::Normal, Head::None),
                (Stroke::Dotted, Head::None),
                (Stroke::Normal, Head::Arrow),
                (Stroke::Dotted, Head::Arrow),
                (Stroke::Normal, Head::Cross),
                (Stroke::Dotted, Head::Cross),
                (Stroke::Normal, Head::Open),
                (Stroke::Dotted, Head::Open),
            ]
        );
        assert!(matches!(
            s.events[8],
            Event::Message {
                activate: Some(true),
                to: 1,
                ..
            }
        ));
        assert!(matches!(
            s.events[9],
            Event::Message {
                activate: Some(false),
                ..
            }
        ));
    }

    #[test]
    fn notes_blocks_and_errors() {
        let s = parse(
            "sequenceDiagram\nAlice->>Bob: hi\nNote right of Bob: thinks\nnote over Alice,Bob: both\nloop Every minute\nBob-->>Alice: ping\nend\nalt ok\nA->>B: x\nelse fail\nA->>B: y\nend",
        )
        .unwrap();
        assert_eq!(s.parts.len(), 4);
        assert!(matches!(
            s.events[1],
            Event::Note {
                side: Side::Right,
                a: 1,
                b: 1,
                ..
            }
        ));
        assert!(matches!(
            s.events[2],
            Event::Note {
                side: Side::Over,
                a: 0,
                b: 1,
                ..
            }
        ));
        assert!(parse("sequenceDiagram\nloop x\nA->>B: y")
            .unwrap_err()
            .message
            .contains("end"));
        assert!(parse("sequenceDiagram\nend").is_err());
        assert_eq!(
            parse("sequenceDiagram\nA->>B: ok\nwhat is this")
                .unwrap_err()
                .line,
            Some(3)
        );
        assert!(parse("sequenceDiagram\nNote above A: x").is_err());
    }

    #[test]
    fn layout_orders_messages_down_the_page() {
        let d =
            crate::render("sequenceDiagram\nautonumber\nA->>B: first\nB-->>A: second\nA->>A: self")
                .unwrap();
        let l = line_items(&d);
        assert_eq!(l.len(), 3);
        let (y0, y1) = (l[0].0[0].1, l[1].0[0].1);
        assert!(y1 > y0);
        // A to B goes right; B to A goes left.
        assert!(l[0].0[1].0 > l[0].0[0].0);
        assert!(l[1].0[1].0 < l[1].0[0].0);
        // A self message is a loop of four points.
        assert_eq!(l[2].0.len(), 4);
        let texts: Vec<String> = d
            .items
            .iter()
            .filter_map(|i| match i {
                Item::Text { lines, .. } => Some(lines.join(" ")),
                _ => None,
            })
            .collect();
        assert!(texts.contains(&"1. first".to_string()));
        assert!(texts.contains(&"3. self".to_string()));
    }

    #[test]
    fn long_labels_widen_the_columns() {
        let short = crate::render("sequenceDiagram\nA->>B: x").unwrap();
        let long =
            crate::render(&format!("sequenceDiagram\nA->>B: {}", "word ".repeat(30))).unwrap();
        assert!(long.width > short.width + 200.0);
    }
}
