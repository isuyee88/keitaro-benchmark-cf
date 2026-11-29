// query-error.test.ts —— E03 #618：safeQueryError 关联 ID 校验与最小日志元数据。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QUERY_FAILED_CODE, QUERY_FAILED_MESSAGE, safeQueryError } from "./query-error";

function stubContext(overrides: Partial<{ ray: string | undefined; method: string; path: string }> = {}) {
  const { ray = undefined, method = "GET", path = "/api/report/over" } = overrides;
  return {
    req: {
      header: (name: string) => (name === "cf-ray" ? ray : undefined),
      method,
      path,
    },
  };
}

function queryErrorLog(warn: ReturnType<typeof vi.spyOn>) {
  const record = warn.mock.calls
    .map((call: unknown[]) => call[0] as Record<string, unknown>)
    .find((entry: Record<string, unknown>) => entry.event === "query_error");
  expect(record).toBeDefined();
  return record as Record<string, unknown>;
}

describe("safeQueryError (E03 #618)", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("合法 cf-ray 直接复用为关联 ID（响应与唯一日志一致）", () => {
    const envelope = safeQueryError(stubContext({ ray: "1a2b3c4d5e6f7a8b-HKG" }));
    expect(envelope).toEqual({
      code: QUERY_FAILED_CODE,
      error: QUERY_FAILED_MESSAGE,
      request_id: "1a2b3c4d5e6f7a8b-HKG",
    });
    expect(queryErrorLog(warn)).toMatchObject({
      event: "query_error",
      code: QUERY_FAILED_CODE,
      requestId: "1a2b3c4d5e6f7a8b-HKG",
      method: "GET",
      route: "/api/report/over",
    });
  });

  it("cf-ray 缺失 → 生成 UUID 兜底", () => {
    const envelope = safeQueryError(stubContext({ ray: undefined }));
    expect(envelope.request_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(queryErrorLog(warn).requestId).toBe(envelope.request_id);
  });

  it.each([
    ["过短", "abc-X"],
    ["含非法字符", '1a2b3c4d5e6f7a8b-HKG!"'],
    ["节点段过长", "1a2b3c4d5e6f7a8b-HKG-EXTRA"],
    ["前段超长", "a".repeat(70) + "-HKG"],
  ])("非法 cf-ray（%s）→ 回退 UUID，不回显原始头值", (_label, ray) => {
    const envelope = safeQueryError(stubContext({ ray }));
    expect(envelope.request_id).toMatch(/^[0-9a-f]{8}-/);
    expect(envelope.request_id).not.toBe(ray);
    expect(queryErrorLog(warn).requestId).toBe(envelope.request_id);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(ray);
  });

  it("诊断日志只写固定元数据（event/code/requestId/method/route）", () => {
    safeQueryError(stubContext({ ray: "2b3c4d5e6f7a8b9c-SIN", method: "POST", path: "/api/report/group" }));
    const record = queryErrorLog(warn);
    expect(Object.keys(record).sort()).toEqual(["code", "event", "method", "requestId", "route"]);
    expect(record).toMatchObject({
      event: "query_error",
      code: "query_failed",
      method: "POST",
      route: "/api/report/group",
    });
  });
});
