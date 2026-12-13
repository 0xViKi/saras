/**
 * Canonical key notation: modifiers in the fixed order ctrl, alt, shift,
 * meta, then the key, joined with "+", all lowercase. A chord is a sequence
 * of strokes separated by a space: "ctrl+k ctrl+o".
 *
 * "mod" in a binding means ctrl on Windows/Linux and meta (Cmd) on macOS.
 */

export type Platform = "windows" | "linux" | "macos";

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const MODIFIER_KEYS = new Set(["control", "alt", "shift", "meta", "os", "altgraph"]);

const KEY_ALIASES: Record<string, string> = {
  " ": "space",
  esc: "escape",
  return: "enter",
  del: "delete",
  ins: "insert",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  plus: "=",
  cmd: "meta",
  command: "meta",
  control: "ctrl",
  option: "alt",
};

/** Physical punctuation keys, named by their US-layout character. */
const PUNCTUATION_CODES: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

/** Normalise a keyboard event to a single stroke, or null for a bare modifier. */
export function strokeFromEvent(e: KeyLike): string | null {
  const key = e.key.toLowerCase();
  if (MODIFIER_KEYS.has(key)) return null;
  // Use the physical key for letters and digits so that shortcuts keep
  // working with Shift held or non-Latin layouts active.
  let name = key;
  if (e.code && /^Key[A-Z]$/.test(e.code)) name = e.code.slice(3).toLowerCase();
  else if (e.code && /^Digit\d$/.test(e.code)) name = e.code.slice(5);
  else if (e.code && PUNCTUATION_CODES[e.code] && (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey)) {
    // With modifiers, the typed character depends on the layout and on
    // Shift ("[" becomes "{"); bind to the key's position instead.
    name = PUNCTUATION_CODES[e.code]!;
  }
  name = KEY_ALIASES[name] ?? name;
  return joinStroke(e.ctrlKey, e.altKey, e.shiftKey, e.metaKey, name);
}

function joinStroke(ctrl: boolean, alt: boolean, shift: boolean, meta: boolean, key: string) {
  const parts: string[] = [];
  if (ctrl) parts.push("ctrl");
  if (alt) parts.push("alt");
  if (shift) parts.push("shift");
  if (meta) parts.push("meta");
  parts.push(key);
  return parts.join("+");
}

/** Normalise a user-written binding ("Ctrl+Shift+P", "mod+k mod+s") to canonical form. */
export function normalizeBinding(binding: string, platform: Platform): string {
  return binding
    .trim()
    .split(/\s+/)
    .map((stroke) => normalizeStroke(stroke, platform))
    .join(" ");
}

function normalizeStroke(stroke: string, platform: Platform): string {
  const parts = stroke.toLowerCase().split("+").filter(Boolean);
  // "ctrl++" splits to ["ctrl"]; recover the literal plus key.
  if (stroke.endsWith("++")) parts.push("=");
  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let key = "";
  for (const raw of parts) {
    const p = KEY_ALIASES[raw] ?? raw;
    if (p === "mod") {
      if (platform === "macos") meta = true;
      else ctrl = true;
    } else if (p === "ctrl") ctrl = true;
    else if (p === "alt") alt = true;
    else if (p === "shift") shift = true;
    else if (p === "meta" || p === "win" || p === "super") meta = true;
    else key = p;
  }
  if (!key) throw new Error(`binding "${stroke}" has no key`);
  return joinStroke(ctrl, alt, shift, meta, key);
}

/** Display form, e.g. "Ctrl+Shift+P" or "⌘⇧P". */
export function formatBinding(canonical: string, platform: Platform): string {
  return canonical
    .split(" ")
    .map((stroke) =>
      stroke
        .split("+")
        .map((p) => formatPart(p, platform))
        .join(platform === "macos" ? "" : "+"),
    )
    .join(" ");
}

function formatPart(p: string, platform: Platform): string {
  const mac: Record<string, string> = { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" };
  if (platform === "macos" && mac[p]) return mac[p];
  const names: Record<string, string> = {
    ctrl: "Ctrl",
    alt: "Alt",
    shift: "Shift",
    meta: platform === "windows" ? "Win" : "Super",
    arrowup: "↑",
    arrowdown: "↓",
    arrowleft: "←",
    arrowright: "→",
    escape: "Esc",
    enter: "Enter",
    space: "Space",
    tab: "Tab",
    backspace: "Backspace",
    delete: "Delete",
    pageup: "PgUp",
    pagedown: "PgDn",
    "=": "=",
  };
  return names[p] ?? (p.length === 1 ? p.toUpperCase() : p[0]!.toUpperCase() + p.slice(1));
}

/** Named (non-character) keys a binding may use. */
const NAMED_KEYS = new Set([
  "enter", "escape", "tab", "space", "backspace", "delete", "insert", "home", "end",
  "pageup", "pagedown", "arrowup", "arrowdown", "arrowleft", "arrowright",
  "contextmenu", "pause", "printscreen", "scrolllock", "capslock", "numlock",
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
]);

/** True if `binding` parses and every stroke names a real key: one
 *  character or a named key such as "f5" or "pageup". */
export function isValidBinding(binding: string, platform: Platform): boolean {
  let canonical: string;
  try {
    canonical = normalizeBinding(binding, platform);
  } catch {
    return false;
  }
  const strokes = canonical.split(" ");
  return strokes.length <= 4 && strokes.every((s) => {
    const key = s.split("+").pop() ?? "";
    return [...key].length === 1 || NAMED_KEYS.has(key);
  });
}
