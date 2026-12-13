use super::*;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

fn wait_indexed(f: &LargeFile) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while f.total_lines().unwrap().1 {
        assert!(Instant::now() < deadline, "indexing timed out");
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn open(path: &std::path::Path) -> LargeFile {
    let f = LargeFile::open(path, |_| {}).unwrap();
    wait_indexed(&f);
    f
}

fn texts(c: &LinesChunk) -> Vec<String> {
    c.lines.iter().map(|l| l.text.clone()).collect()
}

/// Tiny deterministic generator, so failures are reproducible.
struct Lcg(u64);
impl Lcg {
    fn next(&mut self, n: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (self.0 >> 33) % n.max(1)
    }
}

#[test]
fn reads_lines_across_checkpoints() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("big.txt");
    let body: String = (0..5000).map(|i| format!("line {i}\r\n")).collect();
    std::fs::write(&p, &body).unwrap();
    let f = open(&p);
    assert_eq!(f.info.line_ending, saras_core::LineEnding::Crlf);
    let (total, indexing) = f.total_lines().unwrap();
    assert_eq!((total, indexing), (5001, false));
    assert_eq!(texts(&f.read_lines(0, 2).unwrap()), ["line 0", "line 1"]);
    assert_eq!(
        texts(&f.read_lines(1023, 3).unwrap()),
        ["line 1023", "line 1024", "line 1025"]
    );
    assert_eq!(
        texts(&f.read_lines(4998, 10).unwrap()),
        ["line 4998", "line 4999", ""]
    );
}

#[test]
fn long_lines_are_truncated_for_display() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("long.txt");
    let long = "x".repeat(MAX_LINE_BYTES + 500);
    std::fs::write(&p, format!("a\n{long}\nb")).unwrap();
    let f = open(&p);
    let c = f.read_lines(0, 3).unwrap();
    assert_eq!(c.lines[0].text, "a");
    assert_eq!(c.lines[1].text.len(), MAX_LINE_BYTES);
    assert_eq!(c.lines[1].truncated, 501);
    assert_eq!(c.lines[2].text, "b");
    let mut f = f;
    assert!(
        f.replace_lines(1, 1, vec!["y".into()]).is_err(),
        "truncated lines are not editable"
    );
}

fn check_edits(content: &str, seed: u64, ops: usize) {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("edit.txt");
    std::fs::write(&p, content).unwrap();
    let mut f = open(&p);
    let mut model: Vec<String> = content.split('\n').map(String::from).collect();
    let mut rng = Lcg(seed);
    for step in 0..ops {
        let len = model.len() as u64;
        let start = rng.next(len + 1);
        let delete = rng.next((len - start).min(4) + 1);
        let insert: Vec<String> = (0..rng.next(3)).map(|k| format!("new{step}.{k}")).collect();
        let removed = f
            .replace_lines(start, delete, insert.clone())
            .unwrap()
            .removed;
        let expected: Vec<String> = model
            .splice(start as usize..(start + delete) as usize, insert)
            .collect();
        assert_eq!(removed, expected, "step {step}");
        let (total, _) = f.total_lines().unwrap();
        assert_eq!(total, model.len() as u64, "step {step}");
        let mut all = Vec::new();
        while (all.len() as u64) < total {
            all.extend(texts(&f.read_lines(all.len() as u64, 2000).unwrap()));
        }
        assert_eq!(all, model, "step {step}");
    }
    f.save(None, &AtomicBool::new(false), |_, _| {}, |_| {})
        .unwrap();
    assert_eq!(std::fs::read_to_string(&p).unwrap(), model.join("\n"));
    wait_indexed(&f);
    assert!(!f.is_dirty());
    assert_eq!(f.total_lines().unwrap().0, model.len() as u64);
}

#[test]
fn random_edits_match_a_simple_model_and_save_exactly() {
    let with_trailing: String = (0..3000).map(|i| format!("l{i}\n")).collect();
    let without_trailing = with_trailing.trim_end().to_string();
    for seed in 0..12 {
        check_edits(&with_trailing, seed, 25);
        check_edits(&without_trailing, seed + 100, 25);
    }
    check_edits("", 7, 10);
    check_edits("only", 8, 10);
}

