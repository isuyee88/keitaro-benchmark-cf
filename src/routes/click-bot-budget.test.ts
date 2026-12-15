// click-bot-budget.test.ts —— bot_enforce 冷 colo IPDB 同步预算降级（默认 strict，budget>0 可切）。
//
// 场景：bot evidenceMode=enforce + ip_reputation enabled + 无 ip_class routing 消费者 + executionCtx。
// IPDB 慢（KV 门控）时：
// - budget=0（默认）：严格等待 IPDB，用完整证据判定；
// - budget>0 且超时：约在预算内用便宜证据（无 ipReputationHosting）返回 302，rawIpdbTask 继续，
//   writeClick 的 waitUntil 异步补齐完整 AE（ip_class/ip_score/bot_score），不写空白行、不重复写；
// - budget>0 且 IPDB 在预算内到达：用完整 IPDB 证据判定（hosting → datacenter_asn 达阈值判 Bot）。
// - Flagship `botIpdbSyncBudgetMs` 优先于 env `BOT_IPDB_SYNC_BUDGET_MS`。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { resetIpReputationGenerationMemo } from "../lib/ip-reputation-lookup";
import { serializeBucket } from "../lib/ip-reputation-index";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { readRuntimeTunables, resetRuntimeTunables } from "../lib/runtime-tunables";

const SECRET = "bot-ipdb-budget-test";
const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const HOSTING_IP = "3.5.140.1";
// 非内置数据中心 ASN：只有 IPDB hosting 命中才能补 datacenter_asn 证据。
const ASN = 64500;
const IPDB_GEN = "budget-gen";

function ipdbValues(): Record<string, string> {
  return {
    "ipdb:idx:gen": IPDB_GEN,
    [`ipdb:idx:${IPDB_GEN}:meta`]: JSON.stringify({ version: 2, generation: IPDB_GEN, complete: true }),
    [`ipdb:idx:${IPDB_GEN}:v4:3`]: serializeBucket([
      { n: "3.5.140.0", b: 22, c: "hosting", r: "dc:aws", s: "aws-ip-ranges" },
    ]),
  };
}

/** 所有 KV 读都等在门控上：模拟冷 colo IPDB 慢（未放行则 rawIpdbTask 一直 pending）。 */
function gatedIpdbKv(gate: Promise<void>): { get: ReturnType<typeof vi.fn> } {
  const values = ipdbValues();
  return {
    get: vi.fn(async (key: string) => {
      await gate;
      return values[key] ?? null;
    }),
  };
}

function makeExecutionCtx(): { ctx: ExecutionContext; deferred: Promise<unknown>[] } {
  const deferred: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (task: Promise<unknown>) => {
      deferred.push(task);
    },
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;
  return { ctx, deferred };
}

async function hit(options: {
  ipDb: { get: ReturnType<typeof vi.fn> };
  executionCtx?: ExecutionContext;
  envExtra?: Record<string, unknown>;
  flowFilters?: string | null;
  privacyAllowed?: boolean;
}) {
  const DB = await createTestD1();
  const statements = [
    DB.prepare("INSERT INTO campaigns(id,name,state) VALUES(1,'Bot budget','active')"),
    DB.prepare("INSERT INTO flows(id,campaign_id,name) VALUES(1,'1','Main')"),
    DB.prepare(
      "UPDATE flows SET state='active',is_default=0,position=0,weight=100,filters=?,direct_url='https://matched.example/' WHERE id=1",
    ).bind(options.flowFilters ?? null),
    DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES('ip_reputation',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).bind(JSON.stringify({ enabled: true, observeOnly: false })),
    DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES('bots',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).bind(JSON.stringify({ evidenceMode: "enforce", enableDatacenterAsnList: true })),
  ];
  if (options.privacyAllowed) {
    statements.push(
      DB.prepare(
        "INSERT INTO app_settings(key,value) VALUES('privacy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ).bind(JSON.stringify({ allowCollectingData: true })),
    );
  }
  await DB.batch(statements);
  const kv = {
    get: vi.fn(async (key: string) => {
      if (key === "campaign:1") return JSON.stringify({ campaignId: "1", state: "active" });
      if (key === "flows:1") return JSON.stringify([]);
      return null;
    }),
    put: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  };
  const write = vi.fn();
  const env = {
    DB,
    ENVIRONMENT: "preview",
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: "previous-test",
    DOMAIN_CONFIG_CACHE: kv,
    CLICK_AE: { writeDataPoint: write },
    UNIQUE_DO: {
      idFromName: vi.fn(),
      get: () => ({ isUnique: async () => ({ isUnique: true }) }),
    },
    IP_DB_CACHE: options.ipDb,
    ...options.envExtra,
  };
  const token = await createCt3().sign(
    {
      clickId: "seed",
      campaignId: "1",
      offerId: "",
      flowId: "",
      landingId: "",
      variant: "v1",
      issuedAt: new Date(Date.now()).toISOString(),
    },
    SECRET,
  );
  const request = new Request(`https://tracker.example/c/${token}`, {
    headers: { "user-agent": ua, "cf-connecting-ip": HOSTING_IP },
  });
  Object.assign(request, {
    cf: { country: "US", asn: ASN, asOrganization: "Test Network" },
  });
  const response = await app.request(request, undefined, env, options.executionCtx);
  return { response, write, DB };
}

function rowOf(write: ReturnType<typeof vi.fn>) {
  const point = write.mock.calls[0][0] as {
    doubles: number[];
    blobs: string[];
  };
  return {
    isBot: point.blobs[9],
    ipScore: point.doubles[8],
    botScore: point.doubles[11],
    ctx: JSON.parse(point.blobs[18]) as Record<string, unknown>,
    context: JSON.parse(point.blobs[19]) as {
      performance: Record<string, unknown> & { cache?: Record<string, unknown> };
    },
  };
}

function deferredRelease() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetIpReputationGenerationMemo();
  resetRuntimeTunables();
});

