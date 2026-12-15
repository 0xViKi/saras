# Architecture decision records

Each record states a decision, the context it was made in, and its
consequences. Records are not edited after acceptance; a later record
supersedes an earlier one.

| # | Decision | Status |
|---|---|---|
| [0001](0001-tauri-and-codemirror.md) | Tauri 2 shell with a CodeMirror 6 editor | Accepted; superseded by 0006 at native parity |
| [0002](0002-path-access-grants.md) | Path access grants enforced in Rust | Accepted |
| [0003](0003-editor-state-outside-react.md) | Editor state lives outside React | Accepted |
| [0004](0004-sqlite-for-local-state.md) | SQLite for settings, session and hot exit | Accepted |
| [0005](0005-generated-ipc-types.md) | IPC types generated from Rust with ts-rs | Accepted |
| [0006](0006-native-gpui-app.md) | Rebuild the desktop app natively on GPUI | Accepted |
| [0007](0007-native-diagrams.md) | Native diagrams instead of Mermaid.js and Excalidraw | Accepted |
| [0008](0008-sharing-and-sync.md) | Shared notes on the web with live collaboration | Accepted |
