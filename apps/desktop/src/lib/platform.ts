import type { Platform } from "@saras/keybindings";

/** Best-effort platform detection, refined by the native bootstrap. */
let current: Platform = detect();

function detect(): Platform {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Windows/i.test(ua)) return "windows";
  if (/Mac OS X|Macintosh/i.test(ua)) return "macos";
  return "linux";
}

export function setPlatformFromOs(os: string): void {
  current = os === "windows" ? "windows" : os === "macos" ? "macos" : "linux";
}

export function platform(): Platform {
  return current;
}
