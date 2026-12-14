//! Wire formats: building requests and reading responses for each
//! provider. Pure functions, so every format is unit-tested without a
//! network.

use crate::types::{AiError, AiErrorKind, ChatMessage, ProviderConfig, ProviderKind, Role, Usage};
use serde_json::{json, Map, Value};

/// Anthropic requires `max_tokens`; this is used when none is configured.
pub const ANTHROPIC_DEFAULT_MAX_TOKENS: u32 = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
}

/// An HTTP request to send. Headers may carry the key; never log them.
#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: Method,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Value>,
}

/// How a streamed body is framed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Framing {
    /// Server-sent events (`data: ...` lines).
    Sse,
    /// One JSON object per line.
    NdJson,
}

pub fn framing(kind: ProviderKind) -> Framing {
    match kind {
        ProviderKind::Ollama => Framing::NdJson,
        _ => Framing::Sse,
    }
}

fn check_model(cfg: &ProviderConfig) -> Result<String, AiError> {
    let model = cfg.model.trim();
    let model = match cfg.kind {
        ProviderKind::Gemini => model.strip_prefix("models/").unwrap_or(model),
        _ => model,
    };
    if model.is_empty() {
        return Err(AiError::new(AiErrorKind::Config, "no model is selected"));
    }
    let ok_chars = model
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._:-/@+".contains(c));
    let slash_ok = cfg.kind != ProviderKind::Gemini || !model.contains('/');
    if !ok_chars || !slash_ok || model.len() > 200 {
        return Err(AiError::new(
            AiErrorKind::Config,
            format!("{model:?} is not a valid model name"),
        ));
    }
    Ok(model.to_string())
}

fn strip_suffix<'a>(base: &'a str, suffix: &str) -> &'a str {
    base.strip_suffix(suffix).unwrap_or(base)
}

fn auth_headers(kind: ProviderKind, key: Option<&str>) -> Result<Vec<(String, String)>, AiError> {
    let mut h = Vec::new();
    match (kind, key) {
        (_, None) if kind.needs_key() => {
            return Err(AiError::new(
                AiErrorKind::Config,
                "no API key is saved for this provider",
            ));
        }
        (ProviderKind::Anthropic, Some(k)) => {
            h.push(("x-api-key".into(), k.into()));
        }
        (ProviderKind::Gemini, Some(k)) => h.push(("x-goog-api-key".into(), k.into())),
        (_, Some(k)) => h.push(("authorization".into(), format!("Bearer {k}"))),
        (_, None) => {}
    }
    if kind == ProviderKind::Anthropic {
        h.push(("anthropic-version".into(), "2023-06-01".into()));
    }
    Ok(h)
}

