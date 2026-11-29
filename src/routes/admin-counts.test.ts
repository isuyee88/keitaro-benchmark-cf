// admin-counts.test.ts —— #620 关联计数可用性：Landings offer_count / Domains campaigns_count
// 的 0 / 非零 / 查询故障（≠真实0）/ 恢复 共 8 例。reader 级注入（真实路由 + 真 SQLite 列表），
// 失败只出现在计数读取层；断言 Payload 契约：成功才写数字（含 0），失败省略数字 + status=unavailable。
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

vi.mock("../lib/entities", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/entities")>();
  return {
    ...original,
    readLandingOfferCounts: vi.fn(),
    readDomainCampaignCounts: vi.fn(),
  };
});

import { readDomainCampaignCounts, readLandingOfferCounts } from "../lib/entities";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let DB: any;
let KV: any;

function makeKv() {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (key: string, type?: string) => {
      const value = store.get(key);
      if (value == null) return null;
      return type === "json" ? JSON.parse(value) : value;
    }),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
    __store: store,
  };
}

beforeEach(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
  DB = await createTestD1();
  KV = makeKv();
  vi.mocked(readLandingOfferCounts).mockReset();
  vi.mocked(readDomainCampaignCounts).mockReset();
  vi.mocked(readLandingOfferCounts).mockResolvedValue(new Map());
  vi.mocked(readDomainCampaignCounts).mockResolvedValue(new Map());
});

function env() {
  return { DB, ADMIN_JWT_SECRET: SECRET, DOMAIN_CONFIG_CACHE: KV, LANDING_PAGE_CACHE: KV } as any;
}

async function call(method: string, path: string, body?: unknown) {
  return app.request(
    path,
    {
      method,
      headers: { ...AUTH.headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env(),
  );
}

describe("#620 关联计数可用性（失败≠真实0）", () => {
  it("landings 计数成功为真实 0：写数字 0，无 status 字段", async () => {
    const created = (await (await call("POST", "/api/admin/landings", { name: "L1" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readLandingOfferCounts).mockResolvedValueOnce(new Map([[id, 0]]));
    const list = (await (await call("GET", "/api/admin/landings")).json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.id) === id);
    expect(row).toBeTruthy();
    expect(row.offer_count).toBe(0);
    expect("offer_count_status" in row).toBe(false); // 0 仅出现在计数成功
  });

  it("landings 计数成功为非零", async () => {
    const created = (await (await call("POST", "/api/admin/landings", { name: "L2" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readLandingOfferCounts).mockResolvedValueOnce(new Map([[id, 2]]));
    const list = (await (await call("GET", "/api/admin/landings")).json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.id) === id);
    expect(row.offer_count).toBe(2);
    expect("offer_count_status" in row).toBe(false);
  });

  it("landings 关联查询故障：200 且 status=unavailable，不冒充 0", async () => {
    const created = (await (await call("POST", "/api/admin/landings", { name: "L3" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readLandingOfferCounts).mockRejectedValueOnce(new Error("boom"));
    const res = await call("GET", "/api/admin/landings");
    expect(res.status).toBe(200);
    const list = (await res.json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.id) === id);
    expect("offer_count" in row).toBe(false); // 失败不写数字
    expect(row.offer_count_status).toBe("unavailable");
  });

  it("landings 故障后恢复：下一次请求与准确计数一致", async () => {
    const created = (await (await call("POST", "/api/admin/landings", { name: "L4" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readLandingOfferCounts).mockRejectedValueOnce(new Error("boom"));
    vi.mocked(readLandingOfferCounts).mockResolvedValueOnce(new Map([[id, 3]]));
    const first = (await (await call("GET", "/api/admin/landings")).json()) as any;
    expect((first.rows as any[]).find((r) => String(r.id) === id).offer_count_status).toBe("unavailable");
    const second = (await (await call("GET", "/api/admin/landings")).json()) as any;
    expect((second.rows as any[]).find((r) => String(r.id) === id).offer_count).toBe(3);
  });

  it("domains 计数成功为真实 0", async () => {
    const created = (await (await call("POST", "/api/admin/domains", { hostname: "d0.example" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readDomainCampaignCounts).mockResolvedValueOnce(new Map([[id, 0]]));
    const list = (await (await call("GET", "/api/admin/domains")).json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.id) === id);
    expect(row.campaigns_count).toBe(0);
    expect("campaigns_count_status" in row).toBe(false);
  });

  it("domains 计数成功为非零", async () => {
    const created = (await (await call("POST", "/api/admin/domains", { hostname: "d2.example" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readDomainCampaignCounts).mockResolvedValueOnce(new Map([[id, 1]]));
    const list = (await (await call("GET", "/api/admin/domains")).json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.id) === id);
    expect(row.campaigns_count).toBe(1);
  });

  it("domains 关联查询故障：200 且 status=unavailable", async () => {
    const created = (await (await call("POST", "/api/admin/domains", { hostname: "d3.example" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readDomainCampaignCounts).mockRejectedValueOnce(new Error("boom"));
    const res = await call("GET", "/api/admin/domains");
    expect(res.status).toBe(200);
    const list = (await res.json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.id) === id);
    expect("campaigns_count" in row).toBe(false);
    expect(row.campaigns_count_status).toBe("unavailable");
  });

  it("domains 故障后恢复：下一次请求与准确计数一致", async () => {
    const created = (await (await call("POST", "/api/admin/domains", { hostname: "d4.example" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readDomainCampaignCounts).mockRejectedValueOnce(new Error("boom"));
    vi.mocked(readDomainCampaignCounts).mockResolvedValueOnce(new Map([[id, 4]]));
    const first = (await (await call("GET", "/api/admin/domains")).json()) as any;
    expect((first.rows as any[]).find((r) => String(r.id) === id).campaigns_count_status).toBe("unavailable");
    const second = (await (await call("GET", "/api/admin/domains")).json()) as any;
    expect((second.rows as any[]).find((r) => String(r.id) === id).campaigns_count).toBe(4);
  });
});
