import { describe, it, expect } from "vitest";

import { unpackZip } from "./zip";
import { contentTypeFor, isHtml, normalizeSitePath } from "./paths";
import { buildZip } from "../testing/zip-fixture";

describe("landing-site paths", () => {
  it("returns whitelisted content type by extension", () => {
    expect(contentTypeFor("index.html")).toBe("text/html; charset=utf-8");
    expect(contentTypeFor("css/app.CSS")).toBe("text/css; charset=utf-8");
    expect(contentTypeFor("img/logo.webp")).toBe("image/webp");
    expect(contentTypeFor("fonts/a.woff2")).toBe("font/woff2");
    expect(contentTypeFor("a.txt")).toBeNull();
    expect(isHtml("text/html; charset=utf-8")).toBe(true);
    expect(isHtml("image/png")).toBe(false);
  });

  it("normalizes safe relative paths and rejects traversal/absolute/backslash", () => {
    expect(normalizeSitePath("index.html")).toBe("index.html");
    expect(normalizeSitePath("css/main.css")).toBe("css/main.css");
    expect(normalizeSitePath("a/b/c.js")).toBe("a/b/c.js");
    expect(normalizeSitePath("../secret")).toBeNull();
    expect(normalizeSitePath("a/../../etc/passwd")).toBeNull();
    expect(normalizeSitePath("/etc/passwd")).toBeNull();
    expect(normalizeSitePath("C:\\windows\\x")).toBeNull();
    expect(normalizeSitePath("a\\..\\b")).toBeNull();
    expect(normalizeSitePath("")).toBeNull();
    expect(normalizeSitePath("a//b")).toBeNull();
    expect(normalizeSitePath("a/./b")).toBeNull();
    expect(normalizeSitePath("x:y")).toBeNull();
  });
});

describe("landing-site unpackZip", () => {
  it("unpacks index.html + css + js + subdir assets with correct byte content", async () => {
    const zip = await buildZip([
      { path: "index.html", content: "<h1>hi</h1>\n", method: 8 },
      { path: "css/app.css", content: "body{color:red}", method: 0 },
      { path: "js/app.js", content: "console.log(1)" },
      { path: "assets/img/logo.png", content: new Uint8Array([137, 80, 78, 71]) },
    ]);
    const result = await unpackZip(zip);
    const byPath = new Map(result.files.map((file) => [file.path, file]));
    expect(result.skipped).toEqual([]);

    const html = byPath.get("index.html");
    expect(html?.type).toBe("text/html; charset=utf-8");
    expect(new TextDecoder().decode(html?.bytes)).toBe("<h1>hi</h1>\n");
    expect(new TextDecoder().decode(byPath.get("css/app.css")?.bytes)).toBe("body{color:red}");
    expect(Array.from(byPath.get("assets/img/logo.png")?.bytes ?? [])).toEqual([137, 80, 78, 71]);
  });

  it("flags traversal entries as unsafe_path (but still accepts the archive)", async () => {
    const zip = await buildZip([
      { path: "index.html", content: "ok" },
      { path: "../evil.html", content: "nope" },
      { path: "/etc/passwd", content: "root" },
    ]);
    const result = await unpackZip(zip);
    expect(result.files.map((file) => file.path)).toEqual(["index.html"]);
    expect(result.skipped.filter((entry) => entry.reason === "unsafe_path")).toHaveLength(2);
  });

  it("flags per-file oversize entries while keeping small siblings", async () => {
    const zip = await buildZip([
      { path: "index.html", content: "ok" },
      { path: "big.png", content: new Uint8Array(6 * 1024 * 1024 + 1) },
    ]);
    const result = await unpackZip(zip, 5 * 1024 * 1024);
    expect(result.files.map((file) => file.path)).toEqual(["index.html"]);
    expect(result.skipped).toEqual([{ path: "big.png", reason: "oversize" }]);
  });

  it("skips non-whitelisted extensions without failing the archive", async () => {
    const zip = await buildZip([
      { path: "index.html", content: "ok" },
      { path: "readme.txt", content: "docs" },
    ]);
    const result = await unpackZip(zip);
    expect(result.files.map((file) => file.path)).toEqual(["index.html"]);
    expect(result.skipped).toEqual([{ path: "readme.txt", reason: "type" }]);
  });

  it("rejects the archive when aggregate inflated size exceeds the total budget (zip-bomb)", async () => {
    // 用较小的 maxTotalBytes 触发聚合预算（每条 < 单条上限，但累计超过总预算 → 整包按 oversize 拒绝）。
    const chunk = new Uint8Array(64 * 1024); // 64 KiB
    const zip = await buildZip([
      { path: "index.html", content: "ok" },
      { path: "a.js", content: chunk, method: 0 },
      { path: "b.js", content: chunk, method: 0 },
    ]);
    const result = await unpackZip(zip, 5 * 1024 * 1024, 96 * 1024); // 总预算 96KiB < 128KiB(两 chunk)
    expect(
      result.skipped.some((entry) => entry.reason === "oversize" && entry.detail?.includes("total inflated")),
    ).toBe(true);
    // 超限即中断：未把全部条目当完整站点交付。
    expect(result.files.length).toBeLessThan(3);
  });
});
