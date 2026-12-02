// #676：点击 ID 生成开关单测 —— 验证 CLICK_ID_NETWORK 接线：
// 关闭/未设置时保持旧 UUID；打开时走 ≤32 新格式；任何失败静默回退旧格式，绝不抛错。
import { describe, expect, it } from "vitest";
import type { Env } from "../types";
import { generateClickId } from "./click";
import { isUuidClickId, isNetworkClickId } from "../../shared/click-id";

function envWith(clickIdNetwork: string | undefined): Env {
  return { CLICK_ID_NETWORK: clickIdNetwork } as unknown as Env;
}

describe("generateClickId (#676 click uuid 接线)", () => {
  it("defaults to legacy UUID when CLICK_ID_NETWORK is unset", () => {
    const id = generateClickId(envWith(undefined), "1", { asn: 12345, colo: "HKG" }, "1.2.3.4");
    expect(isUuidClickId(id)).toBe(true);
  });

  it("defaults to legacy UUID when CLICK_ID_NETWORK is empty string (prod default)", () => {
    const id = generateClickId(envWith(""), "1", { asn: 12345, colo: "HKG" }, "1.2.3.4");
    expect(isUuidClickId(id)).toBe(true);
  });

  it("stays on legacy UUID for any value other than the exact 'network' switch", () => {
    const id = generateClickId(envWith("true"), "1", { asn: 12345, colo: "HKG" }, "1.2.3.4");
    expect(isUuidClickId(id)).toBe(true);
  });

  it("switches to the ≤32-char network format when CLICK_ID_NETWORK=network", () => {
    const id = generateClickId(
      envWith("network"),
      "42",
      { asn: 12345, colo: "HKG", httpProtocol: "http/2", tlsVersion: "TLSv1.3" },
      "1.2.3.4",
    );
    expect(id.length).toBeLessThanOrEqual(32);
    expect(isNetworkClickId(id)).toBe(true);
    expect(isUuidClickId(id)).toBe(false);
  });

  it("is deterministic for the same network basis+campaign within the same millisecond region (format stable)", () => {
    const id1 = generateClickId(envWith("network"), "7", { asn: 1, colo: "SEA" }, "9.9.9.9");
    const id2 = generateClickId(envWith("network"), "7", { asn: 1, colo: "SEA" }, "9.9.9.9");
    // front (network-stable) segment matches; full id differs only via time/random tail.
    expect(id1.split(".")[0]).toBe(id2.split(".")[0]);
  });

  it("falls back to legacy UUID instead of throwing when campaignId exceeds the 10-char budget", () => {
    const id = generateClickId(envWith("network"), "12345678901", { asn: 1 }, "1.2.3.4");
    expect(isUuidClickId(id)).toBe(true);
  });

  it("tolerates a missing/undefined cf object without throwing", () => {
    const id = generateClickId(envWith("network"), "5", undefined, "1.2.3.4");
    expect(isNetworkClickId(id)).toBe(true);
  });

  it("ignores non-string/non-number asn fields rather than throwing", () => {
    const id = generateClickId(
      envWith("network"),
      "5",
      { asn: { nested: true } } as unknown as Record<string, unknown>,
      "1.2.3.4",
    );
    expect(isNetworkClickId(id)).toBe(true);
  });
});
