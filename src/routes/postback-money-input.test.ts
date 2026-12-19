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
    expect(await response.json()).toMatchObject({ ok: false, status: 200 });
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
      expect(await response.json()).toMatchObject({ ok: false, status: 200 });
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

  // #1188 F9：部分更新只覆写报文中实际出现的字段；未出现字段保留旧值（显式 0 仍可清零）。
  const storedExtended = () =>
    db
      .prepare(
        "SELECT revenue,payout,cost,currency,account_currency,revenue_account,payout_account,is_unique,status,conversion_type FROM conversions WHERE conversion_id=?",
      )
      .bind("money-conversion")
      .first();
  const seedFxRate = (base: string, quote: string, rate: number) =>
    db.raw
      .prepare("INSERT INTO fx_rates (base_currency, quote_currency, rate, source) VALUES (?, ?, ?, 'manual')")
      .run(base, quote, rate);

  it("status-only resend keeps revenue/payout/cost/currency and account columns unchanged", async () => {
    await seedFxRate("EUR", "USD", 1.2);
    const first = await send("json", { revenue: 12.5, payout: 9, cost: 0.25, currency: "EUR" });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, meta: { inserted: true, changes: 1 } });
    const initial = {
      revenue: 12.5,
      payout: 9,
      cost: 0.25,
      currency: "EUR",
      account_currency: "USD",
      revenue_account: 15,
      payout_account: 10.8,
    };
    expect(await storedExtended()).toMatchObject(initial);

    const statusOnly = await send("json", { status: "rejected" });
    expect(statusOnly.status).toBe(200);
    expect(await statusOnly.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 1 } });
    expect(await storedExtended()).toMatchObject({
      ...initial,
      status: "rejected",
      conversion_type: "rejected",
    });

    const replay = await send("json", { status: "rejected" });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 0 } });
    expect(await storedExtended()).toMatchObject({
      ...initial,
      status: "rejected",
      conversion_type: "rejected",
    });
  });

  it("explicit payout=0 clears payout while unresent revenue/cost/currency stay intact", async () => {
    await seedFxRate("EUR", "USD", 1.2);
    await send("json", { revenue: 12.5, payout: 9, cost: 0.25, currency: "EUR" });
    const response = await send("json", { payout: 0 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 1 } });
    expect(await storedExtended()).toMatchObject({
      revenue: 12.5,
      payout: 0,
      cost: 0.25,
      currency: "EUR",
      account_currency: "USD",
      revenue_account: 15,
      payout_account: 0,
    });
    const replay = await send("json", { payout: 0 });
    expect(await replay.json()).toMatchObject({ ok: true, meta: { changes: 0 } });
  });

  it("explicit currency rewrites currency and recomputes account values from preserved amounts", async () => {
    await seedFxRate("EUR", "USD", 1.2);
    await seedFxRate("GBP", "USD", 1.3);
    await send("json", { revenue: 10, payout: 5, cost: 1, currency: "EUR" });
    expect(await storedExtended()).toMatchObject({
      revenue: 10,
      payout: 5,
      account_currency: "USD",
      revenue_account: 12,
      payout_account: 6,
    });

    const response = await send("json", { currency: "GBP" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 1 } });
    expect(await storedExtended()).toMatchObject({
      revenue: 10,
      payout: 5,
      cost: 1,
      currency: "GBP",
      account_currency: "USD",
      revenue_account: 13,
      payout_account: 6.5,
    });

    const replay = await send("json", { currency: "GBP" });
    expect(await replay.json()).toMatchObject({ ok: true, meta: { changes: 0 } });
  });

  it("currency change without an fx rate keeps account values null instead of mixing rates", async () => {
    await seedFxRate("EUR", "USD", 1.2);
    await send("json", { revenue: 10, payout: 5, currency: "EUR" });
    const response = await send("json", { currency: "JPY" });
    expect(response.status).toBe(200);
    expect(await storedExtended()).toMatchObject({
      revenue: 10,
      payout: 5,
      currency: "JPY",
      account_currency: "USD",
      revenue_account: null,
      payout_account: null,
    });
  });

  it("first write without monetary fields keeps defaults (0/0/0/USD)", async () => {
    const response = await send("json", {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, meta: { inserted: true, changes: 1 } });
    expect(await storedExtended()).toMatchObject({
      revenue: 0,
      payout: 0,
      cost: 0,
      currency: "USD",
      account_currency: "USD",
      revenue_account: 0,
      payout_account: 0,
      is_unique: 0,
    });
  });

  it("first write defaults an absent currency to runtime.main.currency", async () => {
    const runtime = await import("../lib/runtime-settings");
    const settings = runtime.defaultRuntimeSettings();
    settings.main.currency = "EUR";
    env = {
      ...env,
      DOMAIN_CONFIG_CACHE: { get: async () => JSON.stringify(settings) },
    } as unknown as Env;
    const response = await send("json", { revenue: 10 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, meta: { inserted: true } });
    expect(await storedExtended()).toMatchObject({
      revenue: 10,
      payout: 0,
      cost: 0,
      currency: "EUR",
      account_currency: "EUR",
      revenue_account: 10,
      payout_account: 0,
    });
  });

  it("amount alias update preserves unresent revenue/cost/currency", async () => {
    await seedFxRate("EUR", "USD", 1.2);
    await send("json", { revenue: 12.5, payout: 9, cost: 0.25, currency: "EUR" });
    const response = await send("GET", { amount: "5.25" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 1 } });
    expect(await storedExtended()).toMatchObject({
      revenue: 12.5,
      payout: 5.25,
      cost: 0.25,
      currency: "EUR",
      account_currency: "USD",
      revenue_account: 15,
      payout_account: 6.3,
    });
  });

  it("invalid currency on update does not rewrite an existing valid currency", async () => {
    await send("json", { revenue: 5, currency: "EUR" });
    const response = await send("json", { currency: "EURO", payout: 7 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 1 } });
    expect(await storedExtended()).toMatchObject({
      revenue: 5,
      payout: 7,
      cost: 0,
      currency: "EUR",
    });
  });

  it("whitespace-only monetary values are absent and do not clear existing amounts", async () => {
    await seedFxRate("EUR", "USD", 1.2);
    await send("json", { revenue: 12.5, payout: 9, cost: 0.25, currency: "EUR" });
    const response = await send("json", { revenue: " ", payout: " ", cost: " " });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, meta: { inserted: false, changes: 0 } });
    expect(await storedExtended()).toMatchObject({
      revenue: 12.5,
      payout: 9,
      cost: 0.25,
      currency: "EUR",
      account_currency: "USD",
      revenue_account: 15,
      payout_account: 10.8,
    });
  });
});
