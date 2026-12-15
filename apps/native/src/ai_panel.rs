//! The AI assistant side panel: a conversation with one provider.
//!
//! Rules (SECURITY.md, "AI providers"):
//! - Nothing is sent until the user presses Send. A request holds the
//!   conversation, the user's message and only the context chips the user
//!   attached; each chip shows exactly the text that is sent.
//! - The panel names the destination and the size before sending. The
//!   first request to a provider on another computer asks for consent,
//!   per provider and origin; a new origin asks again.
//! - The key stays in the OS credential store (or in memory for the
//!   session). It is read only on a background thread for a request to the
//!   origin it was saved for, and never shown, logged or put in settings.
//! - Answers are shown as text; code is never run. A code block changes a
//!   document only through a review (see `workbench/ai.rs`).

use crate::ai::{self, ContextItem, Provider, Segment, Source, TurnText};
use crate::session::StateStore;
use futures::StreamExt as _;
use gpui_kit::component::input::{InputEvent, Textarea, TextareaState};
use gpui_kit::component::ActiveTheme as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use saras_ai::{Cancel, ChatEvent, ChatOutcome};
use saras_secrets::{KeyLocation, KeyStatus, Secrets};
use std::collections::HashMap;
use std::ops::Range;
use std::sync::OnceLock;

/// Most context items attached to one message.
const MAX_ITEMS: usize = 8;

pub fn secrets() -> &'static Secrets {
    static S: OnceLock<Secrets> = OnceLock::new();
    S.get_or_init(Secrets::new)
}

/// Requests run on their own small runtime (reqwest needs tokio), off the
/// UI thread. Built on the first request.
fn runtime() -> Result<&'static tokio::runtime::Runtime, String> {
    static RT: OnceLock<Result<tokio::runtime::Runtime, String>> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .thread_name("saras-ai")
            .enable_all()
            .build()
            .map_err(|e| format!("could not start the request thread: {e}"))
    })
    .as_ref()
    .map_err(Clone::clone)
}

/// Where a question's attached text came from, the text, and its label.
pub type BlockSource = (Source, String, String);

pub enum AiEvent {
    /// Review code block `block` of turn `turn` against its document.
    Apply {
        turn: usize,
        block: usize,
    },
    Revert {
        turn: usize,
        edit: usize,
    },
    /// Attach context of this kind from the workbench.
    Attach(ai::ContextKind),
    OpenSettings,
    SetKey,
}

/// A change made to a document from an answer, kept so it can be reverted.
pub struct Applied {
    pub editor: WeakEntity<gpui_kit::component::input::EditorState>,
    /// Byte offset where `new` starts.
    pub start: usize,
    pub old: String,
    pub new: String,
    /// "the selection in main.rs".
    pub what: String,
    pub reverted: bool,
}

struct Turn {
    user: bool,
    text: String,
    context: Vec<ContextItem>,
    /// Provider name (answers only).
    from: String,
    error: Option<String>,
    streaming: bool,
    cancelled: bool,
    usage: Option<String>,
    applied: Vec<Applied>,
}

impl Turn {
    fn new(user: bool, text: String, context: Vec<ContextItem>, from: String) -> Self {
        Self {
            user,
            text,
            context,
            from,
            error: None,
            streaming: !user,
            cancelled: false,
            usage: None,
            applied: Vec::new(),
        }
    }
}

#[derive(Clone)]
enum KeyState {
    Unknown,
    Known(KeyStatus),
    Failed(String),
}

enum Msg {
    Delta(String),
    Done(Result<ChatOutcome, String>),
}

pub struct AiPanel {
    store: StateStore,
    provider: Option<Provider>,
    instructions: String,
    turns: Vec<Turn>,
    pending: Vec<ContextItem>,
    composer: Entity<TextareaState>,
    running: Option<(Cancel, Task<()>)>,
    /// Pending chip whose text is shown.
    preview: Option<usize>,
    key: KeyState,
    /// Consent given this run, when the database can't keep it.
    consent: HashMap<String, String>,
    /// A message for the user (not part of the conversation).
    note: Option<String>,
    scroll: ScrollHandle,
    preview_scroll: UniformListScrollHandle,
    _key_task: Option<Task<()>>,
    _subscriptions: Vec<Subscription>,
}

impl EventEmitter<AiEvent> for AiPanel {}

