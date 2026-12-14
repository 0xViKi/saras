//! AI provider adapters for Saras.
//!
//! Requests are made natively so that API keys never reach the webview.
//! Supported wire formats: OpenAI chat completions (also used for any
//! OpenAI-compatible server), Anthropic Messages, Google Gemini and
//! Ollama. Responses stream line by line and can be cancelled.

pub mod client;
pub mod protocol;
pub mod types;

pub use client::{chat, list_models, Cancel};
pub use types::*;

#[cfg(test)]
mod tests;
