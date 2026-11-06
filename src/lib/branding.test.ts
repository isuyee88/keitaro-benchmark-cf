// branding.test.ts —— F7 #6 资产识别/校验/编码/KV 信封。
import { describe, it, expect } from "vitest";

import {
  BRANDING_MAX_BYTES,
  brandingKey,
  detectMime,
  fromBase64,
  parseAsset,
  readAsset,
  toBase64,
  validateAsset,
  writeAsset,
} from "./branding";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const ICO = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');

function makeKv() {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    __store: store,
  } as unknown as KVNamespace & { __store: Map<string, string> };
}

describe("detectMime / validateAsset", () => {
  it("按魔数识别 PNG / ICO / SVG，其余拒绝", () => {
    expect(detectMime(PNG)).toBe("image/png");
    expect(detectMime(ICO)).toBe("image/x-icon");
    expect(detectMime(SVG)).toBe("image/svg+xml");
    expect(detectMime(new TextEncoder().encode("<html><body>x</body></html>"))).toBeNull();
    // HTML 里嵌 <svg> 不是 SVG 文档，必须拒绝（不能只搜前 2KB 是否出现 <svg）。
    expect(
      detectMime(
        new TextEncoder().encode(
          '<html><body><svg xmlns="http://www.w3.org/2000/svg"></svg><script>alert(1)</script></body></html>',
        ),
      ),
    ).toBeNull();
    expect(
      detectMime(
        new TextEncoder().encode('<?xml version="1.0"?>\n<!-- icon -->\n<svg xmlns="http://www.w3.org/2000/svg"/>'),
      ),
    ).toBe("image/svg+xml");
    // 合法前缀：BOM、纯空白、DOCTYPE。
    expect(detectMime(new TextEncoder().encode('\uFEFF<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe(
      "image/svg+xml",
    );
    expect(detectMime(new TextEncoder().encode('\n\n  <svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe(
      "image/svg+xml",
    );
    expect(
      detectMime(
        new TextEncoder().encode(
          '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg/>',
        ),
      ),
    ).toBe("image/svg+xml");
    expect(detectMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBeNull();
    expect(detectMime(new Uint8Array([0x1f, 0x8b, 0x08]))).toBeNull();
  });

  it("按 kind 限制允许类型", () => {
    expect(validateAsset(PNG, "logo")).toMatchObject({ ok: true, mime: "image/png" });
    expect(validateAsset(SVG, "logo")).toMatchObject({ ok: true, mime: "image/svg+xml" });
    expect(validateAsset(ICO, "favicon")).toMatchObject({ ok: true, mime: "image/x-icon" });
    expect(validateAsset(ICO, "logo").ok).toBe(false);
    expect(validateAsset(new TextEncoder().encode("<html>"), "logo").ok).toBe(false);
  });

  it("空文件与超限拒绝", () => {
    expect(validateAsset(new Uint8Array(), "logo").ok).toBe(false);
    const big = new Uint8Array(BRANDING_MAX_BYTES + 1);
    big.set(PNG);
    expect(validateAsset(big, "logo").ok).toBe(false);
  });
});

describe("base64 往返", () => {
  it("二进制全字节往返一致", () => {
    const bytes = new Uint8Array(256).map((_, i) => i);
    expect(Array.from(fromBase64(toBase64(bytes)))).toEqual(Array.from(bytes));
  });
});

describe("KV 信封", () => {
  it("写入后可读，ETag 稳定且内容变化即变化", async () => {
    const kv = makeKv();
    const a = await writeAsset(kv, "logo", "image/png", PNG);
    expect(kv.__store.has(brandingKey("logo"))).toBe(true);
    expect(a).toMatchObject({ kind: "logo", mime: "image/png", size: PNG.length });
    expect(a.etag).toMatch(/^"[0-9a-f]{32}"$/);

    const again = await writeAsset(kv, "logo", "image/png", PNG);
    expect(again.etag).toBe(a.etag);
    const changed = await writeAsset(kv, "logo", "image/png", new Uint8Array([...PNG, 0x02]));
    expect(changed.etag).not.toBe(a.etag);

    expect(await readAsset(kv, "logo")).toMatchObject({ etag: changed.etag, mime: "image/png" });
  });

  it("缺失/损坏/类型不符/超限 → null（fail-open）", async () => {
    const kv = makeKv();
    expect(await readAsset(kv, "logo")).toBeNull();
    kv.__store.set(brandingKey("logo"), "not-json");
    expect(await readAsset(kv, "logo")).toBeNull();
    expect(
      parseAsset(
        JSON.stringify({ kind: "logo", mime: "image/x-icon", data: "AA==", size: 1, etag: "e", updatedAt: "" }),
      ),
    ).toBeNull();
    expect(
      parseAsset(
        JSON.stringify({
          kind: "logo",
          mime: "image/png",
          data: "AA==",
          size: BRANDING_MAX_BYTES + 1,
          etag: "e",
          updatedAt: "",
        }),
      ),
    ).toBeNull();
    expect(
      parseAsset(JSON.stringify({ kind: "logo", mime: "image/png", data: "", size: 1, etag: "e", updatedAt: "" })),
    ).toBeNull();
    // 非 base64 / base64 长度与 size 不符 → null（否则公开读取会在 atob 处 500）。
    expect(
      parseAsset(JSON.stringify({ kind: "logo", mime: "image/png", data: "!!!", size: 3, etag: "e", updatedAt: "" })),
    ).toBeNull();
    expect(
      parseAsset(JSON.stringify({ kind: "logo", mime: "image/png", data: "AA==", size: 2, etag: "e", updatedAt: "" })),
    ).toBeNull();
    expect(
      parseAsset(JSON.stringify({ kind: "logo", mime: "image/png", data: "AA==", size: 1, etag: "e", updatedAt: "" })),
    ).not.toBeNull();
  });

  it("KV 不可用 → null，不抛错", async () => {
    expect(await readAsset(undefined, "logo")).toBeNull();
  });
});
