//! A language server client over saras-lsp (process and message framing).
//!
//! Rules (SECURITY.md, "Running programs"):
//! - A server starts only when the user starts one, or when `lspAutoStart`
//!   is on. Its program is a name on PATH or an absolute path.
//! - At most 16 servers run (saras-lsp); messages over 64 MB are refused.
//! - `workspace/applyEdit` is refused: a server never changes text on its
//!   own. Every server is stopped when the window closes.
//!
//! Positions: the editor counts columns in characters. The client asks
//! for UTF-32 positions (the same thing) and converts from UTF-16 when the
//! server only speaks that.

use futures::channel::{mpsc::UnboundedSender, oneshot};
use gpui_kit::component::input::{Position, RopeExt};
use lsp_types::{
    CompletionResponse, CompletionTextEdit, Diagnostic, GotoDefinitionResponse, Hover,
    LocationLink, Range, ServerCapabilities, TextEdit, Uri,
};
use ropey::Rope;
use saras_lsp::{LspEvent, LspManager};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicI32, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

// ---- server definitions ----

/// A user entry in the `lspServers` setting. Every field is optional: an
/// entry with the id of a built-in server changes only what it names.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerSetting {
    pub name: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    /// Saras language names (`rust`, `python`, `typescript`, ...).
    pub languages: Option<Vec<String>>,
    /// `false` removes a built-in server.
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ServerDef {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub languages: Vec<String>,
    /// How to install it, for the "not found" message.
    pub install: Option<&'static str>,
}

fn def(
    id: &str,
    name: &str,
    command: &str,
    args: &[&str],
    languages: &[&str],
    install: Option<&'static str>,
) -> ServerDef {
    ServerDef {
        id: id.into(),
        name: name.into(),
        command: command.into(),
        args: args.iter().map(|s| s.to_string()).collect(),
        languages: languages.iter().map(|s| s.to_string()).collect(),
        install,
    }
}

/// Well-known servers. Saras does not install them; one is used when its
/// program is found.
pub fn builtin_servers() -> Vec<ServerDef> {
    vec![
        def(
            "rust-analyzer",
            "rust-analyzer",
            "rust-analyzer",
            &[],
            &["rust"],
            Some("rustup component add rust-analyzer"),
        ),
        def(
            "typescript",
            "TypeScript Language Server",
            "typescript-language-server",
            &["--stdio"],
            &["typescript", "tsx", "javascript"],
            Some("npm install -g typescript-language-server typescript"),
        ),
        def(
            "pyright",
            "Pyright",
            "pyright-langserver",
            &["--stdio"],
            &["python"],
            Some("npm install -g pyright"),
        ),
        def(
            "pylsp",
            "Python LSP Server",
            "pylsp",
            &[],
            &["python"],
            Some("pip install python-lsp-server"),
        ),
        def(
            "gopls",
            "gopls",
            "gopls",
            &[],
            &["go"],
            Some("go install golang.org/x/tools/gopls@latest"),
        ),
        def("clangd", "clangd", "clangd", &[], &["c", "cpp"], None),
        def(
            "json",
            "JSON Language Server",
            "vscode-json-language-server",
            &["--stdio"],
            &["json"],
            Some("npm install -g vscode-langservers-extracted"),
        ),
        def(
            "css",
            "CSS Language Server",
            "vscode-css-language-server",
            &["--stdio"],
            &["css"],
            Some("npm install -g vscode-langservers-extracted"),
        ),
        def(
            "html",
            "HTML Language Server",
            "vscode-html-language-server",
            &["--stdio"],
            &["html"],
            Some("npm install -g vscode-langservers-extracted"),
        ),
        def(
            "bash",
            "Bash Language Server",
            "bash-language-server",
            &["start"],
            &["bash"],
            Some("npm install -g bash-language-server"),
        ),
        def(
            "yaml",
            "YAML Language Server",
            "yaml-language-server",
            &["--stdio"],
            &["yaml"],
            Some("npm install -g yaml-language-server"),
        ),
        def(
            "taplo",
            "Taplo",
            "taplo",
            &["lsp", "stdio"],
            &["toml"],
            Some("cargo install taplo-cli --features lsp"),
        ),
        def(
            "lua",
            "Lua Language Server",
            "lua-language-server",
            &[],
            &["lua"],
            None,
        ),
        def(
            "jdtls",
            "Eclipse JDT Language Server",
            "jdtls",
            &[],
            &["java"],
            None,
        ),
        def(
            "csharp-ls",
            "csharp-ls",
            "csharp-ls",
            &[],
            &["csharp"],
            Some("dotnet tool install --global csharp-ls"),
        ),
    ]
}

