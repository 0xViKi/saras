//! Types shared with the UI (exported to TypeScript).

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The wire protocol a provider speaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ProviderKind {
    OpenAi,
    Anthropic,
    Gemini,
    Ollama,
    /// Any server with OpenAI's chat-completions API (LM Studio, llama.cpp,
    /// vLLM, OpenRouter, ...).
    OpenAiCompatible,
}

impl ProviderKind {
    pub fn default_endpoint(self) -> &'static str {
        match self {
            Self::OpenAi => "https://api.openai.com/v1",
            Self::Anthropic => "https://api.anthropic.com",
            Self::Gemini => "https://generativelanguage.googleapis.com",
            Self::Ollama => "http://localhost:11434",
            Self::OpenAiCompatible => "http://localhost:1234/v1",
        }
    }

    /// Whether requests need an API key.
    pub fn needs_key(self) -> bool {
        matches!(self, Self::OpenAi | Self::Anthropic | Self::Gemini)
    }
}

/// Everything needed to call a provider, except the key.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProviderConfig {
    pub kind: ProviderKind,
    /// Base URL; empty for the provider's default.
    pub endpoint: String,
    pub model: String,
    pub temperature: Option<f32>,
    /// Maximum tokens to generate.
    pub max_tokens: Option<u32>,
    /// Longest wait for the server to send anything, in seconds.
    pub timeout_secs: u32,
    pub stream: bool,
}

impl ProviderConfig {
    /// The endpoint to use, without a trailing slash.
    pub fn base(&self) -> String {
        let e = self.endpoint.trim();
        let e = if e.is_empty() {
            self.kind.default_endpoint()
        } else {
            e
        };
        e.trim_end_matches('/').to_string()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Role {
    System,
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ChatMessage {
    pub role: Role,
    pub content: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Usage {
    #[ts(type = "number | null")]
    pub input_tokens: Option<u64>,
    #[ts(type = "number | null")]
    pub output_tokens: Option<u64>,
}

/// Streamed to the UI while a response arrives.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", tag = "kind")]
#[ts(export)]
pub enum ChatEvent {
    Delta { text: String },
}

/// The finished response.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ChatOutcome {
    pub text: String,
    pub finish_reason: Option<String>,
    pub usage: Option<Usage>,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum AiErrorKind {
    /// Bad or missing configuration (model, endpoint, key).
    Config,
    /// The provider refused the key.
    Auth,
    RateLimited,
    NotFound,
    BadRequest,
    Server,
    /// Could not reach the server.
    Network,
    Timeout,
    /// The response was not in the expected format.
    Protocol,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AiError {
    pub kind: AiErrorKind,
    pub message: String,
    pub status: Option<u16>,
}

impl AiError {
    pub fn new(kind: AiErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            status: None,
        }
    }

    /// Remove every occurrence of `secret` from the message.
    pub fn redacted(mut self, secret: Option<&str>) -> Self {
        if let Some(s) = secret.filter(|s| s.len() >= 4) {
            self.message = self.message.replace(s, "[redacted]");
        }
        self
    }
}

impl std::fmt::Display for AiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AiError {}
