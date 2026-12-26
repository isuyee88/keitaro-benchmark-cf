// template-options.test.ts —— 模板库就地搜索下拉：选项构建、过滤、以及“选中即套用参数行”。
import { describe, it, expect } from "vitest";

import {
  filterTemplateOptions,
  networkTemplateOptions,
  networkTemplateRows,
  sourceTemplateOptions,
  sourceTemplateRows,
} from "./template-options";
import type { NetworkTemplate, SourceTemplate } from "./settings";

const src = (id: string, name: string): SourceTemplate => ({
  id,
  name,
  transMode: null,
  tokenString: null,
  slots: [],
  basedOn: [name],
});

const net = (id: string, name: string, autoClickId?: NetworkTemplate["autoClickId"]): NetworkTemplate => ({
  id,
  name,
  preferMethod: "s2s",
  autoClickId: autoClickId ?? { enable: false, suffix: "", clidParam: "" },
  postbackHolder: { clid: null, payout: null, currency: null, txid: null, event: null, status: null, uri: null },
  basedOn: [name],
});

describe("sourceTemplateOptions", () => {
  it("按库顺序输出 id/label；空名回退 id", () => {
    expect(sourceTemplateOptions([src("rollerads", "RollerAds"), src("impact", "")], "")).toEqual([
      { id: "rollerads", label: "RollerAds", hint: "", legacy: false },
      { id: "impact", label: "impact", hint: "", legacy: false },
    ]);
  });

  it("hint 展示参数摘要（最多 4 个，超出加省略号）", () => {
    const t = src("rollerads", "RollerAds");
    t.slots = ["cost", "src_clid", "t1", "t2", "t3"].map((k) => ({
      key: k,
      parameter: `p_${k}`,
      placeholder: "",
      label: "",
      role: null,
      enabled: true,
    }));
    expect(sourceTemplateOptions([t], "")[0].hint).toBe("p_cost · p_src_clid · p_t1 · p_t2 …");
  });

  it("历史值不在库中时追加为 legacy 选项，不静默丢弃", () => {
    const out = sourceTemplateOptions([src("rollerads", "RollerAds")], "facebook");
    expect(out).toHaveLength(2);
    expect(out[1]).toEqual({ id: "facebook", label: "facebook (not in template library)", hint: "", legacy: true });
  });

  it("当前值已在库中则不重复追加", () => {
    const out = sourceTemplateOptions([src("rollerads", "RollerAds")], "rollerads");
    expect(out).toHaveLength(1);
    expect(out[0].legacy).toBe(false);
  });

  it("无库数据 + 无当前值 → 空数组；无库数据 + 有当前值 → 仅 legacy", () => {
    expect(sourceTemplateOptions(undefined, "")).toEqual([]);
    expect(sourceTemplateOptions(undefined, "st")).toEqual([
      { id: "st", label: "st (not in template library)", hint: "", legacy: true },
    ]);
  });

  it("重复 id 只保留首个", () => {
    const out = sourceTemplateOptions([src("a", "A"), src("a", "A2"), src("b", "B")], "");
    expect(out.map((o) => o.id)).toEqual(["a", "b"]);
  });
});

describe("networkTemplateOptions", () => {
  it("hint 展示 autoClickId 映射", () => {
    const out = networkTemplateOptions(
      [net("mobipium", "MOBIPIUM", { enable: true, suffix: "trk={mc}", clidParam: "trk" })],
      "",
    );
    expect(out[0]).toEqual({ id: "mobipium", label: "MOBIPIUM", hint: "trk = trk={mc}", legacy: false });
  });

  it("网络模板走同一套规则（历史值 s2s 保留）", () => {
    expect(networkTemplateOptions([net("mobipium", "MOBIPIUM")], "s2s")).toEqual([
      { id: "mobipium", label: "MOBIPIUM", hint: "s2s", legacy: false },
      { id: "s2s", label: "s2s (not in template library)", hint: "", legacy: true },
    ]);
  });
});

describe("filterTemplateOptions", () => {
  const opts = sourceTemplateOptions(
    [src("rollerads", "RollerAds"), src("impact", "Impact Radius"), src("zeydoo", "Zeydoo")],
    "",
  );

  it("空查询返回全部", () => {
    expect(filterTemplateOptions(opts, "   ")).toHaveLength(3);
  });

  it("按名称 / id / 参数摘要命中，大小写不敏感", () => {
    expect(filterTemplateOptions(opts, "roll").map((o) => o.id)).toEqual(["rollerads"]);
    expect(filterTemplateOptions(opts, "IMPACT").map((o) => o.id)).toEqual(["impact"]);
    expect(filterTemplateOptions(opts, "zeyd").map((o) => o.id)).toEqual(["zeydoo"]);
  });

  it("无命中返回空数组（UI 显示 No matching template）", () => {
    expect(filterTemplateOptions(opts, "nope")).toEqual([]);
  });
});

describe("模板 → 参数行", () => {
  it("源模板槽位映射成 name/value 行（key→name、parameter→value）", () => {
    const t = src("rollerads", "RollerAds");
    t.slots = [
      { key: "cost", parameter: "cost", placeholder: "{cost}", label: "Cost", role: null, enabled: true },
      { key: "src_clid", parameter: "src_clid", placeholder: "${SUBID}", label: "Click ID", role: null, enabled: true },
    ];
    expect(sourceTemplateRows(t)).toBe(
      JSON.stringify([
        { name: "cost", value: "cost" },
        { name: "src_clid", value: "src_clid" },
      ]),
    );
  });

  it("无槽位 → null（调用方保留原参数行，不清空）", () => {
    expect(sourceTemplateRows(src("x", "X"))).toBeNull();
    expect(sourceTemplateRows(undefined)).toBeNull();
  });

  it("联盟模板只取 autoClickId 并剥离重复参数名前缀；未启用或缺 clidParam/suffix → null", () => {
    expect(
      networkTemplateRows(net("mobipium", "MOBIPIUM", { enable: true, suffix: "trk={mc}", clidParam: "trk" })),
    ).toBe(JSON.stringify([{ name: "trk", value: "{mc}" }]));
    expect(
      networkTemplateRows(
        net("partnerboost", "PartnerBoost", { enable: true, suffix: "uid={click_id}", clidParam: "uid" }),
      ),
    ).toBe(JSON.stringify([{ name: "uid", value: "{click_id}" }]));
    expect(networkTemplateRows(net("n", "N", { enable: false, suffix: "trk={mc}", clidParam: "trk" }))).toBeNull();
    expect(networkTemplateRows(net("n", "N", { enable: true, suffix: "", clidParam: "" }))).toBeNull();
    expect(networkTemplateRows(undefined)).toBeNull();
  });
});
