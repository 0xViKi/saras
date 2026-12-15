//! Language servers in the workbench: starting and stopping them, the open
//! documents they know, editor hooks (completion, hover, Go to Definition),
//! diagnostics and the Problems list.

use super::*;
use crate::lsp_client::{
    self, from_lsp, path_to_uri, range_from_lsp, uri_to_path, ClientEvent, DocSync, Encoding,
    LspClient, ServerDef,
};
use futures::channel::mpsc::{unbounded, UnboundedReceiver, UnboundedSender};
use futures::StreamExt as _;
use gpui_kit::component::input::{
    CompletionProvider, DefinitionProvider, HoverProvider, Rope, ShowDocumentHandler,
};
use lsp_types::{CompletionContext, CompletionResponse, Diagnostic, DiagnosticSeverity};
use saras_lsp::{resolve_program, LspManager};
use std::rc::Rc;

/// Text is sent to the server this long after the last edit (sooner when
/// a completion, hover or definition needs it).
const SYNC_DELAY: Duration = Duration::from_millis(300);

/// A document's link to its server.
pub(super) struct Attached {
    client: Arc<LspClient>,
    doc: Arc<DocSync>,
    sync_task: Option<Task<()>>,
}

pub(super) struct LspState {
    manager: Arc<LspManager>,
    clients: Vec<Arc<LspClient>>,
    /// Servers between start and the end of `initialize`.
    starting: Vec<(String, PathBuf)>,
    next_key: usize,
    events: UnboundedSender<(usize, ClientEvent)>,
    /// Diagnostics by file, as the server sent them, with its encoding.
    diagnostics: HashMap<PathBuf, (Encoding, Vec<Diagnostic>)>,
    _events_task: Option<Task<()>>,
}

impl LspState {
    pub(super) fn new() -> (Self, UnboundedReceiver<(usize, ClientEvent)>) {
        let (tx, rx) = unbounded();
        (
            Self {
                manager: Arc::new(LspManager::new()),
                clients: Vec::new(),
                starting: Vec::new(),
                next_key: 1,
                events: tx,
                diagnostics: HashMap::new(),
                _events_task: None,
            },
            rx,
        )
    }
}

/// One row of the Problems list.
#[derive(Clone)]
pub(super) struct Problem {
    pub(super) path: PathBuf,
    line: u32,
    character: u32,
    encoding: Encoding,
    severity: DiagnosticSeverity,
    message: String,
}

// ---- editor hooks ----

struct Provider {
    client: Arc<LspClient>,
    doc: Arc<DocSync>,
    triggers: Vec<String>,
}

impl CompletionProvider for Provider {
    fn completions(
        &self,
        text: &Rope,
        offset: usize,
        trigger: CompletionContext,
        _: &mut Window,
        cx: &mut App,
    ) -> Task<anyhow::Result<CompletionResponse>> {
        let f = self.client.clone().completion(
            self.doc.clone(),
            text.clone(),
            offset,
            trigger.trigger_character,
        );
        cx.background_spawn(async move { f.await.map_err(anyhow::Error::msg) })
    }

    fn is_completion_trigger(&self, _: usize, new_text: &str, _: &mut App) -> bool {
        let Some(c) = new_text.chars().last() else {
            return false;
        };
        c.is_alphanumeric() || c == '_' || self.triggers.iter().any(|t| t.ends_with(c))
    }
}

impl HoverProvider for Provider {
    fn hover(
        &self,
        text: &Rope,
        offset: usize,
        _: &mut Window,
        cx: &mut App,
    ) -> Task<anyhow::Result<Option<lsp_types::Hover>>> {
        let f = self
            .client
            .clone()
            .hover(self.doc.clone(), text.clone(), offset);
        cx.background_spawn(async move { f.await.map_err(anyhow::Error::msg) })
    }
}

impl DefinitionProvider for Provider {
    fn definitions(
        &self,
        text: &Rope,
        offset: usize,
        _: &mut Window,
        cx: &mut App,
    ) -> Task<anyhow::Result<Vec<lsp_types::LocationLink>>> {
        let f = self
            .client
            .clone()
            .definition(self.doc.clone(), text.clone(), offset);
        cx.background_spawn(async move { f.await.map_err(anyhow::Error::msg) })
    }
}

