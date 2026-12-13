/**
 * Text encodings and decodings for the Encode / Decode tool. All work on
 * Unicode text; byte-level codecs (Base64, hexadecimal, URL) use UTF-8.
 * Decoders throw `CodecError` with a readable message on invalid input.
 */

export class CodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodecError";
  }
}

export type CodecId = "base64" | "base64url" | "url" | "urlComponent" | "hex" | "html" | "json" | "rot13" | "rotN";

export interface CodecDef {
  id: CodecId;
  label: string;
  /** Rotations are their own inverse (or shift back), so "decode" exists. */
  description: string;
}

export const CODECS: CodecDef[] = [
  { id: "base64", label: "Base64", description: "UTF-8 bytes as standard Base64 (RFC 4648)." },
  { id: "base64url", label: "Base64 URL-safe", description: "Base64 with - and _ and no padding (RFC 4648 §5)." },
  { id: "urlComponent", label: "URL component", description: "Percent-encodes everything except letters, digits and - _ . ! ~ * ' ( )." },
  { id: "url", label: "Full URL", description: "Percent-encodes characters not allowed in a URL, keeping : / ? # & = and the like." },
  { id: "hex", label: "Hexadecimal", description: "UTF-8 bytes as hexadecimal. Decoding ignores spaces, colons and 0x prefixes." },
  { id: "html", label: "HTML entities", description: "Escapes & < > \" ' for HTML. Decoding handles numeric and common named entities." },
  { id: "json", label: "JSON string", description: "Escapes text as the inside of a JSON string literal." },
  { id: "rot13", label: "ROT13", description: "Rotates Latin letters by 13 places (its own inverse)." },
  { id: "rotN", label: "ROT-N", description: "Rotates Latin letters by N places." },
];

const utf8 = new TextEncoder();
const utf8Strict = new TextDecoder("utf-8", { fatal: true });

function bytesToText(bytes: Uint8Array, what: string): string {
  try {
    return utf8Strict.decode(bytes);
  } catch {
    throw new CodecError(`The decoded ${what} bytes are not valid UTF-8 text.`);
  }
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(bin);
}

function fromBase64(text: string, urlSafe: boolean): Uint8Array {
  let s = text.replace(/\s+/g, "");
  if (urlSafe || /[-_]/.test(s)) s = s.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new CodecError("The text contains characters that are not Base64.");
  const rem = s.replace(/=+$/, "").length % 4;
  if (rem === 1) throw new CodecError("The Base64 text has an invalid length.");
  s = s.replace(/=+$/, "");
  s += "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

function fromHex(text: string): Uint8Array {
  const s = text.replace(/0x/gi, "").replace(/[\s:,-]+/g, "");
  if (!/^[0-9a-fA-F]*$/.test(s)) throw new CodecError("The text contains characters that are not hexadecimal digits.");
  if (s.length % 2) throw new CodecError("Hexadecimal text needs an even number of digits.");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™", hellip: "…",
  mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", bull: "•", middot: "·",
  deg: "°", plusmn: "±", times: "×", divide: "÷", euro: "€", pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶",
  larr: "←", rarr: "→", uarr: "↑", darr: "↓", harr: "↔", frac12: "½", frac14: "¼", frac34: "¾", micro: "µ", shy: "­",
};

function htmlEncode(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function htmlDecode(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : m;
    }
    return NAMED[body] ?? m;
  });
}

export function rot(s: string, n: number): string {
  const k = (((Math.trunc(n) % 26) + 26) % 26) as number;
  if (!k) return s;
  return s.replace(/[A-Za-z]/g, (c) => {
    const base = c <= "Z" ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + k) % 26) + base);
  });
}

/** Encode `text` with a codec. `shift` is used by ROT-N. */
export function encode(id: CodecId, text: string, shift = 13): string {
  switch (id) {
    case "base64":
      return toBase64(utf8.encode(text));
    case "base64url":
      return toBase64(utf8.encode(text)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    case "urlComponent":
      return encodeURIComponent(text);
    case "url":
      return encodeURI(text);
    case "hex":
      return toHex(utf8.encode(text));
    case "html":
      return htmlEncode(text);
    case "json":
      return JSON.stringify(text).slice(1, -1);
    case "rot13":
      return rot(text, 13);
    case "rotN":
      return rot(text, shift);
  }
}

/** Decode `text` with a codec. Throws CodecError on invalid input. */
export function decode(id: CodecId, text: string, shift = 13): string {
  switch (id) {
    case "base64":
    case "base64url":
      return bytesToText(fromBase64(text, id === "base64url"), "Base64");
    case "urlComponent":
    case "url":
      try {
        return id === "url" ? decodeURI(text) : decodeURIComponent(text.replace(/\+/g, "%20"));
      } catch {
        throw new CodecError("The text has a malformed percent-escape (for example % not followed by two hex digits).");
      }
    case "hex":
      return bytesToText(fromHex(text), "hexadecimal");
    case "html":
      return htmlDecode(text);
    case "json": {
      const t = text.trim();
      const literal = t.startsWith('"') && t.endsWith('"') && t.length >= 2 ? t : `"${text}"`;
      try {
        const v = JSON.parse(literal);
        if (typeof v !== "string") throw new Error();
        return v;
      } catch {
        throw new CodecError("The text is not a valid JSON string (check backslash escapes and unescaped quotes).");
      }
    }
    case "rot13":
      return rot(text, 13);
    case "rotN":
      return rot(text, -shift);
  }
}
