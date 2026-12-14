import { describe, expect, it } from "vitest";
import { sanitizeHtml } from "./sanitize";

describe("sanitizeHtml", () => {
  it("keeps formatting", () => {
    expect(sanitizeHtml('<p>a <code class="language-ts">x</code> <strong>b</strong></p>')).toBe('<p>a <code class="language-ts">x</code> <strong>b</strong></p>');
  });

  it("removes scripts, handlers and dangerous elements", () => {
    const out = sanitizeHtml('<p onclick="alert(1)">t</p><script>alert(1)</script><img src=x onerror=alert(1)><iframe src="javascript:x"></iframe><style>*{}</style>');
    expect(out).toBe("<p>t</p>");
  });

  it("turns links into text and drops unknown elements but keeps their text", () => {
    expect(sanitizeHtml('<a href="javascript:alert(1)">go</a>')).toBe('<span class="lsp-link">go</span>');
    expect(sanitizeHtml("<custom-el>keep</custom-el><details><summary>s</summary>d</details>")).toBe("keepsd");
    expect(sanitizeHtml('<span style="position:fixed" class="x" data-a="1">y</span>')).toBe('<span class="x">y</span>');
    expect(sanitizeHtml('<span class="a&quot;b">y</span>')).toBe("<span>y</span>");
    expect(sanitizeHtml("<!-- c --><p>x</p>")).toBe("<p>x</p>");
  });
});