fn severity_rank(s: DiagnosticSeverity) -> u8 {
    match s {
        DiagnosticSeverity::ERROR => 0,
        DiagnosticSeverity::WARNING => 1,
        DiagnosticSeverity::INFORMATION => 2,
        _ => 3,
    }
}

/// Error and warning counts.
fn counts(items: &[Diagnostic]) -> (usize, usize) {
    let e = items
        .iter()
        .filter(|d| d.severity == Some(DiagnosticSeverity::ERROR))
        .count();
    let w = items
        .iter()
        .filter(|d| d.severity == Some(DiagnosticSeverity::WARNING))
        .count();
    (e, w)
}

impl Workbench {
    pub(super) fn start_lsp_events(
        &mut self,
        mut rx: UnboundedReceiver<(usize, ClientEvent)>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.lsp._events_task = Some(cx.spawn_in(window, async move |this, cx| {
            while let Some((key, ev)) = rx.next().await {
                if this
                    .update_in(cx, |this, window, cx| {
                        this.on_lsp_event(key, ev, window, cx)
                    })
                    .is_err()
                {
                    break;
                }
            }
        }));
    }

    fn on_lsp_event(
        &mut self,
        key: usize,
        ev: ClientEvent,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.lsp.clients.iter().find(|c| c.key == key).cloned() else {
            return;
        };
        match ev {
            ClientEvent::Diagnostics { path, items } => {
                let enc = client.encoding();
                if items.is_empty() {
                    self.lsp.diagnostics.remove(&path);
                } else {
                    self.lsp.diagnostics.insert(path.clone(), (enc, items));
                }
                self.show_diagnostics(&path, cx);
            }
            ClientEvent::Message(m) => self.flash(m),
            ClientEvent::Exited(why) => {
                self.lsp.clients.retain(|c| c.key != key);
                self.detach_client(key, cx);
                self.flash(match why {
                    Some(w) => format!("{} stopped: {w}", client.def.name),
                    None => format!("{} stopped.", client.def.name),
                });
            }
        }
        cx.notify();
    }

    /// Put the stored diagnostics for `path` into its editor.
    fn show_diagnostics(&mut self, path: &Path, cx: &mut Context<Self>) {
        let stored = self.lsp.diagnostics.get(path).cloned();
        for doc in &self.docs {
            if doc.path.as_deref() != Some(path) {
                continue;
            }
            let Body::Text(t) = &doc.body else { continue };
            let stored = stored.clone();
            t.editor.update(cx, |e, cx| {
                let text = e.text().clone();
                let Some(set) = e.diagnostics_mut() else {
                    return;
                };
                set.reset(&text);
                if let Some((enc, items)) = stored {
                    set.extend(items.into_iter().map(|mut d| {
                        d.range = range_from_lsp(&text, d.range, enc);
                        d
                    }));
                }
                cx.notify();
            });
        }
    }

    /// Errors and warnings in the active document, for the status bar.
    pub(super) fn active_problem_counts(&self) -> Option<(usize, usize)> {
        let path = self
            .active
            .and_then(|ix| self.docs.get(ix))?
            .path
            .as_ref()?;
        self.lsp.diagnostics.get(path).map(|(_, d)| counts(d))
    }

    /// The running server's name for the active document.
    pub(super) fn active_server_name(&self) -> Option<String> {
        let t = self.active_text()?;
        t.lsp.as_ref().map(|a| a.client.def.name.clone())
    }

    fn root_for(&self, path: &Path) -> PathBuf {
        match &self.explorer {
            Some(e) if path.starts_with(&e.root) => e.root.clone(),
            _ => path.parent().map(Path::to_path_buf).unwrap_or_default(),
        }
    }

    fn defs(&self) -> Vec<ServerDef> {
        lsp_client::resolve_servers(&self.settings.lsp_servers)
    }

    pub(super) fn lsp_start(&mut self, _: &LspStart, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.active else {
            self.flash("Open a file first.".into());
            cx.notify();
            return;
        };
        self.start_server_for(ix, true, window, cx);
    }

