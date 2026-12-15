import { describe, expect, it, vi } from "vitest";
import type { FlagshipProviderPort } from "../core/click-kernel/flags";
import { IPDB_ASN_LISTS_FLAG_KEY, resolveIpAsnLists, type IpAsnLists } from "./flagship-ip-lists";

const VALID: IpAsnLists = { generation: "g-1", hosting: [15169, 16509], vpn: [9009] };

function providerReturning(value: unknown): FlagshipProviderPort {
  return {
    async getJsonFlag<T extends object>() {
      return { found: true as const, value: value as T };
    },
  };
}

function missingProvider(): FlagshipProviderPort {
  return {
    async getJsonFlag() {
      return { found: false as const };
    },
  };
}

const envFallback: Partial<IpAsnLists> = { generation: "env-g", hosting: [999] };

describe("resolveIpAsnLists", () => {
  it("把合法 flag 结构原样返回 source=flagship", async () => {
    const resolved = await resolveIpAsnLists({ provider: providerReturning(VALID), envFallback });
    expect(resolved.source).toBe("flagship");
    expect(resolved.lists).toEqual(VALID);
  });

  it("flag 缺失（found=false）→ 回落环境 fallback", async () => {
    const resolved = await resolveIpAsnLists({ provider: missingProvider(), envFallback });
    expect(resolved.source).toBe("fallback");
    expect(resolved.lists.generation).toBe("env-g");
    expect(resolved.lists.hosting).toEqual([999]);
  });

  it("provider 抛错（Flagship 不可用）→ 回落环境 fallback", async () => {
    const provider: FlagshipProviderPort = {
      async getJsonFlag() {
        throw new Error("flagship unavailable");
      },
    };
    const resolved = await resolveIpAsnLists({ provider, envFallback });
    expect(resolved.source).toBe("fallback");
    expect(resolved.lists.generation).toBe("env-g");
    expect(resolved.lists.hosting).toEqual([999]);
  });

  it("provider 超时 → 回落 fallback，不阻塞热路径", async () => {
    const provider: FlagshipProviderPort = {
      getJsonFlag: <T extends object>() => new Promise<{ found: true; value: T }>(() => undefined),
    };
    const startedAt = Date.now();
    const resolved = await resolveIpAsnLists({ provider, envFallback, timeoutMs: 5 });
    expect(resolved.source).toBe("fallback");
    expect(resolved.lists.generation).toBe("env-g");
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("缺 generation 的非法结构 → fallback，不采用部分值", async () => {
    const resolved = await resolveIpAsnLists({
      provider: providerReturning({ hosting: [1], vpn: [] }),
      envFallback,
    });
    expect(resolved.source).toBe("fallback");
    expect(resolved.lists.hosting).toEqual([999]);
  });

  it("hosting/vpn 含非整数 → fallback", async () => {
    const resolved = await resolveIpAsnLists({
      provider: providerReturning({ generation: "g", hosting: [1.5], vpn: [] }),
      envFallback,
    });
    expect(resolved.source).toBe("fallback");
    expect(resolved.lists.hosting).toEqual([999]);
  });

  it("无 provider（null）→ fallback 且用 envFallback", async () => {
    const resolved = await resolveIpAsnLists({ provider: null, envFallback });
    expect(resolved.source).toBe("fallback");
    expect(resolved.lists.generation).toBe("env-g");
  });

  it("无 provider 且无 envFallback → 空名单 fallback（generation 为空将被分类器忽略）", async () => {
    const resolved = await resolveIpAsnLists({ provider: null });
    expect(resolved).toEqual({
      source: "fallback",
      lists: { generation: "", hosting: [], vpn: [] },
    });
  });

  it("flag key 常量是 kebab-case 预期名", () => {
    expect(IPDB_ASN_LISTS_FLAG_KEY).toBe("ipdb-asn-lists");
  });

  it("通过真实 createFlagshipProvider 端口解析（getObjectDetails 命中）", async () => {
    const { createFlagshipProvider } = await import("./click-kernel-canary");
    const getObjectDetails = vi.fn(async () => ({
      flagKey: IPDB_ASN_LISTS_FLAG_KEY,
      value: VALID,
      reason: "static",
    }));
    const resolved = await resolveIpAsnLists({
      provider: createFlagshipProvider({ getObjectDetails } as never),
    });
    expect(resolved.source).toBe("flagship");
    expect(resolved.lists).toEqual(VALID);
  });
});
