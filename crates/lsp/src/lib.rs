//! Language servers for Saras: starting them and moving JSON-RPC messages
//! between a server's stdio and the front-end. The protocol itself (what
//! the messages mean) is handled by the front-end's LSP client.

pub mod framing;
pub mod server;

pub use server::{resolve_program, LspEvent, LspManager, ResolvedProgram};

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::path::Path;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn echoes_messages_through_a_process_and_reports_exit() {
        let m = LspManager::new();
        let (tx, rx) = mpsc::channel();
        let tx = std::sync::Mutex::new(tx);
        let id = m
            .spawn(
                Path::new("/bin/sh"),
                &["-c".into(), "echo starting >&2; exec cat".into()],
                Path::new("/"),
                move |e| {
                    let _ = tx.lock().unwrap().send(e);
                },
            )
            .unwrap();
        m.send(id, r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#)
            .unwrap();
        m.send(id, r#"{"jsonrpc":"2.0","method":"é"}"#).unwrap();
        let first = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(
            matches!(first, LspEvent::Message { ref message } if message.contains("initialize"))
        );
        let second = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(matches!(second, LspEvent::Message { ref message } if message.contains("é")));
        std::thread::sleep(Duration::from_millis(100));
        assert!(m.log(id).unwrap().contains("starting"));
        assert_eq!(m.running(), vec![id]);
        m.stop(id, Duration::from_millis(100));
        let exit = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(matches!(exit, LspEvent::Exit { .. }));
        assert!(m.send(id, "{}").is_err());
        assert!(m.running().is_empty());
    }

    #[test]
    fn garbage_output_stops_the_server() {
        let m = LspManager::new();
        let (tx, rx) = mpsc::channel();
        let tx = std::sync::Mutex::new(tx);
        m.spawn(
            Path::new("/bin/sh"),
            &["-c".into(), "echo 'not a header'; echo; sleep 30".into()],
            Path::new("/"),
            move |e| {
                let _ = tx.lock().unwrap().send(e);
            },
        )
        .unwrap();
        match rx.recv_timeout(Duration::from_secs(5)).unwrap() {
            LspEvent::Exit { error, .. } => assert!(error.is_some()),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn resolves_programs() {
        assert!(resolve_program("sh").is_some());
        assert!(resolve_program("/bin/sh").is_some());
        assert!(resolve_program("definitely-not-a-real-server-xyz").is_none());
        assert!(resolve_program("./sh").is_none());
        assert!(resolve_program("bin/sh").is_none());
        assert!(resolve_program("").is_none());
    }
}