#[test]
fn keeps_bom_crlf_and_legacy_encoding() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("bom.txt");
    std::fs::write(&p, b"\xEF\xBB\xBFone\r\ntwo\r\n").unwrap();
    let mut f = open(&p);
    assert!(f.info.has_bom);
    assert_eq!(texts(&f.read_lines(0, 5).unwrap()), ["one", "two", ""]);
    f.replace_lines(1, 1, vec!["deux".into(), "trois".into()])
        .unwrap();
    f.save(None, &AtomicBool::new(false), |_, _| {}, |_| {})
        .unwrap();
    assert_eq!(
        std::fs::read(&p).unwrap(),
        b"\xEF\xBB\xBFone\r\ndeux\r\ntrois\r\n"
    );

    let p = d.path().join("latin.txt");
    std::fs::write(&p, b"caf\xe9 \xe0 la cr\xe8me\nna\xefve\n").unwrap();
    let mut f = open(&p);
    assert_eq!(f.info.encoding, saras_core::TextEncoding::Windows1252);
    assert_eq!(
        texts(&f.read_lines(0, 2).unwrap()),
        ["café à la crème", "naïve"]
    );
    f.replace_lines(1, 1, vec!["déjà".into()]).unwrap();
    assert!(
        f.replace_lines(0, 0, vec!["日本".into()]).is_err(),
        "unencodable text is refused"
    );
    f.save(None, &AtomicBool::new(false), |_, _| {}, |_| {})
        .unwrap();
    assert_eq!(
        std::fs::read(&p).unwrap(),
        b"caf\xe9 \xe0 la cr\xe8me\nd\xe9j\xe0\n"
    );
}

#[test]
fn search_finds_matches_with_columns() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("s.txt");
    let body: String = (0..2500)
        .map(|i| {
            if i % 1000 == 7 {
                format!("é needle {i}\n")
            } else {
                format!("hay {i}\n")
            }
        })
        .collect();
    std::fs::write(&p, body).unwrap();
    let mut f = open(&p);
    f.replace_lines(0, 0, vec!["needle first".into()]).unwrap();
    let mut found = Vec::new();
    let q = LargeSearchQuery {
        pattern: "needle".into(),
        is_regex: false,
        case_sensitive: true,
        whole_word: true,
        max_results: 100,
    };
    let s = search(
        &f.snapshot().unwrap(),
        &q,
        &AtomicBool::new(false),
        |b, _| found.extend(b),
    )
    .unwrap();
    assert_eq!(s.matches, 4);
    let lines: Vec<u64> = found.iter().map(|m| m.line).collect();
    assert_eq!(lines, [0, 8, 1008, 2008]);
    assert_eq!((found[1].col, found[1].end_col), (2, 8));
    assert!(found[1].preview.starts_with("é needle"));

    let q = LargeSearchQuery {
        pattern: "hay \\d+".into(),
        is_regex: true,
        max_results: 10,
        ..q
    };
    let s = search(
        &f.snapshot().unwrap(),
        &q,
        &AtomicBool::new(false),
        |_, _| {},
    )
    .unwrap();
    assert!(s.limit_hit);
    assert_eq!(s.matches, 10);
}

#[test]
fn refuses_to_read_after_external_change() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("c.txt");
    std::fs::write(&p, "a\nb\n").unwrap();
    let f = open(&p);
    std::thread::sleep(Duration::from_millis(20));
    std::fs::write(&p, "changed!\n").unwrap();
    let err = f.read_lines(0, 1).unwrap_err();
    assert_eq!(err.kind(), saras_core::ErrorKind::Conflict);
}

#[test]
fn utf16_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("u16.txt");
    std::fs::write(&p, b"\xFF\xFEa\x00\n\x00").unwrap();
    assert!(LargeFile::open(&p, |_| {}).is_err());
}
