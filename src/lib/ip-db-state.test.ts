// ip-db-state.test.ts —— 0062 Geo & IP DB 状态表读/写（TDD）。
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import { readIpDbStates, writeIpDbState, type IpDbState } from "./ip-db-state";

let db: Awaited<ReturnType<typeof createTestD1>>;

beforeEach(async () => {
  db = await createTestD1();
});
afterEach(() => db.close());

const fullState: IpDbState = {
  sourceId: "maxmind-geolite2-city",
  status: "ok",
  lastAttemptAt: "2026-11-25T03:37:00Z",
  lastSuccessAt: "2026-11-25T03:37:05Z",
  etag: '"abc123"',
  lastModified: "Wed, 25 Nov 2026 03:00:00 GMT",
  bytes: 1234567,
  records: 999999,
  sha256: "deadbeef".repeat(4),
  httpStatus: 200,
  error: null,
};

describe("0062 ip_db_state 存储", () => {
  it("空库 readIpDbStates 返回空 Map", async () => {
    expect(await readIpDbStates(db)).toEqual(new Map());
  });

  it("write 后可回读；status/bytes/records/etag/error 均保留", async () => {
    await writeIpDbState(db, fullState);
    const map = await readIpDbStates(db);
    expect(map.size).toBe(1);
    expect(map.get("maxmind-geolite2-city")).toMatchObject({
      sourceId: "maxmind-geolite2-city",
      status: "ok",
      bytes: 1234567,
      records: 999999,
      etag: '"abc123"',
      error: null,
    });
  });

  it("同 source 二次写入更新值且仍为一行", async () => {
    await writeIpDbState(db, fullState);
    await writeIpDbState(db, {
      ...fullState,
      status: "error",
      bytes: 42,
      error: "download failed",
    });
    const map = await readIpDbStates(db);
    expect(map.size).toBe(1);
    const got = map.get("maxmind-geolite2-city")!;
    expect(got.status).toBe("error");
    expect(got.bytes).toBe(42);
    expect(got.error).toBe("download failed");
    // 未更新的字段保留上一次值
    expect(got.etag).toBe('"abc123"');
  });

  it("字符串截断到 512；非有限数值归一为 NULL", async () => {
    await writeIpDbState(db, {
      ...fullState,
      error: "x".repeat(600),
      sha256: "y".repeat(512), // 恰好 512 存活
      bytes: Number.POSITIVE_INFINITY,
      httpStatus: Number.NaN,
    });
    const got = (await readIpDbStates(db)).get("maxmind-geolite2-city")!;
    expect(got.error).toHaveLength(512);
    expect(got.sha256).toHaveLength(512);
    expect(got.bytes).toBeNull();
    expect(got.httpStatus).toBeNull();
  });
});
