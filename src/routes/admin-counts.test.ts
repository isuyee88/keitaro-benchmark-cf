// admin-counts.test.ts —— #620 关联计数可用性：Landings offer_count / Domains campaigns_count
// 的 0 / 非零 / 查询故障（≠真实0）/ 恢复 共 8 例；#486 Campaigns flow_count 的投影契约
// （成功 0/非零、unavailable、denied、未授权不触发读取）。reader 级注入（真实路由 + 真 SQLite 列表），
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
    readCampaignFlowCounts: vi.fn(),
  };
});

import { readCampaignFlowCounts, readDomainCampaignCounts, readLandingOfferCounts } from "../lib/entities";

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
  vi.mocked(readCampaignFlowCounts).mockReset();
  vi.mocked(readLandingOfferCounts).mockResolvedValue(new Map());
  vi.mocked(readDomainCampaignCounts).mockResolvedValue(new Map());
  vi.mocked(readCampaignFlowCounts).mockResolvedValue(new Map());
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

describe("#486 Campaigns flow_count 投影（include_flow_counts=1）", () => {
  async function callAs(
    claims: { role?: "member" | "administrator"; permissions?: Record<string, string[]> },
    path: string,
    init: { method?: string; body?: unknown } = {},
  ) {
    const { token } = await signJwt("member-x", SECRET, Date.now(), claims);
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    return app.request(
      path,
      {
        method: init.method ?? "GET",
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      },
      env(),
    );
  }

  it("不带 include_flow_counts 时不做计数读取、不下发数字", async () => {
    await call("POST", "/api/admin/campaigns", { name: "C0" });
    const list = (await (await call("GET", "/api/admin/campaigns")).json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.name) === "C0");
    expect(row).toBeTruthy();
    expect("flow_count" in row).toBe(false);
    expect("flow_count_status" in row).toBe(false);
    expect(vi.mocked(readCampaignFlowCounts)).not.toHaveBeenCalled();
  });

  it("请求了 include_flow_counts 且计数成功为真实 0：写数字 0，无 status 字段", async () => {
    const created = (await (await call("POST", "/api/admin/campaigns", { name: "C1" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readCampaignFlowCounts).mockResolvedValueOnce(new Map([[id, 0]]));
    const list = (await (await call("GET", "/api/admin/campaigns?include_flow_counts=1")).json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.id) === id);
    expect(row.flow_count).toBe(0);
    expect("flow_count_status" in row).toBe(false);
  });

  it("计数成功为非零", async () => {
    const created = (await (await call("POST", "/api/admin/campaigns", { name: "C2" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readCampaignFlowCounts).mockResolvedValueOnce(new Map([[id, 3]]));
    const list = (await (await call("GET", "/api/admin/campaigns?include_flow_counts=1")).json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.id) === id);
    expect(row.flow_count).toBe(3);
    expect("flow_count_status" in row).toBe(false);
  });

  it("计数查询故障：200 且 status=unavailable，不冒充 0", async () => {
    const created = (await (await call("POST", "/api/admin/campaigns", { name: "C3" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readCampaignFlowCounts).mockRejectedValueOnce(new Error("boom"));
    const res = await call("GET", "/api/admin/campaigns?include_flow_counts=1");
    expect(res.status).toBe(200);
    const list = (await res.json()) as any;
    const row = (list.rows as any[]).find((r) => String(r.id) === id);
    expect("flow_count" in row).toBe(false);
    expect(row.flow_count_status).toBe("unavailable");
  });

  it("故障后恢复：下一次请求与准确计数一致", async () => {
    const created = (await (await call("POST", "/api/admin/campaigns", { name: "C4" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readCampaignFlowCounts).mockRejectedValueOnce(new Error("boom"));
    vi.mocked(readCampaignFlowCounts).mockResolvedValueOnce(new Map([[id, 5]]));
    const first = (await (await call("GET", "/api/admin/campaigns?include_flow_counts=1")).json()) as any;
    expect((first.rows as any[]).find((r) => String(r.id) === id).flow_count_status).toBe("unavailable");
    const second = (await (await call("GET", "/api/admin/campaigns?include_flow_counts=1")).json()) as any;
    expect((second.rows as any[]).find((r) => String(r.id) === id).flow_count).toBe(5);
  });

  it("Campaign 只读但无 Flow 权限：200、行标 denied、不触发计数读取、无数字", async () => {
    await call("POST", "/api/admin/campaigns", { name: "C5" });
    vi.mocked(readCampaignFlowCounts).mockClear();
    const res = await callAs(
      { role: "member", permissions: { campaigns: ["read"] } },
      "/api/admin/campaigns?include_flow_counts=1",
    );
    expect(res.status).toBe(200);
    const list = (await res.json()) as any;
    expect((list.rows as any[]).every((r) => r.flow_count_status === "denied")).toBe(true);
    expect((list.rows as any[]).every((r) => !("flow_count" in r))).toBe(true);
    expect(vi.mocked(readCampaignFlowCounts)).not.toHaveBeenCalled();
  });

  it("有 Flow 读取但无 Campaign 写入的账号可以查阅计数，显式 PATCH（合法 body）仍 403", async () => {
    const created = (await (await call("POST", "/api/admin/campaigns", { name: "C6" })).json()) as any;
    const id = String(created.row?.id ?? "");
    vi.mocked(readCampaignFlowCounts).mockResolvedValue(new Map([[id, 2]]));
    const read = await callAs(
      { role: "member", permissions: { campaigns: ["read"], flows: ["read"] } },
      "/api/admin/campaigns?include_flow_counts=1",
    );
    expect(read.status).toBe(200);
    // 只读账号实际获得计数（非 denied），列表仍 200。
    const readBody = (await read.json()) as any;
    const readRow = (readBody.rows as any[]).find((r) => String(r.id) === id);
    expect(readRow.flow_count).toBe(2);
    expect("flow_count_status" in readRow).toBe(false);
    // 写入（分组）属于 campaigns 写权限：显式 PATCH + 合法 body（ids + group=null）由权限中间件 403。
    const patch = await callAs(
      { role: "member", permissions: { campaigns: ["read"], flows: ["read"] } },
      "/api/admin/campaigns/bulk-group",
      { method: "PATCH", body: { ids: [id], group: null } },
    );
    expect(patch.status).toBe(403);
  });

  it("读取器返回 Map 缺某页行时不补 0：该行 unavailable，其他成功行与列表保留；后续恢复", async () => {
    const a = (await (await call("POST", "/api/admin/campaigns", { name: "M1" })).json()) as any;
    const b = (await (await call("POST", "/api/admin/campaigns", { name: "M2" })).json()) as any;
    const idA = String(a.row?.id ?? "");
    const idB = String(b.row?.id ?? "");
    // 只返回 A 的计数：B 必须标 unavailable，不得被补成 0。
    vi.mocked(readCampaignFlowCounts).mockResolvedValueOnce(new Map([[idA, 7]]));
    const first = (await (await call("GET", "/api/admin/campaigns?include_flow_counts=1")).json()) as any;
    const rowA = (first.rows as any[]).find((r) => String(r.id) === idA);
    const rowB = (first.rows as any[]).find((r) => String(r.id) === idB);
    expect(rowA.flow_count).toBe(7);
    expect("flow_count_status" in rowA).toBe(false);
    expect("flow_count" in rowB).toBe(false);
    expect(rowB.flow_count_status).toBe("unavailable");
    // 故障（整次查询失败）→ 全部 unavailable；恢复 → 两行都有数字。
    vi.mocked(readCampaignFlowCounts).mockRejectedValueOnce(new Error("boom"));
    const second = (await (await call("GET", "/api/admin/campaigns?include_flow_counts=1")).json()) as any;
    expect((second.rows as any[]).find((r) => String(r.id) === idA).flow_count_status).toBe("unavailable");
    vi.mocked(readCampaignFlowCounts).mockResolvedValueOnce(
      new Map([
        [idA, 8],
        [idB, 0],
      ]),
    );
    const third = (await (await call("GET", "/api/admin/campaigns?include_flow_counts=1")).json()) as any;
    expect((third.rows as any[]).find((r) => String(r.id) === idA).flow_count).toBe(8);
    expect("flow_count_status" in (third.rows as any[]).find((r) => String(r.id) === idB)).toBe(false);
    expect((third.rows as any[]).find((r) => String(r.id) === idB).flow_count).toBe(0);
  });

  it("include_flow_counts 仅 Campaigns 接受：Offers 400、非法值 400", async () => {
    expect((await call("GET", "/api/admin/offers?include_flow_counts=1")).status).toBe(400);
    expect((await call("GET", "/api/admin/campaigns?include_flow_counts=2")).status).toBe(400);
    expect((await call("GET", "/api/admin/campaigns?include_flow_counts=x")).status).toBe(400);
  });
});
