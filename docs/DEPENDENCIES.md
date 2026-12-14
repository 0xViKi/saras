# Dependencies

Direct dependencies and their licences, as resolved in the lockfiles when
Phase 4 was finished. All are compatible with Saras's Apache-2.0 licence.
Transitive dependencies are not listed here; run `cargo tree` or
`pnpm licenses list` for the full set.

## Rust

| Crate | Version | Licence | Used for |
|---|---|---|---|
| tauri | 2.13 | Apache-2.0 OR MIT | Desktop shell |
| tauri-build | 2.8 | Apache-2.0 OR MIT | App manifest, permissions |
| tauri-plugin-dialog | 2.9 | Apache-2.0 OR MIT | Native open/save dialogs |
| serde, serde_json | 1.0 | MIT OR Apache-2.0 | Serialisation |
| thiserror | 2.0 | MIT OR Apache-2.0 | Error types |
| tracing, tracing-subscriber | 0.1 / 0.3 | MIT | Logging |
| tempfile | 3 | MIT OR Apache-2.0 | Atomic writes |
| dunce | 1.0 | CC0-1.0 OR MIT-0 OR Apache-2.0 | Windows path canonicalisation without `\\?\` |
| encoding_rs | 0.8 | (Apache-2.0 OR MIT) AND BSD-3-Clause | Text encodings |
| chardetng | 1.0 | Apache-2.0 OR MIT | Encoding detection |
| rusqlite (bundled SQLite) | 0.37 | MIT (SQLite: public domain) | Local database |
| notify | 8 | CC0-1.0 | Filesystem watcher |
| ignore | 0.4 | Unlicense OR MIT | Gitignore-aware file walk |
| trash | 5 | MIT | Move to OS trash |
| ts-rs | 11 | MIT | TypeScript type generation |
| regex | 1.13 | MIT OR Apache-2.0 | Workspace search (linear-time matching) |
| memchr | 2.8 | Unlicense OR MIT | Fast line indexing for large files |
| portable-pty | 0.9 | MIT | Pseudo-terminals for the integrated terminal (ConPTY on Windows) |
| tauri-plugin-clipboard-manager | 2.5 | Apache-2.0 OR MIT | Terminal copy and paste |
| md-5, sha1, sha2, digest | 0.10 | MIT OR Apache-2.0 | File and text hashing |
| keyring | 4.2 | MIT OR Apache-2.0 | OS credential store for API keys (Secret Service via zbus on Linux, Credential Manager on Windows) |
| reqwest | 0.13 | MIT OR Apache-2.0 | HTTPS client for AI providers (no default features: rustls, streaming, HTTP/2, system proxy) |
| rustls with aws-lc-rs | 0.23 / 1.20 | Apache-2.0 OR ISC OR MIT / ISC AND Apache-2.0 (aws-lc-sys also includes MIT and BSD-3-Clause code) | TLS and its cryptography |
| tokio, futures-util | 1 / 0.3 | MIT / MIT OR Apache-2.0 | Streaming responses, timeouts, cancellation |
| pdf-writer | 0.15 | MIT OR Apache-2.0 | PDF export |
| png, miniz_oxide | 0.18 / 0.9 | MIT OR Apache-2.0 / MIT OR Zlib OR Apache-2.0 | Decoding PNG for PDF export |

Git is used through the user's installed `git` command-line tool, and
language servers are the user's own installed programs; neither is
bundled.

## JavaScript / TypeScript

| Package | Version | Licence | Used for |
|---|---|---|---|
| react, react-dom | 19.3 | MIT | UI |
| zustand | 5.1 | MIT | State stores |
| @codemirror/* | 6.x | MIT | Editor |
| @codemirror/language-data | 6.5 | MIT | Lazy language grammars |
| @lezer/highlight | 1.2 | MIT | Syntax highlighting |
| @lezer/common | 1.5 | MIT | Syntax tree access for symbols |
| @codemirror/legacy-modes | 6.5 | MIT | Batch and Fish tokenizers |
| @codemirror/lang-sql | 6.10 | MIT | SQL dialects (PostgreSQL, MySQL) |
| @codemirror/lint | 6.9 | MIT | Diagnostics display |
| @codemirror/lsp-client | 6.3 | MIT | Language server client (sync, completion, hover, navigation) |
| @codemirror/merge | 6.13 | MIT | Diff viewer and minimal edits for formatting |
| @xterm/xterm, addon-fit, addon-unicode11 | 6.0 / 0.11 / 0.9 | MIT | Terminal emulator |
| @tauri-apps/plugin-clipboard-manager | 2.5 | Apache-2.0 OR MIT | Terminal copy and paste |
| prettier | 3.10 | MIT | Formatting (in a worker) |
| terser | 5.51 | BSD-2-Clause | JavaScript minification |
| csso | 5.0 | MIT | CSS minification (structure-preserving mode) |
| html-minifier-terser | 7.2 | MIT | HTML minification. Its optional `clean-css` dependency is replaced at build time by a stub (CSS inside HTML is not minified), because it needs Node built-ins. |
| marked | 18.4 | MIT | Markdown preview (output sanitised) |
| mermaid | 11.17 | MIT | Mermaid diagrams (loaded on first use, `securityLevel: "strict"`) |
| @excalidraw/excalidraw | 0.18 | MIT | Whiteboard (loaded on first use). Its fonts are bundled with the app: Excalifont, Virgil, Xiaolai, Nunito, Lilita One, Liberation Sans, Assistant and Cascadia under the SIL Open Font Licence 1.1, and Comic Shanns under MIT. |
| @excalidraw/mermaid-to-excalidraw | 2.2 | MIT | Mermaid to whiteboard conversion |
| @codemirror/lang-json | 6.0 | MIT | Highlighting `.excalidraw` files as text |
| @replit/codemirror-vim | 6.4 | MIT | Vim emulation |
| @replit/codemirror-minimap | 0.5 | MIT | Minimap |
| @replit/codemirror-indentation-markers | 6.5 | MIT | Indent guides |
| @tauri-apps/api | 2.13 | Apache-2.0 OR MIT | IPC |
| lucide-react | 1.91 | ISC | Icons |
| @fontsource-variable/inter | 5.3 | OFL-1.1 | UI font (bundled) |
| @fontsource-variable/jetbrains-mono | 5.3 | OFL-1.1 | Editor font (bundled) |

Development only: Vite 8, Vitest 4, TypeScript 5.9, @tauri-apps/cli 2,
WebdriverIO 9 (MIT), tauri-driver (Apache-2.0 OR MIT), and for the
language-server e2e tests typescript-language-server (MIT) with
TypeScript (Apache-2.0).

## Platform runtime

- **Linux:** WebKitGTK 4.1, GTK 3, librsvg, libayatana-appindicator.
  The `.deb` and `.rpm` bundles declare these; the AppImage bundles them.
- **Windows:** Microsoft Edge WebView2 runtime (preinstalled on Windows 11
  and current Windows 10). The installer can bootstrap it if missing.
