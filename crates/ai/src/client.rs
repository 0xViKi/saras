//! Sending requests: streaming, cancellation, timeouts and size limits.

use crate::protocol::{self, framing, line_payload, HttpRequest, LineSplitter, Method};
use crate::types::{AiError, AiErrorKind, ChatEvent, ChatMessage, ChatOutcome, ProviderConfig};
use futures_util::StreamExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Notify;

/// Largest response Saras keeps (text).
pub const MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
/// Largest request body Saras sends.
pub const MAX_REQUEST_BYTES: usize = 8 * 1024 * 1024;
/// Longest single stream line accepted.
const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;
/// Largest error or model-list body read.
const MAX_SMALL_BODY: usize = 4 * 1024 * 1024;

/// Cancels a running request.
#[derive(Clone, Default)]
pub struct Cancel(Arc<(AtomicBool, Notify)>);

impl Cancel {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0 .0.store(true, Ordering::SeqCst);
        self.0 .1.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.0 .0.load(Ordering::SeqCst)
    }

    async fn cancelled(&self) {
        loop {
            let notified = self.0 .1.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

fn client(timeout_secs: u32) -> Result<reqwest::Client, AiError> {
    let t = Duration::from_secs(u64::from(timeout_secs.clamp(5, 3600)));
    reqwest::Client::builder()
        .user_agent(concat!("Saras/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(t.min(Duration::from_secs(30)))
        .read_timeout(t)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| AiError::new(AiErrorKind::Network, format!("could not set up HTTPS: {e}")))
}

fn transport_error(e: &reqwest::Error) -> AiError {
    // reqwest messages include the URL but never headers, so no key.
    if e.is_timeout() {
        AiError::new(
            AiErrorKind::Timeout,
            "the provider did not respond in time (see the timeout setting)",
        )
    } else if e.is_connect() {
        let host = e
            .url()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_default();
        AiError::new(
            AiErrorKind::Network,
            format!("could not connect to {host}; check the endpoint and your network"),
        )
    } else {
        AiError::new(AiErrorKind::Network, format!("network error: {e}"))
    }
}

async fn send(c: &reqwest::Client, req: &HttpRequest) -> Result<reqwest::Response, AiError> {
    let mut b = match req.method {
        Method::Get => c.get(&req.url),
        Method::Post => c.post(&req.url),
    };
    for (k, v) in &req.headers {
        b = b.header(k, v);
    }
    if let Some(body) = &req.body {
        let bytes = serde_json::to_vec(body).expect("serialisable");
        if bytes.len() > MAX_REQUEST_BYTES {
            return Err(AiError::new(
                AiErrorKind::Config,
                format!(
                    "the request is {} MB; the limit is {} MB. Attach less context.",
                    bytes.len() >> 20,
                    MAX_REQUEST_BYTES >> 20
                ),
            ));
        }
        b = b.body(bytes);
    }
    let resp = b.send().await.map_err(|e| transport_error(&e))?;
    if resp.status().is_redirection() {
        return Err(AiError::new(
            AiErrorKind::Config,
            format!(
                "the endpoint redirected (HTTP {}); use the final URL as the endpoint",
                resp.status().as_u16()
            ),
        ));
    }
    Ok(resp)
}

async fn read_small(resp: reqwest::Response) -> Result<String, AiError> {
    let mut out = Vec::new();
    let mut s = resp.bytes_stream();
    while let Some(chunk) = s.next().await {
        let chunk = chunk.map_err(|e| transport_error(&e))?;
        out.extend_from_slice(&chunk);
        if out.len() > MAX_SMALL_BODY {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

/// Send a chat and stream the answer through `on_event`.
pub async fn chat(
    cfg: &ProviderConfig,
    messages: &[ChatMessage],
    key: Option<&str>,
    cancel: &Cancel,
    mut on_event: impl FnMut(ChatEvent),
) -> Result<ChatOutcome, AiError> {
    let run = async {
        let req = protocol::chat_request(cfg, messages, key)?;
        let c = client(cfg.timeout_secs)?;
        let resp = send(&c, &req).await?;
        let status = resp.status().as_u16();
        if !resp.status().is_success() {
            let body = read_small(resp).await?;
            return Err(protocol::http_error(status, &body));
        }
        let mut out = ChatOutcome::default();
        if !cfg.stream {
            let body = read_small(resp).await?;
            let v: serde_json::Value = serde_json::from_str(&body).map_err(|_| {
                AiError::new(
                    AiErrorKind::Protocol,
                    "the provider's response was not JSON",
                )
            })?;
            let p = protocol::parse_full(cfg.kind, &v)?;
            if !p.text.is_empty() {
                on_event(ChatEvent::Delta {
                    text: p.text.clone(),
                });
            }
            out.text = p.text;
            out.finish_reason = p.finish_reason;
            out.usage = p.usage;
            return Ok(out);
        }
        let framing = framing(cfg.kind);
        let mut lines = LineSplitter::default();
        let mut stream = resp.bytes_stream();
        let mut handle = |line: &str, out: &mut ChatOutcome| -> Result<bool, AiError> {
            let Some(v) = line_payload(framing, line)? else {
                return Ok(false);
            };
            let p = protocol::parse_stream_payload(cfg.kind, &v)?;
            if !p.text.is_empty() {
                if out.text.len() + p.text.len() > MAX_RESPONSE_BYTES {
                    return Err(AiError::new(
                        AiErrorKind::Protocol,
                        "the response is larger than 16 MB and was stopped",
                    ));
                }
                out.text.push_str(&p.text);
                on_event(ChatEvent::Delta { text: p.text });
            }
            if p.finish_reason.is_some() {
                out.finish_reason = p.finish_reason;
            }
            if let Some(u) = p.usage {
                let cur = out.usage.get_or_insert_with(Default::default);
                if u.input_tokens.is_some() {
                    cur.input_tokens = u.input_tokens;
                }
                if u.output_tokens.is_some() {
                    cur.output_tokens = u.output_tokens;
                }
            }
            Ok(p.done)
        };
        'read: while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| transport_error(&e))?;
            for line in lines.push(&chunk) {
                if handle(&line, &mut out)? {
                    break 'read;
                }
            }
            if lines.pending() > MAX_LINE_BYTES {
                return Err(AiError::new(
                    AiErrorKind::Protocol,
                    "the provider sent an overlong stream line",
                ));
            }
        }
        if let Some(rest) = lines.finish() {
            handle(&rest, &mut out)?;
        }
        Ok(out)
    };
    tokio::select! {
        r = run => r.map_err(|e| e.redacted(key)),
        () = cancel.cancelled() => Ok(ChatOutcome { cancelled: true, ..ChatOutcome::default() }),
    }
}

/// The provider's model ids.
pub async fn list_models(cfg: &ProviderConfig, key: Option<&str>) -> Result<Vec<String>, AiError> {
    let run = async {
        let req = protocol::models_request(cfg, key)?;
        let c = client(cfg.timeout_secs.min(30))?;
        let resp = send(&c, &req).await?;
        let status = resp.status().as_u16();
        let body = read_small(resp).await?;
        if !(200..300).contains(&status) {
            return Err(protocol::http_error(status, &body));
        }
        let v: serde_json::Value = serde_json::from_str(&body)
            .map_err(|_| AiError::new(AiErrorKind::Protocol, "the model list was not JSON"))?;
        protocol::parse_models(cfg.kind, &v)
    };
    run.await.map_err(|e| e.redacted(key))
}
