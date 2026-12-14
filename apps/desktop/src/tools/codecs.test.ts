import { describe, expect, it } from "vitest";
import { CODECS, CodecError, decode, encode } from "./codecs";

const samples = ["", "hello", "héllo wörld ✓ 𝄞", "a+b/c?d=e&f#g", '<p class="x">Tom & Jerry\'s</p>', 'line1\nline2\t"q"\\'];

describe("codecs", () => {
  it("round-trips every codec", () => {
    for (const c of CODECS) for (const s of samples) expect(decode(c.id, encode(c.id, s, 7), 7), `${c.id}: ${s}`).toBe(s);
  });

  it("matches known encodings", () => {
    expect(encode("base64", "héllo")).toBe("aMOpbGxv");
    expect(encode("base64url", "ÿþ?")).toBe("w7_Dvj8");
    expect(decode("base64", "aMOp\nbGxv")).toBe("héllo");
    expect(decode("base64", "aGk")).toBe("hi");
    expect(encode("urlComponent", "a b&c/é")).toBe("a%20b%26c%2F%C3%A9");
    expect(decode("urlComponent", "a+b")).toBe("a b");
    expect(encode("url", "https://x.dev/a b?q=é")).toBe("https://x.dev/a%20b?q=%C3%A9");
    expect(encode("hex", "Aé")).toBe("41c3a9");
    expect(decode("hex", "0x41 0xC3:a9")).toBe("Aé");
    expect(encode("html", `<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    expect(decode("html", "&copy; &#169; &#xA9; &unknown; &#0;")).toBe("© © © &unknown; &#0;");
    expect(encode("json", 'a"b\n')).toBe('a\\"b\\n');
    expect(decode("json", '"\\u00e9"')).toBe("é");
    expect(encode("rot13", "Hello, World!")).toBe("Uryyb, Jbeyq!");
    expect(encode("rotN", "xyz", 3)).toBe("abc");
    expect(encode("rotN", "abc", -1)).toBe("zab");
    expect(encode("rotN", "abc", 27)).toBe("bcd");
  });

  it("reports invalid input", () => {
    expect(() => decode("base64", "abc$")).toThrow(CodecError);
    expect(() => decode("base64", "a")).toThrow(/length/);
    expect(() => decode("base64", "//8=")).toThrow(/UTF-8/);
    expect(() => decode("hex", "abc")).toThrow(/even/);
    expect(() => decode("hex", "zz")).toThrow(CodecError);
    expect(() => decode("urlComponent", "%E0%A4%A")).toThrow(CodecError);
    expect(() => decode("json", 'a"b')).toThrow(CodecError);
  });
});
