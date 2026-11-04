// branding.test.ts（web）—— F7 #6 前端提前校验与缓存串。
import { describe, it, expect } from "vitest";

import { assetSrc, type BrandingMeta } from "./branding";
import { BRANDING_MAX_BYTES, fileError } from "./branding-admin";

const meta: BrandingMeta = {
  kind: "logo",
  url: "/api/branding/logo",
  mime: "image/png",
  size: 100,
  etag: '"a b"',
  updatedAt: "2026-11-04T00:00:00.000Z",
};

describe("fileError", () => {
  it("按 kind 接受扩展名", () => {
    expect(fileError("logo", new File(["x"], "logo.png"))).toBeNull();
    expect(fileError("logo", new File(["x"], "logo.svg"))).toBeNull();
    expect(fileError("favicon", new File(["x"], "fav.ico"))).toBeNull();
    expect(fileError("logo", new File(["x"], "fav.ico"))).toContain(".png, .svg");
    expect(fileError("favicon", new File(["x"], "note.txt"))).toContain(".ico");
  });

  it("空文件与超限拒绝", () => {
    expect(fileError("logo", new File([], "logo.png"))).toContain("empty");
    const big = new File([new Uint8Array(BRANDING_MAX_BYTES + 1)], "logo.png");
    expect(fileError("logo", big)).toContain("512 KB");
  });
});

describe("assetSrc", () => {
  it("去掉 ETag 引号作为缓存串", () => {
    expect(assetSrc(meta)).toBe("/api/branding/logo?v=a b");
  });
});
