//! Hashing of text and of files. Files are read in fixed-size chunks, so
//! memory use does not depend on file size, and every algorithm is fed
//! from the same pass over the data.

use digest::DynDigest;
use serde::{Deserialize, Serialize};
use std::io::{self, ErrorKind, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use ts_rs::TS;

const CHUNK: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum HashAlgorithm {
    Md5,
    Sha1,
    Sha256,
    Sha384,
    Sha512,
}

impl HashAlgorithm {
    /// MD5 and SHA-1 have practical collision attacks: fine for spotting
    /// accidental changes, not for security.
    pub fn insecure(self) -> bool {
        matches!(self, Self::Md5 | Self::Sha1)
    }

    fn hasher(self) -> Box<dyn DynDigest> {
        match self {
            Self::Md5 => Box::new(md5::Md5::default()),
            Self::Sha1 => Box::new(sha1::Sha1::default()),
            Self::Sha256 => Box::new(sha2::Sha256::default()),
            Self::Sha384 => Box::new(sha2::Sha384::default()),
            Self::Sha512 => Box::new(sha2::Sha512::default()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HashResult {
    pub algorithm: HashAlgorithm,
    /// Lower-case hexadecimal digest.
    pub hex: String,
    pub insecure: bool,
}

fn finish(algorithms: &[HashAlgorithm], hashers: Vec<Box<dyn DynDigest>>) -> Vec<HashResult> {
    algorithms
        .iter()
        .zip(hashers)
        .map(|(&algorithm, h)| HashResult {
            algorithm,
            hex: to_hex(&h.finalize()),
            insecure: algorithm.insecure(),
        })
        .collect()
}

fn to_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(DIGITS[(b >> 4) as usize] as char);
        s.push(DIGITS[(b & 15) as usize] as char);
    }
    s
}

fn dedup(algorithms: &[HashAlgorithm]) -> Vec<HashAlgorithm> {
    let mut out = Vec::new();
    for &a in algorithms {
        if !out.contains(&a) {
            out.push(a);
        }
    }
    out
}

/// Hash bytes held in memory.
pub fn hash_bytes(data: &[u8], algorithms: &[HashAlgorithm]) -> Vec<HashResult> {
    let algorithms = dedup(algorithms);
    let mut hashers: Vec<_> = algorithms.iter().map(|a| a.hasher()).collect();
    for h in &mut hashers {
        h.update(data);
    }
    finish(&algorithms, hashers)
}

/// Hash everything `reader` yields. `progress` is called with the number of
/// bytes read so far after each chunk. Returns the byte count and digests,
/// or `None` when `cancel` was set.
pub fn hash_reader<R: Read>(
    mut reader: R,
    algorithms: &[HashAlgorithm],
    cancel: &AtomicBool,
    mut progress: impl FnMut(u64),
) -> io::Result<Option<(u64, Vec<HashResult>)>> {
    let algorithms = dedup(algorithms);
    let mut hashers: Vec<_> = algorithms.iter().map(|a| a.hasher()).collect();
    let mut buf = vec![0u8; CHUNK];
    let mut total = 0u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(None);
        }
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        for h in &mut hashers {
            h.update(&buf[..n]);
        }
        total += n as u64;
        progress(total);
    }
    Ok(Some((total, finish(&algorithms, hashers))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const ALL: [HashAlgorithm; 5] = [
        HashAlgorithm::Md5,
        HashAlgorithm::Sha1,
        HashAlgorithm::Sha256,
        HashAlgorithm::Sha384,
        HashAlgorithm::Sha512,
    ];

    #[test]
    fn known_vectors() {
        let r = hash_bytes(b"abc", &ALL);
        assert_eq!(r[0].hex, "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(r[1].hex, "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(
            r[2].hex,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            r[3].hex,
            "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7"
        );
        assert_eq!(
            r[4].hex,
            "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
        );
        assert!(r[0].insecure && r[1].insecure && !r[2].insecure);
        assert_eq!(
            hash_bytes(b"", &[HashAlgorithm::Sha256])[0].hex,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn streams_files_in_chunks() {
        let mut f = tempfile::NamedTempFile::new().unwrap();
        let data: Vec<u8> = (0..(CHUNK * 3 + 17)).map(|i| (i % 251) as u8).collect();
        f.write_all(&data).unwrap();
        let mut seen = Vec::new();
        let (size, r) = hash_reader(
            std::fs::File::open(f.path()).unwrap(),
            &[HashAlgorithm::Sha256, HashAlgorithm::Sha256],
            &AtomicBool::new(false),
            |n| seen.push(n),
        )
        .unwrap()
        .unwrap();
        assert_eq!(size, data.len() as u64);
        assert_eq!(r.len(), 1, "duplicates removed");
        assert_eq!(r[0], hash_bytes(&data, &[HashAlgorithm::Sha256])[0]);
        assert_eq!(seen.len(), 4);
        assert_eq!(*seen.last().unwrap(), data.len() as u64);
    }

    #[test]
    fn cancels() {
        let cancel = AtomicBool::new(true);
        assert!(
            hash_reader(&b"data"[..], &[HashAlgorithm::Md5], &cancel, |_| {})
                .unwrap()
                .is_none()
        );
    }
}
