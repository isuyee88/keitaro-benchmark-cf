// runtime-settings.test.ts —— #30 设置运行时读取层与点击参数/Bot 判定纯函数。
import { describe, it, expect, vi } from "vitest";

import type { Env } from "../types";
import { normalizeConversionStatus } from "./settings";
import {
  asnInList,
  buildRuntimeSettings,
  compactRuntimeSettingsForKv,
  defaultRuntimeSettings,
  ipMatchesList,
  isConfiguredBot,
  loadRuntimeSettings,
  putRuntimeSettings,
  refreshRuntimeSettings,
  resolveSourceId,
  resolveSubId,
  runtimeSettingsKey,
} from "./runtime-settings";

function fakeEnv(
  opts: {
    cached?: string | null;
    getError?: Error;
    putError?: Error;
    rows?: Array<{ key: string; value: string }>;
  } = {},
) {
  const put = vi.fn(async () => {
    if (opts.putError) throw opts.putError;
  });
  const get = vi.fn(async () => {
    if (opts.getError) throw opts.getError;
    return opts.cached ?? null;
  });
  const all = vi.fn(async () => ({ results: opts.rows ?? [] }));
  const prepare = vi.fn(() => ({ all }));
  const env = {
    ENVIRONMENT: "test",
    DOMAIN_CONFIG_CACHE: { get, put },
    DB: { prepare },
  } as unknown as Env;
  return { env, get, put, all };
}