/// A command must be a bare program name or an absolute path.
pub fn check_command(command: &str) -> Result<(), String> {
    if command.trim().is_empty() {
        return Err("the command is empty".into());
    }
    if (command.contains('/') || command.contains('\\')) && !Path::new(command).is_absolute() {
        return Err(format!(
            "{command}: the command must be a program name on PATH or an absolute path"
        ));
    }
    Ok(())
}

/// The built-in servers changed by the user's `lspServers` setting.
pub fn resolve_servers(user: &BTreeMap<String, ServerSetting>) -> Vec<ServerDef> {
    let mut defs = builtin_servers();
    for (id, s) in user {
        if s.enabled == Some(false) {
            defs.retain(|d| &d.id != id);
            continue;
        }
        let base = defs.iter().position(|d| &d.id == id);
        let mut d = match base {
            Some(ix) => defs.remove(ix),
            None => ServerDef {
                id: id.clone(),
                name: id.clone(),
                command: String::new(),
                args: Vec::new(),
                languages: Vec::new(),
                install: None,
            },
        };
        if let Some(v) = &s.name {
            d.name = v.clone();
        }
        if let Some(v) = &s.command {
            d.command = v.clone();
            d.install = None;
        }
        if let Some(v) = &s.args {
            d.args = v.clone();
        }
        if let Some(v) = &s.languages {
            d.languages = v.clone();
        }
        // User entries come first, so they win over built-in ones.
        defs.insert(0, d);
    }
    defs
}

/// The servers for `language`: user entries first, then built-in ones.
pub fn servers_for<'a>(defs: &'a [ServerDef], language: &str) -> Vec<&'a ServerDef> {
    defs.iter()
        .filter(|d| d.languages.iter().any(|l| l == language))
        .collect()
}

/// The LSP language id for a Saras language name.
pub fn language_id(language: &str) -> &str {
    match language {
        "tsx" => "typescriptreact",
        "bash" => "shellscript",
        other => other,
    }
}

// ---- positions and URIs ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Encoding {
    /// Columns are characters, as in the editor.
    Utf32,
    Utf16,
}

/// Editor position (characters) to the server's encoding.
pub fn to_lsp(rope: &Rope, pos: Position, enc: Encoding) -> Position {
    if enc == Encoding::Utf32 || pos.line as usize >= rope.lines_len() {
        return pos;
    }
    let line = rope.slice_line(pos.line as usize);
    let ch = (pos.character as usize).min(line.len_chars());
    let byte = line.char_to_byte_idx(ch);
    Position::new(pos.line, line.byte_to_utf16_idx(byte) as u32)
}

/// Server position to the editor's (characters).
pub fn from_lsp(rope: &Rope, pos: Position, enc: Encoding) -> Position {
    if enc == Encoding::Utf32 || pos.line as usize >= rope.lines_len() {
        return pos;
    }
    let line = rope.slice_line(pos.line as usize);
    let units = (pos.character as usize).min(line.len_utf16());
    let byte = line.utf16_to_byte_idx(units);
    Position::new(pos.line, line.byte_to_char_idx(byte) as u32)
}

pub fn range_from_lsp(rope: &Rope, r: Range, enc: Encoding) -> Range {
    Range::new(from_lsp(rope, r.start, enc), from_lsp(rope, r.end, enc))
}

/// Characters that may stay as they are in a `file://` URI path.
fn uri_safe(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b"-._~/!$&'()*+,;=:@".contains(&b)
}

