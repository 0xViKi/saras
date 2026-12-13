# Dependencies

Direct dependencies and their licences, as resolved in the lockfiles when
Phase 2 was finished. All are compatible with Saras's Apache-2.0 licence.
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
| @codemirror/lint | 6.9 | MIT | Diagnostics display (used from Phase 3) |
| @replit/codemirror-vim | 6.4 | MIT | Vim emulation |
| @replit/codemirror-minimap | 0.5 | MIT | Minimap |
| @replit/codemirror-indentation-markers | 6.5 | MIT | Indent guides |
| @tauri-apps/api | 2.13 | Apache-2.0 OR MIT | IPC |
| lucide-react | 1.91 | ISC | Icons |
| @fontsource-variable/inter | 5.3 | OFL-1.1 | UI font (bundled) |
| @fontsource-variable/jetbrains-mono | 5.3 | OFL-1.1 | Editor font (bundled) |

Development only: Vite 8, Vitest 4, TypeScript 5.9, @tauri-apps/cli 2,
WebdriverIO 9 (MIT), tauri-driver (Apache-2.0 OR MIT).

## Platform runtime

- **Linux:** WebKitGTK 4.1, GTK 3, librsvg, libayatana-appindicator.
  The `.deb` and `.rpm` bundles declare these; the AppImage bundles them.
- **Windows:** Microsoft Edge WebView2 runtime (preinstalled on Windows 11
  and current Windows 10). The installer can bootstrap it if missing.
