//! The base protocol: `Content-Length` headers around JSON bodies.

use std::io::{self, BufRead, Write};

/// Largest message accepted from a server.
pub const MAX_MESSAGE: usize = 64 * 1024 * 1024;

/// Write one message with its header.
pub fn write_message<W: Write>(out: &mut W, body: &str) -> io::Result<()> {
    write!(out, "Content-Length: {}\r\n\r\n", body.len())?;
    out.write_all(body.as_bytes())?;
    out.flush()
}

/// Read one message. `Ok(None)` at a clean end of stream.
pub fn read_message<R: BufRead>(input: &mut R) -> io::Result<Option<String>> {
    let mut length: Option<usize> = None;
    let mut line = String::new();
    let mut saw_header = false;
    loop {
        line.clear();
        let n = input.read_line(&mut line)?;
        if n == 0 {
            return if saw_header {
                Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "stream ended inside a header",
                ))
            } else {
                Ok(None)
            };
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            if saw_header {
                break;
            }
            // Stray blank line between messages.
            continue;
        }
        saw_header = true;
        if let Some((name, value)) = trimmed.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                length = value.trim().parse().ok();
            }
        }
    }
    let length = length.ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidData, "message without Content-Length")
    })?;
    if length > MAX_MESSAGE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("message of {length} bytes is larger than the {MAX_MESSAGE}-byte limit"),
        ));
    }
    let mut body = vec![0u8; length];
    input.read_exact(&mut body)?;
    String::from_utf8(body)
        .map(Some)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "message is not UTF-8"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufReader;

    #[test]
    fn round_trips_messages() {
        let mut buf = Vec::new();
        write_message(&mut buf, r#"{"a":"é"}"#).unwrap();
        write_message(&mut buf, "{}").unwrap();
        let mut r = BufReader::new(&buf[..]);
        assert_eq!(
            read_message(&mut r).unwrap().as_deref(),
            Some(r#"{"a":"é"}"#)
        );
        assert_eq!(read_message(&mut r).unwrap().as_deref(), Some("{}"));
        assert_eq!(read_message(&mut r).unwrap(), None);
    }

    #[test]
    fn accepts_extra_headers_and_any_case() {
        let raw = b"content-length: 2\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n{}";
        let mut r = BufReader::new(&raw[..]);
        assert_eq!(read_message(&mut r).unwrap().as_deref(), Some("{}"));
    }

    #[test]
    fn rejects_bad_input() {
        let mut r = BufReader::new(&b"X-Other: 1\r\n\r\n{}"[..]);
        assert!(read_message(&mut r).is_err());
        let mut r = BufReader::new(&b"Content-Length: 10\r\n\r\n{}"[..]);
        assert!(read_message(&mut r).is_err());
        let huge = format!("Content-Length: {}\r\n\r\n", MAX_MESSAGE + 1);
        let mut r = BufReader::new(huge.as_bytes());
        assert!(read_message(&mut r).is_err());
    }
}
