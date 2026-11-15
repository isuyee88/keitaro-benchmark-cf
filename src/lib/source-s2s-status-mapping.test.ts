// source-s2s-status-mapping.test.ts —— #348：Source 级 s2s_status_mapping 配置的最小接线。
// Schema 校验走 s2s_statuses 同款模式（JSON 文本列 + shared 解析器）；迁移 0050 expand-only 加列。
import { describe, expect, it } from "vitest";
import { sourceSchema } from "./entities";
import { createTestD1 } from "./testing/sqlite-d1";

describe("Source s2s_status_mapping schema", () => {
  it("keeps old payloads unmapped by default", () => {
    expect(sourceSchema.parse({ name: "Source" })).toMatchObject({ s2s_status_mapping: null });
  });

  it("retains a validated mapping JSON", () => {
    expect(sourceSchema.parse({ name: "Source", s2s_status_mapping: '{"sale":"converted"}' })).toMatchObject({
      s2s_status_mapping: '{"sale":"converted"}',
    });
  });

  it.each(["{bad", "[]", '"sale"', '{"unknown":"converted"}', '{"sale":"has space"}', 1, {}])(
    "rejects invalid mapping %j instead of silently dropping the field",
    (raw) => {
      expect(sourceSchema.safeParse({ name: "Source", s2s_status_mapping: raw }).success).toBe(false);
    },
  );

  it("the migration chain supplies a nullable mapping column and keeps old rows unmapped", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO sources(id,name) VALUES(7,'Old Source')");
      expect(await db.prepare("SELECT s2s_status_mapping FROM sources WHERE id=7").first()).toEqual({
        s2s_status_mapping: null,
      });
    } finally {
      db.close();
    }
  });
});
