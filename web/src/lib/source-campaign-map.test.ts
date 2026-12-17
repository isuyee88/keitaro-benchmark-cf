/**
 * source-campaign-map.test.ts —— campaignMap 文本编辑器与未映射告警的纯函数往返测试（#1193 F2）。
 * 写入端（编辑器文本）与读取端（后端 campaignMap 对象）必须无损往返；未映射花费必须可见、不可静默丢。
 */
import { describe, expect, it } from "vitest";
import { formatCampaignMapText, parseCampaignMapText, unmappedFromSync } from "../components/SourceCampaignMapEditor";

describe("SourceCampaignMapEditor 纯函数", () => {
  it("format/parse 往返稳定且按外部 id 排序", () => {
    const map = { "ext-b": "20", "ext-a": "7" };
    const text = formatCampaignMapText(map);
    expect(text).toBe("ext-a=7\next-b=20");
    expect(parseCampaignMapText(text)).toEqual({ ok: true, value: { "ext-a": "7", "ext-b": "20" } });
    const parsed = parseCampaignMapText(text);
    if (parsed.ok) expect(formatCampaignMapText(parsed.value)).toBe(text);
  });

  it("忽略空行/# 注释，支持 = 或 : 分隔与首尾空白", () => {
    const parsed = parseCampaignMapText("# comment\n\n ext-1 = 7 \n ext-2 : 8 \n");
    expect(parsed).toEqual({ ok: true, value: { "ext-1": "7", "ext-2": "8" } });
  });

  it("空文本 = 清空映射（value undefined，不保留旧值）", () => {
    expect(parseCampaignMapText("")).toEqual({ ok: true });
    expect(parseCampaignMapText("  \n# only comment\n")).toEqual({ ok: true });
    expect(formatCampaignMapText(undefined)).toBe("");
  });

  it("非法行返回明确错误，而不是静默丢弃", () => {
    expect(parseCampaignMapText("ext-1=7\nnot-a-mapping")).toMatchObject({ ok: false });
    expect(parseCampaignMapText("=7")).toMatchObject({ ok: false });
    expect(parseCampaignMapText("ext-1=")).toMatchObject({ ok: false });
  });

  it("未映射告警：apply 使用后端 ledger，preview 用同步返回行 + 当前映射现算（去重 id）", () => {
    expect(
      unmappedFromSync(
        { ledger: { unmappedRows: 3, unmappedSpend: 75.5, unmappedCampaignIds: ["ext-x", "ext-y"] } },
        { "ext-x": "7" },
      ),
    ).toEqual({ rows: 3, spend: 75.5, ids: ["ext-x", "ext-y"] });

    const preview = unmappedFromSync(
      {
        rows: [
          { externalCampaignId: "ext-a", spend: 10 },
          { externalCampaignId: "ext-a", spend: 5 },
          { externalCampaignId: "ext-b", spend: 20 },
          { externalCampaignId: "ext-c", spend: 7 },
        ],
      },
      { "ext-b": "7" },
    );
    expect(preview).toEqual({ rows: 3, spend: 22, ids: ["ext-a", "ext-c"] });
    expect(unmappedFromSync(null, undefined)).toEqual({ rows: 0, spend: 0, ids: [] });
    expect(unmappedFromSync({ rows: [{ externalCampaignId: "ext-a", spend: 1 }] }, { "ext-a": "7" })).toEqual({
      rows: 0,
      spend: 0,
      ids: [],
    });
  });
});