/// The chat request for `messages`.
pub fn chat_request(
    cfg: &ProviderConfig,
    messages: &[ChatMessage],
    key: Option<&str>,
) -> Result<HttpRequest, AiError> {
    let model = check_model(cfg)?;
    let base = cfg.base();
    let mut headers = auth_headers(cfg.kind, key)?;
    headers.push(("content-type".into(), "application/json".into()));
    if messages.iter().all(|m| m.role == Role::System) {
        return Err(AiError::new(
            AiErrorKind::Config,
            "there is no message to send",
        ));
    }
    let (url, body) = match cfg.kind {
        ProviderKind::OpenAi | ProviderKind::OpenAiCompatible => {
            let mut b = Map::new();
            b.insert("model".into(), json!(model));
            b.insert(
                "messages".into(),
                Value::Array(
                    messages
                        .iter()
                        .map(|m| json!({ "role": role_name(m.role), "content": m.content }))
                        .collect(),
                ),
            );
            if let Some(t) = cfg.temperature {
                b.insert("temperature".into(), json!(t));
            }
            if let Some(n) = cfg.max_tokens {
                // OpenAI renamed the field; compatible servers mostly know only the old one.
                let field = if cfg.kind == ProviderKind::OpenAi {
                    "max_completion_tokens"
                } else {
                    "max_tokens"
                };
                b.insert(field.into(), json!(n));
            }
            b.insert("stream".into(), json!(cfg.stream));
            if cfg.stream && cfg.kind == ProviderKind::OpenAi {
                b.insert("stream_options".into(), json!({ "include_usage": true }));
            }
            (format!("{base}/chat/completions"), Value::Object(b))
        }
        ProviderKind::Anthropic => {
            let system: Vec<&str> = messages
                .iter()
                .filter(|m| m.role == Role::System)
                .map(|m| m.content.as_str())
                .collect();
            let mut b = Map::new();
            b.insert("model".into(), json!(model));
            b.insert(
                "max_tokens".into(),
                json!(cfg.max_tokens.unwrap_or(ANTHROPIC_DEFAULT_MAX_TOKENS)),
            );
            if !system.is_empty() {
                b.insert("system".into(), json!(system.join("\n\n")));
            }
            b.insert(
                "messages".into(),
                Value::Array(
                    merge_turns(messages)
                        .into_iter()
                        .map(|(role, content)| json!({ "role": if role == Role::Assistant { "assistant" } else { "user" }, "content": content }))
                        .collect(),
                ),
            );
            if let Some(t) = cfg.temperature {
                b.insert("temperature".into(), json!(t));
            }
            b.insert("stream".into(), json!(cfg.stream));
            (
                format!("{}/v1/messages", strip_suffix(&base, "/v1")),
                Value::Object(b),
            )
        }
        ProviderKind::Gemini => {
            let system: Vec<&str> = messages
                .iter()
                .filter(|m| m.role == Role::System)
                .map(|m| m.content.as_str())
                .collect();
            let mut b = Map::new();
            b.insert(
                "contents".into(),
                Value::Array(
                    merge_turns(messages)
                        .into_iter()
                        .map(|(role, content)| json!({ "role": if role == Role::Assistant { "model" } else { "user" }, "parts": [{ "text": content }] }))
                        .collect(),
                ),
            );
            if !system.is_empty() {
                b.insert(
                    "systemInstruction".into(),
                    json!({ "parts": [{ "text": system.join("\n\n") }] }),
                );
            }
            let mut gen = Map::new();
            if let Some(t) = cfg.temperature {
                gen.insert("temperature".into(), json!(t));
            }
            if let Some(n) = cfg.max_tokens {
                gen.insert("maxOutputTokens".into(), json!(n));
            }
            if !gen.is_empty() {
                b.insert("generationConfig".into(), Value::Object(gen));
            }
            let base = strip_suffix(&base, "/v1beta");
            let url = if cfg.stream {
                format!("{base}/v1beta/models/{model}:streamGenerateContent?alt=sse")
            } else {
                format!("{base}/v1beta/models/{model}:generateContent")
            };
            (url, Value::Object(b))
        }
        ProviderKind::Ollama => {
            let mut options = Map::new();
            if let Some(t) = cfg.temperature {
                options.insert("temperature".into(), json!(t));
            }
            if let Some(n) = cfg.max_tokens {
                options.insert("num_predict".into(), json!(n));
            }
            let mut b = Map::new();
            b.insert("model".into(), json!(model));
            b.insert(
                "messages".into(),
                Value::Array(
                    messages
                        .iter()
                        .map(|m| json!({ "role": role_name(m.role), "content": m.content }))
                        .collect(),
                ),
            );
            b.insert("stream".into(), json!(cfg.stream));
            if !options.is_empty() {
                b.insert("options".into(), Value::Object(options));
            }
            (format!("{base}/api/chat"), Value::Object(b))
        }
    };
    Ok(HttpRequest {
        method: Method::Post,
        url,
        headers,
        body: Some(body),
    })
}