impl AiPanel {
    pub fn new(store: StateStore, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let composer = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(3, 12)
                .placeholder("Ask about your code (Ctrl+Enter to send)")
        });
        let subs =
            vec![
                cx.subscribe_in(&composer, window, |this, _, ev: &InputEvent, window, cx| {
                    if let InputEvent::PressEnter {
                        secondary: true, ..
                    } = ev
                    {
                        this.send(window, cx);
                    }
                }),
            ];
        Self {
            store,
            provider: None,
            instructions: String::new(),
            turns: Vec::new(),
            pending: Vec::new(),
            composer,
            running: None,
            preview: None,
            key: KeyState::Unknown,
            consent: HashMap::new(),
            note: None,
            scroll: ScrollHandle::new(),
            preview_scroll: UniformListScrollHandle::new(),
            _key_task: None,
            _subscriptions: subs,
        }
    }

    /// Use these settings. A provider with a new id or endpoint checks its
    /// key again.
    pub fn configure(
        &mut self,
        provider: Option<Provider>,
        instructions: &str,
        cx: &mut Context<Self>,
    ) {
        self.instructions = instructions.to_string();
        let changed = match (&self.provider, &provider) {
            (Some(a), Some(b)) => a.id != b.id || a.origin() != b.origin(),
            (None, None) => false,
            _ => true,
        };
        self.provider = provider;
        if changed {
            // Checked when the panel is next drawn, not at start-up.
            self.key = KeyState::Unknown;
            self._key_task = None;
        }
        cx.notify();
    }

    pub fn provider(&self) -> Option<&Provider> {
        self.provider.as_ref()
    }

    pub fn focus(&self, window: &mut Window, cx: &mut App) {
        self.composer.read(cx).focus_handle(cx).focus(window, cx);
    }

    pub fn set_prompt(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.composer
            .update(cx, |c, cx| c.set_value(text.to_string(), window, cx));
        self.focus(window, cx);
        cx.notify();
    }

    pub fn show_note(&mut self, note: String, cx: &mut Context<Self>) {
        self.note = Some(note);
        cx.notify();
    }

    /// Attach `item` to the next message. An item with the same label
    /// replaces the old one.
    pub fn attach(&mut self, item: ContextItem, cx: &mut Context<Self>) {
        if item.text.len() > ai::MAX_CONTEXT_BYTES {
            self.show_note(
                format!(
                    "{} is {}; the limit is {}. Select a part of it instead.",
                    item.label,
                    ai::size_label(item.text.len()),
                    ai::size_label(ai::MAX_CONTEXT_BYTES)
                ),
                cx,
            );
            return;
        }
        if let Some(i) = self
            .pending
            .iter()
            .position(|p| p.kind == item.kind && p.label == item.label)
        {
            self.pending[i] = item;
        } else if self.pending.len() >= MAX_ITEMS {
            self.show_note(format!("You can attach up to {MAX_ITEMS} items."), cx);
            return;
        } else {
            self.pending.push(item);
        }
        self.note = None;
        cx.notify();
    }

    pub fn clear_context(&mut self, cx: &mut Context<Self>) {
        self.pending.clear();
        self.preview = None;
        cx.notify();
    }

    pub fn new_chat(&mut self, cx: &mut Context<Self>) {
        self.stop(cx);
        self.running = None;
        self.turns.clear();
        self.pending.clear();
        self.preview = None;
        self.note = None;
        cx.notify();
    }

    pub fn stop(&mut self, cx: &mut Context<Self>) {
        if let Some((cancel, _)) = &self.running {
            cancel.cancel();
        }
        cx.notify();
    }

    // ---- keys ----

    fn refresh_key(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.provider.as_ref().map(|p| p.id.clone()) else {
            self.key = KeyState::Unknown;
            return;
        };
        let task = cx.background_spawn(async move { secrets().status(&id) });
        self._key_task = Some(cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| {
                this.key = match r {
                    Ok(s) => KeyState::Known(s),
                    Err(e) => KeyState::Failed(e.to_string()),
                };
                cx.notify();
            });
        }));
    }

    /// Save `key` for the active provider: in the system store, or for this
    /// session only when `session` is set or the store is unavailable.
    pub fn save_key(&mut self, key: String, session: bool, cx: &mut Context<Self>) {
        let Some(p) = self.provider.clone() else {
            return;
        };
        let task = cx.background_spawn(async move {
            let s = secrets();
            let endpoint = p.config.base();
            if session {
                return s
                    .set(&p.id, &endpoint, &key, KeyLocation::Session)
                    .map(|()| "The key is kept until Saras quits.".to_string());
            }
            match s.set(&p.id, &endpoint, &key, KeyLocation::Keychain) {
                Ok(()) => Ok("The key is saved in the system credential store.".into()),
                Err(saras_secrets::SecretError::Unavailable(m)) => s
                    .set(&p.id, &endpoint, &key, KeyLocation::Session)
                    .map(|()| {
                        format!(
                            "The system credential store is not available ({m}). \
                             The key is kept until Saras quits."
                        )
                    }),
                Err(e) => Err(e),
            }
        });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| {
                this.note = Some(match r {
                    Ok(m) => m,
                    Err(e) => format!("Could not save the key: {e}"),
                });
                this.refresh_key(cx);
                cx.notify();
            });
        })
        .detach();
    }

    pub fn delete_key(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.provider.as_ref().map(|p| p.id.clone()) else {
            return;
        };
        let task = cx.background_spawn(async move { secrets().delete(&id) });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| {
                this.note = Some(match r {
                    Ok(()) => "The key is deleted.".into(),
                    Err(e) => format!("Could not delete the key: {e}"),
                });
                this.refresh_key(cx);
            });
        })
        .detach();
    }

    // ---- sending ----

    fn consented(&self, p: &Provider) -> bool {
        let origin = p.origin();
        p.is_local()
            || self.consent.get(&p.id) == Some(&origin)
            || self.store.ai_consent(&p.id).as_deref() == Some(origin.as_str())
    }

    /// Earlier turns to send: an answered question and its answer. Failed
    /// or empty exchanges are left out.
    fn history(&self) -> Vec<TurnText<'_>> {
        let mut out = Vec::new();
        for pair in self.turns.chunks(2) {
            if let [q, a] = pair {
                if q.user && !a.user && !a.text.is_empty() {
                    out.push(TurnText {
                        user: true,
                        text: &q.text,
                        context: &q.context,
                    });
                    out.push(TurnText {
                        user: false,
                        text: &a.text,
                        context: &[],
                    });
                }
            }
        }
        out
    }

    fn outgoing_bytes(&self, cx: &App) -> usize {
        let mut turns = self.history();
        let text = self.composer.read(cx).value();
        turns.push(TurnText {
            user: true,
            text: &text,
            context: &self.pending,
        });
        ai::payload_bytes(&ai::build_messages(&turns, &self.instructions))
    }

    pub fn send(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.running.is_some() {
            return;
        }
        let Some(provider) = self.provider.clone() else {
            self.show_note(
                "No AI provider is set. Add one to aiProviders in the settings.".into(),
                cx,
            );
            return;
        };
        let text = self.composer.read(cx).value().trim().to_string();
        if text.is_empty() {
            self.show_note("Write a message first.".into(), cx);
            return;
        }
        let mut turns = self.history();
        turns.push(TurnText {
            user: true,
            text: &text,
            context: &self.pending,
        });
        let messages = ai::build_messages(&turns, &self.instructions);
        let bytes = ai::payload_bytes(&messages);

        if !self.consented(&provider) {
            let origin = provider.origin();
            // The system prompt may not wrap text, so it stays short; the
            // panel note says the rest.
            self.note = Some(format!(
                "Saras will send your message, the earlier messages of this chat and the \
                 attached context ({}) to {origin}. It asks once for each provider and address.",
                ai::size_label(bytes)
            ));
            cx.notify();
            let answer = window.prompt(
                PromptLevel::Warning,
                &format!("Send {} to {}?", ai::size_label(bytes), provider.host()),
                Some("This data leaves your computer."),
                &["Send", "Cancel"],
                cx,
            );
            cx.spawn_in(window, async move |this, cx| {
                if answer.await != Ok(0) {
                    return;
                }
                let _ = this.update_in(cx, |this, window, cx| {
                    if let Err(e) = this.store.set_ai_consent(&provider.id, &origin) {
                        this.note = Some(format!("The consent could not be saved: {e}"));
                    }
                    this.consent.insert(provider.id.clone(), origin);
                    this.send(window, cx);
                });
            })
            .detach();
            return;
        }

        let rt = match runtime() {
            Ok(rt) => rt,
            Err(e) => {
                self.show_note(e, cx);
                return;
            }
        };
        let context = std::mem::take(&mut self.pending);
        self.preview = None;
        self.note = None;
        self.composer
            .update(cx, |c, cx| c.set_value("", window, cx));
        self.turns
            .push(Turn::new(true, text, context, String::new()));
        self.turns.push(Turn::new(
            false,
            String::new(),
            Vec::new(),
            provider.name.clone(),
        ));
        let ix = self.turns.len() - 1;

        let cancel = Cancel::new();
        let (tx, mut rx) = futures::channel::mpsc::unbounded::<Msg>();
        let c2 = cancel.clone();
        rt.spawn(async move {
            let cfg = provider.config;
            let (id, endpoint) = (provider.id.clone(), cfg.base());
            let key = tokio::task::spawn_blocking(move || secrets().key_for(&id, &endpoint))
                .await
                .map_err(|e| format!("could not read the key: {e}"))
                .and_then(|r| r.map_err(|e| e.to_string()));
            let key = match key {
                Ok(None) if cfg.kind.needs_key() => {
                    let _ = tx.unbounded_send(Msg::Done(Err(format!(
                        "No API key is saved for {}. Use \"AI: Set API Key…\".",
                        provider.name
                    ))));
                    return;
                }
                Ok(k) => k,
                Err(e) => {
                    let _ = tx.unbounded_send(Msg::Done(Err(e)));
                    return;
                }
            };
            let r = saras_ai::chat(&cfg, &messages, key.as_deref(), &c2, |ev| {
                let ChatEvent::Delta { text } = ev;
                let _ = tx.unbounded_send(Msg::Delta(text));
            })
            .await;
            drop(key);
            let _ = tx.unbounded_send(Msg::Done(r.map_err(|e| e.to_string())));
        });
        let task = cx.spawn(async move |this, cx| {
            while let Some(first) = rx.next().await {
                let mut batch = vec![first];
                while let Ok(m) = rx.try_recv() {
                    batch.push(m);
                }
                let done = matches!(batch.last(), Some(Msg::Done(_)));
                if this
                    .update(cx, |this, cx| this.receive(ix, batch, cx))
                    .is_err()
                    || done
                {
                    break;
                }
            }
        });
        self.running = Some((cancel, task));
        self.scroll.scroll_to_bottom();
        cx.notify();
    }

    fn receive(&mut self, ix: usize, batch: Vec<Msg>, cx: &mut Context<Self>) {
        let Some(turn) = self.turns.get_mut(ix) else {
            return;
        };
        for m in batch {
            match m {
                Msg::Delta(t) => turn.text.push_str(&t),
                Msg::Done(r) => {
                    turn.streaming = false;
                    match r {
                        Ok(out) => {
                            turn.cancelled = out.cancelled;
                            turn.usage =
                                out.usage
                                    .and_then(|u| match (u.input_tokens, u.output_tokens) {
                                        (Some(i), Some(o)) => {
                                            Some(format!("{i} tokens in, {o} out"))
                                        }
                                        (None, Some(o)) => Some(format!("{o} tokens out")),
                                        _ => None,
                                    });
                        }
                        Err(e) => turn.error = Some(e),
                    }
                    self.running = None;
                }
            }
        }
        self.scroll.scroll_to_bottom();
        cx.notify();
    }

    // ---- applying answers ----

    /// Code block `block` of answer `turn`, and the attached selection or
    /// file of the question it answers.
    pub fn block(&self, turn: usize, block: usize) -> Option<(String, Option<BlockSource>)> {
        let code = ai::code_block(&self.turns.get(turn)?.text, block)?;
        let source = turn
            .checked_sub(1)
            .and_then(|q| self.turns.get(q))
            .and_then(|q| {
                q.context
                    .iter()
                    .find(|c| c.kind == ai::ContextKind::Selection && c.source.is_some())
                    .or_else(|| {
                        q.context
                            .iter()
                            .find(|c| c.kind == ai::ContextKind::File && c.source.is_some())
                    })
            })
            .map(|c| (c.source.clone().unwrap(), c.text.clone(), c.label.clone()));
        Some((code, source))
    }

    pub fn record_applied(&mut self, turn: usize, applied: Applied, cx: &mut Context<Self>) {
        if let Some(t) = self.turns.get_mut(turn) {
            t.applied.push(applied);
        }
        cx.notify();
    }

    pub fn applied(&self, turn: usize, edit: usize) -> Option<&Applied> {
        self.turns.get(turn)?.applied.get(edit)
    }

    pub fn mark_reverted(&mut self, turn: usize, edit: usize, cx: &mut Context<Self>) {
        if let Some(a) = self
            .turns
            .get_mut(turn)
            .and_then(|t| t.applied.get_mut(edit))
        {
            a.reverted = true;
        }
        cx.notify();
    }
}

