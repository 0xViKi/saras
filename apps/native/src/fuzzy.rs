//! Fuzzy matching for quick open: the query's characters must appear in
//! order in the path. Matches in the file name, at word starts and in runs
//! score higher.

/// The score of `candidate` for `query` (higher is better), or `None` if it
/// doesn't match. `query` must already be lowercase and without spaces.
pub fn score(query: &str, candidate: &str) -> Option<i64> {
    if query.is_empty() {
        return Some(0);
    }
    let name_start = candidate.rfind(['/', '\\']).map_or(0, |i| i + 1);
    let cand: Vec<char> = candidate.chars().collect();
    let name_start = candidate[..name_start].chars().count();
    let q: Vec<char> = query.chars().collect();

    // Prefer a match that lies entirely within the file name.
    let in_name = match_from(&q, &cand, name_start);
    let positions = in_name.clone().or_else(|| match_from(&q, &cand, 0))?;

    let mut score: i64 = 0;
    let mut prev: Option<usize> = None;
    for &p in &positions {
        score += 1;
        if prev == Some(p.wrapping_sub(1)) {
            score += 5;
        }
        let at_boundary = p == 0 || matches!(cand[p - 1], '/' | '\\' | '_' | '-' | '.' | ' ');
        let camel = p > 0 && cand[p].is_uppercase() && cand[p - 1].is_lowercase();
        if at_boundary || camel {
            score += 4;
        }
        if p >= name_start {
            score += 2;
        }
        prev = Some(p);
    }
    if in_name.is_some() {
        score += 10;
        if positions.first() == Some(&name_start) {
            score += 6;
        }
    }
    // Shorter paths first among equals.
    score -= cand.len() as i64 / 8;
    Some(score)
}

/// Greedy left-to-right positions of `q` in `cand`, starting at `start`.
fn match_from(q: &[char], cand: &[char], start: usize) -> Option<Vec<usize>> {
    let mut out = Vec::with_capacity(q.len());
    let mut i = start;
    for &qc in q {
        let found = (i..cand.len()).find(|&j| eq(cand[j], qc))?;
        out.push(found);
        i = found + 1;
    }
    Some(out)
}

fn eq(c: char, lower_query: char) -> bool {
    c == lower_query || c.to_lowercase().eq(std::iter::once(lower_query))
}

/// The `limit` best-scoring `candidates` for `query`, best first.
pub fn top<'a>(query: &str, candidates: &'a [String], limit: usize) -> Vec<&'a String> {
    let q: String = query
        .chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect();
    if q.is_empty() {
        return candidates.iter().take(limit).collect();
    }
    let mut scored: Vec<(i64, &String)> = candidates
        .iter()
        .filter_map(|c| score(&q, c).map(|s| (s, c)))
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(b.1)));
    scored.into_iter().take(limit).map(|(_, c)| c).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn subsequence_required() {
        assert!(score("wbr", "src/workbench.rs").is_some());
        assert!(score("xyz", "src/workbench.rs").is_none());
        assert!(score("rsw", "src/workbench.rs").is_none());
    }

    #[test]
    fn file_name_beats_directory() {
        let c = names(&["docs/main/readme.md", "src/main.rs", "main/other.txt"]);
        assert_eq!(top("main", &c, 3)[0], "src/main.rs");
    }

    #[test]
    fn word_starts_and_runs_rank_higher() {
        let c = names(&["src/large_view.rs", "src/language.rs"]);
        assert_eq!(top("lv", &c, 2)[0], "src/large_view.rs");
        let c = names(&["a/s_e_t_t_i_n_g_s.rs", "a/settings.rs"]);
        assert_eq!(top("settings", &c, 2)[0], "a/settings.rs");
    }

    #[test]
    fn case_and_spaces_ignored() {
        let c = names(&["src/Workbench.rs"]);
        assert_eq!(top("WORK bench", &c, 1).len(), 1);
    }

    #[test]
    fn non_ascii() {
        let c = names(&["notes/über/größe.md"]);
        assert_eq!(top("größe", &c, 1).len(), 1);
        assert_eq!(top("ÜB", &c, 1).len(), 1);
    }

    #[test]
    fn empty_query_keeps_order() {
        let c = names(&["b", "a"]);
        assert_eq!(top("", &c, 5), vec!["b", "a"]);
    }
}
