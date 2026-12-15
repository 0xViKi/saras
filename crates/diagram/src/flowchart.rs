//! Flowcharts: `flowchart TD` / `graph LR` with nodes, shapes, links,
//! link labels and subgraphs.
//!
//! Layout is layered (as in dagre, which Mermaid uses): cycles are broken,
//! nodes get ranks by longest path, every edge is split by dummy nodes so
//! it spans one layer at a time (a labelled edge gets its label on the
//! middle dummy, so labels get room), layers are ordered by barycentre
//! sweeps, and positions along each layer are relaxed toward neighbours.

use crate::{
    block_size, label_lines, meaningful_lines, Anchor, DiagramError, Drawing, Fill, Head, Item,
    ShapeKind, Stroke,
};

const MAX_NODES: usize = 1000;
const MAX_EDGES: usize = 3000;
const MAX_LAYOUT_NODES: usize = 30_000;

/// Space between neighbours in a layer.
const NODE_SEP: f32 = 30.0;
/// Space between half-ranks (each edge crosses two).
const HALF_RANK_SEP: f32 = 28.0;
const CLUSTER_PAD: f32 = 14.0;
const CLUSTER_TITLE: f32 = 24.0;
const MARGIN: f32 = 16.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Dir {
    TopDown,
    BottomUp,
    LeftRight,
    RightLeft,
}

impl Dir {
    fn vertical(self) -> bool {
        matches!(self, Dir::TopDown | Dir::BottomUp)
    }
}

#[derive(Debug)]
struct Node {
    id: String,
    lines: Vec<String>,
    shape: ShapeKind,
    /// Innermost subgraph.
    cluster: Option<usize>,
}

#[derive(Debug)]
struct Edge {
    from: usize,
    to: usize,
    label: Vec<String>,
    stroke: Stroke,
    start: Head,
    end: Head,
}

#[derive(Debug)]
struct Cluster {
    title: Vec<String>,
    parent: Option<usize>,
}

#[derive(Debug)]
struct Graph {
    dir: Dir,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    clusters: Vec<Cluster>,
}

pub(crate) fn render(source: &str) -> Result<Drawing, DiagramError> {
    let g = parse(source)?;
    Ok(layout(&g))
}

// ---------------------------------------------------------------- parsing

fn parse(source: &str) -> Result<Graph, DiagramError> {
    let mut lines = meaningful_lines(source);
    let (_, header) = lines.next().expect("checked by render");
    let mut words = header.trim_end_matches(';').split_whitespace();
    words.next();
    let dir = match words.next().map(|d| d.trim_end_matches(';')) {
        None | Some("TD") | Some("TB") => Dir::TopDown,
        Some("BT") => Dir::BottomUp,
        Some("LR") => Dir::LeftRight,
        Some("RL") => Dir::RightLeft,
        Some(other) => {
            return Err(DiagramError::syntax(
                1,
                format!("unknown direction \"{other}\" (use TD, BT, LR or RL)"),
            ))
        }
    };
    let mut p = Parser {
        g: Graph {
            dir,
            nodes: Vec::new(),
            edges: Vec::new(),
            clusters: Vec::new(),
        },
        stack: Vec::new(),
        line: 1,
    };
    for (n, line) in lines {
        p.line = n;
        for stmt in split_statements(line) {
            p.statement(stmt.trim())?;
        }
    }
    if !p.stack.is_empty() {
        return Err(DiagramError::syntax(p.line, "a subgraph has no \"end\""));
    }
    Ok(p.g)
}

