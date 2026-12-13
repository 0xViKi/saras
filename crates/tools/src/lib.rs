//! Developer utilities implemented natively.

pub mod hash;

pub use hash::{hash_bytes, hash_reader, HashAlgorithm, HashResult};
