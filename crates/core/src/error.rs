use serde::Serialize;
use std::path::PathBuf;
use ts_rs::TS;

/// Machine-readable error category. The UI branches on this, never on the
/// human-readable message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ErrorKind {
    NotFound,
    AlreadyExists,
    PermissionDenied,
    AccessNotGranted,
    InvalidPath,
    InvalidInput,
    Conflict,
    TooLarge,
    Binary,
    Unencodable,
    Io,
    Database,
    /// A required external tool (Git, a language server, a formatter) is
    /// not installed or could not be started.
    Unavailable,
    /// An external tool ran and reported failure; the message is its output.
    Tool,
    Internal,
}

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("not found: {}", .0.display())]
    NotFound(PathBuf),
    #[error("already exists: {}", .0.display())]
    AlreadyExists(PathBuf),
    #[error("permission denied: {}", .0.display())]
    PermissionDenied(PathBuf),
    #[error("access to {} has not been granted; open it or its folder first", .0.display())]
    AccessNotGranted(PathBuf),
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error("{} was modified on disk since it was opened", .0.display())]
    Conflict(PathBuf),
    #[error("{} is {size} bytes, above the {limit}-byte limit for the standard editor", path.display())]
    TooLarge {
        path: PathBuf,
        size: u64,
        limit: u64,
    },
    #[error("{} appears to be a binary file", .0.display())]
    Binary(PathBuf),
    #[error("the text contains characters that {encoding} cannot represent")]
    Unencodable { encoding: String },
    #[error("I/O error on {}: {source}", path.display())]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("database error: {0}")]
    Database(String),
    #[error("{0}")]
    Unavailable(String),
    #[error("{0}")]
    Tool(String),
    #[error("internal error: {0}")]
    Internal(String),
}

impl CoreError {
    /// Map an `io::Error` to the most specific variant for `path`.
    pub fn io(path: impl Into<PathBuf>, source: std::io::Error) -> Self {
        let path = path.into();
        match source.kind() {
            std::io::ErrorKind::NotFound => Self::NotFound(path),
            std::io::ErrorKind::AlreadyExists => Self::AlreadyExists(path),
            std::io::ErrorKind::PermissionDenied => Self::PermissionDenied(path),
            _ => Self::Io { path, source },
        }
    }

    pub fn kind(&self) -> ErrorKind {
        match self {
            Self::NotFound(_) => ErrorKind::NotFound,
            Self::AlreadyExists(_) => ErrorKind::AlreadyExists,
            Self::PermissionDenied(_) => ErrorKind::PermissionDenied,
            Self::AccessNotGranted(_) => ErrorKind::AccessNotGranted,
            Self::InvalidPath(_) => ErrorKind::InvalidPath,
            Self::InvalidInput(_) => ErrorKind::InvalidInput,
            Self::Conflict(_) => ErrorKind::Conflict,
            Self::TooLarge { .. } => ErrorKind::TooLarge,
            Self::Binary(_) => ErrorKind::Binary,
            Self::Unencodable { .. } => ErrorKind::Unencodable,
            Self::Io { .. } => ErrorKind::Io,
            Self::Database(_) => ErrorKind::Database,
            Self::Unavailable(_) => ErrorKind::Unavailable,
            Self::Tool(_) => ErrorKind::Tool,
            Self::Internal(_) => ErrorKind::Internal,
        }
    }
}

pub type CoreResult<T> = Result<T, CoreError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn io_errors_map_to_specific_kinds() {
        let e = CoreError::io("/x", std::io::Error::from(std::io::ErrorKind::NotFound));
        assert_eq!(e.kind(), ErrorKind::NotFound);
        let e = CoreError::io(
            "/x",
            std::io::Error::from(std::io::ErrorKind::PermissionDenied),
        );
        assert_eq!(e.kind(), ErrorKind::PermissionDenied);
        let e = CoreError::io("/x", std::io::Error::other("boom"));
        assert_eq!(e.kind(), ErrorKind::Io);
    }
}
