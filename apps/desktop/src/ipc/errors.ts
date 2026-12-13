import type { CommandError, ErrorKind } from "@saras/shared-types";

/** Error raised by any IPC call. `kind` mirrors the Rust `ErrorKind`. */
export class AppError extends Error {
  constructor(
    readonly kind: ErrorKind | "unavailable",
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }

  static from(err: unknown): AppError {
    if (err instanceof AppError) return err;
    if (isCommandError(err)) return new AppError(err.kind, err.message);
    if (err instanceof Error) return new AppError("internal", err.message);
    return new AppError("internal", String(err));
  }
}

function isCommandError(v: unknown): v is CommandError {
  return typeof v === "object" && v !== null && "kind" in v && "message" in v;
}

export function isKind(err: unknown, kind: AppError["kind"]): boolean {
  return err instanceof AppError && err.kind === kind;
}
