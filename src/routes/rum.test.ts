// rum.test.ts —— #1195 POST /api/rum：校验/鉴权/限流/非阻塞写 AE。
// 反例：坏 metric/越界 value/批量超限/限流拒绝 → 400/429 且不写 AE；匿名上报丢弃 path。
import { beforeEach, describe, expect, it, vi } from "vitest";

import { rum } from "./rum";
import { signJwt } from "../lib/jwt";

const SECRET = "0123456789abcdef0123456789abcdef"; // >= 32 chars

function makeEnv(over: Partial<Record<string, unknown>> = {}) {
  const writeDataPoint = vi.fn();
  const env = {
    RUM_AE: { writeDataPoint },
    RUM_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
    ADMIN_JWT_SECRET: SECRET,
    ...over,
  } as unknown as Record<string, unknown>;
  return { env, writeDataPoint };
}

async function post(env: Record<string, unknown>, body: unknown, auth?: string): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (auth) headers.authorization = auth;
  return rum.request(
    "/",
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
    env as never,
  );
}

async function validToken(): Promise<string> {
  const { token } = await signJwt("admin", SECRET);
  return `Bearer ${token}`;
}

describe("POST /api/rum", () => {
  beforeEach(() => {});

  it("有效单条无 token → 200 且写 AE，匿名 path 丢弃（不记敏感）", async () => {
    const { env, writeDataPoint } = makeEnv();
    const res = await post(env, { name: "LCP", value: 1200, id: "m1", delta: 1200, path: "/dashboard?token=secret" });
    expect(res.status).toBe(200);
    const pt = writeDataPoint.mock.calls[0][0];
    expect(pt.indexes).toEqual(["__rum"]);
    expect(pt.blobs[2]).toBe("LCP");
    expect(pt.doubles[1]).toBe(1200);
    expect(pt.blobs[1]).toBe(""); // path 已丢弃
  });

  it("有效单条带有效 token → 200 且保留 pathname（仍剔除 query）", async () => {
    const { env, writeDataPoint } = makeEnv();
    const token = await validToken();
    const res = await post(env, { name: "INP", value: 90, id: "m2", delta: 90, path: "/campaigns?x=1" }, token);
    expect(res.status).toBe(200);
    const pt = writeDataPoint.mock.calls[0][0];
    expect(pt.indexes).toEqual(["__rum"]);
    expect(pt.blobs).toEqual(["90", "/campaigns", "INP"]);
    expect(pt.doubles[1]).toBe(90);
  });

  it("坏 metric → 400 且不写 AE", async () => {
    const { env, writeDataPoint } = makeEnv();
    const res = await post(env, { name: "FOO", value: 10, id: "m3", delta: 10 });
    expect(res.status).toBe(400);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("越界/非数值 value → 400", async () => {
    const { env, writeDataPoint } = makeEnv();
    expect((await post(env, { name: "LCP", value: -1, id: "m4", delta: 10 })).status).toBe(400);
    expect((await post(env, { name: "LCP", value: "fast", id: "m5", delta: 10 })).status).toBe(400);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("批量数组 → 每个有效项各写一条", async () => {
    const { env, writeDataPoint } = makeEnv();
    const res = await post(env, [
      { name: "CLS", value: 0.01, id: "b1", delta: 0.01 },
      { name: "TTFB", value: 200, id: "b2", delta: 200 },
      { name: "BAD", value: 1, id: "b3", delta: 1 }, // 无效项被跳过
    ]);
    expect(res.status).toBe(200);
    expect(writeDataPoint).toHaveBeenCalledTimes(2);
    const body = await res.json();
    expect((body as { recorded: number }).recorded).toBe(2);
  });

  it("限流拒绝 → 429 且不写 AE", async () => {
    const { env, writeDataPoint } = makeEnv({
      RUM_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: false }) },
    });
    const res = await post(env, { name: "LCP", value: 100, id: "m6", delta: 100 });
    expect(res.status).toBe(429);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("RUM_RATE_LIMITER 缺失或抛异常时 fail-open → 200 且写 AE", async () => {
    const missing = makeEnv({ RUM_RATE_LIMITER: undefined });
    const res1 = await post(missing.env, { name: "LCP", value: 120, id: "m7", delta: 120 });
    expect(res1.status).toBe(200);
    expect(missing.writeDataPoint).toHaveBeenCalledTimes(1);

    const throwing = makeEnv({
      RUM_RATE_LIMITER: { limit: vi.fn().mockRejectedValue(new Error("limiter down")) },
    });
    const res2 = await post(throwing.env, { name: "LCP", value: 130, id: "m8", delta: 130 });
    expect(res2.status).toBe(200);
    expect(throwing.writeDataPoint).toHaveBeenCalledTimes(1);
  });
});
