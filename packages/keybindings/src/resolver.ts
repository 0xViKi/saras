import { normalizeBinding, strokeFromEvent, type KeyLike, type Platform } from "./keys";

export interface Keybinding {
  /** Binding in user notation, e.g. "mod+shift+p" or "mod+k mod+o". */
  key: string;
  command: string;
  /** Optional context key that must be true, e.g. "editorFocus". A leading
   *  "!" negates it. */
  when?: string;
  args?: unknown;
}

export type ResolveResult =
  | { kind: "none" }
  | { kind: "pending"; prefix: string }
  | { kind: "match"; command: string; args?: unknown };

export interface Conflict {
  key: string;
  commands: string[];
}

interface Entry extends Keybinding {
  strokes: string[];
}

/**
 * Maps key strokes to commands, including multi-stroke chords. Later
 * bindings take precedence over earlier ones, so user bindings are appended
 * after defaults. A binding with an empty `command` or a command prefixed
 * with "-" removes earlier bindings for that key (and that command).
 */
export class KeybindingResolver {
  private entries: Entry[] = [];
  private pending: string[] = [];
  private pendingSince = 0;

  constructor(
    bindings: readonly Keybinding[],
    private readonly platform: Platform,
    private readonly chordTimeoutMs = 2500,
  ) {
    for (const b of bindings) {
      let canonical: string;
      try {
        canonical = normalizeBinding(b.key, platform);
      } catch {
        continue;
      }
      if (!b.command || b.command.startsWith("-")) {
        const removed = b.command.slice(1);
        this.entries = this.entries.filter(
          (e) => e.key !== canonical || (removed !== "" && e.command !== removed),
        );
        continue;
      }
      this.entries.push({ ...b, key: canonical, strokes: canonical.split(" ") });
    }
  }

  /** Process one key event. `context` supplies the values for `when` clauses. */
  handle(event: KeyLike, context: Readonly<Record<string, boolean>> = {}, now = Date.now()): ResolveResult {
    const stroke = strokeFromEvent(event);
    if (!stroke) return this.pending.length ? { kind: "pending", prefix: this.pending.join(" ") } : { kind: "none" };
    if (this.pending.length && now - this.pendingSince > this.chordTimeoutMs) this.pending = [];

    const sequence = [...this.pending, stroke];
    const active = this.entries.filter((e) => evaluateWhen(e.when, context));
    const exact = findLast(active, (e) => sameStrokes(e.strokes, sequence));
    const longer = active.some(
      (e) => e.strokes.length > sequence.length && sameStrokes(e.strokes.slice(0, sequence.length), sequence),
    );

    if (longer && !exact) {
      this.pending = sequence;
      this.pendingSince = now;
      return { kind: "pending", prefix: sequence.join(" ") };
    }
    this.pending = [];
    if (exact) return { kind: "match", command: exact.command, args: exact.args };
    return { kind: "none" };
  }

  reset(): void {
    this.pending = [];
  }

  get isPending(): boolean {
    return this.pending.length > 0;
  }

  /** Canonical keys bound to `command`, most recent (highest priority) first. */
  keysFor(command: string): string[] {
    return this.entries.filter((e) => e.command === command).map((e) => e.key).reverse();
  }

  /** Keys bound to more than one command under the same `when` condition. */
  conflicts(): Conflict[] {
    const byKey = new Map<string, Set<string>>();
    for (const e of this.entries) {
      const id = `${e.key}\u0000${e.when ?? ""}`;
      const set = byKey.get(id) ?? new Set<string>();
      set.add(e.command);
      byKey.set(id, set);
    }
    return [...byKey.entries()]
      .filter(([, cmds]) => cmds.size > 1)
      .map(([id, cmds]) => ({ key: id.split("\u0000")[0]!, commands: [...cmds] }));
  }

  get platformName(): Platform {
    return this.platform;
  }
}

function sameStrokes(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

function findLast<T>(items: readonly T[], pred: (t: T) => boolean): T | undefined {
  for (let i = items.length - 1; i >= 0; i--) if (pred(items[i]!)) return items[i];
  return undefined;
}

/**
 * `when` clauses: context keys, optionally negated with `!`, joined with
 * `&&` and `||` (`&&` binds tighter, as in VS Code). No parentheses.
 */
export function evaluateWhen(when: string | undefined, context: Readonly<Record<string, boolean>>): boolean {
  if (!when) return true;
  return when.split("||").some((alt) =>
    alt.split("&&").every((term) => {
      const t = term.trim();
      return t.startsWith("!") ? !context[t.slice(1).trim()] : Boolean(context[t]);
    }),
  );
}
