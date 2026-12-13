# 0005: IPC types generated from Rust with ts-rs

**Status:** Accepted

## Context

Hand-written TypeScript copies of Rust types drift. A renamed field then
fails at runtime, not at compile time.

## Decision

Every type crossing the IPC boundary derives `ts_rs::TS` with serde
compatibility. `pnpm gen:types` (which runs `cargo test export_bindings`)
writes the definitions to `packages/shared-types/src/generated`, which is
committed. The UI imports these types only through `@saras/shared-types`.

## Consequences

- A Rust contract change breaks the TypeScript build until the types are
  regenerated and the callers updated.
- Generated files are committed so frontend work does not need a Rust
  build. Reviewers should check that they were regenerated.
- Command names and argument shapes are still written by hand in
  `ipc/client.ts`. Generating those too is possible later.
