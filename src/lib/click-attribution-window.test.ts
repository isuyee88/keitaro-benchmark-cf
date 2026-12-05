// click-attribution-window.test.ts —— #930 归因窗口可配置（1 分钟..90 天）。
// 纯函数测试：buildClickAttribution 的 windowMs 参数与钳位；validateClickAttribution 放宽到 [1min,90d]。
import { describe, expect, it } from "vitest";
import {
  buildClickAttribution,
  validateClickAttribution,
  CLICK_ATTRIBUTION_TTL_MS,
  CLICK_ATTRIBUTION_MAX_WINDOW_MS,
  CLICK_ATTRIBUTION_MIN_WINDOW_MS,
} from "../../shared/click-attribution";

describe("#930 click attribution window", () => {
  const base = {
    clickId: "2f7c23a9-8c9d-4f2d-9c11-6a3aeb1f0d5e",
    campaignId: "12",
    offerId: "99",
    flowId: "5",
    sourceId: "s1",
  };

  it("默认窗口 = 7 天（backward-compatible）", () => {
    const r = buildClickAttribution({ ...base });
    expect(r.v).toBe(1);
    expect(r.expiresAt - Date.parse(r.capturedAt)).toBe(CLICK_ATTRIBUTION_TTL_MS);
    expect(validateClickAttribution(r)).not.toBeNull();
  });

  it("传 windowMs=90 天 → 记录过期时刻为 captured+90d，且校验通过", () => {
    const r = buildClickAttribution({ ...base }, 90 * 86400_000);
    expect(r.expiresAt - Date.parse(r.capturedAt)).toBe(CLICK_ATTRIBUTION_MAX_WINDOW_MS);
    expect(validateClickAttribution(r)).toEqual(r);
  });

  it("窗口被钳位到 [1 分钟, 90 天]", () => {
    const tooBig = buildClickAttribution({ ...base }, 9999 * 86400_000);
    expect(tooBig.expiresAt - Date.parse(tooBig.capturedAt)).toBe(CLICK_ATTRIBUTION_MAX_WINDOW_MS);
    const tooSmall = buildClickAttribution({ ...base }, 5);
    expect(tooSmall.expiresAt - Date.parse(tooSmall.capturedAt)).toBe(CLICK_ATTRIBUTION_MIN_WINDOW_MS);
  });

  it("validateClickAttribution 拒绝超 90 天或不足 1 分钟的记录（收敛回源非法）", () => {
    const valid = buildClickAttribution({ ...base }, 30 * 86400_000);
    expect(validateClickAttribution(valid)).toEqual(valid);
    const over = { ...valid, expiresAt: Date.parse(valid.capturedAt) + 100 * 86400_000 };
    expect(validateClickAttribution(over)).toBeNull();
    const under = { ...valid, expiresAt: Date.parse(valid.capturedAt) };
    expect(validateClickAttribution(under)).toBeNull();
  });
});
