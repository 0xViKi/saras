# 0007: Native diagrams instead of Mermaid.js and Excalidraw

**Status:** Accepted and implemented in N5 (`crates/diagram`, `crates/board`,
`apps/native`). Changes the N5 plan in [0006](0006-native-gpui-app.md).

## Context

The desktop app must be built fully in GPUI (ADR 0006). Mermaid and
Excalidraw are JavaScript libraries. ADR 0006 planned a webview that opens
only for these documents. The owner decided that the desktop app must not
contain a webview.

The web client for shared notes (ADR 0008) must show the same diagrams as
the desktop app.

## Decision

- **Mermaid:** write a Rust crate (`saras-diagram`) that parses and lays
  out a subset of Mermaid: flowcharts and sequence diagrams first. The
  desktop draws its output with GPUI. The web client uses the same crate,
  compiled to WebAssembly, so both sides show the same drawing.
  Unsupported Mermaid types show as source text with a clear message.
- **Whiteboard:** write a Rust crate (`saras-board`) with the whiteboard
  model: shapes, arrows, text, free drawing, and a JSON file format. The
  desktop edits boards with a GPUI canvas. The web client edits the same
  format, with the model compiled to WebAssembly.
- **Excalidraw** support is removed from the desktop app. Existing
  `.excalidraw` files open as JSON text.
- **Markdown preview** is drawn natively. Mermaid code blocks in it use
  `saras-diagram`.

## Consequences

- No JavaScript runs in the desktop app.
- Only part of Mermaid is supported. Each added diagram type is work.
- Whiteboards made by the Tauri app (Excalidraw format) are not converted
  automatically.
- Diagram layout is tested in Rust once and is the same on desktop and web.