pub fn path_to_uri(path: &Path) -> Option<Uri> {
    let s = path.to_string_lossy().replace('\\', "/");
    let mut out = String::from("file://");
    if !s.starts_with('/') {
        // A Windows drive path: file:///C:/...
        out.push('/');
    }
    for b in s.bytes() {
        if uri_safe(b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    Uri::from_str(&out).ok()
}

pub fn uri_to_path(uri: &Uri) -> Option<PathBuf> {
    let s = uri.as_str().strip_prefix("file://")?;
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let mut p = String::from_utf8(out).ok()?;
    // "/C:/x" on Windows is "C:/x".
    if cfg!(windows) && p.len() > 2 && p.as_bytes()[0] == b'/' && p.as_bytes()[2] == b':' {
        p.remove(0);
    }
    Some(PathBuf::from(p))
}

// ---- the client ----

pub enum ClientEvent {
    Diagnostics {
        path: PathBuf,
        items: Vec<Diagnostic>,
    },
    /// An error or warning the server wants the user to see.
    Message(String),
    Exited(Option<String>),
}

/// One open document, as the server knows it.
pub struct DocSync {
    pub uri: Uri,
    pub path: PathBuf,
    /// Edits in the editor (increased by the workbench).
    pub edits: AtomicU64,
    /// `edits` when the text was last sent.
    sent: AtomicU64,
    version: AtomicI32,
}

impl DocSync {
    pub fn new(uri: Uri, path: PathBuf) -> Self {
        Self {
            uri,
            path,
            edits: AtomicU64::new(0),
            sent: AtomicU64::new(0),
            version: AtomicI32::new(1),
        }
    }

    pub fn touch(&self) {
        self.edits.fetch_add(1, Ordering::AcqRel);
    }
}

type Reply = oneshot::Sender<Result<Value, String>>;

pub struct LspClient {
    pub def: ServerDef,
    pub root: PathBuf,
    manager: Arc<LspManager>,
    id: OnceLock<u32>,
    next: AtomicI64,
    pending: Mutex<HashMap<i64, Reply>>,
    caps: Mutex<ServerCapabilities>,
    encoding: Mutex<Encoding>,
    events: UnboundedSender<(usize, ClientEvent)>,
    /// Identifies this client in `events`.
    pub key: usize,
}

const STOP_GRACE: Duration = Duration::from_secs(2);

impl LspClient {
    /// Start the server process. Call [`LspClient::initialize`] next.
    pub fn start(
        manager: Arc<LspManager>,
        def: ServerDef,
        program: &Path,
        root: PathBuf,
        key: usize,
        events: UnboundedSender<(usize, ClientEvent)>,
    ) -> Result<Arc<Self>, String> {
        let client = Arc::new(Self {
            def,
            root,
            manager: manager.clone(),
            id: OnceLock::new(),
            next: AtomicI64::new(1),
            pending: Mutex::new(HashMap::new()),
            caps: Mutex::new(ServerCapabilities::default()),
            encoding: Mutex::new(Encoding::Utf16),
            events,
            key,
        });
        let weak = Arc::downgrade(&client);
        let id = manager
            .spawn(program, &client.def.args, &client.root, move |ev| {
                if let Some(c) = weak.upgrade() {
                    c.on_event(ev);
                }
            })
            .map_err(|e| e.to_string())?;
        let _ = client.id.set(id);
        Ok(client)
    }

    pub fn encoding(&self) -> Encoding {
        *self.encoding.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn caps(&self) -> ServerCapabilities {
        self.caps.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn send(&self, msg: &Value) {
        if let Some(id) = self.id.get() {
            let _ = self.manager.send(*id, &msg.to_string());
        }
    }

    pub fn notify(&self, method: &str, params: Value) {
        self.send(&json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    /// Send a request; the answer arrives on the returned channel.
    pub fn request(&self, method: &str, params: Value) -> oneshot::Receiver<Result<Value, String>> {
        let (tx, rx) = oneshot::channel();
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, tx);
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        rx
    }

    fn on_event(&self, ev: LspEvent) {
        match ev {
            LspEvent::Message { message } => {
                if let Ok(v) = serde_json::from_str::<Value>(&message) {
                    self.on_message(v);
                }
            }
            LspEvent::Exit { code, error } => {
                // Unanswered requests fail.
                self.pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clear();
                let why =
                    error.or_else(|| code.filter(|c| *c != 0).map(|c| format!("exit code {c}")));
                let _ = self
                    .events
                    .unbounded_send((self.key, ClientEvent::Exited(why)));
            }
        }
    }

    fn on_message(&self, v: Value) {
        let method = v.get("method").and_then(Value::as_str);
        let id = v.get("id").cloned();
        match (method, id) {
            // A response to one of our requests.
            (None, Some(id)) => {
                let Some(id) = id.as_i64() else { return };
                let tx = self
                    .pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&id);
                if let Some(tx) = tx {
                    let r = match v.get("error") {
                        Some(e) => Err(e
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("request failed")
                            .to_string()),
                        None => Ok(v.get("result").cloned().unwrap_or(Value::Null)),
                    };
                    let _ = tx.send(r);
                }
            }
            // A request from the server.
            (Some(method), Some(id)) => {
                let params = v.get("params").cloned().unwrap_or(Value::Null);
                let result = self.answer(method, &params);
                let reply = match result {
                    Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
                    Err((code, msg)) => json!({
                        "jsonrpc": "2.0", "id": id,
                        "error": { "code": code, "message": msg }
                    }),
                };
                self.send(&reply);
            }
            (Some(method), None) => {
                let params = v.get("params").cloned().unwrap_or(Value::Null);
                self.on_notification(method, params);
            }
            (None, None) => {}
        }
    }

    fn answer(&self, method: &str, params: &Value) -> Result<Value, (i64, String)> {
        match method {
            "workspace/configuration" => {
                let n = params
                    .get("items")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                Ok(Value::Array(vec![Value::Null; n]))
            }
            "client/registerCapability"
            | "client/unregisterCapability"
            | "window/workDoneProgress/create"
            | "window/showMessageRequest" => Ok(Value::Null),
            "workspace/workspaceFolders" => Ok(json!([self.folder()])),
            "workspace/applyEdit" => Ok(json!({
                "applied": false,
                "failureReason": "Saras does not let a language server change text on its own."
            })),
            _ => Err((-32601, format!("{method} is not supported"))),
        }
    }

    fn on_notification(&self, method: &str, params: Value) {
        match method {
            "textDocument/publishDiagnostics" => {
                let Ok(p) = serde_json::from_value::<lsp_types::PublishDiagnosticsParams>(params)
                else {
                    return;
                };
                if let Some(path) = uri_to_path(&p.uri) {
                    let _ = self.events.unbounded_send((
                        self.key,
                        ClientEvent::Diagnostics {
                            path,
                            items: p.diagnostics,
                        },
                    ));
                }
            }
            "window/showMessage" => {
                let kind = params.get("type").and_then(Value::as_i64).unwrap_or(4);
                let msg = params.get("message").and_then(Value::as_str).unwrap_or("");
                // Errors and warnings only; info is noise in a status bar.
                if kind <= 2 && !msg.is_empty() {
                    let _ = self.events.unbounded_send((
                        self.key,
                        ClientEvent::Message(format!("{}: {msg}", self.def.name)),
                    ));
                }
            }
            _ => {}
        }
    }

    fn folder(&self) -> Value {
        let name = self
            .root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        json!({ "uri": path_to_uri(&self.root).map(|u| u.as_str().to_string()), "name": name })
    }

    /// The `initialize` handshake.
    pub async fn initialize(&self) -> Result<(), String> {
        let params = json!({
            "processId": std::process::id(),
            "clientInfo": { "name": "Saras" },
            "rootUri": path_to_uri(&self.root).map(|u| u.as_str().to_string()),
            "workspaceFolders": [self.folder()],
            "capabilities": {
                "general": { "positionEncodings": ["utf-32", "utf-16"] },
                "workspace": {
                    "configuration": true,
                    "workspaceFolders": true,
                    "applyEdit": false
                },
                "textDocument": {
                    "synchronization": { "didSave": true, "dynamicRegistration": false },
                    "completion": {
                        "completionItem": { "snippetSupport": false, "documentationFormat": ["markdown", "plaintext"] },
                        "contextSupport": true
                    },
                    "hover": { "contentFormat": ["markdown", "plaintext"] },
                    "definition": { "linkSupport": true },
                    "publishDiagnostics": { "relatedInformation": false }
                },
                "window": { "workDoneProgress": false, "showMessage": {} }
            }
        });
        let result = self
            .request("initialize", params)
            .await
            .map_err(|_| "the server stopped".to_string())??;
        let caps: ServerCapabilities = result
            .get("capabilities")
            .cloned()
            .and_then(|c| serde_json::from_value(c).ok())
            .unwrap_or_default();
        let enc = match caps.position_encoding.as_ref().map(|e| e.as_str()) {
            Some("utf-32") => Encoding::Utf32,
            _ => Encoding::Utf16,
        };
        *self.encoding.lock().unwrap_or_else(|e| e.into_inner()) = enc;
        *self.caps.lock().unwrap_or_else(|e| e.into_inner()) = caps;
        self.notify("initialized", json!({}));
        Ok(())
    }

    pub fn did_open(&self, doc: &DocSync, language: &str, text: &Rope) {
        doc.sent
            .store(doc.edits.load(Ordering::Acquire), Ordering::Release);
        self.notify(
            "textDocument/didOpen",
            json!({ "textDocument": {
                "uri": doc.uri.as_str(),
                "languageId": language_id(language),
                "version": doc.version.load(Ordering::Acquire),
                "text": text.to_string(),
            }}),
        );
    }

    /// Send the text if it changed since it was last sent.
    pub fn sync(&self, doc: &DocSync, text: &Rope) {
        let edits = doc.edits.load(Ordering::Acquire);
        if doc.sent.swap(edits, Ordering::AcqRel) == edits {
            return;
        }
        let version = doc.version.fetch_add(1, Ordering::AcqRel) + 1;
        self.notify(
            "textDocument/didChange",
            json!({
                "textDocument": { "uri": doc.uri.as_str(), "version": version },
                "contentChanges": [{ "text": text.to_string() }],
            }),
        );
    }

    pub fn did_save(&self, doc: &DocSync) {
        self.notify(
            "textDocument/didSave",
            json!({ "textDocument": { "uri": doc.uri.as_str() } }),
        );
    }

    pub fn did_close(&self, doc: &DocSync) {
        self.notify(
            "textDocument/didClose",
            json!({ "textDocument": { "uri": doc.uri.as_str() } }),
        );
    }

    /// Ask the server to stop; it is killed if it does not.
    pub fn stop(self: &Arc<Self>) {
        // The answer is not awaited: the process is stopped either way.
        drop(self.request("shutdown", Value::Null));
        self.notify("exit", Value::Null);
        if let Some(id) = self.id.get().copied() {
            let manager = self.manager.clone();
            std::thread::spawn(move || manager.stop(id, STOP_GRACE));
        }
    }

    pub fn completion_triggers(&self) -> Vec<String> {
        self.caps()
            .completion_provider
            .and_then(|c| c.trigger_characters)
            .unwrap_or_default()
    }

    pub fn has_hover(&self) -> bool {
        self.caps().hover_provider.is_some()
    }

    pub fn has_definition(&self) -> bool {
        self.caps().definition_provider.is_some()
    }

    pub fn has_completion(&self) -> bool {
        self.caps().completion_provider.is_some()
    }

    fn position_params(&self, doc: &DocSync, text: &Rope, offset: usize) -> Value {
        let pos = to_lsp(text, text.offset_to_position(offset), self.encoding());
        json!({
            "textDocument": { "uri": doc.uri.as_str() },
            "position": pos,
        })
    }

    /// textDocument/completion, with positions converted for the editor.
    pub async fn completion(
        self: Arc<Self>,
        doc: Arc<DocSync>,
        text: Rope,
        offset: usize,
        trigger: Option<String>,
    ) -> Result<CompletionResponse, String> {
        self.sync(&doc, &text);
        let mut params = self.position_params(&doc, &text, offset);
        params["context"] = match trigger {
            Some(c) => json!({ "triggerKind": 2, "triggerCharacter": c }),
            None => json!({ "triggerKind": 1 }),
        };
        let v = self
            .request("textDocument/completion", params)
            .await
            .map_err(|_| "the server stopped".to_string())??;
        let mut r = match serde_json::from_value::<Option<CompletionResponse>>(v) {
            Ok(Some(r)) => r,
            _ => CompletionResponse::Array(Vec::new()),
        };
        let enc = self.encoding();
        let items = match &mut r {
            CompletionResponse::Array(items) => items,
            CompletionResponse::List(l) => &mut l.items,
        };
        for item in items.iter_mut() {
            match &mut item.text_edit {
                Some(CompletionTextEdit::Edit(e)) => e.range = range_from_lsp(&text, e.range, enc),
                Some(CompletionTextEdit::InsertAndReplace(e)) => {
                    e.insert = range_from_lsp(&text, e.insert, enc);
                    e.replace = range_from_lsp(&text, e.replace, enc);
                }
                None => {}
            }
            if let Some(extra) = &mut item.additional_text_edits {
                for e in extra.iter_mut() {
                    convert_edit(&text, e, enc);
                }
            }
        }
        Ok(r)
    }

    pub async fn hover(
        self: Arc<Self>,
        doc: Arc<DocSync>,
        text: Rope,
        offset: usize,
    ) -> Result<Option<Hover>, String> {
        self.sync(&doc, &text);
        let params = self.position_params(&doc, &text, offset);
        let v = self
            .request("textDocument/hover", params)
            .await
            .map_err(|_| "the server stopped".to_string())??;
        let mut h = serde_json::from_value::<Option<Hover>>(v).unwrap_or(None);
        if let Some(h) = &mut h {
            h.range = h.range.map(|r| range_from_lsp(&text, r, self.encoding()));
        }
        Ok(h)
    }

    /// textDocument/definition. Ranges in this document are converted for
    /// the editor; ranges in other files are left in the server's encoding
    /// (the workbench converts them once that file is open).
    pub async fn definition(
        self: Arc<Self>,
        doc: Arc<DocSync>,
        text: Rope,
        offset: usize,
    ) -> Result<Vec<LocationLink>, String> {
        self.sync(&doc, &text);
        let params = self.position_params(&doc, &text, offset);
        let v = self
            .request("textDocument/definition", params)
            .await
            .map_err(|_| "the server stopped".to_string())??;
        let links = match serde_json::from_value::<Option<GotoDefinitionResponse>>(v) {
            Ok(Some(GotoDefinitionResponse::Scalar(l))) => vec![link(l)],
            Ok(Some(GotoDefinitionResponse::Array(ls))) => ls.into_iter().map(link).collect(),
            Ok(Some(GotoDefinitionResponse::Link(ls))) => ls,
            _ => Vec::new(),
        };
        let enc = self.encoding();
        Ok(links
            .into_iter()
            .map(|mut l| {
                if l.target_uri == doc.uri {
                    l.target_range = range_from_lsp(&text, l.target_range, enc);
                    l.target_selection_range = range_from_lsp(&text, l.target_selection_range, enc);
                }
                l
            })
            .collect())
    }
}

fn link(l: lsp_types::Location) -> LocationLink {
    LocationLink {
        origin_selection_range: None,
        target_uri: l.uri,
        target_range: l.range,
        target_selection_range: l.range,
    }
}

fn convert_edit(text: &Rope, e: &mut TextEdit, enc: Encoding) {
    e.range = range_from_lsp(text, e.range, enc);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf16_positions_convert_both_ways() {
        // "é" is 1 UTF-16 unit; "😀" is 2.
        let rope = Rope::from("a😀é b\nx");
        let editor = Position::new(0, 3); // before " "
        let wire = to_lsp(&rope, editor, Encoding::Utf16);
        assert_eq!(wire, Position::new(0, 4));
        assert_eq!(from_lsp(&rope, wire, Encoding::Utf16), editor);
        assert_eq!(to_lsp(&rope, editor, Encoding::Utf32), editor);
        // Out-of-range columns are clamped.
        assert_eq!(
            from_lsp(&rope, Position::new(1, 99), Encoding::Utf16),
            Position::new(1, 1)
        );
    }

    #[test]
    fn file_uris_round_trip() {
        let p = Path::new("/tmp/a dir/ü#1.rs");
        let uri = path_to_uri(p).unwrap();
        assert_eq!(uri.as_str(), "file:///tmp/a%20dir/%C3%BC%231.rs");
        assert_eq!(uri_to_path(&uri).unwrap(), p);
    }

    #[test]
    fn user_settings_change_and_remove_servers() {
        let mut user = BTreeMap::new();
        user.insert(
            "rust-analyzer".to_string(),
            ServerSetting {
                command: Some("/opt/ra".into()),
                ..Default::default()
            },
        );
        user.insert(
            "pylsp".to_string(),
            ServerSetting {
                enabled: Some(false),
                ..Default::default()
            },
        );
        user.insert(
            "ruby-lsp".to_string(),
            ServerSetting {
                command: Some("ruby-lsp".into()),
                languages: Some(vec!["ruby".into()]),
                ..Default::default()
            },
        );
        let defs = resolve_servers(&user);
        let ra = servers_for(&defs, "rust")[0];
        assert_eq!(ra.command, "/opt/ra");
        assert!(servers_for(&defs, "python").iter().all(|d| d.id != "pylsp"));
        assert_eq!(servers_for(&defs, "ruby")[0].id, "ruby-lsp");
        assert!(check_command("bin/ra").is_err());
        assert!(check_command("ra").is_ok());
    }
}