afterEach(() => {
  resetIpReputationGenerationMemo();
  resetRuntimeTunables();
});

describe("bot_enforce IPDB sync budget (botIpdbSyncBudgetMs)", () => {
  it("budget=0（默认 strict）：仍同步等待 IPDB，用完整证据判定，等待计入 ipdb_wait_ms", async () => {
    const { gate, release } = deferredRelease();
    const { ctx, deferred } = makeExecutionCtx();
    const started = performance.now();
    const pending = hit({ ipDb: gatedIpdbKv(gate), executionCtx: ctx });
    // strict 下 IPDB 未就绪时点击不得提前返回。
    const early = await Promise.race([
      pending.then(() => "resolved" as const),
      new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 60)),
    ]);
    expect(early).toBe("pending");
    release();
    const result = await pending;
    const elapsed = performance.now() - started;
    expect(result.response.status).toBe(302);
    expect(elapsed).toBeGreaterThanOrEqual(55);
    await Promise.all(deferred);
    expect(result.write).toHaveBeenCalledTimes(1);
    const row = rowOf(result.write);
    expect(row.isBot).toBe("1");
    expect(row.ctx).toMatchObject({ ip_class: "hosting", bot_enforced: true, bot_score: 80 });
    expect(row.ipScore).toBe(40);
    expect(row.botScore).toBe(80);
    expect(row.context.performance).toMatchObject({ ipdb_wait_mode: "bot_enforce" });
    expect(row.context.performance.ipdb_wait_ms as number).toBeGreaterThan(0);
    result.DB.close();
  });

  it("budget>0 且 IPDB 超时：约在预算内返回 302、用便宜证据，AE 由 waitUntil 异步补齐（不空白/不重复）", async () => {
    const { gate, release } = deferredRelease();
    const { ctx, deferred } = makeExecutionCtx();
    const budgetMs = 40;
    const started = performance.now();
    const result = await hit({
      ipDb: gatedIpdbKv(gate),
      executionCtx: ctx,
      envExtra: { BOT_IPDB_SYNC_BUDGET_MS: String(budgetMs) },
    });
    const elapsed = performance.now() - started;
    expect(result.response.status).toBe(302);
    expect(elapsed).toBeGreaterThanOrEqual(budgetMs - 5);
    expect(elapsed).toBeLessThan(1_500);
    // 预算超时返回时 rawIpdbTask 仍在飞行：尚未写 AE（绝不留空白行）。
    expect(result.write).not.toHaveBeenCalled();

    // 放行 IPDB → waitUntil 异步补齐完整 AE 行（一次且仅一次）。
    release();
    await Promise.all(deferred);
    expect(result.write).toHaveBeenCalledTimes(1);
    const row = rowOf(result.write);
    // 判定用了便宜证据（40 < 阈值 70）→ 未 enforced；IPDB 结果只补日志事实。
    expect(row.isBot).toBe("0");
    expect(row.ctx.bot_enforced).toBeUndefined();
    expect(row.ctx).toMatchObject({
      ip_class: "hosting",
      ip_score: 40,
      ip_proxy: true,
      ip_reason: ["dc:aws"],
      bot_score: 80,
    });
    expect(row.ipScore).toBe(40);
    expect(row.botScore).toBe(80);
    expect(row.context.performance).toMatchObject({ ipdb_wait_mode: "bot_enforce_budget" });
    expect(row.context.performance.ipdb_wait_ms as number).toBeGreaterThanOrEqual(20);
    expect(row.context.performance.route_ready_ms as number).toBeGreaterThanOrEqual(
      (row.context.performance.config_loaded_ms as number) + (row.context.performance.ipdb_wait_ms as number) - 1,
    );
    result.DB.close();
  });

  it("budget>0 且 IPDB 在预算内到达：用完整 IPDB 证据判定（hosting → datacenter_asn 达阈值判 Bot）", async () => {
    const { gate, release } = deferredRelease();
    const { ctx, deferred } = makeExecutionCtx();
    const timer = setTimeout(release, 15);
    const result = await hit({
      ipDb: gatedIpdbKv(gate),
      executionCtx: ctx,
      envExtra: { BOT_IPDB_SYNC_BUDGET_MS: "1000" },
    });
    clearTimeout(timer);
    expect(result.response.status).toBe(302);
    await Promise.all(deferred);
    expect(result.write).toHaveBeenCalledTimes(1);
    const row = rowOf(result.write);
    expect(row.isBot).toBe("1");
    expect(row.ctx).toMatchObject({ ip_class: "hosting", bot_enforced: true, bot_score: 80 });
    expect(row.ipScore).toBe(40);
    expect(row.botScore).toBe(80);
    expect(row.context.performance).toMatchObject({ ipdb_wait_mode: "bot_enforce_budget" });
    result.DB.close();
  });

  it("Flagship botIpdbSyncBudgetMs 优先于 env：env 设 0（strict）仍按 Flagship 预算降级", async () => {
    resetRuntimeTunables();
    await readRuntimeTunables({
      getObjectDetails: async () => ({ flagKey: "runtime-tunables", value: { botIpdbSyncBudgetMs: 40 } }),
    } as never);
    const { gate, release } = deferredRelease();
    const { ctx, deferred } = makeExecutionCtx();
    const result = await hit({
      ipDb: gatedIpdbKv(gate),
      executionCtx: ctx,
      envExtra: { BOT_IPDB_SYNC_BUDGET_MS: "0" },
    });
    expect(result.response.status).toBe(302);
    expect(result.write).not.toHaveBeenCalled();
    release();
    await Promise.all(deferred);
    expect(result.write).toHaveBeenCalledTimes(1);
    const row = rowOf(result.write);
    expect(row.isBot).toBe("0");
    expect(row.context.performance).toMatchObject({ ipdb_wait_mode: "bot_enforce_budget" });
    expect(row.ctx).toMatchObject({ ip_class: "hosting" });
    result.DB.close();
  });

  it("budget>0 且超时：DO click-context 也在 waitUntil 中等 IPDB 补齐（不丢 ip_class）", async () => {
    const { gate, release } = deferredRelease();
    const { ctx, deferred } = makeExecutionCtx();
    const putContext = vi.fn(async (_context: unknown) => ({ status: "captured" as const }));
    const uniquenessFilter = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [{ type: "uniqueness", values: ["true"], mode: "IS" }],
    });
    const result = await hit({
      ipDb: gatedIpdbKv(gate),
      executionCtx: ctx,
      envExtra: {
        BOT_IPDB_SYNC_BUDGET_MS: "40",
        CLICK_CONTEXT_DO: { idFromName: (name: string) => name, get: () => ({ putContext }) },
      },
      flowFilters: uniquenessFilter,
      privacyAllowed: true,
    });
    expect(result.response.status).toBe(302);
    // 预算超时返回时 IPDB 未就绪：AE 与 DO 都尚未写入（由 waitUntil 异步补齐）。
    expect(result.write).not.toHaveBeenCalled();
    expect(putContext).not.toHaveBeenCalled();
    release();
    await Promise.all(deferred);
    expect(result.write).toHaveBeenCalledTimes(1);
    expect(putContext).toHaveBeenCalledTimes(1);
    const observation = putContext.mock.calls[0][0] as { network: Record<string, unknown> };
    expect(observation.network).toMatchObject({
      ip_class: "hosting",
      ip_proxy: true,
      ip_score: 40,
      ip_reason: ["dc:aws"],
    });
    result.DB.close();
  });
});
