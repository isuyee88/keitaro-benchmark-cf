// flow-capabilities.test.ts —— #1190 D4 F3：只读风控能力清点端点的冒烟测试。
// 生产由 app.ts 的 /api/admin/* requireAdmin 全局守卫覆盖；本测试用本地小 Hono app 复刻守护。
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { Hono } from "hono";

import { requireAdmin } from "../lib/auth";
import { signJwt } from "../lib/jwt";
import { flowCapabilities } from "./flow-capabilities";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { authorization: string };

function makeApp(db: unknown) {
  const a = new Hono<{ Bindings: any }>();
  a.use("*", requireAdmin);
  a.route("/api/admin/flow-capabilities", flowCapabilities);
  return a;
}

let db: Awaited<ReturnType<typeof import("../lib/testing/sqlite-d1").createTestD1>>;
let local: ReturnType<typeof makeApp>;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { authorization: `Bearer ${token}` };
});

beforeEach(async () => {
  const { createTestD1 } = await import("../lib/testing/sqlite-d1");
  db = await createTestD1();
  local = makeApp(db);
});
afterEach(() => db.close());

const env = () => ({ DB: db, ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "preview" });

describe("GET /api/admin/flow-capabilities", () => {
  it("requires admin auth", async () => {
    const res = await local.request("/api/admin/flow-capabilities", { method: "GET" }, env());
    expect(res.status).toBe(401);
  });

  it("lists every risk-control capability with availability and unavailable reasons", async () => {
    const res = await local.request("/api/admin/flow-capabilities", { method: "GET", headers: AUTH }, env());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      allAvailable: boolean;
      capabilities: Array<{ id: string; available: boolean; reason: string | null }>;
    };
    expect(body.ok).toBe(true);
    expect(body.capabilities.map((cap) => cap.id)).toEqual([
      "bot_management",
      "ip_reputation",
      "ua_pattern",
      "regex_filter",
    ]);
    // 无真实边缘请求 cf → bot_management 不可用；未提供 IP_DB_CACHE 绑定 → binding 缺失。
    expect(body.capabilities.find((cap) => cap.id === "bot_management")).toMatchObject({
      available: false,
      reason: "bot_management_not_observed_on_request",
    });
    expect(body.capabilities.find((cap) => cap.id === "ip_reputation")).toMatchObject({
      available: false,
      reason: "ip_db_binding_missing",
    });
    // UA/pattern 与 regex 默认在线（kill-switch 未关）。
    expect(body.capabilities.find((cap) => cap.id === "ua_pattern")).toMatchObject({ available: true });
    expect(body.capabilities.find((cap) => cap.id === "regex_filter")).toMatchObject({ available: true });
    expect(body.allAvailable).toBe(false);
  });

  it("returns no-store to avoid caching capability state", async () => {
    const res = await local.request("/api/admin/flow-capabilities", { method: "GET", headers: AUTH }, env());
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});
