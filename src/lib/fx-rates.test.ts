import { describe, it, expect, beforeEach } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { convertAmount, loadFxRates, upsertFxRates, resetFxRatesCache } from "./fx-rates";

describe("fx-rates", () => {
  beforeEach(() => {
    resetFxRatesCache();
  });

  it("same currency returns amount unchanged with rate=1", () => {
    const res = convertAmount(12.34, "USD", "USD", {});
    expect(res).toEqual({ ok: true, amount: 12.34, rate: 1 });
  });

  it("preserves negative amount for chargeback/refund conversions", () => {
    const res = convertAmount(-25, "EUR", "USD", { "EUR->USD": 1.1 });
    expect(res).toEqual({ ok: true, amount: -27.5, rate: 1.1 });
  });

  it("supports inverse rate lookup when direct pair is absent", () => {
    const res = convertAmount(110, "USD", "EUR", { "EUR->USD": 1.1 });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.amount).toBeCloseTo(100, 6);
      expect(res.rate).toBeCloseTo(1 / 1.1, 8);
    }
  });

  it("returns missing:true when exchange rate is absent (no silent mixing)", () => {
    const res = convertAmount(10, "GBP", "USD", { "EUR->USD": 1.1 });
    expect(res).toEqual({ ok: false, missing: true });
  });

  it("loads rates from D1 fx_rates, allows env overrides, and updates via upsertFxRates", async () => {
    const db = await createTestD1();
    try {
      await upsertFxRates(
        db,
        [
          { baseCurrency: "EUR", quoteCurrency: "USD", rate: 1.08, source: "manual" },
          { baseCurrency: "GBP", quoteCurrency: "USD", rate: 1.25, source: "manual" },
        ],
        undefined,
        "test",
      );
      const loaded = await loadFxRates({
        DB: db,
        FX_RATES_JSON: JSON.stringify({ "EUR->USD": 1.12 }),
      } as any);
      expect(loaded.rates["EUR->USD"]).toBe(1.12);
      expect(loaded.rates["GBP->USD"]).toBe(1.25);
    } finally {
      db.close();
    }
  });
});