/// Split at `;` outside quotes and brackets.
fn split_statements(line: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut depth, mut quoted, mut start) = (0i32, false, 0);
    for (i, c) in line.char_indices() {
        match c {
            '"' => quoted = !quoted,
            '[' | '(' | '{' if !quoted => depth += 1,
            ']' | ')' | '}' if !quoted => depth -= 1,
            ';' if !quoted && depth <= 0 => {
                out.push(&line[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(&line[start..]);
    out.into_iter().filter(|s| !s.trim().is_empty()).collect()
}

struct Parser {
    g: Graph,
    /// Open subgraphs.
    stack: Vec<usize>,
    line: usize,
}

fn is_id_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

impl Parser {
    fn err(&self, msg: impl Into<String>) -> DiagramError {
        DiagramError::syntax(self.line, msg)
    }

    fn statement(&mut self, s: &str) -> Result<(), DiagramError> {
        let first = s.split_whitespace().next().unwrap_or("");
        match first {
            // Styling, accessibility and interaction are not drawn. Links
            // and callbacks (`click`, `href`) are never followed.
            "style" | "classDef" | "class" | "linkStyle" | "click" | "href" | "accTitle"
            | "accDescr" | "accTitle:" | "accDescr:" | "direction" | "title" => Ok(()),
            "end" if s == "end" => {
                if self.stack.pop().is_none() {
                    return Err(self.err("\"end\" without a subgraph"));
                }
                Ok(())
            }
            "subgraph" => self.subgraph(s["subgraph".len()..].trim()),
            _ => self.chain(s),
        }
    }

    fn subgraph(&mut self, rest: &str) -> Result<(), DiagramError> {
        // `subgraph id [Title]`, `subgraph id["Title"]`, `subgraph Title`.
        let title = if let Some(open) = rest.find('[') {
            let close = rest.rfind(']').ok_or_else(|| self.err("missing \"]\""))?;
            unquote(rest[open + 1..close].trim())
        } else {
            unquote(rest)
        };
        if self.g.clusters.len() >= MAX_NODES {
            return Err(DiagramError::too_large("too many subgraphs"));
        }
        self.g.clusters.push(Cluster {
            title: label_lines(&title),
            parent: self.stack.last().copied(),
        });
        self.stack.push(self.g.clusters.len() - 1);
        Ok(())
    }

    /// `A[x] --> B & C -- text --> D`
    fn chain(&mut self, s: &str) -> Result<(), DiagramError> {
        let mut pos = 0;
        let mut prev = self.group(s, &mut pos)?;
        loop {
            skip_ws(s, &mut pos);
            if pos >= s.len() {
                return Ok(());
            }
            let link = parse_link(s, &mut pos).ok_or_else(|| {
                self.err(format!(
                    "expected a link such as --> at \"{}\"",
                    clip(&s[pos..])
                ))
            })?;
            let next = self.group(s, &mut pos)?;
            for &a in &prev {
                for &b in &next {
                    if self.g.edges.len() >= MAX_EDGES {
                        return Err(DiagramError::too_large("too many links"));
                    }
                    self.g.edges.push(Edge {
                        from: a,
                        to: b,
                        label: link.label.clone(),
                        stroke: link.stroke,
                        start: link.start,
                        end: link.end,
                    });
                }
            }
            prev = next;
        }
    }

    /// Nodes separated by `&`.
    fn group(&mut self, s: &str, pos: &mut usize) -> Result<Vec<usize>, DiagramError> {
        let mut out = vec![self.node(s, pos)?];
        loop {
            let save = *pos;
            skip_ws(s, pos);
            if s[*pos..].starts_with('&') {
                *pos += 1;
                skip_ws(s, pos);
                out.push(self.node(s, pos)?);
            } else {
                *pos = save;
                return Ok(out);
            }
        }
    }

    fn node(&mut self, s: &str, pos: &mut usize) -> Result<usize, DiagramError> {
        skip_ws(s, pos);
        let start = *pos;
        while let Some(c) = s[*pos..].chars().next() {
            if !is_id_char(c) {
                break;
            }
            *pos += c.len_utf8();
        }
        if *pos == start {
            return Err(self.err(format!("expected a node at \"{}\"", clip(&s[start..]))));
        }
        let id = &s[start..*pos];
        let shape = self.shape(s, pos)?;
        // `:::className`
        if s[*pos..].starts_with(":::") {
            *pos += 3;
            while let Some(c) = s[*pos..].chars().next() {
                if !(is_id_char(c) || c == '-') {
                    break;
                }
                *pos += c.len_utf8();
            }
        }
        let ix = match self.g.nodes.iter().position(|n| n.id == id) {
            Some(ix) => ix,
            None => {
                if self.g.nodes.len() >= MAX_NODES {
                    return Err(DiagramError::too_large(format!(
                        "more than {MAX_NODES} nodes"
                    )));
                }
                self.g.nodes.push(Node {
                    id: id.to_string(),
                    lines: vec![id.to_string()],
                    shape: ShapeKind::Rect,
                    cluster: None,
                });
                self.g.nodes.len() - 1
            }
        };
        if let Some((kind, text)) = shape {
            self.g.nodes[ix].shape = kind;
            self.g.nodes[ix].lines = label_lines(&text);
        }
        // A node belongs to the subgraph it first appears in.
        if self.g.nodes[ix].cluster.is_none() {
            self.g.nodes[ix].cluster = self.stack.last().copied();
        }
        Ok(ix)
    }

    fn shape(&self, s: &str, pos: &mut usize) -> Result<Option<(ShapeKind, String)>, DiagramError> {
        const OPENERS: &[(&str, &[(&str, ShapeKind)])] = &[
            ("(((", &[(")))", ShapeKind::Circle)]),
            ("((", &[("))", ShapeKind::Circle)]),
            ("([", &[("])", ShapeKind::Stadium)]),
            ("[[", &[("]]", ShapeKind::Subroutine)]),
            ("[(", &[(")]", ShapeKind::Cylinder)]),
            (
                "[/",
                &[
                    ("/]", ShapeKind::Parallelogram),
                    ("\\]", ShapeKind::Trapezoid),
                ],
            ),
            (
                "[\\",
                &[
                    ("\\]", ShapeKind::ParallelogramAlt),
                    ("/]", ShapeKind::TrapezoidAlt),
                ],
            ),
            ("{{", &[("}}", ShapeKind::Hexagon)]),
            ("[", &[("]", ShapeKind::Rect)]),
            ("(", &[(")", ShapeKind::Round)]),
            ("{", &[("}", ShapeKind::Diamond)]),
            (">", &[("]", ShapeKind::Flag)]),
        ];
        let rest = &s[*pos..];
        for (open, closers) in OPENERS {
            if !rest.starts_with(open) {
                continue;
            }
            let body_start = *pos + open.len();
            let body = &s[body_start..];
            // A quoted label may hold the closing characters.
            let (text, after) = if let Some(q) = body.strip_prefix('"') {
                let end = q
                    .find('"')
                    .ok_or_else(|| self.err("a label has no closing quote"))?;
                (q[..end].to_string(), body_start + 1 + end + 1)
            } else {
                // The earliest closer that fits.
                let found = closers
                    .iter()
                    .filter_map(|(c, k)| body.find(c).map(|i| (i, *c, *k)))
                    .min_by_key(|(i, _, _)| *i)
                    .ok_or_else(|| self.err(format!("missing \"{}\"", closers[0].0)))?;
                (body[..found.0].trim().to_string(), body_start + found.0)
            };
            let tail = &s[after..];
            let (kind, close) = closers
                .iter()
                .find(|(c, _)| tail.starts_with(c))
                .map(|(c, k)| (*k, c.len()))
                .ok_or_else(|| self.err(format!("missing \"{}\"", closers[0].0)))?;
            *pos = after + close;
            return Ok(Some((kind, text)));
        }
        Ok(None)
    }
}

fn unquote(s: &str) -> String {
    s.strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(s)
        .to_string()
}

fn clip(s: &str) -> String {
    s.chars().take(20).collect()
}

fn skip_ws(s: &str, pos: &mut usize) {
    while let Some(c) = s[*pos..].chars().next() {
        if !c.is_whitespace() {
            break;
        }
        *pos += c.len_utf8();
    }
}

#[derive(Debug, PartialEq)]
struct Link {
    label: Vec<String>,
    stroke: Stroke,
    start: Head,
    end: Head,
}

fn head_char(c: Option<char>) -> Option<Head> {
    match c {
        Some('>') => Some(Head::Arrow),
        Some('x') => Some(Head::Cross),
        Some('o') => Some(Head::Circle),
        _ => None,
    }
}

/// A run of `-`, `=`, `.` (or `~`) with optional heads; returns the run.
fn link_run<'a>(s: &'a str, pos: &mut usize) -> &'a str {
    let start = *pos;
    while let Some(c) = s[*pos..].chars().next() {
        if !matches!(c, '-' | '=' | '.' | '~') {
            break;
        }
        *pos += 1;
    }
    &s[start..*pos]
}

/// An end head: `>` always; `x` / `o` only when not the start of a name.
fn end_head(s: &str, pos: &mut usize) -> Head {
    let mut it = s[*pos..].chars();
    let c = it.next();
    match head_char(c) {
        Some(Head::Arrow) => {
            *pos += 1;
            Head::Arrow
        }
        Some(h) if !it.next().is_some_and(is_id_char) => {
            *pos += 1;
            h
        }
        _ => Head::None,
    }
}

fn parse_link(s: &str, pos: &mut usize) -> Option<Link> {
    let save = *pos;
    let rest = &s[*pos..];
    let start = match rest.chars().next() {
        Some('<') => {
            *pos += 1;
            Head::Arrow
        }
        Some(c @ ('x' | 'o')) if rest[1..].starts_with(['-', '=']) => {
            *pos += 1;
            head_char(Some(c)).unwrap_or(Head::None)
        }
        _ => Head::None,
    };
    let open = link_run(s, pos);
    if open.len() < 2 && !(open == "-" && s[*pos..].starts_with(['>', '.'])) {
        *pos = save;
        return None;
    }
    let mut end = end_head(s, pos);
    let mut runs = open.to_string();
    let mut label = Vec::new();
    // `A -- text --> B`, `A -. text .-> B`, `A == text ==> B`
    if end == Head::None && matches!(open, "--" | "==" | "-.") {
        let body_start = *pos;
        let body = &s[body_start..];
        let closers = ["-->", "---", "==>", "===", ".->", ".-", "--x", "--o"];
        let at = closers.iter().filter_map(|c| body.find(c)).min()?;
        label = label_lines(body[..at].trim());
        *pos = body_start + at;
        runs.push_str(link_run(s, pos));
        end = end_head(s, pos);
    }
    // `-->|text|`
    let save2 = *pos;
    skip_ws(s, pos);
    if s[*pos..].starts_with('|') {
        let body = &s[*pos + 1..];
        let close = body.find('|')?;
        label = label_lines(unquote(body[..close].trim()).as_str());
        *pos += close + 2;
    } else {
        *pos = save2;
    }
    let stroke = if runs.contains('~') {
        Stroke::None
    } else if runs.contains('.') {
        Stroke::Dotted
    } else if runs.contains('=') {
        Stroke::Thick
    } else {
        Stroke::Normal
    };
    Some(Link {
        label,
        stroke,
        start,
        end,
    })
}

// ----------------------------------------------------------------- layout

fn node_size(n: &Node) -> (f32, f32) {
    let (tw, th) = block_size(&n.lines);
    match n.shape {
        ShapeKind::Circle => {
            let d = tw.max(th) + 24.0;
            (d, d)
        }
        ShapeKind::Diamond => {
            let w = tw + th + 24.0;
            (w, (th + 24.0).max(w * 0.55))
        }
        ShapeKind::Hexagon => (tw + 50.0, th + 20.0),
        ShapeKind::Stadium => (tw + th + 30.0, th + 20.0),
        ShapeKind::Parallelogram
        | ShapeKind::ParallelogramAlt
        | ShapeKind::Trapezoid
        | ShapeKind::TrapezoidAlt => (tw + 50.0, th + 20.0),
        ShapeKind::Cylinder => (tw + 30.0, th + 34.0),
        ShapeKind::Subroutine => (tw + 46.0, th + 20.0),
        ShapeKind::Flag => (tw + 44.0, th + 20.0),
        ShapeKind::Rect | ShapeKind::Round => (tw + 30.0, th + 20.0),
    }
}

/// A node of the layered graph: a real node, or a dummy on an edge.
struct LNode {
    /// Size along the layer (order axis) and across it (rank axis).
    along: f32,
    across: f32,
    rank: usize,
    real: Option<usize>,
    cluster: Option<usize>,
    preds: Vec<usize>,
    succs: Vec<usize>,
}

/// Ranks by longest path after breaking cycles; returns (rank, reversed
/// flag per edge).
fn ranks(n: usize, edges: &[Edge]) -> (Vec<usize>, Vec<bool>) {
    let mut out: Vec<Vec<(usize, usize)>> = vec![Vec::new(); n];
    for (i, e) in edges.iter().enumerate() {
        if e.from != e.to {
            out[e.from].push((e.to, i));
        }
    }
    // Iterative DFS; an edge to a node still on the stack closes a cycle.
    let mut reversed = vec![false; edges.len()];
    let mut state = vec![0u8; n]; // 0 new, 1 on stack, 2 done
    for root in 0..n {
        if state[root] != 0 {
            continue;
        }
        let mut stack = vec![(root, 0usize)];
        state[root] = 1;
        while let Some((v, i)) = stack.last_mut() {
            let v = *v;
            if let Some(&(w, e)) = out[v].get(*i) {
                *i += 1;
                match state[w] {
                    0 => {
                        state[w] = 1;
                        stack.push((w, 0));
                    }
                    1 => reversed[e] = true,
                    _ => {}
                }
            } else {
                state[v] = 2;
                stack.pop();
            }
        }
    }
    // Longest path over the acyclic graph (Kahn).
    let mut succ: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut indeg = vec![0usize; n];
    for (i, e) in edges.iter().enumerate() {
        if e.from == e.to {
            continue;
        }
        let (a, b) = if reversed[i] {
            (e.to, e.from)
        } else {
            (e.from, e.to)
        };
        succ[a].push(b);
        indeg[b] += 1;
    }
    let mut rank = vec![0usize; n];
    let mut queue: Vec<usize> = (0..n).filter(|&v| indeg[v] == 0).collect();
    let mut order = Vec::with_capacity(n);
    let mut qi = 0;
    while qi < queue.len() {
        let v = queue[qi];
        qi += 1;
        order.push(v);
        for &w in &succ[v] {
            rank[w] = rank[w].max(rank[v] + 1);
            indeg[w] -= 1;
            if indeg[w] == 0 {
                queue.push(w);
            }
        }
    }
    // Sources sit just above their nearest child instead of at the top.
    for &v in order.iter().rev() {
        let has_pred = edges
            .iter()
            .enumerate()
            .any(|(i, e)| e.from != e.to && (if reversed[i] { e.from } else { e.to }) == v);
        if !has_pred {
            if let Some(m) = succ[v].iter().map(|&w| rank[w]).min() {
                rank[v] = m.saturating_sub(1).max(rank[v]);
            }
        }
    }
    (rank, reversed)
}

fn layout(g: &Graph) -> Drawing {
    let n = g.nodes.len();
    let vertical = g.dir.vertical();
    let (rank, reversed) = ranks(n, &g.edges);

    let mut ln: Vec<LNode> = g
        .nodes
        .iter()
        .enumerate()
        .map(|(i, node)| {
            let (w, h) = node_size(node);
            LNode {
                along: if vertical { w } else { h },
                across: if vertical { h } else { w },
                rank: rank[i] * 2,
                real: Some(i),
                cluster: node.cluster,
                preds: Vec::new(),
                succs: Vec::new(),
            }
        })
        .collect();

    // Each edge becomes a path through dummies, one per half-rank.
    // `paths[e]` lists layout nodes from the upper end to the lower end.
    let mut paths: Vec<Vec<usize>> = Vec::with_capacity(g.edges.len());
    let mut label_at: Vec<Option<usize>> = vec![None; g.edges.len()];
    for (ei, e) in g.edges.iter().enumerate() {
        if e.from == e.to {
            paths.push(vec![e.from]);
            continue;
        }
        let (a, b) = if reversed[ei] {
            (e.to, e.from)
        } else {
            (e.from, e.to)
        };
        let (ra, rb) = (ln[a].rank, ln[b].rank);
        let mut path = vec![a];
        let span = rb - ra;
        for k in 1..span {
            if ln.len() >= MAX_LAYOUT_NODES {
                break;
            }
            let is_label = !e.label.is_empty() && k == span / 2;
            let (lw, lh) = if is_label {
                let (w, h) = block_size(&e.label);
                (w + 10.0, h + 4.0)
            } else {
                (0.0, 0.0)
            };
            ln.push(LNode {
                along: if is_label {
                    if vertical {
                        lw
                    } else {
                        lh
                    }
                } else {
                    8.0
                },
                across: if is_label {
                    if vertical {
                        lh
                    } else {
                        lw
                    }
                } else {
                    0.0
                },
                rank: ra + k,
                real: None,
                cluster: None,
                preds: Vec::new(),
                succs: Vec::new(),
            });
            let d = ln.len() - 1;
            if is_label {
                label_at[ei] = Some(d);
            }
            path.push(d);
        }
        path.push(b);
        for w in path.windows(2) {
            ln[w[0]].succs.push(w[1]);
            ln[w[1]].preds.push(w[0]);
        }
        paths.push(path);
    }

    // Layers in first-seen order.
    let layers_n = ln.iter().map(|v| v.rank).max().map_or(0, |r| r + 1);
    let mut layers: Vec<Vec<usize>> = vec![Vec::new(); layers_n];
    for (i, v) in ln.iter().enumerate() {
        layers[v.rank].push(i);
    }
    let mut pos = vec![0usize; ln.len()];
    let set_pos = |layers: &Vec<Vec<usize>>, pos: &mut Vec<usize>| {
        for layer in layers {
            for (i, &v) in layer.iter().enumerate() {
                pos[v] = i;
            }
        }
    };
    set_pos(&layers, &mut pos);

    // Barycentre sweeps.
    for iter in 0..8 {
        let down = iter % 2 == 0;
        let range: Vec<usize> = if down {
            (1..layers_n).collect()
        } else {
            (0..layers_n.saturating_sub(1)).rev().collect()
        };
        for li in range {
            let mut keyed: Vec<(f32, usize)> = layers[li]
                .iter()
                .map(|&v| {
                    let nb = if down { &ln[v].preds } else { &ln[v].succs };
                    let key = if nb.is_empty() {
                        pos[v] as f32
                    } else {
                        nb.iter().map(|&u| pos[u] as f32).sum::<f32>() / nb.len() as f32
                    };
                    (key, v)
                })
                .collect();
            keyed.sort_by(|a, b| a.0.total_cmp(&b.0));
            layers[li] = keyed.into_iter().map(|(_, v)| v).collect();
            for (i, &v) in layers[li].iter().enumerate() {
                pos[v] = i;
            }
        }
    }
    // Keep each top-level subgraph's members together in a layer.
    let top = |mut c: Option<usize>| {
        while let Some(ci) = c {
            match g.clusters[ci].parent {
                Some(p) => c = Some(p),
                None => return Some(ci),
            }
        }
        None
    };
    for layer in &mut layers {
        let mut groups: Vec<(Option<usize>, f32, usize)> = Vec::new(); // (cluster, sum, count)
        for (i, &v) in layer.iter().enumerate() {
            let c = top(ln[v].cluster);
            match groups.iter_mut().find(|g| g.0 == c && c.is_some()) {
                Some(g) => {
                    g.1 += i as f32;
                    g.2 += 1;
                }
                None => groups.push((c, i as f32, 1)),
            }
        }
        let key = |v: usize, i: usize| -> f32 {
            let c = top(ln[v].cluster);
            if c.is_none() {
                return i as f32;
            }
            groups
                .iter()
                .find(|g| g.0 == c)
                .map_or(i as f32, |g| g.1 / g.2 as f32)
        };
        let mut keyed: Vec<(f32, usize, usize)> = layer
            .iter()
            .enumerate()
            .map(|(i, &v)| (key(v, i), i, v))
            .collect();
        keyed.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        *layer = keyed.into_iter().map(|(_, _, v)| v).collect();
    }

    // Positions along the layers.
    let sep = |a: usize, b: usize| -> f32 {
        let gap = if ln[a].real.is_some() && ln[b].real.is_some() {
            NODE_SEP
        } else {
            NODE_SEP / 2.0
        };
        (ln[a].along + ln[b].along) / 2.0 + gap
    };
    let mut x = vec![0.0f32; ln.len()];
    for layer in &layers {
        let mut cur = 0.0;
        for (i, &v) in layer.iter().enumerate() {
            if i > 0 {
                cur += sep(layer[i - 1], v);
            }
            x[v] = cur;
        }
    }
    for iter in 0..10 {
        let down = iter % 2 == 0;
        let order: Vec<usize> = if down {
            (0..layers_n).collect()
        } else {
            (0..layers_n).rev().collect()
        };
        for li in order {
            let layer = &layers[li];
            if layer.is_empty() {
                continue;
            }
            let want: Vec<f32> = layer
                .iter()
                .map(|&v| {
                    let nb: Vec<usize> = if down {
                        ln[v].preds.clone()
                    } else {
                        ln[v].succs.clone()
                    };
                    let nb = if nb.is_empty() {
                        ln[v].preds.iter().chain(&ln[v].succs).copied().collect()
                    } else {
                        nb
                    };
                    if nb.is_empty() {
                        x[v]
                    } else {
                        nb.iter().map(|&u| x[u]).sum::<f32>() / nb.len() as f32
                    }
                })
                .collect();
            // Push right from the left, push left from the right, and take
            // the mean: both keep the spacing, so the mean does too.
            let m = layer.len();
            let mut l2r = want.clone();
            for i in 1..m {
                l2r[i] = l2r[i].max(l2r[i - 1] + sep(layer[i - 1], layer[i]));
            }
            let mut r2l = want.clone();
            for i in (0..m - 1).rev() {
                r2l[i] = r2l[i].min(r2l[i + 1] - sep(layer[i], layer[i + 1]));
            }
            for i in 0..m {
                x[layer[i]] = (l2r[i] + r2l[i]) / 2.0;
            }
        }
    }

    // Positions across the layers.
    let mut y_of_layer = vec![0.0f32; layers_n];
    let mut cur = 0.0f32;
    for li in 0..layers_n {
        let thick = layers[li].iter().map(|&v| ln[v].across).fold(0.0, f32::max);
        // Even layers hold nodes; a subgraph title needs room above them.
        let gap = if li == 0 {
            0.0
        } else if li % 2 == 0 && !g.clusters.is_empty() {
            HALF_RANK_SEP + CLUSTER_TITLE / 2.0
        } else {
            HALF_RANK_SEP
        };
        cur += gap + thick / 2.0;
        y_of_layer[li] = cur;
        cur += thick / 2.0;
    }
    let total = cur;

    // To drawing coordinates: (along, across) -> (x, y).
    let place = |v: usize| -> (f32, f32) {
        let a = x[v];
        let mut c = y_of_layer[ln[v].rank];
        if matches!(g.dir, Dir::BottomUp | Dir::RightLeft) {
            c = total - c;
        }
        if vertical {
            (a, c)
        } else {
            (c, a)
        }
    };
    let centre: Vec<(f32, f32)> = (0..ln.len()).map(place).collect();
    let size = |i: usize| node_size(&g.nodes[i]);

    let mut items = Vec::new();

    // Subgraphs, outermost first.
    let mut cluster_box: Vec<Option<(f32, f32, f32, f32)>> = vec![None; g.clusters.len()];
    let depth = |mut c: usize| {
        let mut d = 0;
        while let Some(p) = g.clusters[c].parent {
            d += 1;
            c = p;
        }
        d
    };
    let mut by_depth: Vec<usize> = (0..g.clusters.len()).collect();
    by_depth.sort_by_key(|&c| std::cmp::Reverse(depth(c)));
    for &c in &by_depth {
        let mut b: Option<(f32, f32, f32, f32)> = None;
        let mut grow = |x0: f32, y0: f32, x1: f32, y1: f32| {
            b = Some(match b {
                None => (x0, y0, x1, y1),
                Some((a, bb, cc, d)) => (a.min(x0), bb.min(y0), cc.max(x1), d.max(y1)),
            });
        };
        for (i, node) in g.nodes.iter().enumerate() {
            if node.cluster == Some(c) {
                let (cx, cy) = centre[i];
                let (w, h) = size(i);
                grow(cx - w / 2.0, cy - h / 2.0, cx + w / 2.0, cy + h / 2.0);
            }
        }
        for (k, cl) in g.clusters.iter().enumerate() {
            if cl.parent == Some(c) {
                if let Some((a, b2, c2, d)) = cluster_box[k] {
                    grow(a, b2, c2, d);
                }
            }
        }
        if let Some((x0, y0, x1, y1)) = b {
            let (tw, _) = block_size(&g.clusters[c].title);
            let x1 = x1.max(x0 + tw);
            cluster_box[c] = Some((
                x0 - CLUSTER_PAD,
                y0 - CLUSTER_PAD - CLUSTER_TITLE,
                x1 + CLUSTER_PAD,
                y1 + CLUSTER_PAD,
            ));
        }
    }
    let mut outer_first: Vec<usize> = (0..g.clusters.len()).collect();
    outer_first.sort_by_key(|&c| depth(c));
    for c in outer_first {
        if let Some((x0, y0, x1, y1)) = cluster_box[c] {
            items.push(Item::Shape {
                kind: ShapeKind::Rect,
                x: x0,
                y: y0,
                w: x1 - x0,
                h: y1 - y0,
                fill: Fill::Cluster,
                stroke: Stroke::Normal,
            });
            items.push(Item::Text {
                x: (x0 + x1) / 2.0,
                y: y0 + CLUSTER_TITLE / 2.0 + 4.0,
                lines: g.clusters[c].title.clone(),
                anchor: Anchor::Middle,
                bold: false,
            });
        }
    }

    // Edges.
    let mut labels = Vec::new();
    for (ei, e) in g.edges.iter().enumerate() {
        if e.stroke == Stroke::None {
            continue;
        }
        if e.from == e.to {
            let (cx, cy) = centre[e.from];
            let (w, h) = size(e.from);
            let (r, t) = (cx + w / 2.0, cy - h / 4.0);
            items.push(Item::Line {
                points: vec![
                    (r, t),
                    (r + 22.0, t),
                    (r + 22.0, cy + h / 4.0),
                    (r, cy + h / 4.0),
                ],
                stroke: e.stroke,
                start: Head::None,
                end: e.end,
            });
            if !e.label.is_empty() {
                let (lw, _) = block_size(&e.label);
                labels.push((r + 28.0 + lw / 2.0, cy, e.label.clone()));
            }
            continue;
        }
        let mut pts: Vec<(f32, f32)> = paths[ei].iter().map(|&v| centre[v]).collect();
        if reversed[ei] {
            pts.reverse();
        }
        let (src, dst) = (e.from, e.to);
        let first = clip_to_shape(centre[src], size(src), g.nodes[src].shape, pts[1]);
        let n_pts = pts.len();
        let last = clip_to_shape(centre[dst], size(dst), g.nodes[dst].shape, pts[n_pts - 2]);
        pts[0] = first;
        pts[n_pts - 1] = last;
        // Dummies without a label sit on straight runs; drop the ones that
        // add nothing, so lines are straight where they can be.
        let mut simple = vec![pts[0]];
        for i in 1..n_pts - 1 {
            let (a, b, c) = (simple[simple.len() - 1], pts[i], pts[i + 1]);
            let cross = (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0);
            if cross.abs() > 0.5 {
                simple.push(b);
            }
        }
        simple.push(pts[n_pts - 1]);
        items.push(Item::Line {
            points: simple,
            stroke: e.stroke,
            start: e.start,
            end: e.end,
        });
        if let Some(d) = label_at[ei] {
            let (lx, ly) = centre[d];
            labels.push((lx, ly, e.label.clone()));
        }
    }

    // Nodes.
    for (i, node) in g.nodes.iter().enumerate() {
        let (cx, cy) = centre[i];
        let (w, h) = size(i);
        items.push(Item::Shape {
            kind: node.shape,
            x: cx - w / 2.0,
            y: cy - h / 2.0,
            w,
            h,
            fill: Fill::Node,
            stroke: Stroke::Normal,
        });
        items.push(Item::Text {
            x: cx,
            y: cy,
            lines: node.lines.clone(),
            anchor: Anchor::Middle,
            bold: false,
        });
    }
    for (lx, ly, lines) in labels {
        let (w, h) = block_size(&lines);
        items.push(Item::Shape {
            kind: ShapeKind::Rect,
            x: lx - w / 2.0 - 4.0,
            y: ly - h / 2.0 - 2.0,
            w: w + 8.0,
            h: h + 4.0,
            fill: Fill::Label,
            stroke: Stroke::None,
        });
        items.push(Item::Text {
            x: lx,
            y: ly,
            lines,
            anchor: Anchor::Middle,
            bold: false,
        });
    }
    crate::finish(items, MARGIN)
}

/// Where the line from the centre of a shape toward `toward` leaves it.
fn clip_to_shape(
    c: (f32, f32),
    size: (f32, f32),
    kind: ShapeKind,
    toward: (f32, f32),
) -> (f32, f32) {
    let (dx, dy) = (toward.0 - c.0, toward.1 - c.1);
    if dx.abs() < 1e-3 && dy.abs() < 1e-3 {
        return c;
    }
    let (hw, hh) = (size.0 / 2.0, size.1 / 2.0);
    let t = match kind {
        ShapeKind::Circle => hw / (dx * dx + dy * dy).sqrt(),
        ShapeKind::Diamond => 1.0 / (dx.abs() / hw + dy.abs() / hh),
        _ => {
            let tx = if dx.abs() > 1e-3 {
                hw / dx.abs()
            } else {
                f32::INFINITY
            };
            let ty = if dy.abs() > 1e-3 {
                hh / dy.abs()
            } else {
                f32::INFINITY
            };
            tx.min(ty)
        }
    };
    (c.0 + dx * t, c.1 + dy * t)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nodes(d: &Drawing) -> Vec<(ShapeKind, f32, f32, f32, f32)> {
        d.items
            .iter()
            .filter_map(|i| match i {
                Item::Shape {
                    kind,
                    x,
                    y,
                    w,
                    h,
                    fill: Fill::Node,
                    ..
                } => Some((*kind, *x, *y, *w, *h)),
                _ => None,
            })
            .collect()
    }

    fn texts(d: &Drawing) -> Vec<String> {
        d.items
            .iter()
            .filter_map(|i| match i {
                Item::Text { lines, .. } => Some(lines.join("\n")),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn shapes_and_labels_parse() {
        let g = parse(
            "flowchart LR\n A[Rect] --> B(Round) --> C([Stadium])\n D[[Sub]] --- E[(Db)]\n F((Circle)) -.-> G>Flag]\n H{Choice} ==> I{{Hex}}\n J[/Para/] --> K[\\Alt\\] --> L[/Trap\\] --> M[\\TrapAlt/]\n N[\"quoted ] text\"]",
        )
        .unwrap();
        let kinds: Vec<_> = g.nodes.iter().map(|n| (n.id.as_str(), n.shape)).collect();
        assert_eq!(
            kinds,
            vec![
                ("A", ShapeKind::Rect),
                ("B", ShapeKind::Round),
                ("C", ShapeKind::Stadium),
                ("D", ShapeKind::Subroutine),
                ("E", ShapeKind::Cylinder),
                ("F", ShapeKind::Circle),
                ("G", ShapeKind::Flag),
                ("H", ShapeKind::Diamond),
                ("I", ShapeKind::Hexagon),
                ("J", ShapeKind::Parallelogram),
                ("K", ShapeKind::ParallelogramAlt),
                ("L", ShapeKind::Trapezoid),
                ("M", ShapeKind::TrapezoidAlt),
                ("N", ShapeKind::Rect),
            ]
        );
        assert_eq!(g.nodes[13].lines, vec!["quoted ] text"]);
        assert_eq!(g.dir, Dir::LeftRight);
        let strokes: Vec<_> = g.edges.iter().map(|e| e.stroke).collect();
        assert_eq!(
            strokes,
            vec![
                Stroke::Normal,
                Stroke::Normal,
                Stroke::Normal,
                Stroke::Dotted,
                Stroke::Thick,
                Stroke::Normal,
                Stroke::Normal,
                Stroke::Normal
            ]
        );
        assert_eq!(g.edges[2].end, Head::None);
    }

    #[test]
    fn links_with_text_heads_and_groups() {
        let g = parse(
            "graph TD\nA -- yes --> B\nA -->|no| C\nA -. maybe .-> D\nB & C --> E & F\nE <--> F\nE --x G\nE --o H\nX~~~Y\nA-->B;B-->C",
        )
        .unwrap();
        assert_eq!(g.edges[0].label, vec!["yes"]);
        assert_eq!(g.edges[1].label, vec!["no"]);
        assert_eq!(
            (g.edges[2].label.clone(), g.edges[2].stroke),
            (vec!["maybe".to_string()], Stroke::Dotted)
        );
        // B & C --> E & F is four edges.
        assert_eq!(g.edges.len(), 2 + 1 + 4 + 1 + 1 + 1 + 1 + 2);
        let both = &g.edges[7];
        assert_eq!((both.start, both.end), (Head::Arrow, Head::Arrow));
        assert_eq!(g.edges[8].end, Head::Cross);
        assert_eq!(g.edges[9].end, Head::Circle);
        assert_eq!(g.edges[10].stroke, Stroke::None);
    }

    #[test]
    fn interaction_and_styles_are_ignored_and_errors_have_lines() {
        let g = parse("graph TD\nA-->B\nclick A \"https://x\" _blank\nstyle A fill:#f00\nclassDef c fill:#0f0\nA:::c").unwrap();
        assert_eq!(g.nodes.len(), 2);
        let e = parse("graph TD\nA-->B\nA-->[").unwrap_err();
        assert_eq!(e.line, Some(3));
        assert!(parse("graph XY\nA").is_err());
        assert!(parse("graph TD\nsubgraph s\nA")
            .unwrap_err()
            .message
            .contains("end"));
        assert!(parse("graph TD\nend").is_err());
        assert!(parse("graph TD\nA[unclosed").is_err());
    }

    #[test]
    fn top_down_layout_puts_children_below_and_apart() {
        let d = crate::render("graph TD\nA --> B\nA --> C\nB --> D\nC --> D").unwrap();
        let n = nodes(&d);
        let (a, b, c, dd) = (n[0], n[1], n[2], n[3]);
        assert!(b.2 > a.2 + a.4 && c.2 > a.2 + a.4, "children are below");
        assert!((b.2 - c.2).abs() < 0.1, "siblings share a rank");
        assert!(
            b.1 + b.3 <= c.1 || c.1 + c.3 <= b.1,
            "siblings do not overlap"
        );
        assert!(dd.2 > b.2 + b.4);
        assert!(d.width > 0.0 && d.height > 0.0);
        // Everything is inside the drawing.
        for (_, x, y, w, h) in n {
            assert!(x >= 0.0 && y >= 0.0 && x + w <= d.width && y + h <= d.height);
        }
    }

    #[test]
    fn other_directions_and_cycles() {
        let lr = nodes(&crate::render("graph LR\nA-->B").unwrap());
        assert!(lr[1].1 > lr[0].1 + lr[0].3);
        let bt = nodes(&crate::render("graph BT\nA-->B").unwrap());
        assert!(bt[1].2 + bt[1].4 < bt[0].2);
        let rl = nodes(&crate::render("graph RL\nA-->B").unwrap());
        assert!(rl[1].1 + rl[1].3 < rl[0].1);
        // A cycle still lays out, and its back edge points at A.
        let d = crate::render("graph TD\nA-->B-->C-->A\nC-->C").unwrap();
        assert_eq!(nodes(&d).len(), 3);
        let lines: Vec<_> = d
            .items
            .iter()
            .filter(|i| matches!(i, Item::Line { .. }))
            .collect();
        assert_eq!(lines.len(), 4);
    }

    #[test]
    fn subgraphs_enclose_their_nodes() {
        let d = crate::render("graph TD\nsubgraph one [First]\nA-->B\nend\nB-->C").unwrap();
        let cluster = d
            .items
            .iter()
            .find_map(|i| match i {
                Item::Shape {
                    x,
                    y,
                    w,
                    h,
                    fill: Fill::Cluster,
                    ..
                } => Some((*x, *y, *w, *h)),
                _ => None,
            })
            .unwrap();
        let n = nodes(&d);
        for &(_, x, y, w, h) in &n[..2] {
            assert!(
                x >= cluster.0
                    && y >= cluster.1
                    && x + w <= cluster.0 + cluster.2
                    && y + h <= cluster.1 + cluster.3
            );
        }
        assert!(texts(&d).contains(&"First".to_string()));
    }

    #[test]
    fn labelled_edges_get_room_and_limits_hold() {
        let d = crate::render("graph TD\nA -->|a long label here| B").unwrap();
        assert!(texts(&d).contains(&"a long label here".to_string()));
        let n = nodes(&d);
        assert!(n[1].2 - (n[0].2 + n[0].4) >= crate::LINE_HEIGHT);
        let many: String = (0..1100).map(|i| format!("N{i}\n")).collect();
        assert_eq!(
            crate::render(&format!("graph TD\n{many}"))
                .unwrap_err()
                .kind,
            crate::ErrorKind::TooLarge
        );
    }
}
