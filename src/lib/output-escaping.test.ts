import { describe, expect, it } from "vitest";
import { escapeHtmlAttribute, escapeJavaScriptString } from "./output-escaping";

describe("escapeHtmlAttribute (B07)", () => {
  it("escapes the five context-sensitive chars in order", () => {
    expect(escapeHtmlAttribute(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });
  it("does not double-escape already-encoded entities", () => {
    expect(escapeHtmlAttribute("&amp;")).toBe("&amp;amp;");
  });
  it("leaves ordinary attribute text untouched", () => {
    expect(escapeHtmlAttribute("https://example.com/?a=1&b=2")).toBe("https://example.com/?a=1&amp;b=2");
    expect(escapeHtmlAttribute("plain")).toBe("plain");
    expect(escapeHtmlAttribute("")).toBe("");
  });
});

describe("escapeJavaScriptString (B07)", () => {
  it("JSON-escapes quotes/control chars and kills </script>", () => {
    const out = escapeJavaScriptString(`"><script>alert("x&y")</script>`);
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).not.toContain("&");
    expect(out).toContain("\\u003c");
    expect(out).toContain("\\u003e");
    expect(out).toContain("\\u0026");
    expect(out).toContain('\\"'); // JSON 双引号转义（保留 JSON.stringify 语义）
  });
  it("escapes U+2028/U+2029 line separators", () => {
    expect(escapeJavaScriptString("a\u2028b\u2029c")).toBe('"a\\u2028b\\u2029c"');
  });
  it("keeps non-ASCII intact per JSON.stringify", () => {
    expect(escapeJavaScriptString("中文")).toBe('"中文"');
  });
});
