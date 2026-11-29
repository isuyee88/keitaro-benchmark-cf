// settings-audit-view.test.ts —— #613 审计 view 投影响应解析（严格契约，失败即抛、不伪装空）。
import { describe, expect, it } from "vitest";

import { parseAuditViewResponse, type SettingsAuditEntry } from "./settings";
import { SettingsResponseError } from "./settings-retry";

const ENTRY: SettingsAuditEntry = {
  id: 1,
  actor: "admin",
  key: "main",
  changedAt: "2026-11-29T00:00:00.000Z",
  firstSave: true,
  changedFields: ["currency"],
};

describe("parseAuditViewResponse", () => {
  it("接受合法 view 响应并保留行", () => {
    const value = parseAuditViewResponse({ ok: true, projection: "view", limit: 25, rows: [ENTRY] });
    expect(value.rows).toEqual([ENTRY]);
    expect(value.limit).toBe(25);
  });

  it("拒绝非 view 投影、缺 rows 或结构不符（不返回空以伪装成功）", () => {
    expect(() => parseAuditViewResponse({ ok: true, rows: [] })).toThrow(SettingsResponseError);
    expect(() => parseAuditViewResponse({ ok: true, projection: "raw", limit: 25, rows: [] })).toThrow(
      SettingsResponseError,
    );
    expect(() => parseAuditViewResponse({ ok: true, projection: "view", limit: 25, rows: null })).toThrow(
      SettingsResponseError,
    );
    expect(() => parseAuditViewResponse(null)).toThrow(SettingsResponseError);
    expect(() => parseAuditViewResponse("nope")).toThrow(SettingsResponseError);
  });

  it("拒绝损坏的审计行", () => {
    expect(() =>
      parseAuditViewResponse({
        ok: true,
        projection: "view",
        limit: 25,
        rows: [{ ...ENTRY, changedFields: "currency" }],
      }),
    ).toThrow(SettingsResponseError);
    expect(() =>
      parseAuditViewResponse({ ok: true, projection: "view", limit: 25, rows: [{ ...ENTRY, actor: 7 }] }),
    ).toThrow(SettingsResponseError);
    // changedFields 含非字符串项：不 map(String) 容忍。
    expect(() =>
      parseAuditViewResponse({
        ok: true,
        projection: "view",
        limit: 25,
        rows: [{ ...ENTRY, changedFields: ["currency", 7] }],
      }),
    ).toThrow(SettingsResponseError);
  });

  it("拒绝超过 25 行的 view 响应", () => {
    const rows = Array.from({ length: 26 }, (_, i) => ({ ...ENTRY, id: i + 1 }));
    expect(() => parseAuditViewResponse({ ok: true, projection: "view", limit: 25, rows })).toThrow(
      SettingsResponseError,
    );
  });
});
