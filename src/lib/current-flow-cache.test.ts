// current-flow-cache.test.ts —— #976：currentFlow 热路径读通缓存（TieredCache + KV，epoch/version 失效）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowDeliveryVersion } from "./runtime-delivery-versions";

const mockCfg = vi.fn<(env: unknown) => Promise<string | null>>();
const mockEpoch =
  vi.fn<(env: unknown, campaignId: string) => Promise<{ status: "ok" | "unavailable"; token?: string }>>();
vi.mock("./live-config-cache", () => ({
  readLiveConfigVersion: (env: unknown) => mockCfg(env),
  readCampaignEpoch: (env: unknown, campaignId: string) => mockEpoch(env, campaignId),
  liveConfigCacheTtlSeconds: () => 300,
}));

import { loadCurrentFlowCached } from "./landing-delivery-runtime";

type Row = Record<string, unknown> | null;
function makeDb(result: () => Row) {
  const prepare = vi.fn(() => ({
    bind: () => ({
      first: async () => result(),
      all: async () => ({ success: true, results: [] }),
      run: async () => ({ success: true, meta: { changes: 1 } }),
    }),
  }));
  return { prepare };
}
function makeKv() {
  const get = vi.fn<(_key: string) => Promise<string | null>>(async () => null);
  const put = vi.fn<(_key: string, _value: string) => Promise<void>>(async () => undefined);
  return { get, put };
}
function version(over: Record<string, unknown> = {}) {
  return {
    campaignId: "c1",
    flowId: "f1",
    mode: "independent",
    flowVersionId: "fv1",
    ...over,
  } as unknown as FlowDeliveryVersion;
}
const ACTIVE: Row = {
  collect_clicks: 1,
  parameters: '{"x":"y"}',
  use_title_as_keyword: 1,
  privacy_key: "privacy",
  privacy_value: '"1"',
  main_key: "main",
  main_value: '"1"',
};
// 每个用例用唯一 cfg/token，避免模块级 TieredCache L0 内存跨用例串扰。
let seq = 0;

describe("loadCurrentFlowCached (#976)", () => {
  beforeEach(() => {
    mockCfg.mockReset();
    mockEpoch.mockReset();
  });

  it("KV 命中直接返回，不触 D1、不回写 KV", async () => {
    const tag = "c" + ++seq;
    mockCfg.mockResolvedValue(tag + ":hit");
    mockEpoch.mockResolvedValue({ status: "ok", token: tag + ":hit" });
    const kv = makeKv();
    kv.get.mockResolvedValue(JSON.stringify(ACTIVE));
    const db = makeDb(() => {
      throw new Error("DB must not be reached on KV hit");
    });
    const res = await loadCurrentFlowCached({ DB: db, DOMAIN_CONFIG_CACHE: kv } as never, version());
    expect(res?.collect_clicks).toBe(1);
    expect(db.prepare).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("KV 未中：回源 D1、返回新鲜值并回写 KV", async () => {
    const tag = "c" + ++seq;
    mockCfg.mockResolvedValue(tag + ":miss");
    mockEpoch.mockResolvedValue({ status: "ok", token: tag + ":miss" });
    const kv = makeKv();
    kv.get.mockResolvedValue(null);
    const db = makeDb(() => ACTIVE);
    const res = await loadCurrentFlowCached({ DB: db, DOMAIN_CONFIG_CACHE: kv } as never, version());
    expect(res?.collect_clicks).toBe(1);
    expect(db.prepare).toHaveBeenCalledTimes(1);
    const putKey = kv.put.mock.calls[0]?.[0] as string;
    expect(putKey).toContain("current-flow:v1:");
    expect(putKey).toContain(":c1:f1:independent:");
    expect(kv.put.mock.calls[0]?.[1]).toBe(JSON.stringify(ACTIVE));
  });

  it("liveConfigVersion 缺失 → 直落 D1，不触碰 KV", async () => {
    const kv = makeKv();
    const db = makeDb(() => ACTIVE);
    mockCfg.mockResolvedValue(null);
    const res = await loadCurrentFlowCached({ DB: db, DOMAIN_CONFIG_CACHE: kv } as never, version());
    expect(res?.collect_clicks).toBe(1);
    expect(db.prepare).toHaveBeenCalledTimes(1);
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("campaign epoch 不可用 → 直落 D1，不触碰 KV", async () => {
    const kv = makeKv();
    const db = makeDb(() => ACTIVE);
    mockCfg.mockResolvedValue("c" + ++seq + ":x");
    mockEpoch.mockResolvedValue({ status: "unavailable" });
    const res = await loadCurrentFlowCached({ DB: db, DOMAIN_CONFIG_CACHE: kv } as never, version());
    expect(res?.collect_clicks).toBe(1);
    expect(kv.get).not.toHaveBeenCalled();
  });

  it("无 KV 绑定 → 直落 D1", async () => {
    const db = makeDb(() => ACTIVE);
    const res = await loadCurrentFlowCached({ DB: db } as never, version());
    expect(res?.collect_clicks).toBe(1);
    expect(mockCfg).not.toHaveBeenCalled();
  });

  it("不可投（null）不缓存，且返回 null", async () => {
    const tag = "c" + ++seq;
    mockCfg.mockResolvedValue(tag + ":null");
    mockEpoch.mockResolvedValue({ status: "ok", token: tag + ":null" });
    const kv = makeKv();
    kv.get.mockResolvedValue(null);
    const db = makeDb(() => null);
    const res = await loadCurrentFlowCached({ DB: db, DOMAIN_CONFIG_CACHE: kv } as never, version());
    expect(res).toBeNull();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("不同 campaignEpoch 使用不同缓存键（epoch 失效隔离）", async () => {
    const tag = "c" + ++seq;
    mockCfg.mockResolvedValue(tag + ":iso");
    mockEpoch.mockResolvedValue({ status: "ok", token: tag + ":A" });
    const kv = makeKv();
    kv.get.mockResolvedValue(null);
    const db = makeDb(() => ACTIVE);
    await loadCurrentFlowCached({ DB: db, DOMAIN_CONFIG_CACHE: kv } as never, version());
    const keyA = kv.put.mock.calls[0]?.[0] as string;
    mockEpoch.mockResolvedValue({ status: "ok", token: tag + ":B" });
    kv.get.mockResolvedValue(null);
    await loadCurrentFlowCached({ DB: db, DOMAIN_CONFIG_CACHE: kv } as never, version());
    const keyB = kv.put.mock.calls[1]?.[0] as string;
    expect(keyA).not.toBe(keyB);
  });
});
