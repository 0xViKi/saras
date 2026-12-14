//! Time large-file mode on a real file:
//! `cargo run --release -p saras-large-file --example large_bench -- <file> [pattern]`
//! Use `--make <file> <megabytes>` to generate a test file first.

use saras_large_file::{search, LargeFile, LargeSearchQuery};
use std::io::Write;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--make") {
        let mb: u64 = args[2].parse().expect("size in MB");
        let mut out = std::io::BufWriter::new(std::fs::File::create(&args[1]).unwrap());
        let mut written = 0u64;
        let mut i = 0u64;
        while written < mb << 20 {
            let line = format!("{i:>10} 2026-12-13T10:{:02}:{:02}Z INFO request id={:x} path=/api/items/{} status=200\n", i % 60, i % 59, i * 2654435761 % 0xffffffff, i % 9973);
            out.write_all(line.as_bytes()).unwrap();
            written += line.len() as u64;
            i += 1;
        }
        println!("wrote {i} lines, {written} bytes");
        return;
    }
    let path = std::path::Path::new(&args[0]);
    let t = Instant::now();
    let f = LargeFile::open(path, |_| {}).expect("open");
    let first = f.read_lines(0, 60).expect("first screen");
    println!(
        "open + first 60 lines: {:.1} ms ({} lines visible)",
        t.elapsed().as_secs_f64() * 1e3,
        first.lines.len()
    );
    while f.total_lines().unwrap().1 {
        std::thread::sleep(Duration::from_millis(2));
    }
    let (total, _) = f.total_lines().unwrap();
    println!(
        "index complete: {:.0} ms, {total} lines, {} bytes",
        t.elapsed().as_secs_f64() * 1e3,
        f.info.size
    );
    for target in [total / 2, total.saturating_sub(60)] {
        let t = Instant::now();
        let c = f.read_lines(target, 60).unwrap();
        println!(
            "read 60 lines at {target}: {:.2} ms ({} returned)",
            t.elapsed().as_secs_f64() * 1e3,
            c.lines.len()
        );
    }
    if let Some(pattern) = args.get(1) {
        let t = Instant::now();
        let q = LargeSearchQuery {
            pattern: pattern.clone(),
            is_regex: false,
            case_sensitive: true,
            whole_word: false,
            max_results: 10_000,
        };
        let s = search(
            &f.snapshot().unwrap(),
            &q,
            &AtomicBool::new(false),
            |_, _| {},
        )
        .unwrap();
        println!(
            "search {pattern:?}: {} matches in {:.0} ms (limit hit: {})",
            s.matches,
            t.elapsed().as_secs_f64() * 1e3,
            s.limit_hit
        );
    }
}
