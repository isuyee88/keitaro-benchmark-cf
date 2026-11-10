import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import { transform } from "esbuild";
// @ts-expect-error Node-only runtime test fixture.
const { readFileSync } = await import("node:fs");

describe("Landing CTA rewriting in actual workerd HTMLRewriter", () => {
  let runtime: Miniflare;
  beforeAll(async () => {
    const source = readFileSync("src/lib/landing-cta.ts", "utf8");
    const { code } = await transform(source, { loader: "ts", format: "esm" });
    runtime = new Miniflare({
      modules: true,
      compatibilityDate: "2026-11-10",
      script: `${code}\nexport default {async fetch(req){return rewriteLandingCta(await req.text(), 'https://tracker.example/cta/capability');}}`,
    });
    await runtime.ready;
  }, 20000);
  afterAll(async () => {
    await runtime?.dispose();
  });
  it("rewrites exact anchor href attributes, retaining text/scripts/comments/other anchors", async () => {
    const html =
      '<!doctype html><h1>{offer}</h1><!-- <a href="{offer}">fake</a> --><script>let s = \'<a href="{offer}">\';</script><a class="cta" HREF="{offer}">Go</a><a href="https://other.example/?q={offer}">Other</a>';
    const response = await runtime.dispatchFetch("https://local.test/", { method: "POST", body: html });
    const output = await response.text();
    expect(output).toContain('<a class="cta" href="https://tracker.example/cta/capability">Go</a>');
    expect(output).toContain("<h1>{offer}</h1>");
    expect(output).toContain('<!-- <a href="{offer}">fake</a> -->');
    expect(output).toContain("let s = '<a href=\"{offer}\">';");
    expect(output).toContain('href="https://other.example/?q={offer}"');
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });
});