/// The request listing the provider's models.
pub fn models_request(cfg: &ProviderConfig, key: Option<&str>) -> Result<HttpRequest, AiError> {
    let base = cfg.base();
    let headers = auth_headers(cfg.kind, key)?;
    let url = match cfg.kind {
        ProviderKind::OpenAi | ProviderKind::OpenAiCompatible => format!("{base}/models"),
        ProviderKind::Anthropic => format!("{}/v1/models?limit=1000", strip_suffix(&base, "/v1")),
        ProviderKind::Gemini => format!(
            "{}/v1beta/models?pageSize=1000",
            strip_suffix(&base, "/v1beta")
        ),
        ProviderKind::Ollama => format!("{base}/api/tags"),
    };
    Ok(HttpRequest {
        method: Method::Get,
        url,
        headers,
        body: None,
    })
}

/// Model ids from a models response, sorted.
pub fn parse_models(kind: ProviderKind, body: &Value) -> Result<Vec<String>, AiError> {
    let list = match kind {
        ProviderKind::Ollama => body.get("models"),
        ProviderKind::Gemini => body.get("models"),
        _ => body.get("data"),
    }
    .and_then(Value::as_array)
    .ok_or_else(|| {
        AiError::new(
            AiErrorKind::Protocol,
            "the model list was not in the expected format",
        )
    })?;
    let mut out: Vec<String> = list
        .iter()
        .filter(|m| {
            kind != ProviderKind::Gemini
                || m.get("supportedGenerationMethods")
                    .and_then(Value::as_array)
                    .is_none_or(|a| a.iter().any(|x| x == "generateContent"))
        })
        .filter_map(|m| {
            let id = match kind {
                ProviderKind::Ollama => m.get("name").or_else(|| m.get("model")),
                ProviderKind::Gemini => m.get("name"),
                _ => m.get("id"),
            }?;
            let id = id.as_str()?;
            Some(id.strip_prefix("models/").unwrap_or(id).to_string())
        })
        .collect();
    out.sort();
    out.dedup();
    Ok(out)
}

fn role_name(r: Role) -> &'static str {
    match r {
        Role::System => "system",
        Role::User => "user",
        Role::Assistant => "assistant",
    }
}

/// Non-system messages with consecutive turns of the same role joined
/// (Anthropic and Gemini require alternating roles).
fn merge_turns(messages: &[ChatMessage]) -> Vec<(Role, String)> {
    let mut out: Vec<(Role, String)> = Vec::new();
    for m in messages.iter().filter(|m| m.role != Role::System) {
        match out.last_mut() {
            Some((r, text)) if *r == m.role => {
                text.push_str("\n\n");
                text.push_str(&m.content);
            }
            _ => out.push((m.role, m.content.clone())),
        }
    }
    out
}

/// What one piece of a response contributed.
#[derive(Debug, Default, PartialEq)]
pub struct Piece {
    pub text: String,
    pub finish_reason: Option<String>,
    pub usage: Option<Usage>,
    pub done: bool,
}

fn merge_usage(into: &mut Option<Usage>, input: Option<u64>, output: Option<u64>) {
    if input.is_none() && output.is_none() {
        return;
    }
    let u = into.get_or_insert_with(Usage::default);
    if input.is_some() {
        u.input_tokens = input;
    }
    if output.is_some() {
        u.output_tokens = output;
    }
}

fn error_in(v: &Value) -> Option<String> {
    let e = v.get("error")?;
    Some(match e {
        Value::String(s) => s.clone(),
        _ => e
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| e.to_string()),
    })
}

