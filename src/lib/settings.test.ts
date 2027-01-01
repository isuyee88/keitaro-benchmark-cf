// settings.test.ts —— #304 影子期 settings 契约：botSettingsSchema 删死开关与 ASN/信任名单字段。
import { describe, expect, it } from "vitest";

import { BUILTIN_NETWORK_TEMPLATES, BUILTIN_SOURCE_TEMPLATES } from "./builtin-templates";
import { buildRuntimeSettings } from "./runtime-settings";
import { defaultSettings, mergeStoredSettings, parseSettingsValue, type Templates } from "./settings";

describe("#304 botSettingsSchema 影子期扩展", () => {
  it("删除 enableSpambotList 死开关：旧数据键被剥离不导致解析失败，默认值落到安全侧", () => {
    const old = parseSettingsValue("bots", { enableSpambotList: true, emptyUaAsBot: true });
    // z.object 默认剥离未知键：enableSpambotList 不存在且不强健解析失败。
    expect(old).not.toHaveProperty("enableSpambotList");
    expect(old).not.toHaveProperty("enableSpambotList");
    expect(old.emptyUaAsBot).toBe(true);
    // 新字段缺省为关闭/空 = 不拦截、不排除。
    expect(old.enableDatacenterAsnList).toBe(false);
    expect(old.customAsnList).toBe("");
    expect(old.enableTrustedBotList).toBe(false);
    expect(old.trustedAsnList).toBe("");
    expect(old.trustedIpList).toBe("");
  });

  it("缺省 bots 快照不含 enableSpambotList，且新字段默认安全", () => {
    const d = parseSettingsValue("bots", {});
    expect(d).not.toHaveProperty("enableSpambotList");
    expect(d).toMatchObject({
      enableUserAgentList: true,
      enableIpList: true,
      emptyUaAsBot: false,
      skipBotCost: false,
      enableDatacenterAsnList: false,
      customAsnList: "",
      enableTrustedBotList: false,
      trustedAsnList: "",
      trustedIpList: "",
    });
  });

  it("ASN / 信任名单字段经 D1→runtime 快照往返一致", () => {
    const built = buildRuntimeSettings([
      {
        key: "bots",
        value: JSON.stringify({
          enableDatacenterAsnList: true,
          customAsnList: "16509\n15169",
          enableTrustedBotList: true,
          trustedAsnList: "8075",
          trustedIpList: "192.0.2.0/24\n198.51.100.7",
        }),
      },
    ]);
    expect(built.bots.enableDatacenterAsnList).toBe(true);
    expect(built.bots.customAsnList).toBe("16509\n15169");
    expect(built.bots.enableTrustedBotList).toBe(true);
    expect(built.bots.trustedAsnList).toBe("8075");
    expect(built.bots.trustedIpList).toBe("192.0.2.0/24\n198.51.100.7");
    expect("enableSpambotList" in built.bots).toBe(false);
  });
});

describe("ip_dbs 设置 schema", () => {
  it("空对象解析为默认值：autoUpdate=false，03:37 UTC，sources 空", () => {
    expect(parseSettingsValue("ip_dbs", {})).toEqual({
      autoUpdate: false,
      updateHourUtc: 3,
      updateMinuteUtc: 37,
      sources: {},
    });
  });

  it("非法 cadence 抛错并携带 issues", () => {
    let err: (Error & { issues?: unknown }) | undefined;
    try {
      parseSettingsValue("ip_dbs", { sources: { x: { enabled: true, cadence: "hourly" } } });
    } catch (e) {
      err = e as Error & { issues?: unknown };
    }
    expect(err).toBeDefined();
    expect(Array.isArray(err!.issues)).toBe(true);
  });

  it("mergeStoredSettings 合并 autoUpdate 覆盖并补其余默认值", () => {
    const merged = mergeStoredSettings([{ key: "ip_dbs", value: JSON.stringify({ autoUpdate: true }) }]);
    expect(merged.ip_dbs).toEqual({ autoUpdate: true, updateHourUtc: 3, updateMinuteUtc: 37, sources: {} });
  });
});

