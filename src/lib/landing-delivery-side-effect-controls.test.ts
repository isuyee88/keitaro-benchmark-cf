// #622 首票：loadDeliverySideEffectControls 三态（empty / ok / partial）单测。
// 用可注入的 D1 double 精确制造「完整空」「完整有结果」「单分支故障/缺 settings/非数组/批量抛错」，
// 验证：真实空不触发保守回退（无 warn）；故障分支记录稳定原因且绝不被标记为精准成功（无 collectingFlowIds）。
import { afterEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { loadDeliverySideEffectControls } from "./landing-delivery-runtime";

const privacyJson = JSON.stringify({ allowCollectingData: true });
const cookiesJson = JSON.stringify({ trackingCookies: true });
const settingsRow = { privacy_key: "privacy", privacy_value: privacyJson, main_key: "main", main_value: cookiesJson };

type BatchResult = { success: boolean; results?: Array<Record<string, unknown>> };
const ok = (results?: Array<Record<string, unknown>>): BatchResult => ({ success: true, results: results ?? [] });

function mockDb(batchRows: BatchResult[], throwOnBatch = false): D1Database {
  const stmt = {
    bind: () => stmt,
    all: vi.fn(),
    first: vi.fn(),
    run: vi.fn(),
  };
  const db = {
    prepare: vi.fn(() => stmt),
    batch: throwOnBatch
      ? vi.fn().mockRejectedValue(new Error("batch transport failed"))
      : vi.fn().mockResolvedValue(batchRows),
  };
  return db as unknown as D1Database;
}

let warnSpy: ReturnType<typeof vi.spyOn> | null = null;
afterEach(() => {
  warnSpy?.mockRestore();
  warnSpy = null;
  vi.restoreAllMocks();
});

function captureWarnings() {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  return warnSpy;
}

describe("loadDeliverySideEffectControls 三态（#622）", () => {
  it("ok：settings + 多个 collecting flow → status ok，携 privacy/cookies/collectingFlowIds，无 warn", async () => {
    const warnings = captureWarnings();
    const db = mockDb([ok([settingsRow]), ok([{ flow_id: "f1" }, { flow_id: 2 }])]);
    const result = await loadDeliverySideEffectControls(db, "campaignA");
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.privacy).toBe(true);
      expect(result.cookies).toBe(true);
      expect(result.collectingFlowIds).toEqual(["f1", "2"]);
    }
    expect(warnings).not.toHaveBeenCalled();
  });

  it("empty：查询完整但 collectingFlowIds 为空 → status empty，仍携 privacy/cookies，无 warn（真实空 ≠ 失败）", async () => {
    const warnings = captureWarnings();
    const db = mockDb([ok([settingsRow]), ok([])]);
    const result = await loadDeliverySideEffectControls(db, "campaignB");
    expect(result.status).toBe("empty");
    if (result.status === "empty") {
      expect(result.privacy).toBe(true);
      expect(result.cookies).toBe(true);
    }
    // 真实空不触发保守回退原因事件，也不能被当作 partial。
    expect(warnings).not.toHaveBeenCalled();
  });

  it("partial：settings 读分支成功=false（单分支故障）→ status partial + 稳定原因 warn，无 collectingFlowIds", async () => {
    const warnings = captureWarnings();
    const db = mockDb([{ success: false }, ok([{ flow_id: "f1" }])]);
    const result = await loadDeliverySideEffectControls(db, "campaignA");
    expect(result).toEqual({ status: "partial", reason: "authorization-unavailable" });
    expect("collectingFlowIds" in result).toBe(false); // 已知子集绝不被计为精准成功
    expect(warnings).toHaveBeenCalledWith(expect.objectContaining({ event: "delivery_side_effect_controls_partial" }));
  });

  it("partial：flows 读分支 success=false → partial，不把空当真实空", async () => {
    const warnings = captureWarnings();
    const db = mockDb([ok([settingsRow]), { success: false }]);
    const result = await loadDeliverySideEffectControls(db, "campaignA");
    expect(result.status).toBe("partial");
    expect(warnings).toHaveBeenCalledTimes(1);
  });

  it("partial：settings 缺失（查询成功但无行）→ partial", async () => {
    const warnings = captureWarnings();
    const db = mockDb([ok([]), ok([{ flow_id: "f1" }])]);
    const result = await loadDeliverySideEffectControls(db, "campaignA");
    expect(result.status).toBe("partial");
    expect(warnings).toHaveBeenCalledTimes(1);
  });

  it("partial：flows 非数组（results 缺失）→ partial，畸形结果不算真实空", async () => {
    const warnings = captureWarnings();
    const db = mockDb([ok([settingsRow]), { success: true }]);
    const result = await loadDeliverySideEffectControls(db, "campaignA");
    expect(result.status).toBe("partial");
    expect(warnings).toHaveBeenCalledTimes(1);
  });

  it("partial：batch 抛错（存储/传输故障）→ partial + 稳定原因 warn", async () => {
    const warnings = captureWarnings();
    const db = mockDb([], true);
    const result = await loadDeliverySideEffectControls(db, "campaignA");
    expect(result.status).toBe("partial");
    expect(warnings).toHaveBeenCalledWith(expect.objectContaining({ event: "delivery_side_effect_controls_partial" }));
  });
});
