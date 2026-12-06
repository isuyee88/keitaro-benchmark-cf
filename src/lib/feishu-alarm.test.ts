import { describe, expect, it } from "vitest";
import { buildFeishuAlarmCard } from "./feishu-alarm";
import type { AlarmFire } from "./alarm-rules";

const FIXED_NOW = Date.parse("2026-12-06T08:00:00.000Z");

describe("feishu-alarm 卡片 builder（#954/#953）", () => {
  it("空告警返回 null（不推送）", () => {
    expect(buildFeishuAlarmCard([], FIXED_NOW)).toBeNull();
  });

  it("单条 ROI 告警 → 红色卡片 + 消息", () => {
    const fire: AlarmFire = { ruleId: "r1", metric: "roi", message: "ROI -0.35 低于阈值 0（亏损/不达标）" };
    const card = buildFeishuAlarmCard([fire], FIXED_NOW);
    expect(card?.msg_type).toBe("interactive");
    expect(card?.card.header.template).toBe("orange");
    expect(card?.card.elements[0].text.content).toContain("ROI");
    expect(card?.card.elements[0].text.content).toContain("亏损");
    expect(card?.card.header.title.content).toContain("告警 1 条");
  });

  it("含容量触顶 → 红色模板；多条逐条成行", () => {
    const fires: AlarmFire[] = [
      { ruleId: "r1", metric: "capHit", message: "容量触顶 190/200（已达 95%）" },
      { ruleId: "r2", metric: "conversionDrop", message: "转化从 100 骤降至 20（回落约 80%）" },
    ];
    const card = buildFeishuAlarmCard(fires, FIXED_NOW);
    expect(card?.card.header.template).toBe("red");
    expect(card?.card.elements).toHaveLength(2);
    expect(card?.card.elements[0].text.content).toContain("容量触顶");
    expect(card?.card.elements[1].text.content).toContain("转化骤降");
  });

  it("header 时间戳为北京时间（UTC 08:00 → 16:00）", () => {
    const fire: AlarmFire = { ruleId: "r1", metric: "roi", message: "x" };
    const card = buildFeishuAlarmCard([fire], FIXED_NOW);
    expect(card?.card.header.title.content).toContain("2026-12-06 16:00");
  });
});