/// Read one streamed JSON payload (an SSE `data:` line or an NDJSON line).
pub fn parse_stream_payload(kind: ProviderKind, v: &Value) -> Result<Piece, AiError> {
    if let Some(msg) = error_in(v) {
        return Err(AiError::new(AiErrorKind::Server, msg));
    }
    let mut p = Piece::default();
    match kind {
        ProviderKind::OpenAi | ProviderKind::OpenAiCompatible => {
            if let Some(choice) = v.get("choices").and_then(|c| c.get(0)) {
                if let Some(t) = choice.pointer("/delta/content").and_then(Value::as_str) {
                    p.text.push_str(t);
                }
                if let Some(f) = choice.get("finish_reason").and_then(Value::as_str) {
                    p.finish_reason = Some(f.to_string());
                }
            }
            if let Some(u) = v.get("usage").filter(|u| u.is_object()) {
                merge_usage(
                    &mut p.usage,
                    u.get("prompt_tokens").and_then(Value::as_u64),
                    u.get("completion_tokens").and_then(Value::as_u64),
                );
            }
        }
        ProviderKind::Anthropic => match v.get("type").and_then(Value::as_str) {
            Some("content_block_delta") => {
                if v.pointer("/delta/type").and_then(Value::as_str) == Some("text_delta") {
                    if let Some(t) = v.pointer("/delta/text").and_then(Value::as_str) {
                        p.text.push_str(t);
                    }
                }
            }
            Some("message_start") => {
                merge_usage(
                    &mut p.usage,
                    v.pointer("/message/usage/input_tokens")
                        .and_then(Value::as_u64),
                    None,
                );
            }
            Some("message_delta") => {
                p.finish_reason = v
                    .pointer("/delta/stop_reason")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                merge_usage(
                    &mut p.usage,
                    None,
                    v.pointer("/usage/output_tokens").and_then(Value::as_u64),
                );
            }
            Some("message_stop") => p.done = true,
            _ => {}
        },
        ProviderKind::Gemini => {
            if let Some(c) = v.get("candidates").and_then(|c| c.get(0)) {
                for part in c
                    .pointer("/content/parts")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    // Skip "thought" summaries from thinking models.
                    if part.get("thought").and_then(Value::as_bool) == Some(true) {
                        continue;
                    }
                    if let Some(t) = part.get("text").and_then(Value::as_str) {
                        p.text.push_str(t);
                    }
                }
                p.finish_reason = c
                    .get("finishReason")
                    .and_then(Value::as_str)
                    .map(str::to_string);
            }
            if let Some(u) = v.get("usageMetadata") {
                merge_usage(
                    &mut p.usage,
                    u.get("promptTokenCount").and_then(Value::as_u64),
                    u.get("candidatesTokenCount").and_then(Value::as_u64),
                );
            }
            if v.get("candidates").is_none() {
                if let Some(reason) = v
                    .pointer("/promptFeedback/blockReason")
                    .and_then(Value::as_str)
                {
                    return Err(AiError::new(
                        AiErrorKind::BadRequest,
                        format!("the provider blocked the prompt ({reason})"),
                    ));
                }
            }
        }
        ProviderKind::Ollama => {
            if let Some(t) = v.pointer("/message/content").and_then(Value::as_str) {
                p.text.push_str(t);
            }
            if v.get("done").and_then(Value::as_bool) == Some(true) {
                p.done = true;
                p.finish_reason = v
                    .get("done_reason")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                merge_usage(
                    &mut p.usage,
                    v.get("prompt_eval_count").and_then(Value::as_u64),
                    v.get("eval_count").and_then(Value::as_u64),
                );
            }
        }
    }
    Ok(p)
}