describe("builtin templates (#1193 D7 F6)", () => {
  it("新部署空库默认返回 ≥12 个 Traffic Source 与 ≥10 个 Affiliate Network 内置模板", () => {
    const merged = mergeStoredSettings([]) as { templates: Templates };
    expect(merged.templates.sources.length).toBeGreaterThanOrEqual(12);
    expect(merged.templates.networks.length).toBeGreaterThanOrEqual(10);
    expect(defaultSettings("templates")).toEqual(merged.templates);
  });

  it("内置模板零邮箱（不含 @）且 id/name 均无重名", () => {
    const serialized = JSON.stringify({ sources: BUILTIN_SOURCE_TEMPLATES, networks: BUILTIN_NETWORK_TEMPLATES });
    expect(serialized).not.toContain("@");

    const sourceIds = BUILTIN_SOURCE_TEMPLATES.map((t) => t.id);
    const sourceNames = BUILTIN_SOURCE_TEMPLATES.map((t) => t.name.trim().toLowerCase());
    expect(new Set(sourceIds).size).toBe(sourceIds.length);
    expect(new Set(sourceNames).size).toBe(sourceNames.length);

    const networkIds = BUILTIN_NETWORK_TEMPLATES.map((t) => t.id);
    const networkNames = BUILTIN_NETWORK_TEMPLATES.map((t) => t.name.trim().toLowerCase());
    expect(new Set(networkIds).size).toBe(networkIds.length);
    expect(new Set(networkNames).size).toBe(networkNames.length);

    expect(() =>
      parseSettingsValue("templates", { sources: BUILTIN_SOURCE_TEMPLATES, networks: BUILTIN_NETWORK_TEMPLATES }),
    ).not.toThrow();
  });

  it("内置 reddit-ads 模板包含 rdt_cid 自动点击槽位与官方动态宏，且往返解析无损", () => {
    const reddit = BUILTIN_SOURCE_TEMPLATES.find((t) => t.id === "reddit-ads");
    expect(reddit).toBeDefined();
    expect(reddit?.name).toBe("Reddit Ads");
    expect(reddit?.tokenString).toContain("utm_source=reddit");
    expect(reddit?.tokenString).toContain("utm_medium=paid_social");
    expect(reddit?.tokenString).toContain("campaign_id={{CAMPAIGN_ID}}");
    expect(reddit?.tokenString).toContain("adgroup_id={{ADGROUP_ID}}");
    expect(reddit?.tokenString).toContain("ad_id={{AD_ID}}");
    expect(reddit?.tokenString).toContain("campaign_name={{CAMPAIGN_NAME}}");
    expect(reddit?.tokenString).toContain("adgroup_name={{ADGROUP_NAME}}");
    expect(reddit?.tokenString).toContain("ad_name={{AD_NAME}}");
    // Reddit appends rdt_cid automatically; tokenString must not inject a literal {rdt_cid} placeholder.
    expect(reddit?.tokenString).not.toContain("{rdt_cid}");
    expect(reddit?.slots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "src_clid", parameter: "rdt_cid", role: "click_id" }),
        expect.objectContaining({ parameter: "adgroup_id", placeholder: "{{ADGROUP_ID}}" }),
        expect.objectContaining({ parameter: "adgroup_name", placeholder: "{{ADGROUP_NAME}}" }),
        expect.objectContaining({ parameter: "campaign_id", placeholder: "{{CAMPAIGN_ID}}" }),
        expect.objectContaining({ parameter: "ad_id", placeholder: "{{AD_ID}}" }),
      ]),
    );
    const parsed = parseSettingsValue("templates", { sources: [reddit!], networks: [] }) as Templates;
    expect(parsed.sources[0]).toEqual(reddit);
  });

  it("D1 保存了自定义模板后优先返回自定义模板；空数组回退内置模板", () => {
    const customSources = [
      {
        id: "custom-src",
        name: "Custom Source",
        transMode: "redirect",
        tokenString: "cid={cid}",
        slots: [
          {
            key: "src_clid",
            parameter: "cid",
            placeholder: "{cid}",
            label: "Click ID",
            role: "click_id",
            enabled: true,
          },
        ],
        basedOn: ["Custom Source"],
      },
    ];
    const customNetworks = [
      {
        id: "custom-net",
        name: "Custom Network",
        preferMethod: "s2s",
        autoClickId: { enable: true, suffix: "s1={click_id}", clidParam: "s1" },
        postbackHolder: {
          clid: "{s1}",
          payout: "{pay}",
          currency: null,
          txid: null,
          event: null,
          status: null,
          uri: null,
        },
        basedOn: ["Custom Network"],
      },
    ];

    const customMerged = mergeStoredSettings([
      { key: "templates", value: JSON.stringify({ sources: customSources, networks: customNetworks }) },
    ]) as { templates: Templates };
    expect(customMerged.templates.sources).toEqual(customSources);
    expect(customMerged.templates.networks).toEqual(customNetworks);

    const emptyMerged = mergeStoredSettings([
      { key: "templates", value: JSON.stringify({ sources: [], networks: [] }) },
    ]) as { templates: Templates };
    expect(emptyMerged.templates.sources.length).toBeGreaterThanOrEqual(12);
    expect(emptyMerged.templates.networks.length).toBeGreaterThanOrEqual(10);
  });
});
