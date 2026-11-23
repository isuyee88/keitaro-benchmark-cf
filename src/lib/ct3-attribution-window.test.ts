// #444：可配置归因窗口。ct3.verify 的 maxAgeMs 决定「点击多久之内的转化仍可归因」。
import { describe, it, expect } from "vitest";
import { createCt3 } from "./ct3";

const SECRET = "test-secret";
const payload = (issuedAt: string) => ({
  clickId: "c1",
  campaignId: "1",
  offerId: "2",
  flowId: "3",
  landingId: "",
  sourceId: "",
  variant: "",
  issuedAt,
});

describe("attribution window", () => {
  it("accepts a conversion inside the configured window", async () => {
    const ct3 = createCt3();
    const token = await ct3.sign(payload(new Date(Date.now() - 60 * 60 * 1000).toISOString()), SECRET);
    await expect(ct3.verify(token, SECRET, "", 120 * 60 * 1000)).resolves.toMatchObject({ clickId: "c1" });
  });

  it("rejects a conversion outside the configured window", async () => {
    const ct3 = createCt3();
    const token = await ct3.sign(payload(new Date(Date.now() - 60 * 60 * 1000).toISOString()), SECRET);
    await expect(ct3.verify(token, SECRET, "", 30 * 60 * 1000)).resolves.toBeNull();
  });

  it("keeps the legacy 7-day default when no window is supplied", async () => {
    const ct3 = createCt3();
    const eightDays = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const token = await ct3.sign(payload(eightDays), SECRET);
    await expect(ct3.verify(token, SECRET, "")).resolves.toBeNull();
    // 显式放宽到 30 天后同一令牌可归因（窗口是配置项，不是硬编码）。
    await expect(ct3.verify(token, SECRET, "", 30 * 24 * 60 * 60 * 1000)).resolves.toMatchObject({ clickId: "c1" });
  });

  it("never accepts a bad signature regardless of window", async () => {
    const ct3 = createCt3();
    const token = await ct3.sign(payload(new Date().toISOString()), SECRET);
    await expect(ct3.verify(token, "other-secret", "", 30 * 24 * 60 * 60 * 1000)).resolves.toBeNull();
  });
});
