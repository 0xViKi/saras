/** Parsing timestamps in the forms developers meet them. */

export type EpochUnit = "s" | "ms" | "µs" | "ns";

export interface ParsedTime {
  /** Milliseconds since the Unix epoch (may be fractional). */
  ms: number;
  /** How the input was read. */
  source: string;
}

/** Read a Unix timestamp (unit guessed from its size unless given) or a
 *  date string (ISO 8601, RFC 2822). Returns null when it is neither. */
export function parseTime(input: string, unit?: EpochUnit): ParsedTime | null {
  const s = input.trim();
  if (!s) return null;
  if (/^[-+]?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    const abs = Math.abs(n);
    const u: EpochUnit = unit ?? (abs < 1e11 ? "s" : abs < 1e14 ? "ms" : abs < 1e17 ? "µs" : "ns");
    const ms = u === "s" ? n * 1000 : u === "ms" ? n : u === "µs" ? n / 1000 : n / 1e6;
    if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return null;
    return { ms, source: `Unix time in ${{ s: "seconds", ms: "milliseconds", "µs": "microseconds", ns: "nanoseconds" }[u]}` };
  }
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  const zoned = /(Z|[+-]\d{2}:?\d{2}|GMT|UTC)\s*$/i.test(s) || !/\d{1,2}:\d{2}/.test(s);
  return { ms: t, source: zoned ? "Date and time" : "Date and time (no zone given: read as local time)" };
}

export function relative(ms: number, now = Date.now()): string {
  const d = (ms - now) / 1000;
  const abs = Math.abs(d);
  const fmt = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31536000],
    ["month", 2592000],
    ["week", 604800],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
  ];
  for (const [u, secs] of units) if (abs >= secs || u === "second") return fmt.format(Math.round(d / secs), u);
  return "";
}

/** The same instant in several notations. */
export function formats(ms: number): { label: string; value: string }[] {
  const d = new Date(ms);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, "0");
  const off = -d.getTimezoneOffset();
  const localIso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${off >= 0 ? "+" : "-"}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`;
  return [
    { label: "ISO 8601 (UTC)", value: d.toISOString() },
    { label: `ISO 8601 (local, ${zone})`, value: localIso },
    { label: "Local", value: d.toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" }) },
    { label: "RFC 2822 / HTTP", value: d.toUTCString() },
    { label: "Unix seconds", value: String(Math.floor(ms / 1000)) },
    { label: "Unix milliseconds", value: String(Math.round(ms)) },
    { label: "Relative", value: relative(ms) },
  ];
}
