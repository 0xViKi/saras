//! Git integration for Saras.
//!
//! Saras drives the `git` command-line tool rather than linking a Git
//! library: it behaves exactly like the user's own git (config, hooks,
//! credential helpers, LFS) and needs no native dependency. Output is read
//! in machine formats (`--porcelain=v2 -z`, custom `--format`s).
//!
//! Before any command runs in a repository, [`Repo::risky_config`] lists
//! repository-local settings that would make git run programs (fsmonitor
//! hooks, filters, text conversions, includes). The desktop shell asks the
//! user to trust such a repository first.

pub mod cli;
pub mod history;
pub mod repo;
pub mod status;

pub use cli::{locate, GitInfo};
pub use history::{GitBranch, GitCommit, GitCommitFile};
pub use repo::{GitFileContent, GitOutput, Repo};
pub use status::{GitChange, GitFileState, GitOperation, GitStatus};

#[cfg(test)]
mod tests;
