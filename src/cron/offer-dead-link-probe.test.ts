import { describe, expect, it, vi } from "vitest";
import { runScheduledOfferDeadLinkProbes } from "./offer-dead-link-probe";

function makeFakeDb(rows: Array<Record<string, unknown>>) {
  const updates: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      let bound: unknown[] = [];
      return {
        bind(...args: unknown[]) {
          bound = args;
          return this;
        },
        async all() {
          if (sql.includes("FROM offers")) return { results: rows };
          return { results: [] };
        },
        async first() {
          return null;
        },
        async run() {
          updates.push({ sql, params: bound });
          return { meta: { changes: 1 } };
        },
      };
    },
  } as unknown as D1Database;
  return { db, updates };
}

describe("src/cron/offer-dead-link-probe", () => {
  it("skips recently probed offers and auto-pauses stale broken offers", async () => {
    const now = new Date("2026-12-26T12:00:00.000Z");
    const freshCheckedAt = new Date("2026-12-26T10:30:00.000Z").toISOString();
    const staleCheckedAt = new Date("2026-12-26T01:00:00.000Z").toISOString();

    const { db, updates } = makeFakeDb([
      {
        id: 1,
        name: "Fresh Offer",
        url: "https://fresh.example.com/offer",
        on_dead_link: "pause_and_fallback",
        alternative_offer_id: null,
        probe_status_json: JSON.stringify({ ok: true, checkedAt: freshCheckedAt }),
      },
      {
        id: 2,
        name: "Broken Stale Offer",
        url: "https://broken.example.com/404",
        on_dead_link: "pause_and_fallback",
        alternative_offer_id: null,
        probe_status_json: JSON.stringify({ ok: true, checkedAt: staleCheckedAt }),
      },
    ]);

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("broken.example.com")) return new Response("Not Found", { status: 404 });
      return new Response("OK", { status: 200 });
    }) as unknown as typeof fetch;

    const summary = await runScheduledOfferDeadLinkProbes(
      { DB: db, DOMAIN_CONFIG_CACHE: undefined, FEISHU_WEBHOOK_URL: undefined },
      { staleHours: 6, now: () => now, fetchImpl },
    );

    expect(summary).toEqual({ scanned: 2, probed: 1, failed: 1, paused: 1, alerted: 0 });
    expect(updates.some((u) => u.sql.includes("UPDATE offers SET status = 'paused'"))).toBe(true);
  });

  it("respects per-tick batch limit", async () => {
    const now = new Date("2026-12-26T12:00:00.000Z");
    const { db } = makeFakeDb([
      {
        id: 1,
        name: "O1",
        url: "https://a.example.com",
        on_dead_link: "alert_only",
        alternative_offer_id: null,
        probe_status_json: null,
      },
      {
        id: 2,
        name: "O2",
        url: "https://b.example.com",
        on_dead_link: "alert_only",
        alternative_offer_id: null,
        probe_status_json: null,
      },
      {
        id: 3,
        name: "O3",
        url: "https://c.example.com",
        on_dead_link: "alert_only",
        alternative_offer_id: null,
        probe_status_json: null,
      },
    ]);
    const fetchImpl = vi.fn(async () => new Response("OK", { status: 200 })) as unknown as typeof fetch;

    const summary = await runScheduledOfferDeadLinkProbes(
      { DB: db, DOMAIN_CONFIG_CACHE: undefined, FEISHU_WEBHOOK_URL: undefined },
      { limit: 2, now: () => now, fetchImpl },
    );

    expect(summary).toEqual({ scanned: 3, probed: 2, failed: 0, paused: 0, alerted: 0 });
  });
});
