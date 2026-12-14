use crate::protocol::{self, line_payload, Framing, LineSplitter};
use crate::*;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::time::Duration;

fn cfg(kind: ProviderKind, endpoint: &str, stream: bool) -> ProviderConfig {
    ProviderConfig {
        kind,
        endpoint: endpoint.into(),
        model: "m-1".into(),
        temperature: Some(0.2),
        max_tokens: Some(100),
        timeout_secs: 10,
        stream,
    }
}

fn msgs() -> Vec<ChatMessage> {
    vec![
        ChatMessage {
            role: Role::System,
            content: "be brief".into(),
        },
        ChatMessage {
            role: Role::User,
            content: "hi".into(),
        },
    ]
}

#[test]
fn request_shapes() {
    let r =
        protocol::chat_request(&cfg(ProviderKind::OpenAi, "", true), &msgs(), Some("sk")).unwrap();
    assert_eq!(r.url, "https://api.openai.com/v1/chat/completions");
    assert!(r
        .headers
        .contains(&("authorization".into(), "Bearer sk".into())));
    let b = r.body.unwrap();
    assert_eq!(b["max_completion_tokens"], 100);
    assert_eq!(b["stream_options"]["include_usage"], true);
    assert_eq!(b["messages"][0]["role"], "system");

    let r = protocol::chat_request(
        &cfg(ProviderKind::OpenAiCompatible, "http://h:1/v1/", false),
        &msgs(),
        None,
    )
    .unwrap();
    assert_eq!(r.url, "http://h:1/v1/chat/completions");
    assert_eq!(r.body.as_ref().unwrap()["max_tokens"], 100);
    assert!(r.headers.iter().all(|(k, _)| k != "authorization"));

    let mut m = msgs();
    m.push(ChatMessage {
        role: Role::User,
        content: "again".into(),
    });
    let r = protocol::chat_request(
        &cfg(
            ProviderKind::Anthropic,
            "https://api.anthropic.com/v1",
            true,
        ),
        &m,
        Some("ak"),
    )
    .unwrap();
    assert_eq!(r.url, "https://api.anthropic.com/v1/messages");
    assert!(r.headers.contains(&("x-api-key".into(), "ak".into())));
    let b = r.body.unwrap();
    assert_eq!(b["system"], "be brief");
    assert_eq!(
        b["messages"].as_array().unwrap().len(),
        1,
        "consecutive user turns are merged"
    );
    assert_eq!(b["messages"][0]["content"], "hi\n\nagain");

    let r =
        protocol::chat_request(&cfg(ProviderKind::Gemini, "", true), &msgs(), Some("gk")).unwrap();
    assert_eq!(
        r.url,
        "https://generativelanguage.googleapis.com/v1beta/models/m-1:streamGenerateContent?alt=sse"
    );
    assert!(!r.url.contains("gk"), "the key never goes in the URL");
    let b = r.body.unwrap();
    assert_eq!(b["systemInstruction"]["parts"][0]["text"], "be brief");
    assert_eq!(b["generationConfig"]["maxOutputTokens"], 100);

    let r = protocol::chat_request(&cfg(ProviderKind::Ollama, "", false), &msgs(), None).unwrap();
    assert_eq!(r.url, "http://localhost:11434/api/chat");
    assert_eq!(r.body.unwrap()["options"]["num_predict"], 100);
}

#[test]
fn request_validation() {
    let e =
        protocol::chat_request(&cfg(ProviderKind::OpenAi, "", true), &msgs(), None).unwrap_err();
    assert_eq!(e.kind, AiErrorKind::Config);
    let mut c = cfg(ProviderKind::Gemini, "", true);
    c.model = "a/../b".into();
    assert!(protocol::chat_request(&c, &msgs(), Some("k")).is_err());
    c.model = "models/gemini-2.5-flash".into();
    assert!(protocol::chat_request(&c, &msgs(), Some("k"))
        .unwrap()
        .url
        .contains("/models/gemini-2.5-flash:"));
    c.model = "x y".into();
    assert!(protocol::chat_request(&c, &msgs(), Some("k")).is_err());
    let only_system = vec![ChatMessage {
        role: Role::System,
        content: "s".into(),
    }];
    assert!(
        protocol::chat_request(&cfg(ProviderKind::Ollama, "", true), &only_system, None).is_err()
    );
}

