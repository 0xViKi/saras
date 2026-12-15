//! Markdown to a small block model for the native preview.
//!
//! CommonMark plus tables, task lists and strikethrough (pulldown-cmark).
//! Nothing in a document can make the preview do something: links are
//! shown but are not followed, images are never loaded (their alt text is
//! shown), and raw HTML is shown as text. Mermaid code blocks are drawn
//! with `saras-diagram`.

use pulldown_cmark::{Alignment, CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use saras_diagram::{DiagramError, Drawing};
use std::sync::Arc;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Style {
    pub bold: bool,
    pub italic: bool,
    pub code: bool,
    pub strike: bool,
    pub link: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Span {
    pub text: String,
    pub style: Style,
}

/// Text with styles; consecutive spans with the same style are merged.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Inline(pub Vec<Span>);

impl Inline {
    fn push(&mut self, text: &str, style: Style) {
        if text.is_empty() {
            return;
        }
        match self.0.last_mut() {
            Some(last) if last.style == style => last.text.push_str(text),
            _ => self.0.push(Span {
                text: text.to_string(),
                style,
            }),
        }
    }

    #[cfg(test)]
    pub fn plain(&self) -> String {
        self.0.iter().map(|s| s.text.as_str()).collect()
    }
}

#[derive(Debug, Clone)]
pub enum Diagram {
    Drawn(Arc<Drawing>),
    Failed(DiagramError),
}

#[derive(Debug, Clone)]
pub struct ListItem {
    /// `Some(checked)` for a task list item.
    pub task: Option<bool>,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Align {
    Left,
    Centre,
    Right,
}

#[derive(Debug, Clone)]
pub enum Block {
    Heading(u8, Inline),
    Paragraph(Inline),
    Code {
        language: String,
        text: String,
    },
    Diagram {
        source: String,
        diagram: Diagram,
    },
    Quote(Vec<Block>),
    List {
        start: Option<u64>,
        items: Vec<ListItem>,
    },
    Table {
        align: Vec<Align>,
        head: Vec<Inline>,
        rows: Vec<Vec<Inline>>,
    },
    Rule,
    /// Raw HTML, shown as text.
    Html(String),
}

/// Where a block's content goes while it is open.
enum Open {
    Root(Vec<Block>),
    Quote(Vec<Block>),
    List {
        start: Option<u64>,
        items: Vec<ListItem>,
    },
    Item {
        task: Option<bool>,
        blocks: Vec<Block>,
        /// Text of a tight list item, which has no paragraph.
        inline: Inline,
    },
    Heading(u8, Inline),
    Paragraph(Inline),
    Code {
        language: String,
        text: String,
    },
    Html(String),
    Table {
        align: Vec<Align>,
        head: Vec<Inline>,
        rows: Vec<Vec<Inline>>,
        in_head: bool,
    },
    Row(Vec<Inline>),
    Cell(Inline),
}

fn level(l: HeadingLevel) -> u8 {
    match l {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn is_mermaid(language: &str) -> bool {
    language
        .split(|c: char| c.is_whitespace() || c == ',' || c == '{')
        .next()
        .is_some_and(|l| l.eq_ignore_ascii_case("mermaid"))
}

/// Draw a Mermaid source for the preview.
pub fn diagram(source: &str) -> Diagram {
    match saras_diagram::render(source) {
        Ok(d) => Diagram::Drawn(Arc::new(d)),
        Err(e) => Diagram::Failed(e),
    }
}

struct Builder {
    stack: Vec<Open>,
    style: Style,
    /// Depth inside an image: its text is the alt text.
    image: usize,
}

impl Builder {
    fn add_block(&mut self, b: Block) {
        match self.stack.last_mut() {
            Some(Open::Root(v)) | Some(Open::Quote(v)) => v.push(b),
            Some(Open::Item { blocks, inline, .. }) => {
                if !inline.0.is_empty() {
                    blocks.push(Block::Paragraph(std::mem::take(inline)));
                }
                blocks.push(b);
            }
            _ => {}
        }
    }

    fn inline(&mut self) -> Option<&mut Inline> {
        match self.stack.last_mut()? {
            Open::Heading(_, i) | Open::Paragraph(i) | Open::Cell(i) => Some(i),
            Open::Item { inline, .. } => Some(inline),
            _ => None,
        }
    }

    fn text(&mut self, t: &str) {
        match self.stack.last_mut() {
            Some(Open::Code { text, .. }) | Some(Open::Html(text)) => {
                text.push_str(t);
                return;
            }
            _ => {}
        }
        let mut style = self.style;
        if self.image > 0 {
            style.italic = true;
        }
        if let Some(i) = self.inline() {
            i.push(t, style);
        }
    }

    fn start(&mut self, tag: Tag) {
        let open = match tag {
            Tag::Paragraph => Open::Paragraph(Inline::default()),
            Tag::Heading { level: l, .. } => Open::Heading(level(l), Inline::default()),
            Tag::BlockQuote(_) => Open::Quote(Vec::new()),
            Tag::CodeBlock(kind) => Open::Code {
                language: match kind {
                    CodeBlockKind::Fenced(l) => l.trim().to_string(),
                    CodeBlockKind::Indented => String::new(),
                },
                text: String::new(),
            },
            Tag::HtmlBlock => Open::Html(String::new()),
            Tag::List(start) => Open::List {
                start,
                items: Vec::new(),
            },
            Tag::Item => Open::Item {
                task: None,
                blocks: Vec::new(),
                inline: Inline::default(),
            },
            Tag::Table(al) => Open::Table {
                align: al
                    .iter()
                    .map(|a| match a {
                        Alignment::Center => Align::Centre,
                        Alignment::Right => Align::Right,
                        _ => Align::Left,
                    })
                    .collect(),
                head: Vec::new(),
                rows: Vec::new(),
                in_head: false,
            },
            Tag::TableHead => {
                if let Some(Open::Table { in_head, .. }) = self.stack.last_mut() {
                    *in_head = true;
                }
                Open::Row(Vec::new())
            }
            Tag::TableRow => Open::Row(Vec::new()),
            Tag::TableCell => Open::Cell(Inline::default()),
            Tag::Emphasis => {
                self.style.italic = true;
                return;
            }
            Tag::Strong => {
                self.style.bold = true;
                return;
            }
            Tag::Strikethrough => {
                self.style.strike = true;
                return;
            }
            Tag::Link { .. } => {
                self.style.link = true;
                return;
            }
            Tag::Image { .. } => {
                self.image += 1;
                if self.image == 1 {
                    self.text("[image: ");
                }
                return;
            }
            _ => return,
        };
        self.stack.push(open);
    }

    fn end(&mut self, tag: TagEnd) {
        match tag {
            TagEnd::Emphasis => self.style.italic = false,
            TagEnd::Strong => self.style.bold = false,
            TagEnd::Strikethrough => self.style.strike = false,
            TagEnd::Link => self.style.link = false,
            TagEnd::Image => {
                if self.image == 1 {
                    self.text("]");
                }
                self.image = self.image.saturating_sub(1);
            }
            TagEnd::Paragraph
            | TagEnd::Heading(_)
            | TagEnd::BlockQuote(_)
            | TagEnd::CodeBlock
            | TagEnd::HtmlBlock
            | TagEnd::List(_)
            | TagEnd::Item
            | TagEnd::Table
            | TagEnd::TableHead
            | TagEnd::TableRow
            | TagEnd::TableCell => self.close(),
            _ => {}
        }
    }

    fn close(&mut self) {
        let Some(open) = self.stack.pop() else {
            return;
        };
        match open {
            Open::Root(_) => {}
            Open::Paragraph(i) => self.add_block(Block::Paragraph(i)),
            Open::Heading(l, i) => self.add_block(Block::Heading(l, i)),
            Open::Quote(v) => self.add_block(Block::Quote(v)),
            Open::Code { language, text } => {
                let b = if is_mermaid(&language) {
                    Block::Diagram {
                        diagram: diagram(&text),
                        source: text,
                    }
                } else {
                    Block::Code {
                        language,
                        text: text.strip_suffix('\n').unwrap_or(&text).to_string(),
                    }
                };
                self.add_block(b);
            }
            Open::Html(t) => self.add_block(Block::Html(t.trim_end().to_string())),
            Open::List { start, items } => self.add_block(Block::List { start, items }),
            Open::Item {
                task,
                mut blocks,
                inline,
            } => {
                if !inline.0.is_empty() {
                    blocks.push(Block::Paragraph(inline));
                }
                if let Some(Open::List { items, .. }) = self.stack.last_mut() {
                    items.push(ListItem { task, blocks });
                }
            }
            Open::Table {
                align, head, rows, ..
            } => self.add_block(Block::Table { align, head, rows }),
            Open::Row(cells) => {
                if let Some(Open::Table {
                    head,
                    rows,
                    in_head,
                    ..
                }) = self.stack.last_mut()
                {
                    if *in_head {
                        *head = cells;
                        *in_head = false;
                    } else {
                        rows.push(cells);
                    }
                }
            }
            Open::Cell(i) => {
                if let Some(Open::Row(cells)) = self.stack.last_mut() {
                    cells.push(i);
                }
            }
        }
    }
}

/// Parse a Markdown document.
pub fn parse(source: &str) -> Vec<Block> {
    let opts = Options::ENABLE_TABLES
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS;
    let mut b = Builder {
        stack: vec![Open::Root(Vec::new())],
        style: Style::default(),
        image: 0,
    };
    let mut in_metadata = false;
    for ev in Parser::new_ext(source, opts) {
        match ev {
            Event::Start(Tag::MetadataBlock(_)) => in_metadata = true,
            Event::End(TagEnd::MetadataBlock(_)) => in_metadata = false,
            _ if in_metadata => {}
            Event::Start(t) => b.start(t),
            Event::End(t) => b.end(t),
            Event::Text(t) => b.text(&t),
            Event::Code(t) => {
                let s = b.style;
                b.style.code = true;
                b.text(&t);
                b.style = s;
            }
            Event::Html(t) => {
                if matches!(b.stack.last(), Some(Open::Html(_))) {
                    b.text(&t);
                } else {
                    b.add_block(Block::Html(t.trim_end().to_string()));
                }
            }
            Event::InlineHtml(t) => {
                let s = b.style;
                b.style.code = true;
                b.text(&t);
                b.style = s;
            }
            Event::SoftBreak => b.text(" "),
            Event::HardBreak => b.text("\n"),
            Event::Rule => b.add_block(Block::Rule),
            Event::TaskListMarker(done) => {
                if let Some(Open::Item { task, .. }) = b.stack.last_mut() {
                    *task = Some(done);
                }
            }
            Event::FootnoteReference(t) => b.text(&format!("[{t}]")),
            _ => {}
        }
    }
    while b.stack.len() > 1 {
        b.close();
    }
    match b.stack.pop() {
        Some(Open::Root(v)) => v,
        _ => Vec::new(),
    }
}

/// Mermaid sources in a document, in order (for export).
pub fn diagrams(blocks: &[Block]) -> Vec<(&str, &Diagram)> {
    let mut out = Vec::new();
    fn walk<'a>(blocks: &'a [Block], out: &mut Vec<(&'a str, &'a Diagram)>) {
        for b in blocks {
            match b {
                Block::Diagram { source, diagram } => out.push((source, diagram)),
                Block::Quote(v) => walk(v, out),
                Block::List { items, .. } => {
                    for i in items {
                        walk(&i.blocks, out);
                    }
                }
                _ => {}
            }
        }
    }
    walk(blocks, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::prelude::v1::test;

    #[test]
    fn blocks_and_styles() {
        let doc = "# Title\n\nSome **bold** and *it* and `code` and [a link](http://x).\n\n> quote\n\n---\n\n```rust\nfn main() {}\n```\n";
        let b = parse(doc);
        assert!(matches!(&b[0], Block::Heading(1, i) if i.plain() == "Title"));
        let Block::Paragraph(p) = &b[1] else { panic!() };
        assert_eq!(p.plain(), "Some bold and it and code and a link.");
        assert!(p.0.iter().any(|s| s.style.bold && s.text == "bold"));
        assert!(p.0.iter().any(|s| s.style.code && s.text == "code"));
        assert!(p.0.iter().any(|s| s.style.link && s.text == "a link"));
        assert!(matches!(&b[2], Block::Quote(v) if v.len() == 1));
        assert!(matches!(&b[3], Block::Rule));
        assert!(
            matches!(&b[4], Block::Code { language, text } if language == "rust" && text == "fn main() {}")
        );
    }

    #[test]
    fn lists_tasks_and_tables() {
        let doc = "- [x] done\n- [ ] todo\n  - nested\n\n3. three\n4. four\n\n| a | b |\n|:-|-:|\n| 1 | 2 |\n";
        let b = parse(doc);
        let Block::List { start: None, items } = &b[0] else {
            panic!("{b:?}")
        };
        assert_eq!(items[0].task, Some(true));
        assert_eq!(items[1].task, Some(false));
        assert!(items[1]
            .blocks
            .iter()
            .any(|x| matches!(x, Block::List { .. })));
        assert!(matches!(&b[1], Block::List { start: Some(3), items } if items.len() == 2));
        let Block::Table { align, head, rows } = &b[2] else {
            panic!()
        };
        assert_eq!(align, &vec![Align::Left, Align::Right]);
        assert_eq!(head[1].plain(), "b");
        assert_eq!(rows[0][0].plain(), "1");
    }

    #[test]
    fn mermaid_blocks_are_drawn_and_nothing_is_active() {
        let doc = "```mermaid\ngraph TD\nA-->B\n```\n\n```mermaid\npie\n\"a\": 1\n```\n\n![logo](http://example.com/x.png)\n\n<script>alert(1)</script>\n";
        let b = parse(doc);
        assert!(matches!(
            &b[0],
            Block::Diagram {
                diagram: Diagram::Drawn(_),
                ..
            }
        ));
        assert!(matches!(
            &b[1],
            Block::Diagram {
                diagram: Diagram::Failed(_),
                ..
            }
        ));
        let Block::Paragraph(p) = &b[2] else { panic!() };
        assert_eq!(p.plain(), "[image: logo]");
        assert!(matches!(&b[3], Block::Html(t) if t.contains("<script>")));
        assert_eq!(diagrams(&b).len(), 2);
    }

    #[test]
    fn front_matter_is_hidden() {
        let b = parse("---\ntitle: x\n---\n\nbody\n");
        assert_eq!(b.len(), 1);
        assert!(matches!(&b[0], Block::Paragraph(p) if p.plain() == "body"));
    }
}

#[cfg(test)]
mod speed {
    use super::*;
    use core::prelude::v1::test;

    /// `cargo test --release -- --ignored --nocapture markdown_speed`
    #[test]
    #[ignore]
    fn markdown_speed() {
        let unit = "## Heading\n\nSome **bold** text with `code` and a [link](x).\n\n- item one\n- [ ] task\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```rust\nfn main() {}\n```\n\n```mermaid\ngraph TD\nA-->B\nB-->C\n```\n\n";
        let doc = unit.repeat(1_000_000 / unit.len());
        let t = std::time::Instant::now();
        let blocks = parse(&doc);
        eprintln!(
            "markdown: {} KB, {} blocks, {} diagrams in {:?}",
            doc.len() / 1024,
            blocks.len(),
            diagrams(&blocks).len(),
            t.elapsed()
        );
    }
}
