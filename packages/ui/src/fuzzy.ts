export interface FuzzyMatch {
  score: number;
  /** Indices in the candidate that matched, for highlighting. */
  indices: number[];
}

/**
 * Subsequence fuzzy matching, case-insensitive. Rewards consecutive runs,
 * matches at word starts (after / . _ - space or a lower→upper change) and
 * matches in the final path segment. Returns null if `query` is not a
 * subsequence of `candidate`.
 */
export function fuzzyMatch(query: string, candidate: string): FuzzyMatch | null {
  const q = query.replace(/\s+/g, "").toLowerCase();
  if (!q) return { score: 0, indices: [] };
  const lower = candidate.toLowerCase();
  // Greedy matching from the first occurrence can miss a better alignment
  // (e.g. "exp" in "components/Explorer"), so try several start positions
  // and keep the best.
  let best: FuzzyMatch | null = null;
  let from = 0;
  for (let attempt = 0; attempt < 16; attempt++) {
    const start = lower.indexOf(q[0]!, from);
    if (start < 0) break;
    const m = matchFrom(q, candidate, lower, start);
    if (!m) break;
    if (!best || m.score > best.score) best = m;
    from = start + 1;
  }
  return best;
}

function matchFrom(q: string, candidate: string, lower: string, start: number): FuzzyMatch | null {
  const lastSlash = Math.max(candidate.lastIndexOf("/"), candidate.lastIndexOf("\\"));
  const indices: number[] = [];
  let score = 0;
  let qi = 0;
  let prev = -2;
  for (let i = start; i < candidate.length && qi < q.length; i++) {
    if (lower[i] !== q[qi]) continue;
    let s = 1;
    if (i === prev + 1) s += 4;
    const before = candidate[i - 1];
    if (i === 0 || (before !== undefined && /[/\\._\-\s]/.test(before))) s += 6;
    else if (before !== undefined && before === before.toLowerCase() && candidate[i] !== candidate[i]!.toLowerCase()) s += 4;
    if (i > lastSlash) s += 2;
    score += s;
    indices.push(i);
    prev = i;
    qi++;
  }
  if (qi < q.length) return null;
  // Prefer shorter candidates when scores tie.
  score -= candidate.length * 0.01;
  return { score, indices };
}

/** Filter and sort `items` by fuzzy score. Stable for equal scores. */
export function fuzzyFilter<T>(
  items: readonly T[],
  query: string,
  text: (item: T) => string,
  limit = 500,
): { item: T; match: FuzzyMatch }[] {
  const out: { item: T; match: FuzzyMatch; order: number }[] = [];
  items.forEach((item, order) => {
    const match = fuzzyMatch(query, text(item));
    if (match) out.push({ item, match, order });
  });
  out.sort((a, b) => b.match.score - a.match.score || a.order - b.order);
  return out.slice(0, limit);
}
