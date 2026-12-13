use regex::{Regex, RegexBuilder};
use saras_core::{CoreError, CoreResult};
use serde::Deserialize;
use ts_rs::TS;

/// Longest pattern accepted, in bytes.
pub const MAX_PATTERN_LEN: usize = 10_000;
/// Memory budget for a compiled pattern. Patterns that need more (very
/// large repetitions such as `\w{1000}{1000}`) are refused instead of
/// slowing the search down.
const REGEX_SIZE_LIMIT: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SearchQuery {
    pub pattern: String,
    #[serde(default)]
    pub is_regex: bool,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    /// Glob patterns (gitignore syntax, relative to the root). When any are
    /// given, only matching files are searched.
    #[serde(default)]
    pub include: Vec<String>,
    /// Glob patterns of files and folders to skip.
    #[serde(default)]
    pub exclude: Vec<String>,
    /// Honour `.gitignore`, `.ignore` and global Git excludes.
    #[serde(default = "yes")]
    pub use_ignore_files: bool,
    #[serde(default)]
    pub include_hidden: bool,
    /// Text to replace each match with. In regex mode `$1` and `${name}`
    /// insert capture groups and `$$` inserts a dollar sign.
    #[serde(default)]
    pub replacement: Option<String>,
    /// Stop after this many matches in total.
    #[ts(type = "number")]
    pub max_results: usize,
    /// Skip files larger than this.
    #[ts(type = "number")]
    pub max_file_bytes: u64,
}

fn yes() -> bool {
    true
}

/// A query ready to run.
#[derive(Debug, Clone)]
pub struct CompiledQuery {
    pub regex: Regex,
    /// `None` when not replacing. Literal replacements have `$` escaped.
    pub replacement: Option<String>,
}

impl CompiledQuery {
    pub fn new(q: &SearchQuery) -> CoreResult<Self> {
        if q.pattern.is_empty() {
            return Err(CoreError::InvalidInput(
                "the search pattern is empty".into(),
            ));
        }
        if q.pattern.len() > MAX_PATTERN_LEN {
            return Err(CoreError::InvalidInput(format!(
                "the search pattern is longer than {MAX_PATTERN_LEN} bytes"
            )));
        }
        let mut source = if q.is_regex {
            q.pattern.clone()
        } else {
            regex::escape(&q.pattern)
        };
        if q.whole_word {
            source = format!(r"\b(?:{source})\b");
        }
        let regex = RegexBuilder::new(&source)
            .case_insensitive(!q.case_sensitive)
            .multi_line(true)
            .size_limit(REGEX_SIZE_LIMIT)
            .dfa_size_limit(REGEX_SIZE_LIMIT)
            .build()
            .map_err(|e| CoreError::InvalidInput(regex_error(&e)))?;
        let replacement = q.replacement.as_ref().map(|r| {
            if q.is_regex {
                r.clone()
            } else {
                r.replace('$', "$$")
            }
        });
        Ok(Self { regex, replacement })
    }

    /// The replacement text for one match.
    pub fn expand(&self, caps: &regex::Captures<'_>) -> Option<String> {
        self.replacement.as_ref().map(|r| {
            let mut out = String::new();
            caps.expand(r, &mut out);
            out
        })
    }
}

fn regex_error(e: &regex::Error) -> String {
    match e {
        regex::Error::CompiledTooBig(_) => {
            "the pattern is too complex (it would need too much memory)".into()
        }
        regex::Error::Syntax(s) => format!("invalid regular expression:\n{s}"),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn query(pattern: &str) -> SearchQuery {
        SearchQuery {
            pattern: pattern.into(),
            is_regex: false,
            case_sensitive: false,
            whole_word: false,
            include: vec![],
            exclude: vec![],
            use_ignore_files: true,
            include_hidden: false,
            replacement: None,
            max_results: 1000,
            max_file_bytes: 1 << 20,
        }
    }

    #[test]
    fn literal_mode_escapes_metacharacters() {
        let c = CompiledQuery::new(&query("a.b(")).unwrap();
        assert!(c.regex.is_match("xa.b(y"));
        assert!(!c.regex.is_match("axb("));
    }

    #[test]
    fn case_and_whole_word() {
        let mut q = query("Foo");
        assert!(CompiledQuery::new(&q).unwrap().regex.is_match("foo"));
        q.case_sensitive = true;
        assert!(!CompiledQuery::new(&q).unwrap().regex.is_match("foo"));
        q.whole_word = true;
        let c = CompiledQuery::new(&q).unwrap();
        assert!(c.regex.is_match("a Foo b"));
        assert!(!c.regex.is_match("Foobar"));
    }

    #[test]
    fn literal_replacement_does_not_expand() {
        let mut q = query("x");
        q.replacement = Some("$1 cost".into());
        let c = CompiledQuery::new(&q).unwrap();
        let caps = c.regex.captures("x").unwrap();
        assert_eq!(c.expand(&caps).unwrap(), "$1 cost");

        let mut q = query(r"(\w+)@(\w+)");
        q.is_regex = true;
        q.replacement = Some("${2}:$1".into());
        let c = CompiledQuery::new(&q).unwrap();
        let caps = c.regex.captures("me@host").unwrap();
        assert_eq!(c.expand(&caps).unwrap(), "host:me");
    }

    #[test]
    fn rejects_bad_and_oversized_patterns() {
        let mut q = query("(");
        q.is_regex = true;
        assert!(CompiledQuery::new(&q).is_err());
        q.pattern = r"\w{1000}{1000}".into();
        let err = CompiledQuery::new(&q).unwrap_err().to_string();
        assert!(err.contains("too complex"), "{err}");
        assert!(CompiledQuery::new(&query("")).is_err());
        assert!(CompiledQuery::new(&query(&"a".repeat(MAX_PATTERN_LEN + 1))).is_err());
    }

    #[test]
    fn caret_and_dollar_match_per_line() {
        let mut q = query("^b$");
        q.is_regex = true;
        assert!(CompiledQuery::new(&q).unwrap().regex.is_match("a\nb\nc"));
    }
}