fn tabs(s: &str) -> String {
    s.replace('\t', "    ")
}

impl Render for AiPanel {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let (muted, hover, fg, border, red, green, bg) = (
            theme.muted_foreground,
            theme.list_hover,
            theme.foreground,
            theme.border,
            theme.red,
            theme.green,
            theme.secondary,
        );
        let mono = theme.mono_font_family.clone();
        let button = |id: ElementId, label: &'static str| {
            div()
                .id(id)
                .px_2()
                .py_0p5()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .hover(|s| s.bg(hover))
                .child(label)
        };

        let Some(provider) = self.provider.clone() else {
            return div()
                .size_full()
                .p_3()
                .flex()
                .flex_col()
                .gap_2()
                .text_color(muted)
                .child("No AI provider is set up. The assistant sends nothing until you add one.")
                .child(
                    "Add a provider to \"aiProviders\" in the settings, for example:\n\
                     \"aiProviders\": { \"ollama\": { \"kind\": \"ollama\", \"model\": \"llama3.2\" } }",
                )
                .child(div().flex().child(
                    button("ai-settings".into(), "Open Settings")
                        .text_color(fg)
                        .on_click(cx.listener(|_, _, _, cx| cx.emit(AiEvent::OpenSettings))),
                ))
                .into_any_element();
        };

        if matches!(self.key, KeyState::Unknown) && self._key_task.is_none() {
            self.refresh_key(cx);
        }

        // ---- header ----
        let key_text = match &self.key {
            KeyState::Unknown => "checking the key…".to_string(),
            KeyState::Failed(e) => format!("key: {e}"),
            KeyState::Known(s) => match (s.location, s.origin.as_deref()) {
                (Some(loc), Some(o)) if o != provider.origin() => format!(
                    "key saved for {o} ({}), not this endpoint",
                    if loc == KeyLocation::Keychain {
                        "system store"
                    } else {
                        "session"
                    }
                ),
                (Some(KeyLocation::Keychain), _) => "key in the system credential store".into(),
                (Some(KeyLocation::Session), _) => "key kept for this session".into(),
                (None, _) if provider.config.kind.needs_key() => "no API key".into(),
                (None, _) => "no key (optional)".into(),
            },
        };
        let destination = if provider.is_local() {
            format!("Runs on this computer ({})", provider.host())
        } else {
            format!("Sends to {}", provider.host())
        };
        let running = self.running.is_some();
        let header = div()
            .px_2()
            .py_1()
            .flex()
            .flex_col()
            .gap_1()
            .border_b_1()
            .border_color(border)
            .child(
                div()
                    .text_color(fg)
                    .child(format!("{} · {}", provider.name, provider.config.model)),
            )
            .child(
                div()
                    .text_xs()
                    .text_color(muted)
                    .child(format!("{destination} · {key_text}")),
            )
            .child(
                div()
                    .flex()
                    .gap_1()
                    .text_xs()
                    .child(
                        button("ai-new".into(), "New Chat")
                            .on_click(cx.listener(|this, _, _, cx| this.new_chat(cx))),
                    )
                    .child(
                        button("ai-key".into(), "Set Key…")
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(AiEvent::SetKey))),
                    ),
            );

        // ---- conversation ----
        let mut list = div()
            .id("ai-messages")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .px_2()
            .py_1()
            .flex()
            .flex_col()
            .gap_3();
        if self.turns.is_empty() {
            list = list.child(div().text_color(muted).child(
                "Ask a question below. Use the + buttons to attach your selection, the \
                 file, problems or terminal output; only what you attach is sent.",
            ));
        }
        for (ti, turn) in self.turns.iter().enumerate() {
            let mut t = div().flex().flex_col().gap_1();
            if turn.user {
                t = t.child(div().text_xs().text_color(muted).child("You"));
                if !turn.context.is_empty() {
                    let labels: Vec<String> =
                        turn.context.iter().map(|c| c.label.clone()).collect();
                    t = t.child(
                        div()
                            .text_xs()
                            .text_color(muted)
                            .child(format!("Attached: {}", labels.join(", "))),
                    );
                }
                t = t.child(div().text_color(fg).child(tabs(&turn.text)));
            } else {
                t = t.child(
                    div()
                        .flex()
                        .justify_between()
                        .text_xs()
                        .text_color(muted)
                        .child(turn.from.clone())
                        .when(!turn.text.is_empty() && !turn.streaming, |d| {
                            let text = turn.text.clone();
                            d.child(
                                div()
                                    .id(("ai-copy-all", ti))
                                    .hover(|s| s.text_color(fg))
                                    .child("Copy")
                                    .on_click(move |_, _, cx| {
                                        cx.write_to_clipboard(ClipboardItem::new_string(
                                            text.clone(),
                                        ))
                                    }),
                            )
                        }),
                );
                let mut block = 0usize;
                for seg in ai::segments(&turn.text) {
                    match seg {
                        Segment::Prose(p) => {
                            let p = p.trim_matches('\n');
                            if !p.is_empty() {
                                t = t.child(div().text_color(fg).child(tabs(p)));
                            }
                        }
                        Segment::Code { lang, code, open } => {
                            let bi = block;
                            if !open {
                                block += 1;
                            }
                            let can_apply = !open && !turn.streaming && !code.trim().is_empty();
                            let copy = code.clone();
                            t = t.child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .rounded_sm()
                                    .border_1()
                                    .border_color(border)
                                    .bg(bg)
                                    .child(
                                        div()
                                            .px_2()
                                            .flex()
                                            .justify_between()
                                            .text_xs()
                                            .text_color(muted)
                                            .border_b_1()
                                            .border_color(border)
                                            .child(if lang.is_empty() {
                                                "code".to_string()
                                            } else {
                                                lang
                                            })
                                            .child(
                                                div()
                                                    .flex()
                                                    .gap_2()
                                                    .child(
                                                        div()
                                                            .id(("ai-copy", ti * 1000 + bi))
                                                            .hover(|s| s.text_color(fg))
                                                            .child("Copy")
                                                            .on_click(move |_, _, cx| {
                                                                cx.write_to_clipboard(
                                                                    ClipboardItem::new_string(
                                                                        copy.clone(),
                                                                    ),
                                                                )
                                                            }),
                                                    )
                                                    .when(can_apply, |d| {
                                                        d.child(
                                                            div()
                                                                .id(("ai-apply", ti * 1000 + bi))
                                                                .hover(|s| s.text_color(fg))
                                                                .child("Apply…")
                                                                .on_click(cx.listener(
                                                                    move |_, _, _, cx| {
                                                                        cx.emit(AiEvent::Apply {
                                                                            turn: ti,
                                                                            block: bi,
                                                                        })
                                                                    },
                                                                )),
                                                        )
                                                    }),
                                            ),
                                    )
                                    .child(
                                        div()
                                            .px_2()
                                            .py_1()
                                            .font_family(mono.clone())
                                            .text_sm()
                                            .text_color(fg)
                                            .child(tabs(&code)),
                                    ),
                            );
                        }
                    }
                }
                if turn.streaming {
                    t = t.child(div().text_color(muted).child(if turn.text.is_empty() {
                        "Waiting for the answer…"
                    } else {
                        "…"
                    }));
                }
                if turn.cancelled {
                    t = t.child(div().text_xs().text_color(muted).child("Stopped."));
                }
                if let Some(e) = &turn.error {
                    t = t.child(div().text_color(red).child(e.clone()));
                }
                if let Some(u) = &turn.usage {
                    t = t.child(div().text_xs().text_color(muted).child(u.clone()));
                }
                for (ei, a) in turn.applied.iter().enumerate() {
                    let row = div().flex().gap_2().text_xs();
                    t = t.child(if a.reverted {
                        row.text_color(muted)
                            .child(format!("Reverted the change to {}.", a.what))
                    } else {
                        row.text_color(green)
                            .child(format!("Applied to {}.", a.what))
                            .child(
                                div()
                                    .id(("ai-revert", ti * 1000 + ei))
                                    .text_color(fg)
                                    .hover(|s| s.text_color(muted))
                                    .child("Revert")
                                    .on_click(cx.listener(move |_, _, _, cx| {
                                        cx.emit(AiEvent::Revert { turn: ti, edit: ei })
                                    })),
                            )
                    });
                }
            }
            list = list.child(t);
        }

        // ---- context chips and preview ----
        let chips = div()
            .flex()
            .flex_wrap()
            .gap_1()
            .text_xs()
            .children(self.pending.iter().enumerate().map(|(i, c)| {
                let shown = self.preview == Some(i);
                div()
                    .flex()
                    .rounded_sm()
                    .border_1()
                    .border_color(if shown { fg } else { border })
                    .child(
                        div()
                            .id(("ai-chip", i))
                            .px_1()
                            .hover(|s| s.bg(hover))
                            .child(format!("{} · {}", c.label, ai::size_label(c.text.len())))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.preview = if this.preview == Some(i) {
                                    None
                                } else {
                                    Some(i)
                                };
                                cx.notify();
                            })),
                    )
                    .child(
                        div()
                            .id(("ai-chip-x", i))
                            .px_1()
                            .text_color(muted)
                            .hover(|s| s.text_color(red))
                            .child("×")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if i < this.pending.len() {
                                    this.pending.remove(i);
                                }
                                this.preview = None;
                                cx.notify();
                            })),
                    )
            }))
            .children(
                [
                    ("ai-add-sel", "+ Selection", ai::ContextKind::Selection),
                    ("ai-add-file", "+ File", ai::ContextKind::File),
                    ("ai-add-prob", "+ Problems", ai::ContextKind::Problems),
                    ("ai-add-term", "+ Terminal", ai::ContextKind::Terminal),
                ]
                .map(|(id, label, kind)| {
                    div()
                        .id(id)
                        .px_1()
                        .text_color(muted)
                        .hover(|s| s.text_color(fg))
                        .child(label)
                        .on_click(cx.listener(move |_, _, _, cx| cx.emit(AiEvent::Attach(kind))))
                }),
            );
        let preview = self.preview.and_then(|i| self.pending.get(i)).map(|c| {
            let lines: Vec<SharedString> = c.text.lines().map(|l| tabs(l).into()).collect();
            let n = lines.len();
            div()
                .flex()
                .flex_col()
                .border_1()
                .border_color(border)
                .rounded_sm()
                .child(div().px_1().text_xs().text_color(muted).child(format!(
                    "{} — exactly this text is sent ({n} line{})",
                    c.kind.title(),
                    if n == 1 { "" } else { "s" }
                )))
                .child(
                    uniform_list("ai-preview", n, move |range: Range<usize>, _, _| {
                        range
                            .map(|i| div().px_1().whitespace_nowrap().child(lines[i].clone()))
                            .collect()
                    })
                    .track_scroll(&self.preview_scroll)
                    .h(px(160.0))
                    .font_family(mono.clone())
                    .text_xs()
                    .text_color(fg),
                )
        });

        // ---- composer ----
        let bytes = self.outgoing_bytes(cx);
        let footer = div()
            .flex()
            .justify_between()
            .items_center()
            .text_xs()
            .child(div().text_color(muted).child(format!(
                "{} · about {} tokens",
                if provider.is_local() {
                    "This computer".to_string()
                } else {
                    provider.host()
                },
                ai::estimate_tokens(bytes)
            )))
            .child(if running {
                button("ai-stop".into(), "Stop")
                    .text_color(red)
                    .on_click(cx.listener(|this, _, _, cx| this.stop(cx)))
            } else {
                button("ai-send".into(), "Send")
                    .text_color(fg)
                    .on_click(cx.listener(|this, _, window, cx| this.send(window, cx)))
            });
        let composer = div()
            .px_2()
            .py_1()
            .flex()
            .flex_col()
            .gap_1()
            .border_t_1()
            .border_color(border)
            .when_some(self.note.clone(), |d, n| {
                d.child(div().text_xs().text_color(muted).child(n))
            })
            .child(chips)
            .children(preview)
            .child(Textarea::new(&self.composer))
            .child(footer);

        div()
            .size_full()
            .flex()
            .flex_col()
            .child(header)
            .child(list)
            .child(composer)
            .into_any_element()
    }
}
