// branding.test.ts（routes）—— F7 #6 上传/读取/清除、鉴权、类型与大小护栏。
import { describe, it, expect, beforeAll, beforeEach } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { BRANDING_MAX_BYTES } from "../lib/branding";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let KV: ReturnType<typeof makeKv>;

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
  };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
const ICO = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01]);
const HTML = new TextEncoder().encode("<html><script>alert(1)</script></html>");

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

beforeEach(() => {
  KV = makeKv();
});

function env() {
  return { ADMIN_JWT_SECRET: SECRET, LANDING_PAGE_CACHE: KV } as any;
}

function upload(kind: string, bytes: Uint8Array, auth = true) {
  return app.request(
    `/api/admin/branding/${kind}`,
    { method: "PUT", headers: auth ? AUTH.headers : {}, body: bytes },
    env(),
  );
}

describe("公开读取", () => {
  it("未配置时返回 200 + 两个 null（不要求鉴权）", async () => {
    const res = await app.request("/api/branding", {}, env());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, logo: null, favicon: null });
  });

  it("未配置资产 → 404；未知 kind → 404", async () => {
    expect((await app.request("/api/branding/logo", {}, env())).status).toBe(404);
    expect((await app.request("/api/branding/nope", {}, env())).status).toBe(404);
  });

  it("KV 信封损坏 → 元数据 null、二进制 404（不是 500）", async () => {
    KV.__store.set(
      "branding:logo",
      JSON.stringify({ kind: "logo", mime: "image/png", data: "!!!", size: 3, etag: '"e"', updatedAt: "" }),
    );
    const meta = (await (await app.request("/api/branding", {}, env())).json()) as any;
    expect(meta.logo).toBeNull();
    expect((await app.request("/api/branding/logo", {}, env())).status).toBe(404);
  });
});

describe("上传与读取", () => {
  it("未鉴权写/删 → 401", async () => {
    expect((await upload("logo", PNG, false)).status).toBe(401);
    expect((await app.request("/api/admin/branding/logo", { method: "DELETE" }, env())).status).toBe(401);
  });

  it("PNG logo：上传 → 元数据 → 二进制读取 → ETag 304", async () => {
    const up = await upload("logo", PNG);
    expect(up.status).toBe(200);
    const upBody = (await up.json()) as any;
    expect(upBody.asset).toMatchObject({
      kind: "logo",
      mime: "image/png",
      size: PNG.length,
      url: "/api/branding/logo",
    });

    const meta = (await (await app.request("/api/branding", {}, env())).json()) as any;
    expect(meta.logo).toMatchObject({ etag: upBody.asset.etag, mime: "image/png" });
    expect(meta.favicon).toBeNull();

    const res = await app.request("/api/branding/logo", {}, env());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);

    const cached = await app.request("/api/branding/logo", { headers: { "if-none-match": upBody.asset.etag } }, env());
    expect(cached.status).toBe(304);
  });

  it("favicon 接受 ICO；logo 拒绝 ICO 与伪装 HTML（415）", async () => {
    expect((await upload("favicon", ICO)).status).toBe(200);
    expect((await upload("logo", ICO)).status).toBe(415);
    expect((await upload("favicon", HTML)).status).toBe(415);
  });

  it("空文件 400、超限 413、未知 kind 400", async () => {
    expect((await upload("logo", new Uint8Array())).status).toBe(400);
    const big = new Uint8Array(BRANDING_MAX_BYTES + 1);
    big.set(PNG);
    expect((await upload("logo", big)).status).toBe(413);
    expect((await upload("nope", PNG)).status).toBe(400);
  });

  it("content-length 声明超限即 413（不等读完 body）", async () => {
    const req = new Request("http://localhost/api/admin/branding/logo", {
      method: "PUT",
      headers: { ...AUTH.headers, "content-length": String(BRANDING_MAX_BYTES + 1) },
      body: PNG,
    });
    const res = await app.request(req, undefined, env());
    expect(res.status).toBe(413);
  });

  it("DELETE 幂等清除：之后公开读取 404、元数据 null", async () => {
    await upload("logo", PNG);
    expect(
      (await app.request("/api/admin/branding/logo", { method: "DELETE", headers: AUTH.headers }, env())).status,
    ).toBe(200);
    expect(
      (await app.request("/api/admin/branding/logo", { method: "DELETE", headers: AUTH.headers }, env())).status,
    ).toBe(200);
    expect((await app.request("/api/branding/logo", {}, env())).status).toBe(404);
    expect(((await (await app.request("/api/branding", {}, env())).json()) as any).logo).toBeNull();
  });

  it("管理员元数据返回 limits 与两种资产的 URL", async () => {
    const res = await app.request("/api/admin/branding", { headers: AUTH.headers }, env());
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.assets).toEqual({ logo: null, favicon: null });
    expect(body.limits.maxBytes).toBe(BRANDING_MAX_BYTES);
    expect(body.limits.types.favicon).toContain("image/x-icon");
    expect(body.limits.urls.logo).toBe("/api/branding/logo");
  });
});
