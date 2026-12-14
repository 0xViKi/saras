/** RFC 9562 UUIDs from the platform's secure random generator. */

function bytesToUuid(b: Uint8Array): string {
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Version 4: 122 random bits. */
export function uuidV4(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return bytesToUuid(b);
}

/** Version 7: 48-bit Unix milliseconds then random bits, so ids sort by
 *  creation time. */
export function uuidV7(now = Date.now()): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  let t = now;
  for (let i = 5; i >= 0; i--) {
    b[i] = t % 256;
    t = Math.floor(t / 256);
  }
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return bytesToUuid(b);
}

export const NIL_UUID = "00000000-0000-0000-0000-000000000000";

/** Version and timestamp (v1/v6/v7) of a UUID, or null if not a UUID. */
export function inspectUuid(text: string): { version: number; variant: string; time: Date | null } | null {
  const s = text.trim().replace(/^urn:uuid:/i, "").replace(/^\{|\}$/g, "");
  if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(s)) return null;
  const h = s.replace(/-/g, "").toLowerCase();
  const version = parseInt(h[12]!, 16);
  const v = parseInt(h[16]!, 16);
  const variant = v < 8 ? "NCS" : v < 12 ? "RFC 9562" : v < 14 ? "Microsoft" : "Reserved";
  let time: Date | null = null;
  if (version === 7) time = new Date(parseInt(h.slice(0, 12), 16));
  else if (version === 1 || version === 6) {
    // 100 ns intervals since 1582-10-15.
    const hex = version === 1 ? h.slice(13, 16) + h.slice(8, 12) + h.slice(0, 8) : h.slice(0, 12) + h.slice(13, 16);
    const ticks = BigInt("0x" + hex);
    time = new Date(Number((ticks - 122192928000000000n) / 10000n));
  }
  return { version, variant, time };
}
