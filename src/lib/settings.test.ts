// settings.test.ts —— #304 影子期 settings 契约：botSettingsSchema 删死开关与 ASN/信任名单字段。
import { describe, expect, it } from "vitest";

import { buildRuntimeSettings } from "./runtime-settings";
import { parseSettingsValue } from "./settings";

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