describe("runtime settings 读取层", () => {
  it.each([undefined, {}, { other: true }, { allowCollectingData: "true" }])(
    "does not confirm raw-context collection when the cached privacy flag is missing or invalid: %j",
    async (privacy) => {
      const { env } = fakeEnv({ cached: JSON.stringify({ version: 1, privacy }) });
      expect((await loadRuntimeSettings(env)).privacySnapshotConfirmed).toBe(false);
    },
  );
  it.each([true, false])("confirms an explicitly stored boolean privacy flag: %s", async (allowCollectingData) => {
    const { env } = fakeEnv({ cached: JSON.stringify({ version: 1, privacy: { allowCollectingData } }) });
    const settings = await loadRuntimeSettings(env);
    expect(settings.privacySnapshotConfirmed).toBe(true);
    expect(settings.privacy.allowCollectingData).toBe(allowCollectingData);
  });
  it("custom conversion types survive the KV write/read round trip", async () => {
    const settings = buildRuntimeSettings([
      {
        key: "conversion_types",
        value: JSON.stringify({
          items: [
            {
              id: "sale",
              name: "Custom sale",
              values: ["paid"],
              includeInConversions: false,
              includeInRevenue: false,
              sendPostback: true,
              nextStatuses: [],
            },
          ],
        }),
      },
    ]);
    const { env, get, put } = fakeEnv();
    await putRuntimeSettings(env, settings);
    get.mockResolvedValue(String((put.mock.calls as unknown[][])[0][1]));
    const loaded = await loadRuntimeSettings(env);
    expect(loaded.conversionTypes).toEqual(settings.conversionTypes);
    expect(normalizeConversionStatus("paid", loaded.conversionTypes)).toBe("sale");
  });

  it("KV 未命中 → 默认值（currency USD / 采集开启 / 非 bot）", async () => {
    const { env } = fakeEnv();
    const s = await loadRuntimeSettings(env);
    expect(s.main.currency).toBe("USD");
    expect(s.privacy.allowCollectingData).toBe(true);
    expect(s.bots.enableUserAgentList).toBe(true);
  });

  it("KV 读取失败 → 告警并降级默认值，不抛错", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { env } = fakeEnv({ getError: new Error("kv down") });
    const s = await loadRuntimeSettings(env);
    expect(s).toEqual(defaultRuntimeSettings());
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("坏 JSON → 降级默认值并告警", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { env } = fakeEnv({ cached: "{not-json" });
    const s = await loadRuntimeSettings(env);
    expect(s.main.currency).toBe("USD");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("部分字段快照 → 其余字段补默认值（含 conversion types）", async () => {
    const { env } = fakeEnv({
      cached: JSON.stringify({ main: { currency: "EUR" }, privacy: { allowCollectingData: false } }),
    });
    const s = await loadRuntimeSettings(env);
    expect(s.main.currency).toBe("EUR");
    expect(s.main.landingPath).toBe("lander");
    expect(s.privacy.allowCollectingData).toBe(false);
    expect(s.conversionTypes.map((t) => t.id)).toContain("sale");
  });

  it("buildRuntimeSettings：D1 行覆盖默认值，坏行回落默认", async () => {
    const s = buildRuntimeSettings([
      { key: "main", value: JSON.stringify({ currency: "GBP" }) },
      { key: "bots", value: "{broken" },
    ]);
    expect(s.main.currency).toBe("GBP");
    expect(s.bots.extraIpList).toBe("");
  });

  it("写穿快照 key 含 ENVIRONMENT，配置不会因 TTL 到期丢失", async () => {
    const { env, put } = fakeEnv();
    const s = defaultRuntimeSettings();
    await putRuntimeSettings(env, s);
    expect(runtimeSettingsKey(env as any)).toBe("settings:runtime:v1:test");
    expect(put).toHaveBeenCalledWith("settings:runtime:v1:test", JSON.stringify(compactRuntimeSettingsForKv(s)));
  });

  it("round-trips configured conversion types, transitions and capacity effects through runtime KV", async () => {
    const built = buildRuntimeSettings([
      {
        key: "conversion_types",
        value: JSON.stringify({
          items: [
            {
              id: "settled",
              name: "Settled",
              values: ["settlement"],
              nextStatuses: ["voided"],
              offerCapacity: "increase",
            },
            { id: "voided", name: "Voided", values: ["void"], nextStatuses: [], offerCapacity: "decrease" },
          ],
        }),
      },
    ]);
    const { env } = fakeEnv({ cached: JSON.stringify(built) });
    expect((await loadRuntimeSettings(env)).conversionTypes).toEqual(built.conversionTypes);
  });

  it("缓存写失败只告警，不影响保存链路", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { env } = fakeEnv({ putError: new Error("kv write down") });
    await expect(putRuntimeSettings(env, defaultRuntimeSettings())).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("compactRuntimeSettingsForKv strips disabled uaRules and UI-only metadata", () => {
    const built = buildRuntimeSettings([
      {
        key: "bots",
        value: JSON.stringify({
          uaRules: [
            {
              id: "r1",
              pattern: "Googlebot/",
              match: "contains",
              enabled: true,
              category: "search-engine",
              source: "arcjet",
              comment: "UI-only comment",
            },
            {
              id: "r2",
              pattern: "DisabledBot/",
              match: "contains",
              enabled: false,
              category: "other",
              source: "arcjet",
              comment: "Should be stripped",
            },
          ],
        }),
      },
    ]);
    const compact = compactRuntimeSettingsForKv(built);
    expect(compact.bots.uaRules).toEqual([
      { id: "r1", pattern: "Googlebot/", match: "contains", enabled: true, category: "", source: "", comment: "" },
    ]);
    expect(built.bots.uaRules).toHaveLength(2);
  });

  it("refreshRuntimeSettings 从 D1 重建并写穿", async () => {
    const { env, put, all } = fakeEnv({ rows: [{ key: "main", value: JSON.stringify({ currency: "JPY" }) }] });
    const s = await refreshRuntimeSettings(env);
    expect(s.main.currency).toBe("JPY");
    expect(all).toHaveBeenCalled();
    expect(put).toHaveBeenCalledWith("settings:runtime:v1:test", expect.stringContaining('"currency":"JPY"'));
  });
});

describe("别名 / Bot 判定", () => {
  const settings = defaultRuntimeSettings();

  it("source_id 固定优先于别名", () => {
    const url = new URL("https://x.test/c/t?source_id=canonical&src=alias");
    expect(resolveSourceId(url, settings)).toBe("canonical");
  });

  it("自定义 source 别名按配置顺序取值", () => {
    const custom = buildRuntimeSettings([
      { key: "main", value: JSON.stringify({ aliases: { source: "source, utm_source, src" } }) },
    ]);
    expect(resolveSourceId(new URL("https://x.test/c/t?src=fb"), custom)).toBe("fb");
    expect(resolveSourceId(new URL("https://x.test/c/t?utm_source=google"), custom)).toBe("google");
  });

  it("sub_id 别名（sub_id_2）可命中", () => {
    const custom = buildRuntimeSettings([{ key: "main", value: JSON.stringify({ aliases: { sub_id_2: "aff_sub" } }) }]);
    expect(resolveSubId(new URL("https://x.test/c/t?aff_sub=a9"), custom)).toBe("a9");
    expect(resolveSubId(new URL("https://x.test/c/t?subid=s1"), custom)).toBe("s1");
  });

  it("IPv4 CIDR 与精确匹配", () => {
    expect(ipMatchesList("10.9.8.7", "10.0.0.0/8")).toBe(true);
    expect(ipMatchesList("11.9.8.7", "10.0.0.0/8")).toBe(false);
    expect(ipMatchesList("1.2.3.4", "1.2.3.4\n5.6.7.8")).toBe(true);
    expect(ipMatchesList("bad-ip", "10.0.0.0/8")).toBe(false);
  });

  it("asnInList：ASN 是登记号码（整数）语义，与 IP/CIDR 分开", () => {
    expect(asnInList(16509, "16509\n15169")).toBe(true);
    expect(asnInList("8075", "16509\n8075, 13335")).toBe(true);
    expect(asnInList(13335, "16509")).toBe(false);
    expect(asnInList("", "16509")).toBe(false);
    expect(asnInList(undefined, "16509")).toBe(false);
    expect(asnInList("not-an-asn", "16509")).toBe(false);
    // 语义分离：ASN 列表不按 CIDR/前缀匹配
    expect(asnInList(16, "16/8")).toBe(false);
  });

  it("UA 签名 / IP / 空 UA / 开关关闭", () => {
    const uaBot = buildRuntimeSettings([{ key: "bots", value: JSON.stringify({ extraSignatures: "MyCrawler" }) }]);
    expect(isConfiguredBot("Mozilla MyCrawler/1.0", "1.1.1.1", uaBot)).toBe(true);

    const ipBot = buildRuntimeSettings([{ key: "bots", value: JSON.stringify({ extraIpList: "10.0.0.0/8" }) }]);
    expect(isConfiguredBot("Mozilla/5.0", "10.1.2.3", ipBot)).toBe(true);
    expect(isConfiguredBot("Mozilla/5.0", "192.168.1.1", ipBot)).toBe(false);

    const emptyBot = buildRuntimeSettings([{ key: "bots", value: JSON.stringify({ emptyUaAsBot: true }) }]);
    expect(isConfiguredBot("", "1.1.1.1", emptyBot)).toBe(true);

    const disabled = buildRuntimeSettings([
      { key: "bots", value: JSON.stringify({ enableUserAgentList: false, extraSignatures: "MyCrawler" }) },
    ]);
    expect(isConfiguredBot("MyCrawler", "1.1.1.1", disabled)).toBe(false);
  });

  it("conversion types 归一：approved → sale，未知状态保留原值", () => {
    const defaults = defaultRuntimeSettings().conversionTypes;
    expect(normalizeConversionStatus("approved", defaults)).toBe("sale");
    expect(normalizeConversionStatus("APPROVED", defaults)).toBe("sale");
    expect(normalizeConversionStatus("lead", defaults)).toBe("lead");
    expect(normalizeConversionStatus("custom-status", defaults)).toBe("custom-status");
    expect(normalizeConversionStatus(undefined, defaults)).toBeUndefined();

    const custom = buildRuntimeSettings([
      {
        key: "conversion_types",
        value: JSON.stringify({
          items: [
            {
              id: "refund",
              name: "Refund",
              values: ["chargeback"],
              includeInConversions: true,
              includeInRevenue: false,
              sendPostback: false,
            },
          ],
        }),
      },
    ]);
    expect(normalizeConversionStatus("chargeback", custom.conversionTypes)).toBe("refund");
  });
});
