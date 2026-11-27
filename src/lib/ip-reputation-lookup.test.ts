// ip-reputation-lookup.test.ts —— 点击热路径索引读取的 KV 往返次数与缓存行为。
// 背景：p95 302 有硬指标（<=300ms），ipdb 每击打 3 次 KV（bucket + hosting ASN + vpn ASN）是尾延迟来源。
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { resetIpReputationGenerationMemo, resetAsnMemo, classifyClickIp } from "./ip-reputation-lookup";
import type { IpReputationSettings } from "../../shared/ip-reputation";
import { serializeBucket } from "./ip-reputation-index";

const GEN = "g-test";

function makeKv(values: Record<string, string>) {
  const get = vi.fn(async (key: string) => values[key] ?? null);
  const put = vi.fn(async () => undefined);
  return { get, put } as unknown as KVNamespace & { get: typeof get; put: typeof put };
}

function kvWithIndex(): KVNamespace & { get: ReturnType<typeof vi.fn> } {
  return makeKv({
    "ipdb:idx:gen": GEN,
    [`ipdb:idx:${GEN}:meta`]: JSON.stringify({ version: 2, generation: GEN, complete: true }),
    [`ipdb:idx:${GEN}:asn:hosting`]: JSON.stringify([16509]),
    [`ipdb:idx:${GEN}:asn:vpn`]: JSON.stringify([9009]),
    [`ipdb:idx:${GEN}:v4:45`]: serializeBucket([
      { n: "45.142.26.2", b: 32, c: "vpn", r: "vpn:mullvad", s: "iplogs-mullvad-relays" },
    ]),
  }) as KVNamespace & { get: ReturnType<typeof vi.fn> };
}

const SETTINGS: IpReputationSettings = {
  enabled: true,
  proxyClasses: ["tor", "vpn", "hosting"],
  useTrustedLists: false,
  observeOnly: false,
};

const BOTS = { enableTrustedBotList: false, trustedIpList: [], trustedAsnList: [] } as never;

const hit = (env: Pick<Env, "IP_DB_CACHE">, ip: string, asn: number) =>
  classifyClickIp(env, { ip, asn, settings: SETTINGS, bots: BOTS, cacheBase: "https://p.isuyee.com" });

const countAsnReads = (kv: { get: ReturnType<typeof vi.fn> }) =>
  kv.get.mock.calls.filter((c) => String(c[0]).includes(":asn:")).length;

beforeEach(() => {
  resetIpReputationGenerationMemo();
  resetAsnMemo();
});

describe("ipdb ASN 读取的 KV 往返", () => {
  it("首次点击读 ASN，后续点击全部命中 memo", async () => {
    const kv = kvWithIndex();
    const env = { IP_DB_CACHE: kv } as unknown as Pick<Env, "IP_DB_CACHE">;

    const first = await hit(env, "45.142.26.2", 9009);
    expect(first.proxy).toBe(true);
    const afterFirst = countAsnReads(kv);
    expect(afterFirst).toBeGreaterThan(0);

    for (let i = 0; i < 9; i++) await hit(env, "45.142.26.2", 9009);
    // 后续 9 次点击不应新增任何 ASN KV 读
    expect(countAsnReads(kv)).toBe(afterFirst);
  });

  it("memo 区分 hosting 与 vpn 两种 kind 且按代际隔离", async () => {
    const kv = kvWithIndex();
    const env = { IP_DB_CACHE: kv } as unknown as Pick<Env, "IP_DB_CACHE">;

    await hit(env, "8.8.8.8", 16509);
    const vpnKeys = kv.get.mock.calls.filter((c) => String(c[0]).endsWith(":asn:vpn"));
    const hostingKeys = kv.get.mock.calls.filter((c) => String(c[0]).endsWith(":asn:hosting"));
    // 两种 kind 各读一次，且都带当前代际
    expect(vpnKeys.length).toBe(1);
    expect(hostingKeys.length).toBe(1);
    expect(String(vpnKeys[0][0])).toBe(`ipdb:idx:${GEN}:asn:vpn`);

    // 代际切换后 key 变化 → 重新读一次（不会串用旧代际数据）
    resetIpReputationGenerationMemo();
    resetAsnMemo();
    await hit(env, "8.8.8.8", 16509);
    expect(countAsnReads(kv)).toBe(4);
  });
});
