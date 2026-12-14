/** Regular-expression evaluation for the tester (runs in a worker). */

export interface RegexRequest {
  id: number;
  pattern: string;
  flags: string;
  text: string;
  /** Replacement template ($1, $<name>, $&); null for no replace. */
  replace: string | null;
}

export interface RegexMatch {
  index: number;
  end: number;
  text: string;
  groups: (string | null)[];
  named: Record<string, string | null>;
}

export type RegexResult =
  | {
      id: number;
      ok: true;
      matches: RegexMatch[];
      truncated: boolean;
      replaced: string | null;
      ms: number;
      /**
       * A single match attempt took long enough that the engine may have hit
       * its own backtracking limit. WebKit's engine then reports "no match"
       * instead of failing, so results may be incomplete.
       */
      slow: boolean;
    }
  | { id: number; ok: false; error: string };

export const MAX_MATCHES = 5000;
/** One match attempt slower than this marks the result as unreliable. */
export const SLOW_STEP_MS = 250;

export function runRegex(req: RegexRequest): RegexResult {
  const start = performance.now();
  let re: RegExp;
  try {
    // Always global for listing matches; the user's flags otherwise.
    re = new RegExp(req.pattern, req.flags.includes("g") ? req.flags : req.flags + "g");
  } catch (e) {
    return { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  const matches: RegexMatch[] = [];
  let truncated = false;
  let slow = false;
  const it = req.text.matchAll(re);
  for (;;) {
    const stepStart = performance.now();
    const next = it.next();
    if (performance.now() - stepStart > SLOW_STEP_MS) slow = true;
    if (next.done) break;
    const m = next.value;
    if (matches.length >= MAX_MATCHES) {
      truncated = true;
      break;
    }
    matches.push({
      index: m.index,
      end: m.index + m[0].length,
      text: m[0],
      groups: m.slice(1).map((g) => g ?? null),
      named: Object.fromEntries(Object.entries(m.groups ?? {}).map(([k, v]) => [k, v ?? null])),
    });
  }
  let replaced: string | null = null;
  if (req.replace !== null) {
    const r = new RegExp(re.source, req.flags);
    replaced = req.text.replace(r, req.replace);
  }
  return { id: req.id, ok: true, matches, truncated, replaced, ms: performance.now() - start, slow };
}