    /// Start the server for document `ix`. With `report`, say why not.
    fn start_server_for(
        &mut self,
        ix: usize,
        report: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let doc = &self.docs[ix];
        let (Some(path), Body::Text(t)) = (doc.path.clone(), &doc.body) else {
            if report {
                self.flash("A language server needs a saved text file.".into());
                cx.notify();
            }
            return;
        };
        let language = t.language;
        let root = self.root_for(&path);
        let defs = self.defs();
        let candidates = lsp_client::servers_for(&defs, language);
        if candidates.is_empty() {
            if report {
                self.flash(format!(
                    "No language server is set up for {}. Add one in lspServers.",
                    document::language_label(language)
                ));
                cx.notify();
            }
            return;
        }
        let running = self
            .lsp
            .clients
            .iter()
            .any(|c| c.root == root && c.def.languages.iter().any(|l| l == language));
        let starting = self
            .lsp
            .starting
            .iter()
            .any(|(id, r)| r == &root && candidates.iter().any(|d| &d.id == id));
        if running || starting {
            if report {
                self.flash("The language server is already running.".into());
                cx.notify();
            }
            return;
        }
        let Some((def, program)) = candidates
            .iter()
            .find_map(|d| resolve_program(&d.command).map(|p| ((*d).clone(), p)))
        else {
            if report {
                let d = candidates[0];
                let hint = d
                    .install
                    .map(|i| format!(" Install it: {i}"))
                    .unwrap_or_default();
                self.flash(format!("{} was not found ({}).{hint}", d.name, d.command));
                cx.notify();
            }
            return;
        };
        let key = self.lsp.next_key;
        self.lsp.next_key += 1;
        let client = match LspClient::start(
            self.lsp.manager.clone(),
            def.clone(),
            &program,
            root.clone(),
            key,
            self.lsp.events.clone(),
        ) {
            Ok(c) => c,
            Err(e) => {
                self.flash(format!("Could not start {}: {e}", def.name));
                cx.notify();
                return;
            }
        };
        self.lsp.starting.push((def.id.clone(), root.clone()));
        self.flash(format!("Starting {}…", def.name));
        cx.notify();
        cx.spawn_in(window, async move |this, cx| {
            let r = client.initialize().await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.lsp
                    .starting
                    .retain(|(id, r)| !(id == &def.id && r == &root));
                match r {
                    Ok(()) => {
                        this.lsp.clients.push(client.clone());
                        this.flash(format!("{} is running.", def.name));
                        for ix in 0..this.docs.len() {
                            this.attach(ix, window, cx);
                        }
                    }
                    Err(e) => {
                        client.stop();
                        this.flash(format!("{} did not start: {e}", def.name));
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn lsp_stop(&mut self, _: &LspStop, _: &mut Window, cx: &mut Context<Self>) {
        if self.lsp.clients.is_empty() {
            self.flash("No language server is running.".into());
        } else {
            self.stop_language_servers(cx);
            self.flash("Language servers stopped.".into());
        }
        cx.notify();
    }

    pub(super) fn stop_language_servers(&mut self, cx: &mut Context<Self>) {
        for c in std::mem::take(&mut self.lsp.clients) {
            self.detach_client(c.key, cx);
            c.stop();
        }
    }

    /// Kill every server at once (window closing).
    pub(super) fn kill_language_servers(&mut self) {
        self.lsp.manager.kill_all();
    }

    /// Link document `ix` to a running server for its language, if any.
    /// With `lspAutoStart`, starts one.
    pub(super) fn attach(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(doc) = self.docs.get(ix) else { return };
        let (Some(path), Body::Text(t)) = (doc.path.clone(), &doc.body) else {
            return;
        };
        if let Some(a) = &t.lsp {
            if a.doc.path == path {
                return;
            }
        }
        let language = t.language;
        let root = self.root_for(&path);
        let client = self
            .lsp
            .clients
            .iter()
            .find(|c| c.root == root && c.def.languages.iter().any(|l| l == language))
            .cloned();
        let Some(client) = client else {
            if self.settings.lsp_auto_start {
                self.start_server_for(ix, false, window, cx);
            }
            return;
        };
        let Some(uri) = path_to_uri(&path) else {
            return;
        };
        // Save As moved the file: the server forgets the old path first.
        self.detach(ix, cx);
        let Body::Text(t) = &mut self.docs[ix].body else {
            return;
        };
        let doc = Arc::new(DocSync::new(uri, path.clone()));
        let text = t.editor.read(cx).text().clone();
        client.did_open(&doc, language, &text);
        let provider = Rc::new(Provider {
            client: client.clone(),
            doc: doc.clone(),
            triggers: client.completion_triggers(),
        });
        let weak = cx.entity().downgrade();
        let this_uri = doc.uri.clone();
        let enc = client.encoding();
        let show: ShowDocumentHandler = Rc::new(move |params, window, cx| {
            if params.uri == this_uri {
                return false;
            }
            let Some(path) = uri_to_path(&params.uri) else {
                return false;
            };
            let selection = params.selection.map(|r| r.start);
            let weak = weak.clone();
            // The editor is being updated; open the other file afterwards.
            window.defer(cx, move |window, cx| {
                let _ = weak.update(cx, |this, cx| {
                    this.open_at(&path, selection, enc, window, cx);
                });
            });
            true
        });
        let (completion, hover, definition) = (
            client.has_completion(),
            client.has_hover(),
            client.has_definition(),
        );
        t.editor.update(cx, |e, _| {
            let lsp = e.lsp_mut();
            if completion {
                lsp.completion_provider = Some(provider.clone());
            }
            if hover {
                lsp.hover_provider = Some(provider.clone());
            }
            if definition {
                lsp.definition_provider = Some(provider.clone());
                lsp.show_document = Some(show);
            }
        });
        t.lsp = Some(Attached {
            client,
            doc,
            sync_task: None,
        });
        self.show_diagnostics(&path, cx);
    }

    /// Unlink document `ix` from its server.
    pub(super) fn detach(&mut self, ix: usize, cx: &mut Context<Self>) {
        let Some(Body::Text(t)) = self.docs.get_mut(ix).map(|d| &mut d.body) else {
            return;
        };
        let Some(a) = t.lsp.take() else { return };
        a.client.did_close(&a.doc);
        t.editor.update(cx, |e, cx| {
            let lsp = e.lsp_mut();
            lsp.completion_provider = None;
            lsp.hover_provider = None;
            lsp.definition_provider = None;
            lsp.show_document = None;
            let text = e.text().clone();
            if let Some(set) = e.diagnostics_mut() {
                set.reset(&text);
            }
            cx.notify();
        });
    }

    fn detach_client(&mut self, key: usize, cx: &mut Context<Self>) {
        for ix in 0..self.docs.len() {
            let linked = matches!(&self.docs[ix].body,
                Body::Text(t) if t.lsp.as_ref().is_some_and(|a| a.client.key == key));
            if linked {
                self.detach(ix, cx);
            }
        }
        // Diagnostics from a stopped server are stale.
        let open: Vec<PathBuf> = self.docs.iter().filter_map(|d| d.path.clone()).collect();
        self.lsp.diagnostics.clear();
        for p in open {
            self.show_diagnostics(&p, cx);
        }
    }

    /// After an edit: send the text to the server a little later.
    pub(super) fn lsp_edited(&mut self, ix: usize, cx: &mut Context<Self>) {
        let Some(Body::Text(t)) = self.docs.get_mut(ix).map(|d| &mut d.body) else {
            return;
        };
        let Some(a) = &mut t.lsp else { return };
        a.doc.touch();
        let (client, doc, editor) = (a.client.clone(), a.doc.clone(), t.editor.clone());
        a.sync_task = Some(cx.spawn(async move |_, cx| {
            cx.background_executor().timer(SYNC_DELAY).await;
            cx.update(|cx| {
                let text = editor.read(cx).text().clone();
                client.sync(&doc, &text);
            });
        }));
    }

    pub(super) fn lsp_saved(&mut self, ix: usize, cx: &mut Context<Self>) {
        let Some(Body::Text(t)) = self.docs.get(ix).map(|d| &d.body) else {
            return;
        };
        if let Some(a) = &t.lsp {
            let text = t.editor.read(cx).text().clone();
            a.client.sync(&a.doc, &text);
            a.client.did_save(&a.doc);
        }
    }

    /// Open `path` and put the cursor at a server position.
    fn open_at(
        &mut self,
        path: &Path,
        pos: Option<Position>,
        enc: Encoding,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.open_path(path, window, cx) {
            return;
        }
        let Some(pos) = pos else { return };
        if let Some(t) = self.active_text() {
            let editor = t.editor.clone();
            editor.update(cx, |e, cx| {
                let p = from_lsp(e.text(), pos, enc);
                e.set_cursor_position(p, window, cx);
            });
        }
    }

    // -- Problems --

    pub(super) fn problems(&self) -> Vec<Problem> {
        let mut out: Vec<Problem> = self
            .lsp
            .diagnostics
            .iter()
            .flat_map(|(path, (enc, items))| {
                items.iter().map(|d| Problem {
                    path: path.clone(),
                    line: d.range.start.line,
                    character: d.range.start.character,
                    encoding: *enc,
                    severity: d.severity.unwrap_or(DiagnosticSeverity::INFORMATION),
                    message: d.message.lines().next().unwrap_or("").to_string(),
                })
            })
            .collect();
        out.sort_by(|a, b| {
            (severity_rank(a.severity), &a.path, a.line).cmp(&(
                severity_rank(b.severity),
                &b.path,
                b.line,
            ))
        });
        out
    }

    pub(super) fn show_problems(
        &mut self,
        _: &ShowProblems,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let items = self.problems();
        if items.is_empty() {
            self.flash(if self.lsp.clients.is_empty() {
                "No problems. (No language server is running: use Language Server: Start.)".into()
            } else {
                "No problems.".into()
            });
            cx.notify();
            return;
        }
        let state = cx.new(|cx| CommandState::new(window, cx));
        state.update(cx, |s, cx| s.focus(window, cx));
        self.overlay = Some(Overlay::Problems { state, items });
        cx.notify();
    }

    pub(super) fn open_problem(&mut self, p: Problem, window: &mut Window, cx: &mut Context<Self>) {
        let pos = Position::new(p.line, p.character);
        self.open_at(&p.path, Some(pos), p.encoding, window, cx);
    }
}

pub(super) fn problem_row(p: &Problem, root: Option<&Path>) -> CommandItem {
    let icon = match p.severity {
        DiagnosticSeverity::ERROR => "✖",
        DiagnosticSeverity::WARNING => "⚠",
        _ => "ℹ",
    };
    let file = root
        .and_then(|r| p.path.strip_prefix(r).ok())
        .unwrap_or(&p.path)
        .display()
        .to_string();
    let label = format!("{icon} {}", p.message);
    let place = format!("{file}:{}", p.line + 1);
    CommandItem::new()
        .label(format!("{label} {place}"))
        .child(move |_, cx| {
            let muted = cx.theme().muted_foreground;
            div()
                .w_full()
                .flex()
                .justify_between()
                .gap_4()
                .child(
                    div()
                        .min_w_0()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .child(label.clone()),
                )
                .child(
                    div()
                        .flex_none()
                        .text_xs()
                        .text_color(muted)
                        .child(place.clone()),
                )
        })
}

/// One problem as a line of text ("src/a.rs:3:5: error: message").
pub(super) fn problem_line(p: &Problem, path: &str) -> String {
    let severity = if p.severity == DiagnosticSeverity::ERROR {
        "error"
    } else if p.severity == DiagnosticSeverity::WARNING {
        "warning"
    } else if p.severity == DiagnosticSeverity::INFORMATION {
        "info"
    } else {
        "hint"
    };
    format!(
        "{path}:{}:{}: {severity}: {}",
        p.line + 1,
        p.character + 1,
        p.message
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    // `gpui_kit::*` brings GPUI's own `test` attribute into scope.
    use core::prelude::v1::test;

    #[test]
    fn counts_errors_and_warnings() {
        let d = |s| Diagnostic {
            severity: Some(s),
            ..Diagnostic::default()
        };
        let items = [
            d(DiagnosticSeverity::ERROR),
            d(DiagnosticSeverity::WARNING),
            d(DiagnosticSeverity::WARNING),
            d(DiagnosticSeverity::HINT),
        ];
        assert_eq!(counts(&items), (1, 2));
    }
}
