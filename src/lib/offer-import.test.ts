// offer-import.test.ts —— Offer CSV 导入行校验（#544 K4, W-E E1）。
import { describe, it, expect } from "vitest";

import {
  validateOfferImportRow,
  OFFER_IMPORT_MAX_ROWS,
  OFFER_IMPORT_STATUSES,
  type OfferImportRecord,
} from "./offer-import";

describe("validateOfferImportRow", () => {
  it("合法行 → record（status 缺省 active，networkId 缺省 undefined）", () => {
    const out = validateOfferImportRow({ name: "Imp A", url: "https://a.test/" }, 1);
    expect(out).toMatchObject({ rec: { name: "Imp A", url: "https://a.test/", status: "active" } });
    expect(!("error" in out)).toBe(true);
    const rec = (out as { rec: OfferImportRecord }).rec;
    expect(rec.networkId).toBeUndefined();
  });

  it("非对象行 → 报错", () => {
    const out = validateOfferImportRow("x", 1);
    expect("error" in out).toBe(true);
    if ("error" in out) expect(out.error.message).toContain("object");
  });

  it("name 必填；空串或缺省报错", () => {
    expect("error" in validateOfferImportRow({ url: "https://a.test/" }, 2)).toBe(true);
    const out = validateOfferImportRow({ name: "", url: "https://a.test/" }, 2);
    expect("error" in out).toBe(true);
    if ("error" in out) {
      expect(out.error.field).toBe("name");
      expect(out.error.row).toBe(2);
      expect(out.error.message).toContain("name is required");
    }
  });

  it("name 超长报错", () => {
    const out = validateOfferImportRow({ name: "x".repeat(201), url: "https://a.test/" }, 3);
    expect("error" in out).toBe(true);
  });

  it("url 必填且必须为绝对 HTTP(S)：缺省/非法拒绝，合法通过", () => {
    // 缺省
    const missing = validateOfferImportRow({ name: "A", url: "" }, 4);
    expect("error" in missing).toBe(true);
    // 非法协议 / 无主机名
    for (const bad of ["ftp://a.test/", "not a url", "https://", "mailto:x@y"]) {
      const out = validateOfferImportRow({ name: "A", url: bad }, 4);
      expect("error" in out, `url should be rejected: ${bad}`).toBe(true);
    }
    // 合法
    const ok = validateOfferImportRow({ name: "A", url: "https://sub.example.com/a?u=1" }, 4);
    expect("error" in ok).toBe(false);
    expect("rec" in ok && ok.rec.url).toBe("https://sub.example.com/a?u=1");
  });

  it("status 仅允许 active|paused|archived；空值默认 active", () => {
    for (const s of OFFER_IMPORT_STATUSES) {
      const out = validateOfferImportRow({ name: "A", url: "https://a.test/", status: s }, 5);
      expect("error" in out).toBe(false);
      if ("rec" in out) expect(out.rec.status).toBe(s);
    }
    const evil = validateOfferImportRow({ name: "A", url: "https://a.test/", status: "bogus" }, 5);
    expect("error" in evil).toBe(true);
    if ("error" in evil) {
      expect(evil.error.field).toBe("status");
      expect(evil.error.message).toContain("active|paused|archived");
    }
  });

  it("network_id 可选字符串（trim）；超长拒绝", () => {
    const ok = validateOfferImportRow({ name: "A", url: "https://a.test/", network_id: "42" }, 6);
    expect("error" in ok).toBe(false);
    if ("rec" in ok) expect(ok.rec.networkId).toBe("42");
    const tooLong = validateOfferImportRow({ name: "A", url: "https://a.test/", network_id: "x".repeat(129) }, 6);
    expect("error" in tooLong).toBe(true);
  });

  it("上限常量：≤5000 行", () => {
    expect(OFFER_IMPORT_MAX_ROWS).toBe(5000);
  });
});
