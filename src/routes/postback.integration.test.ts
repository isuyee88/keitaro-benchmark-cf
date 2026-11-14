// postback.ts 集成测试：验证 #137 Postback 出站集成链路
// 范围：实体加载 → buildPostbackRequests → durable outbox → admin_logs 落痕
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as postbackOutbound from "../lib/postback-outbound";
import * as postbackOutbox from "../lib/postback-outbox";
import * as adminLogs from "../lib/admin-logs";
import * as conversions from "../lib/conversions";
import * as ct3Module from "../lib/ct3";

// Mock ct3 module BEFORE importing postback (postback imports ct3 at module level)
vi.mock("../lib/ct3", () => {
  const ct3VerifySpy = vi.fn(async () => ({
    clickId: "click123",
    campaignId: "camp1",
    offerId: "offer1",
    issuedAt: new Date().toISOString(),
  }));

  return {
    createCt3: vi.fn(() => ({
      verify: ct3VerifySpy,
      sign: vi.fn(),
    })),
    ct3VerifySpy, // 导出以便测试中覆盖
  };
});

// Now import postback after mocking ct3
import { postback } from "./postback";

interface PostbackResponse {
  ok?: boolean;
  meta?: { conversionId?: string };
}

async function responseJson(response: Response): Promise<PostbackResponse> {
  return (await response.json()) as PostbackResponse;
}

async function requestWithBackground(path: string, init: RequestInit, env: any): Promise<Response> {
  const pending: Promise<unknown>[] = [];
  const response = await postback.request(path, init, env, {
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    passThroughOnException() {},
  } as any);
  await Promise.all(pending);
  return response;
}