#[test]
fn stream_payloads() {
    let p = |k, v: Value| protocol::parse_stream_payload(k, &v).unwrap();
    assert_eq!(
        p(
            ProviderKind::OpenAi,
            json!({"choices":[{"delta":{"content":"ab"},"finish_reason":null}]})
        )
        .text,
        "ab"
    );
    let u = p(
        ProviderKind::OpenAi,
        json!({"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4}}),
    )
    .usage
    .unwrap();
    assert_eq!((u.input_tokens, u.output_tokens), (Some(3), Some(4)));
    assert_eq!(
        p(
            ProviderKind::Anthropic,
            json!({"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}})
        )
        .text,
        "x"
    );
    assert_eq!(p(ProviderKind::Anthropic, json!({"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{"}})).text, "");
    assert!(p(ProviderKind::Anthropic, json!({"type":"message_stop"})).done);
    let g = p(
        ProviderKind::Gemini,
        json!({"candidates":[{"content":{"parts":[{"text":"think","thought":true},{"text":"yes"}]},"finishReason":"STOP"}]}),
    );
    assert_eq!(
        (g.text.as_str(), g.finish_reason.as_deref()),
        ("yes", Some("STOP"))
    );
    let o = p(
        ProviderKind::Ollama,
        json!({"message":{"content":""},"done":true,"done_reason":"stop","eval_count":9}),
    );
    assert!(o.done);
    assert_eq!(o.usage.unwrap().output_tokens, Some(9));
    let e = protocol::parse_stream_payload(
        ProviderKind::Anthropic,
        &json!({"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}),
    )
    .unwrap_err();
    assert_eq!(e.message, "Overloaded");
    assert!(protocol::parse_stream_payload(
        ProviderKind::Ollama,
        &json!({"error":"model not found"})
    )
    .is_err());
}

#[test]
fn full_responses_and_errors() {
    let a = protocol::parse_full(ProviderKind::Anthropic, &json!({"content":[{"type":"thinking","thinking":"..."},{"type":"text","text":"done"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":2}})).unwrap();
    assert_eq!(a.text, "done");
    let o = protocol::parse_full(
        ProviderKind::OpenAi,
        &json!({"choices":[{"message":{"content":"hey"},"finish_reason":"stop"}]}),
    )
    .unwrap();
    assert_eq!(o.text, "hey");
    let e = protocol::http_error(401, r#"{"error":{"message":"Incorrect API key provided"}}"#);
    assert_eq!(e.kind, AiErrorKind::Auth);
    assert!(e.message.contains("Incorrect API key"));
    assert_eq!(protocol::http_error(429, "").kind, AiErrorKind::RateLimited);
    assert_eq!(
        protocol::http_error(503, "<html>bad gateway</html>").message,
        "the provider had an error (HTTP 503)"
    );
    let red = AiError::new(AiErrorKind::Auth, "key sk-abcdef is wrong").redacted(Some("sk-abcdef"));
    assert_eq!(red.message, "key [redacted] is wrong");
}

#[test]
fn models() {
    let m = protocol::parse_models(ProviderKind::Gemini, &json!({"models":[
        {"name":"models/gemini-b","supportedGenerationMethods":["generateContent"]},
        {"name":"models/embed","supportedGenerationMethods":["embedContent"]},
        {"name":"models/gemini-a","supportedGenerationMethods":["generateContent","countTokens"]}]})).unwrap();
    assert_eq!(m, vec!["gemini-a", "gemini-b"]);
    assert_eq!(
        protocol::parse_models(
            ProviderKind::Ollama,
            &json!({"models":[{"name":"llama3.2:3b"}]})
        )
        .unwrap(),
        vec!["llama3.2:3b"]
    );
    assert_eq!(
        protocol::parse_models(
            ProviderKind::OpenAi,
            &json!({"data":[{"id":"b"},{"id":"a"}]})
        )
        .unwrap(),
        vec!["a", "b"]
    );
    assert!(protocol::parse_models(ProviderKind::OpenAi, &json!({"oops":1})).is_err());
}

#[test]
fn line_splitting() {
    let mut s = LineSplitter::default();
    assert!(s.push(b"data: {\"a\"").is_empty());
    assert_eq!(
        s.push(b":1}\r\n\r\nevent: x\n"),
        vec!["data: {\"a\":1}", "", "event: x"]
    );
    assert_eq!(s.push("data: \u{e9}".as_bytes()), Vec::<String>::new());
    assert_eq!(s.finish().as_deref(), Some("data: \u{e9}"));
    assert_eq!(line_payload(Framing::Sse, "data: [DONE]").unwrap(), None);
    assert_eq!(line_payload(Framing::Sse, ": keep-alive").unwrap(), None);
    assert_eq!(
        line_payload(Framing::Sse, "data: {\"x\":2}").unwrap(),
        Some(json!({"x":2}))
    );
    assert!(line_payload(Framing::NdJson, "nope").is_err());
}

// ---- Against a local HTTP server -------------------------------------

struct Seen {
    request_line: String,
    headers: Vec<(String, String)>,
    body: Value,
}

/// Serve one request with `status` and `chunks` (sent with pauses), and
/// report what was received.
fn serve(
    status: u16,
    content_type: &str,
    chunks: Vec<String>,
    pause_ms: u64,
) -> (String, mpsc::Receiver<Seen>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = format!("http://{}", l.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    let ct = content_type.to_string();
    std::thread::spawn(move || {
        let (stream, _) = l.accept().unwrap();
        let mut r = BufReader::new(stream.try_clone().unwrap());
        let mut request_line = String::new();
        r.read_line(&mut request_line).unwrap();
        let mut headers = Vec::new();
        let mut len = 0usize;
        loop {
            let mut h = String::new();
            r.read_line(&mut h).unwrap();
            let h = h.trim_end();
            if h.is_empty() {
                break;
            }
            let (k, v) = h.split_once(':').unwrap();
            let (k, v) = (k.trim().to_ascii_lowercase(), v.trim().to_string());
            if k == "content-length" {
                len = v.parse().unwrap();
            }
            headers.push((k, v));
        }
        let mut body = vec![0u8; len];
        r.read_exact(&mut body).unwrap();
        let body = if body.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&body).unwrap()
        };
        tx.send(Seen {
            request_line: request_line.trim().to_string(),
            headers,
            body,
        })
        .unwrap();
        let mut w = stream;
        let reason = if status == 200 { "OK" } else { "Error" };
        let _ = write!(
            w,
            "HTTP/1.1 {status} {reason}\r\ncontent-type: {ct}\r\nconnection: close\r\n\r\n"
        );
        for c in chunks {
            if w.write_all(c.as_bytes()).is_err() {
                return;
            }
            let _ = w.flush();
            std::thread::sleep(Duration::from_millis(pause_ms));
        }
    });
    (addr, rx)
}

fn header<'a>(s: &'a Seen, k: &str) -> Option<&'a str> {
    s.headers
        .iter()
        .find(|(n, _)| n == k)
        .map(|(_, v)| v.as_str())
}

async fn run_chat(
    c: &ProviderConfig,
    key: Option<&str>,
) -> (Result<ChatOutcome, AiError>, Vec<String>) {
    let mut deltas = Vec::new();
    let r = chat(c, &msgs(), key, &Cancel::new(), |e| match e {
        ChatEvent::Delta { text } => deltas.push(text),
    })
    .await;
    (r, deltas)
}

#[tokio::test]
async fn openai_stream_end_to_end() {
    let (url, rx) = serve(
        200,
        "text/event-stream",
        vec![
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"Hel\"}}]}\n\n".into(),
            "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"},\"finish_reason\":null}]}\n".into(),
            "\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n".into(),
            "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":2}}\n\ndata: [DONE]\n\n".into(),
        ],
        5,
    );
    let (r, deltas) = run_chat(
        &cfg(ProviderKind::OpenAiCompatible, &format!("{url}/v1"), true),
        Some("sk-local"),
    )
    .await;
    let out = r.unwrap();
    assert_eq!(out.text, "Hello");
    assert_eq!(deltas, vec!["Hel", "lo"]);
    assert_eq!(out.finish_reason.as_deref(), Some("stop"));
    assert_eq!(out.usage.unwrap().output_tokens, Some(2));
    let seen = rx.recv().unwrap();
    assert_eq!(seen.request_line, "POST /v1/chat/completions HTTP/1.1");
    assert_eq!(header(&seen, "authorization"), Some("Bearer sk-local"));
    assert_eq!(seen.body["stream"], true);
}

#[tokio::test]
async fn anthropic_stream_end_to_end() {
    let (url, rx) = serve(
        200,
        "text/event-stream",
        vec![
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":7}}}\n\n".into(),
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Bon\"}}\n\n".into(),
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"jour\"}}\n\n".into(),
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":3}}\n\n".into(),
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n".into(),
        ],
        5,
    );
    let (r, _) = run_chat(&cfg(ProviderKind::Anthropic, &url, true), Some("ak-1")).await;
    let out = r.unwrap();
    assert_eq!(out.text, "Bonjour");
    assert_eq!(
        out.usage,
        Some(Usage {
            input_tokens: Some(7),
            output_tokens: Some(3)
        })
    );
    let seen = rx.recv().unwrap();
    assert_eq!(seen.request_line, "POST /v1/messages HTTP/1.1");
    assert_eq!(header(&seen, "x-api-key"), Some("ak-1"));
    assert_eq!(header(&seen, "anthropic-version"), Some("2023-06-01"));
}

#[tokio::test]
async fn gemini_and_ollama_end_to_end() {
    let (url, rx) = serve(
        200,
        "text/event-stream",
        vec!["data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hola\"}],\"role\":\"model\"},\"finishReason\":\"STOP\"}],\"usageMetadata\":{\"promptTokenCount\":2,\"candidatesTokenCount\":1}}\r\n\r\n".into()],
        0,
    );
    let (r, _) = run_chat(&cfg(ProviderKind::Gemini, &url, true), Some("gk-1")).await;
    assert_eq!(r.unwrap().text, "Hola");
    let seen = rx.recv().unwrap();
    assert_eq!(
        seen.request_line,
        "POST /v1beta/models/m-1:streamGenerateContent?alt=sse HTTP/1.1"
    );
    assert_eq!(header(&seen, "x-goog-api-key"), Some("gk-1"));

    let (url, rx) = serve(
        200,
        "application/x-ndjson",
        vec![
            "{\"message\":{\"role\":\"assistant\",\"content\":\"Ci\"},\"done\":false}\n".into(),
            "{\"message\":{\"role\":\"assistant\",\"content\":\"ao\"},\"done\":false}\n{\"message\":{\"content\":\"\"},\"done\":true,\"done_reason\":\"stop\",\"prompt_eval_count\":4,\"eval_count\":2}".into(),
        ],
        5,
    );
    let (r, _) = run_chat(&cfg(ProviderKind::Ollama, &url, true), None).await;
    let out = r.unwrap();
    assert_eq!(out.text, "Ciao");
    assert_eq!(out.finish_reason.as_deref(), Some("stop"));
    let seen = rx.recv().unwrap();
    assert_eq!(seen.request_line, "POST /api/chat HTTP/1.1");
    assert!(header(&seen, "authorization").is_none());
    assert_eq!(seen.body["messages"][1]["content"], "hi");
}

#[tokio::test]
async fn non_streaming_and_http_errors() {
    let (url, _rx) = serve(
        200,
        "application/json",
        vec![r#"{"choices":[{"message":{"content":"whole"},"finish_reason":"stop"}]}"#.into()],
        0,
    );
    let (r, deltas) = run_chat(&cfg(ProviderKind::OpenAiCompatible, &url, false), None).await;
    assert_eq!(r.unwrap().text, "whole");
    assert_eq!(deltas, vec!["whole"]);

    let (url, _rx) = serve(
        401,
        "application/json",
        vec![r#"{"error":{"message":"Invalid key sk-secret-123"}}"#.into()],
        0,
    );
    let (r, _) = run_chat(
        &cfg(ProviderKind::OpenAi, &url, true),
        Some("sk-secret-123"),
    )
    .await;
    let e = r.unwrap_err();
    assert_eq!((e.kind, e.status), (AiErrorKind::Auth, Some(401)));
    assert!(!e.message.contains("sk-secret-123"), "{}", e.message);
}

#[tokio::test]
async fn cancel_and_timeout() {
    let chunks: Vec<String> = (0..50)
        .map(|i| format!("{{\"message\":{{\"content\":\"{i} \"}},\"done\":false}}\n"))
        .collect();
    let (url, _rx) = serve(200, "application/x-ndjson", chunks, 100);
    let cancel = Cancel::new();
    let c2 = cancel.clone();
    let mut got = 0;
    let started = std::time::Instant::now();
    let out = chat(
        &cfg(ProviderKind::Ollama, &url, true),
        &msgs(),
        None,
        &cancel,
        |_| {
            got += 1;
            if got == 2 {
                c2.cancel();
            }
        },
    )
    .await
    .unwrap();
    assert!(out.cancelled);
    assert!(started.elapsed() < Duration::from_secs(2));

    // A server that accepts but never answers hits the read timeout.
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        let (_s, _) = l.accept().unwrap();
        std::thread::sleep(Duration::from_secs(20));
    });
    let mut c = cfg(ProviderKind::Ollama, &url, true);
    c.timeout_secs = 5;
    let (r, _) = run_chat(&c, None).await;
    assert_eq!(r.unwrap_err().kind, AiErrorKind::Timeout);

    // Nothing listening.
    let (r, _) = run_chat(&cfg(ProviderKind::Ollama, "http://127.0.0.1:9", true), None).await;
    assert_eq!(r.unwrap_err().kind, AiErrorKind::Network);
}

#[tokio::test]
async fn model_listing() {
    let (url, rx) = serve(
        200,
        "application/json",
        vec![r#"{"models":[{"name":"qwen2.5-coder:7b"},{"name":"llama3.2:3b"}]}"#.into()],
        0,
    );
    let m = list_models(&cfg(ProviderKind::Ollama, &url, true), None)
        .await
        .unwrap();
    assert_eq!(m, vec!["llama3.2:3b", "qwen2.5-coder:7b"]);
    assert_eq!(rx.recv().unwrap().request_line, "GET /api/tags HTTP/1.1");
}
