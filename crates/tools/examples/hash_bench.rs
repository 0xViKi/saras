//! Time streamed file hashing:
//! `cargo run --release -p saras-tools --example hash_bench -- <file> [algorithm...]`

use saras_tools::hash::{hash_reader, HashAlgorithm};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

fn parse(name: &str) -> HashAlgorithm {
    match name {
        "md5" => HashAlgorithm::Md5,
        "sha1" => HashAlgorithm::Sha1,
        "sha256" => HashAlgorithm::Sha256,
        "sha384" => HashAlgorithm::Sha384,
        "sha512" => HashAlgorithm::Sha512,
        other => panic!("unknown algorithm {other}"),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let path = &args[0];
    let sets: Vec<Vec<HashAlgorithm>> = if args.len() > 1 {
        vec![args[1..].iter().map(|a| parse(a)).collect()]
    } else {
        ["md5", "sha1", "sha256", "sha512"]
            .iter()
            .map(|a| vec![parse(a)])
            .chain([["md5", "sha256"].iter().map(|a| parse(a)).collect()])
            .collect()
    };
    let cancel = AtomicBool::new(false);
    for algos in sets {
        let file = std::fs::File::open(path).expect("open");
        let t = Instant::now();
        let (size, _) = hash_reader(file, &algos, &cancel, |_| {})
            .expect("hash")
            .expect("not cancelled");
        let s = t.elapsed().as_secs_f64();
        println!(
            "{algos:?}: {} MB in {:.2} s = {:.0} MB/s",
            size >> 20,
            s,
            (size as f64 / 1048576.0) / s
        );
    }
}
