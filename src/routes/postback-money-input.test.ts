import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import type { Env } from "../types";

const SECRET = "money-input-test-secret";
const KEY = "money-input-test-key";
type Transport = "GET" | "form" | "json";

describe("Postback monetary fields across supported transports", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  let env: Env;
  let clickToken: string;

  beforeEach(async () => {
    db = await createTestD1();
    env = {
      ENVIRONMENT: "test",
      DB: db,
      CLICK_TOKEN_SECRET: SECRET,
      POSTBACK_KEY: KEY,
      DOMAIN_CONFIG_CACHE: { get: async () => null },
      POSTBACK_RATE_LIMITER: { limit: async () => ({ success: true }) },
    } as unknown as Env;
    clickToken = await createCt3().sign(
      {
        clickId: "money-click",
        campaignId: "",
        offerId: "",
        flowId: "",
        landingId: "",
        variant: "",
        issuedAt: new Date().toISOString(),
      },
      SECRET,
    );
  });
  afterEach(() => db.close());

  async function send(transport: Transport, fields: Record<string, unknown>, query = "") {
    const payload = { clickId: clickToken, conversionId: "money-conversion", status: "sale", ...fields };
    const params = new URLSearchParams(Object.entries(payload).map(([name, value]) => [name, String(value)]));
    const headers = { "x-postback-key": KEY };
    if (transport === "GET") return app.request(`/api/postback?${params}`, { headers }, env);
    return app.request(
      `/api/postback${query ? `?${query}` : ""}`,
      {
        method: "POST",
        headers: {
          ...headers,
          "content-type": transport === "json" ? "application/json" : "application/x-www-form-urlencoded",
        },
        body: transport === "json" ? JSON.stringify(payload) : params.toString(),
      },
      env,
    );
  }

  const stored = () =>
    db
      .prepare("SELECT revenue,payout,cost,currency FROM conversions WHERE conversion_id=?")
      .bind("money-conversion")
      .first();

  it.each<Transport>(["GET", "form", "json"])("persists distinct canonical money fields from %s", async (transport) => {
    const response = await send(transport, { revenue: "12.50", payout: "9", cost: "0.25", currency: "eur" });
    expect(response.status).toBe(200);
    expect(await stored()).toEqual({ revenue: 12.5, payout: 9, cost: 0.25, currency: "EUR" });
  });

  it.each<Transport>(["GET", "form"])("keeps canonical zero payout ahead of revenue alias in %s", async (transport) => {
    const response = await send(transport, { revenue: "12.50", payout: "0", cost: "0", currency: "USD" });
    expect(response.status).toBe(200);
    expect(await stored()).toEqual({ revenue: 12.5, payout: 0, cost: 0, currency: "USD" });
  });

  it.each<Transport>(["form", "json"])("keeps explicit %s body fields ahead of query values", async (transport) => {
    const response = await send(
      transport,
      { revenue: 0, payout: 0, cost: 0, currency: "eur" },
      "revenue=11&payout=12&cost=13&currency=USD",
    );
    expect(response.status).toBe(200);
    expect(await stored()).toEqual({ revenue: 0, payout: 0, cost: 0, currency: "EUR" });
  });

  it.each(["", null])("treats JSON monetary %s as absent and uses query fallback", async (empty) => {
    const response = await send(
      "json",
      { payout: empty, cost: empty, currency: empty },
      "payout=9&cost=0.25&currency=eur",
    );
    expect(response.status).toBe(200);
    expect(await stored()).toEqual({ revenue: 0, payout: 9, cost: 0.25, currency: "EUR" });
  });

  it("rejects a nonempty invalid JSON value instead of hiding it behind query fallback", async () => {
    const response = await send("json", { payout: "not-a-number" }, "payout=9");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: false, status: 200, logical_status: 400 });
    expect(await stored()).toBeNull();
  });

  for (const transport of ["GET", "form"] as const) {
    it.each([
      ["payout", "no-money"],
      ["payout", "Infinity"],
      // #346 极端负值（溢出/精度风险）：绝对值超 MAX_ABS_MONEY 仍拒绝，沿用类型/精度校验风格。
      ["payout", "-1000000000001"],
      ["cost", "-1000000000001"],
    ])(`validates invalid canonical ${transport} %s=%s before writes`, async (field, value) => {
      const response = await send(transport, { [field]: value });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: false, status: 200, logical_status: 400 });
      expect(await stored()).toBeNull();
    });
  }

  it.each<Transport>(["GET", "form", "json"])(
    "falls back to USD for an invalid currency from %s instead of dropping the conversion",
    async (transport) => {
      const response = await send(transport, { currency: "EURO", revenue: "5", status: "sale" });
      expect(response.status).toBe(200);
      expect(await stored()).toMatchObject({ revenue: 5, currency: "USD" });
    },
  );

  // #346 Keitaro 口径（docs.keitaro.io postback.html Optional Parameters）：
  // 「Positive and negative values are supported」——负值 revenue/payout = rejected 扣回对冲，
  // 必须 200 入账，报表 SUM 自然扣减（此前负值被 400 拒绝，与 Keitaro 不一致）。
  it.each<Transport>(["GET", "form", "json"])(
    "accepts negative revenue/payout as rejected-clawback entries from %s",
    async (transport) => {
      const response = await send(transport, { revenue: "-4.5", payout: "-9", status: "sale" });
      expect(response.status).toBe(200);
      expect(await stored()).toEqual({ revenue: -4.5, payout: -9, cost: 0, currency: "USD" });
    },
  );

  it("updates the same tid to rejected with negative payout (Keitaro clawback on an existing conversion)", async () => {
    const first = await send("json", { revenue: 12.5, payout: 9, status: "sale" });
    expect(first.status).toBe(200);
    const second = await send("json", { revenue: -12.5, payout: -9, status: "rejected" });
    expect(second.status).toBe(200);
    expect(await stored()).toEqual({ revenue: -12.5, payout: -9, cost: 0, currency: "USD" });
  });

  it("preserves a configured amount alias without synthesizing revenue", async () => {
    const response = await send("GET", { amount: "5.25" });
    expect(response.status).toBe(200);
    expect(await stored()).toEqual({ revenue: 0, payout: 5.25, cost: 0, currency: "USD" });
  });

  it("keeps equivalent cross-transport retries idempotent", async () => {
    for (const [index, transport] of (["json", "GET", "form"] as const).entries()) {
      const response = await send(transport, { revenue: 12.5, payout: 9, cost: 0.25, currency: "EUR" });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ meta: { changes: index === 0 ? 1 : 0 } });
      expect(await stored()).toEqual({ revenue: 12.5, payout: 9, cost: 0.25, currency: "EUR" });
    }
    expect(await db.prepare("SELECT COUNT(*) AS count FROM conversions").first()).toEqual({ count: 1 });
  });
});