// Spy on modules
describe("Postback outbound integration", () => {
  let mockEnv: any;
  let mockDb: any;
  let mockCalls: any[] = [];

  beforeEach(() => {
    mockCalls = [];
    vi.spyOn(conversions, "writePostbackConversion").mockResolvedValue({
      inserted: true,
      changes: 1,
      attribution: "updated",
      transitionRejected: false,
      currentStatus: "sale",
    });
    mockDb = {
      prepare: vi.fn((sql: string) => {
        const call = { sql, binds: [] as any[] };
        mockCalls.push(call);
        return {
          bind: vi.fn((...args: any[]) => {
            call.binds = args;
            return {
              first: vi.fn(async () => {
                // 根据 SQL 返回不同 mock 数据
                if (sql.includes("SELECT conversion_type FROM conversions")) {
                  return null; // 无既有行
                }
                if (sql.includes("SELECT id, s2s_postbacks FROM campaigns")) {
                  return {
                    id: "camp1",
                    s2s_postbacks: JSON.stringify([
                      { name: "campaign_postback", value: "https://campaign.example.com/pb?cid={conversion_id}" },
                    ]),
                  };
                }
                if (sql.includes("SELECT id, s2s_postback, s2s_postback_statuses FROM sources")) {
                  return { id: "src1", s2s_postback: "https://source.example.com/pb?cid={conversion_id}" };
                }
                if (sql.includes("SELECT n.id, n.postback_url, n.offer_parameters FROM networks")) {
                  return {
                    id: "net1",
                    postback_url: "https://network.example.com/pb?cid={conversion_id}",
                    offer_parameters: "",
                  };
                }
                return null;
              }),
              run: vi.fn(async () => ({ success: true, meta: { changes: 1 } })),
              all: vi.fn(async () => ({ results: [], success: true })),
            };
          }),
        };
      }),
      batch: vi.fn(async (statements: any[]) => {
        return statements.map(() => ({ success: true, meta: { changes: 1 } }));
      }),
    };

    vi.spyOn(postbackOutbox, "drainPostbackOutbox").mockResolvedValue({
      attempted: 1,
      delivered: 1,
      failed: 0,
      deferred: 0,
      results: [
        {
          url: "https://campaign.example.com/pb?cid=conv123",
          method: "GET",
          status: 200,
          latency: 12,
          attempts: 1,
          entityType: "source_id",
          entityId: "src1",
        },
      ],
    });

    mockEnv = {
      DB: mockDb,
      POSTBACK_KEY: "test-key",
      CLICK_TOKEN_SECRET: "test-secret",
      CLICK_TOKEN_SECRET_PREVIOUS: "test-secret-prev",
      POSTBACK_RATE_LIMITER: {
        limit: vi.fn(async () => ({ success: true })),
      },
      APP_SETTINGS_KV: {
        get: vi.fn(async () => null),
      },
      DOMAIN_CONFIG_CACHE: {
        get: vi.fn(async () => null), // 返回 null → 用默认设置
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should load entities and send postback when campaign.s2s_postbacks exists", async () => {
    const buildSpy = vi.spyOn(postbackOutbound, "buildPostbackRequests");
    const drainSpy = vi.spyOn(postbackOutbox, "drainPostbackOutbox");
    const logsSpy = vi.spyOn(adminLogs, "batchInsertAdminLogs");
    const writeSpy = vi.spyOn(conversions, "writePostbackConversion");

    const res = await requestWithBackground(
      "/",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-postback-key": "test-key",
        },
        body: JSON.stringify({
          clickId: "valid-ct3-token",
          conversionId: "conv123",
          campaignId: "camp1",
          offerId: "offer1",
          sourceId: "src1",
          revenue: 10.5,
          payout: 8.0,
          cost: 2.0,
          currency: "USD",
          status: "sale",
        }),
      },
      mockEnv,
    );
    const json = await responseJson(res);

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);

    // 验证实体加载查询被调用
    const campaignQuery = mockCalls.find((c) => c.sql.includes("SELECT id, s2s_postbacks FROM campaigns"));
    expect(campaignQuery).toBeDefined();
    expect(campaignQuery?.binds).toEqual(["camp1"]);

    // 验证 buildPostbackRequests 被调用且参数正确
    expect(buildSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        conversionId: "conv123",
        campaignId: "camp1",
      }),
      expect.objectContaining({ id: "camp1" }),
      expect.objectContaining({ id: "src1" }),
      null,
    );

    expect(writeSpy).toHaveBeenCalledWith(
      mockDb,
      expect.objectContaining({ conversionId: "conv123" }),
      expect.arrayContaining([expect.objectContaining({ url: "https://campaign.example.com/pb?cid=conv123" })]),
      expect.any(Array),
    );
    expect(drainSpy).toHaveBeenCalledWith(mockDb, {
      timeoutMs: 5000,
      maxItems: 3,
      budgetMs: 10000,
      conversionId: "conv123",
    });

    // 验证 batchInsertAdminLogs 被调用
    expect(logsSpy).toHaveBeenCalled();
  });

  it("uses the signed click token's source id when the partner omits sourceId", async () => {
    (ct3Module as any).ct3VerifySpy.mockResolvedValueOnce({
      clickId: "click-from-token",
      sourceId: "src1",
      issuedAt: new Date().toISOString(),
    });
    const buildSpy = vi.spyOn(postbackOutbound, "buildPostbackRequests");

    const res = await requestWithBackground(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-postback-key": "test-key" },
        body: JSON.stringify({ clickId: "valid-ct3-token", conversionId: "conv-source-token" }),
      },
      mockEnv,
    );

    expect(res.status).toBe(200);
    expect(buildSpy).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: "src1" }),
      null,
      expect.objectContaining({ id: "src1" }),
      null,
    );
    expect(
      mockCalls.find((call) => call.sql.includes("SELECT id, s2s_postback, s2s_postback_statuses FROM sources"))?.binds,
    ).toEqual(["src1"]);
  });

  it("#295 filters the source postback by Send only statuses", async () => {
    // campaign 查无配置 → 降级 source；source 带 s2s_postback_statuses=["sale"]。
    mockDb.prepare = vi.fn((sql: string) => {
      const call = { sql, binds: [] as any[] };
      mockCalls.push(call);
      return {
        bind: vi.fn((...args: any[]) => {
          call.binds = args;
          return {
            first: vi.fn(async () => {
              if (sql.includes("SELECT id, s2s_postbacks FROM campaigns")) return null;
              if (sql.includes("SELECT id, s2s_postback, s2s_postback_statuses FROM sources")) {
                return {
                  id: "src1",
                  s2s_postback: "https://source.example.com/pb?cid={conversion_id}",
                  s2s_postback_statuses: JSON.stringify(["sale"]),
                };
              }
              return null;
            }),
            run: vi.fn(async () => ({ success: true, meta: { changes: 1 } })),
            all: vi.fn(async () => ({ results: [], success: true })),
          };
        }),
      };
    });
    const writeSpy = vi.spyOn(conversions, "writePostbackConversion");

    const send = (status: string) =>
      requestWithBackground(
        "/",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-postback-key": "test-key" },
          body: JSON.stringify({
            clickId: "valid-ct3-token",
            conversionId: `conv-src-status-${status}`,
            campaignId: "camp1",
            sourceId: "src1",
            status,
          }),
        },
        mockEnv,
      );

    // 状态不在 Send only statuses 内：source 请求被过滤，出站队列为空。
    const filtered = await send("lead");
    expect(filtered.status).toBe(200);
    expect(writeSpy).toHaveBeenLastCalledWith(
      mockDb,
      expect.objectContaining({ status: "lead" }),
      [],
      expect.any(Array),
    );

    // 状态命中：source 级请求进入 durable outbox。
    const matched = await send("sale");
    expect(matched.status).toBe(200);
    expect(writeSpy).toHaveBeenLastCalledWith(
      mockDb,
      expect.objectContaining({ status: "sale" }),
      [
        expect.objectContaining({
          url: "https://source.example.com/pb?cid=conv-src-status-sale",
          entityType: "source_id",
          entityId: "src1",
        }),
      ],
      expect.any(Array),
    );
  });

  it("caps the configured S2S timeout within the background request budget", async () => {
    mockEnv.DOMAIN_CONFIG_CACHE.get.mockResolvedValueOnce(JSON.stringify({ main: { s2sTimeoutSeconds: 9 } }));
    const drainSpy = vi.spyOn(postbackOutbox, "drainPostbackOutbox");

    await requestWithBackground(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-postback-key": "test-key" },
        body: JSON.stringify({ clickId: "valid-ct3-token", conversionId: "conv-timeout", campaignId: "camp1" }),
      },
      mockEnv,
    );

    expect(drainSpy).toHaveBeenCalledWith(mockDb, {
      timeoutMs: 5000,
      maxItems: 3,
      budgetMs: 10000,
      conversionId: "conv-timeout",
    });
  });

  it("returns the durable success response before slow outbound delivery completes", async () => {
    let deliveryCompleted = false;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(postbackOutbox, "drainPostbackOutbox").mockImplementationOnce(async () => {
      await gate;
      deliveryCompleted = true;
      return { attempted: 0, delivered: 0, failed: 0, deferred: 0, results: [] };
    });
    const pending: Promise<unknown>[] = [];
    const response = await postback.request(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-postback-key": "test-key" },
        body: JSON.stringify({ clickId: "valid-ct3-token", conversionId: "slow-outbound" }),
      },
      mockEnv,
      { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException() {} } as any,
    );
    expect(response.status).toBe(200);
    expect(pending.length).toBeGreaterThan(0);
    expect(deliveryCompleted).toBe(false);
    release!();
    await Promise.all(pending);
    expect(deliveryCompleted).toBe(true);
  });

  it("drains pending deliveries on an idempotent conversion replay", async () => {
    vi.spyOn(conversions, "writePostbackConversion").mockResolvedValueOnce({
      inserted: false,
      changes: 0,
      attribution: "updated",
      transitionRejected: false,
      currentStatus: "sale",
    });
    const drainSpy = vi.spyOn(postbackOutbox, "drainPostbackOutbox");

    const res = await requestWithBackground(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-postback-key": "test-key" },
        body: JSON.stringify({ clickId: "valid-ct3-token", conversionId: "conv-replay", campaignId: "camp1" }),
      },
      mockEnv,
    );

    expect(res.status).toBe(200);
    expect(drainSpy).toHaveBeenCalledOnce();
  });

  it("returns 400 and skips delivery when the atomic status write rejects a stale transition", async () => {
    vi.spyOn(conversions, "writePostbackConversion").mockResolvedValueOnce({
      inserted: false,
      changes: 0,
      attribution: "skipped",
      transitionRejected: true,
      currentStatus: "trash",
    });
    const drainSpy = vi.spyOn(postbackOutbox, "drainPostbackOutbox");

    const response = await requestWithBackground(
      "/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-postback-key": "test-key" },
        body: JSON.stringify({
          clickId: "valid-ct3-token",
          conversionId: "conv-stale-status",
          campaignId: "camp1",
          status: "sale",
        }),
      },
      mockEnv,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: "illegal conversion status transition: trash -> sale",
    });
    expect(drainSpy).not.toHaveBeenCalled();
  });

  it("keeps the conversion accepted when the durable dispatcher is temporarily unavailable", async () => {
    vi.spyOn(postbackOutbox, "drainPostbackOutbox").mockRejectedValueOnce(new Error("D1 unavailable"));

    const res = await requestWithBackground(
      "/",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-postback-key": "test-key",
        },
        body: JSON.stringify({
          clickId: "valid-ct3-token",
          conversionId: "conv456",
          campaignId: "camp1",
          revenue: 10.5,
          payout: 8.0,
          cost: 2.0,
          currency: "USD",
        }),
      },
      mockEnv,
    );
    const json = await responseJson(res);

    // 转化已写入，即使出站失败也返回 200
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.meta?.conversionId).toBe("conv456");
  });

  it("returns a retryable error when entity loading fails instead of falling back", async () => {
    const writeSpy = vi.spyOn(conversions, "writePostbackConversion");
    mockDb.prepare = vi.fn((sql: string) => {
      const call = { sql, binds: [] as any[] };
      mockCalls.push(call);
      return {
        bind: vi.fn((...args: any[]) => {
          call.binds = args;
          return {
            first: vi.fn(async () => {
              if (sql.includes("SELECT id, s2s_postbacks FROM campaigns")) {
                throw new Error("DB connection lost");
              }
              if (sql.includes("SELECT conversion_type FROM conversions")) {
                return null;
              }
              return null;
            }),
            run: vi.fn(async () => ({ success: true, meta: { changes: 1 } })),
          };
        }),
      };
    });

    const buildSpy = vi.spyOn(postbackOutbound, "buildPostbackRequests");

    const res = await requestWithBackground(
      "/",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-postback-key": "test-key",
        },
        body: JSON.stringify({
          clickId: "valid-ct3-token",
          conversionId: "conv789",
          campaignId: "camp1",
          revenue: 10.5,
          payout: 8.0,
          cost: 2.0,
          currency: "USD",
        }),
      },
      mockEnv,
    );
    const json = await responseJson(res);

    expect(res.status).toBe(503);
    expect(json.ok).toBe(false);
    expect(buildSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("should not block when admin_logs write fails", async () => {
    // Mock batchInsertAdminLogs to throw
    vi.spyOn(adminLogs, "batchInsertAdminLogs").mockRejectedValueOnce(new Error("admin_logs write failed"));

    const res = await requestWithBackground(
      "/",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-postback-key": "test-key",
        },
        body: JSON.stringify({
          clickId: "valid-ct3-token",
          conversionId: "conv999",
          campaignId: "camp1",
          revenue: 10.5,
          payout: 8.0,
          cost: 2.0,
          currency: "USD",
        }),
      },
      mockEnv,
    );
    const json = await responseJson(res);

    // admin_logs 写失败不阻断响应
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.meta?.conversionId).toBe("conv999");
  });

  it("should call postbackResultsToLogs with correct entity_type and entity_id", async () => {
    const logsToLogsSpy = vi.spyOn(adminLogs, "postbackResultsToLogs");

    await requestWithBackground(
      "/",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-postback-key": "test-key",
        },
        body: JSON.stringify({
          clickId: "valid-ct3-token",
          conversionId: "conv111",
          campaignId: "camp1",
          sourceId: "src1",
          offerId: "offer1",
          revenue: 10.5,
          payout: 8.0,
          cost: 2.0,
          currency: "USD",
        }),
      },
      mockEnv,
    );

    // 验证 postbackResultsToLogs 被调用且 entity_type/entity_id 优先级正确
    // 优先级：campaign > source > network
    expect(logsToLogsSpy).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ entityType: "source_id", entityId: "src1" })]),
    );
  });

  it("redacts query values before storing postback URLs in admin logs", () => {
    const logs = adminLogs.postbackResultsToLogs(
      [
        {
          url: "https://affiliate.example/pixel?click_id=click-secret&conversion_id=conv-secret&token=api-secret",
          method: "GET",
          status: 200,
          latency: 12,
          attempts: 1,
        },
      ],
      "campaign_id",
      "camp1",
    );

    expect(logs[0].url).toBe("https://affiliate.example");
    expect(JSON.stringify(logs)).not.toContain("click-secret");
    expect(JSON.stringify(logs)).not.toContain("api-secret");
  });

  it("redacts identifiers and credentials embedded in outbound URL paths", () => {
    const logs = adminLogs.postbackResultsToLogs(
      [
        {
          url: "https://affiliate.example/cb/click-secret/conversion-secret/api-secret",
          method: "GET",
          status: 200,
          latency: 12,
          attempts: 1,
        },
      ],
      "network_id",
      "net1",
    );

    expect(logs[0].url).toBe("https://affiliate.example");
    expect(JSON.stringify(logs)).not.toContain("click-secret");
    expect(JSON.stringify(logs)).not.toContain("api-secret");
  });
});
