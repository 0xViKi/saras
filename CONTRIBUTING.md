# Contributing

## Workflow

1. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
   [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
2. Make the change in a branch.
3. Before pushing, run:

```bash
pnpm typecheck && pnpm test && pnpm lint:rust && pnpm test:rust
```

4. For UI-visible changes, also build the debug binary and run
   `pnpm test:e2e` (Linux).

## Rules

- **Never lose user data.** A change that touches saving, closing,
  reloading or recovery needs a test showing that unsaved edits survive.
- **No fake features.** Anything not implemented is shown as unavailable
  ("Not available yet"), never as a mock.
- **File access goes through the access registry.** Do not add the Tauri
  `fs` plugin or new path-taking commands without an access check (see
  [docs/SECURITY.md](docs/SECURITY.md)).
- **Capabilities stay minimal.** A new command is declared in
  `src-tauri/build.rs` and allowed explicitly in
  `capabilities/main.json`.
- **IPC types are generated.** After changing a Rust type that derives
  `TS`, run `pnpm gen:types` and commit the result.
- **Performance claims need numbers.** Add any measurement, with its
  method, to [docs/PERFORMANCE.md](docs/PERFORMANCE.md).
- Record significant design decisions as a new ADR in `docs/adr/`.

## Commit messages

Use the imperative mood ("Add encoding picker"), with a short summary line
and a body explaining why when it is not obvious.