/// Read a complete (non-streamed) response body.
pub fn parse_full(kind: ProviderKind, v: &Value) -> Result<Piece, AiError> {
    if let Some(msg) = error_in(v) {
        return Err(AiError::new(AiErrorKind::Server, msg));
    }
    let mut p = match kind {
        ProviderKind::OpenAi | ProviderKind::OpenAiCompatible => {
            let choice = v.get("choices").and_then(|c| c.get(0)).ok_or_else(|| {
                AiError::new(AiErrorKind::Protocol, "the response has no choices")
            })?;
            let mut p = Piece {
                text: choice
                    .pointer("/message/content")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                finish_reason: choice
                    .get("finish_reason")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                ..Piece::default()
            };
            if let Some(u) = v.get("usage") {
                merge_usage(
                    &mut p.usage,
                    u.get("prompt_tokens").and_then(Value::as_u64),
                    u.get("completion_tokens").and_then(Value::as_u64),
                );
            }
            p
        }
        ProviderKind::Anthropic => {
            let blocks = v.get("content").and_then(Value::as_array).ok_or_else(|| {
                AiError::new(AiErrorKind::Protocol, "the response has no content")
            })?;
            let mut p = Piece {
                text: blocks
                    .iter()
                    .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                    .filter_map(|b| b.get("text").and_then(Value::as_str))
                    .collect(),
                finish_reason: v
                    .get("stop_reason")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                ..Piece::default()
            };
            if let Some(u) = v.get("usage") {
                merge_usage(
                    &mut p.usage,
                    u.get("input_tokens").and_then(Value::as_u64),
                    u.get("output_tokens").and_then(Value::as_u64),
                );
            }
            p
        }
        ProviderKind::Gemini | ProviderKind::Ollama => parse_stream_payload(kind, v)?,
    };
    p.done = true;
    Ok(p)
}

/// The error for a non-success HTTP status, with the provider's message
/// when the body has one.
pub fn http_error(status: u16, body: &str) -> AiError {
    let provider_msg = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| error_in(&v))
        .or_else(|| {
            let t = body.trim();
            (!t.is_empty() && t.len() < 500 && !t.starts_with('<')).then(|| t.to_string())
        });
    let kind = match status {
        401 | 403 => AiErrorKind::Auth,
        404 => AiErrorKind::NotFound,
        408 | 504 => AiErrorKind::Timeout,
        429 => AiErrorKind::RateLimited,
        400..=499 => AiErrorKind::BadRequest,
        _ => AiErrorKind::Server,
    };
    let what = match kind {
        AiErrorKind::Auth => "the provider rejected the API key",
        AiErrorKind::NotFound => "not found (check the endpoint and model)",
        AiErrorKind::RateLimited => "rate limited or out of quota",
        AiErrorKind::Timeout => "the provider timed out",
        AiErrorKind::BadRequest => "the provider rejected the request",
        _ => "the provider had an error",
    };
    let message = match provider_msg {
        Some(m) => format!("{what} (HTTP {status}): {m}"),
        None => format!("{what} (HTTP {status})"),
    };
    AiError {
        kind,
        message,
        status: Some(status),
    }
}

/// Splits a byte stream into complete lines, across chunk boundaries.
#[derive(Default)]
pub struct LineSplitter {
    buf: Vec<u8>,
}

impl LineSplitter {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(chunk);
        let mut lines = Vec::new();
        while let Some(i) = self.buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=i).collect();
            let s = String::from_utf8_lossy(&line);
            lines.push(s.trim_end_matches(['\r', '\n']).to_string());
        }
        lines
    }

    /// Whatever is left after the stream ends.
    pub fn finish(&mut self) -> Option<String> {
        let rest = std::mem::take(&mut self.buf);
        let s = String::from_utf8_lossy(&rest).trim().to_string();
        (!s.is_empty()).then_some(s)
    }

    pub fn pending(&self) -> usize {
        self.buf.len()
    }
}

/// The JSON payload of a stream line, if it carries one. `Ok(None)` for
/// comments, event names, blank lines and the OpenAI `[DONE]` marker.
pub fn line_payload(framing: Framing, line: &str) -> Result<Option<Value>, AiError> {
    let data = match framing {
        Framing::Sse => match line.strip_prefix("data:") {
            Some(d) => d.trim(),
            None => return Ok(None),
        },
        Framing::NdJson => line.trim(),
    };
    if data.is_empty() || data == "[DONE]" {
        return Ok(None);
    }
    serde_json::from_str(data).map(Some).map_err(|_| {
        AiError::new(
            AiErrorKind::Protocol,
            "the provider sent a stream line that is not JSON",
        )
    })
}
