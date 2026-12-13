//! Time a workspace search: `cargo run --release -p saras-search --example
//! search_bench -- <folder> <pattern> [--regex] [--no-ignore]`.
use saras_search::{search, SearchQuery};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (Some(root), Some(pattern)) = (args.first(), args.get(1)) else {
        eprintln!("usage: search_bench <folder> <pattern> [--regex] [--no-ignore]");
        std::process::exit(2);
    };
    let query = SearchQuery {
        pattern: pattern.clone(),
        is_regex: args.iter().any(|a| a == "--regex"),
        case_sensitive: false,
        whole_word: false,
        include: vec![],
        exclude: vec![],
        use_ignore_files: !args.iter().any(|a| a == "--no-ignore"),
        include_hidden: false,
        replacement: None,
        max_results: 20_000,
        max_file_bytes: 32 * 1024 * 1024,
    };
    let started = Instant::now();
    let mut first: Option<f64> = None;
    let summary = search(
        std::path::Path::new(root),
        &query,
        &[],
        &AtomicBool::new(false),
        |_| {
            first.get_or_insert_with(|| started.elapsed().as_secs_f64() * 1000.0);
        },
    )
    .expect("search failed");
    println!(
        "{} files searched, {} matches in {} files, {:.0} ms total, first result after {:.1} ms (truncated: {}, binary skipped: {})",
        summary.files_searched,
        summary.matches,
        summary.files_matched,
        started.elapsed().as_secs_f64() * 1000.0,
        first.unwrap_or(0.0),
        summary.truncated,
        summary.skipped_binary
    );
}
