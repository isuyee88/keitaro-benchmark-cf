// @ts-expect-error -- Node 18 vitest lacks globalThis.crypto; worker runtime has native Web Crypto
import { webcrypto } from "node:crypto";
if (!("crypto" in globalThis) || !(globalThis as { crypto?: unknown }).crypto)
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
import { describe, expect, it, vi } from "vitest";
import type { DbLike } from "../infra/db";
import type { Env } from "../types";
import {
  handlePlacementTelemetryQueue,
  ingestPlacementTelemetryBatch,
  isVerifiedMicroEngagement,
  signTelemetryClickId,
  verifyTelemetryClickId,
  type PlacementTelemetryEvent,
} from "./placement-telemetry";

function createMockDb(dedupSet = new Set<string>()) {
  const upserts: Array<{ sql: string; params: unknown[] }> = [];
  const db: DbLike = {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async run() {
          if (sql.includes("placement_telemetry_dedup")) {
            const eventId = String(bound[0]);
            if (dedupSet.has(eventId)) return { success: true, meta: { changes: 0 } };
            dedupSet.add(eventId);
            return { success: true, meta: { changes: 1 } };
          }
          upserts.push({ sql, params: bound });
          return { success: true, meta: { changes: 1 } };
        },
        async first() {
          return null;
        },
        async all() {
          return { results: [] };
        },
      };
      return stmt as never;
    },
    async batch() {
      return [];
    },
  } as unknown as DbLike;
  return { db, upserts, dedupSet };
}

describe("placement-telemetry HMAC signature", () => {
  it("verifies valid signatures and rejects tampered site_id or wrong secret", async () => {
    const secret = "test-telemetry-secret";
    const sig = await signTelemetryClickId(secret, "clk-123", "camp-1", "site-a");
    expect(await verifyTelemetryClickId(secret, "clk-123", "camp-1", "site-a", sig)).toBe(true);
    expect(await verifyTelemetryClickId(secret, "clk-123", "camp-1", "site-b", sig)).toBe(false);
    expect(await verifyTelemetryClickId("other-secret", "clk-123", "camp-1", "site-a", sig)).toBe(false);
  });

  it("enforces optional exp timestamp in HMAC payload for anti-replay (#1689)", async () => {
    const secret = "test-telemetry-secret";
    const now = 1_700_000_000_000;
    const exp = now + 60_000;
    const sig = await signTelemetryClickId(secret, "clk-exp", "camp-1", "site-a", exp);
    expect(await verifyTelemetryClickId(secret, "clk-exp", "camp-1", "site-a", sig, exp, now)).toBe(true);
    expect(await verifyTelemetryClickId(secret, "clk-exp", "camp-1", "site-a", sig, exp, exp + 1)).toBe(false);
    expect(await verifyTelemetryClickId(secret, "clk-exp", "camp-1", "site-a", sig, exp + 1000, now)).toBe(false);
  });
});

describe("ingestPlacementTelemetryBatch", () => {
  it("aggregates events idempotently and skips re-delivered event_ids", async () => {
    const { db, upserts } = createMockDb();
    const events: PlacementTelemetryEvent[] = [
      {
        eventId: "e1",
        clickId: "c1",
        sig: "abc",
        campaignId: "10",
        siteId: "site-1",
        sourceId: "taboola",
        eventType: "pageview",
        dwellMs: 0,
        interacted: false,
        spend: 0.25,
        revenue: 0,
      },
      {
        eventId: "e2",
        clickId: "c1",
        sig: "abc",
        campaignId: "10",
        siteId: "site-1",
        sourceId: "taboola",
        eventType: "engagement",
        dwellMs: 4200,
        interacted: true,
        spend: 0,
        revenue: 0,
      },
      // duplicate eventId e1
      {
        eventId: "e1",
        clickId: "c1",
        sig: "abc",
        campaignId: "10",
        siteId: "site-1",
        sourceId: "taboola",
        eventType: "pageview",
        dwellMs: 0,
        interacted: false,
        spend: 0.25,
        revenue: 0,
      },
    ];

    const res = await ingestPlacementTelemetryBatch(db, events, 1_700_000_000_000);
    expect(res).toEqual({ accepted: 2, deduplicated: 1, upserted: 1 });
    expect(upserts).toHaveLength(1);
    const params = upserts[0].params;
    // clicks=1, unique=1, interactive=1, dwell=4200, client spend stripped to 0 by default (#1689)
    expect(params[3]).toBe(1);
    expect(params[4]).toBe(1);
    expect(params[5]).toBe(1);
    expect(params[6]).toBe(4200);
    expect(params[10]).toBe(0);
  });
});

describe("handlePlacementTelemetryQueue", () => {
  it("acks malformed and valid messages cleanly", async () => {
    const { db } = createMockDb();
    const ackValid = vi.fn();
    const ackBad = vi.fn();
    const retryValid = vi.fn();
    const retryBad = vi.fn();

    const batch = {
      queue: "placement-telemetry",
      messages: [
        { body: { bad: true }, ack: ackBad, retry: retryBad },
        {
          body: {
            eventId: "q1",
            clickId: "c1",
            sig: "s1",
            campaignId: "10",
            siteId: "site-9",
            eventType: "lp_click",
          },
          ack: ackValid,
          retry: retryValid,
        },
      ],
    } as unknown as MessageBatch<unknown>;

    await handlePlacementTelemetryQueue(batch, { DB: db } as unknown as Env);
    expect(ackBad).toHaveBeenCalledTimes(1);
    expect(ackValid).toHaveBeenCalledTimes(1);
    expect(retryBad).not.toHaveBeenCalled();
    expect(retryValid).not.toHaveBeenCalled();
  });

  it("merges single-exit engagement summary (dwell + scroll + lpClick + eventCount) in one upsert", async () => {
    const { db, upserts } = createMockDb();
    const res = await ingestPlacementTelemetryBatch(db, [
      {
        eventId: "sum-1:pv",
        clickId: "sum-1",
        sig: "s1",
        campaignId: "84",
        siteId: "dom-999",
        sourceId: "198",
        eventType: "pageview",
        dwellMs: 0,
        interacted: false,
        spend: 0,
        revenue: 0,
      },
      {
        eventId: "sum-1:eng",
        clickId: "sum-1",
        sig: "s1",
        campaignId: "84",
        siteId: "dom-999",
        sourceId: "198",
        eventType: "engagement",
        dwellMs: 18500,
        interacted: false,
        scrolledOffer1: true,
        lpClicked: true,
        maxScrollPct: 78,
        eventCount: 4,
        spend: 0,
        revenue: 0,
      },
    ]);
    expect(res).toEqual({ accepted: 2, deduplicated: 0, upserted: 1 });
    expect(upserts).toHaveLength(1);
    // params order: campaignId, siteId, sourceId, clicks, uniqueClicks, interactiveVisitors, totalActiveDwellMs, scrollToOffer1Count, lpClicks, ...
    const p = upserts[0].params;
    expect(p[0]).toBe("84");
    expect(p[1]).toBe("dom-999");
    expect(p[3]).toBe(1); // clicks
    expect(p[5]).toBe(1); // interactiveVisitors
    expect(p[6]).toBe(18500); // totalActiveDwellMs
    expect(p[7]).toBe(1); // scrollToOffer1Count
    expect(p[8]).toBe(1); // lpClicks
  });

  it("blocks synthetic non-trusted engagement and verifies micro_engaged & call_intent (#1955 Phase 2)", async () => {
    expect(isVerifiedMicroEngagement({ dwellMs: 15_000, maxScrollPct: 40, hasHumanInput: true })).toBe(true);
    expect(isVerifiedMicroEngagement({ dwellMs: 14_999, maxScrollPct: 80, hasHumanInput: true })).toBe(false);
    expect(isVerifiedMicroEngagement({ dwellMs: 20_000, maxScrollPct: 39, hasHumanInput: true })).toBe(false);
    expect(isVerifiedMicroEngagement({ dwellMs: 20_000, maxScrollPct: 80, hasHumanInput: false })).toBe(false);

    const { db, upserts } = createMockDb();
    await ingestPlacementTelemetryBatch(db, [
      // Synthetic bot interaction (hasHumanInput=false) must NOT count as interactive or micro-engaged
      {
        eventId: "bot-1:eng",
        clickId: "bot-1",
        sig: "s1",
        campaignId: "84",
        siteId: "bot-site",
        sourceId: "198",
        eventType: "engagement",
        dwellMs: 25_000,
        interacted: true,
        hasHumanInput: false,
        microEngaged: true,
        maxScrollPct: 90,
        eventCount: 5,
        spend: 0,
        revenue: 0,
      },
      // Human tel: click followed by exit engagement must NOT double-count lpClicks
      {
        eventId: "tel-1:tel",
        clickId: "tel-1",
        sig: "s1",
        campaignId: "84",
        siteId: "call-site",
        sourceId: "198",
        eventType: "call_intent",
        dwellMs: 0,
        interacted: true,
        hasHumanInput: true,
        callIntent: true,
        spend: 0,
        revenue: 0,
      },
      {
        eventId: "tel-1:eng",
        clickId: "tel-1",
        sig: "s1",
        campaignId: "84",
        siteId: "call-site",
        sourceId: "198",
        eventType: "engagement",
        dwellMs: 16_000,
        interacted: true,
        hasHumanInput: true,
        callIntent: true,
        microEngaged: true,
        maxScrollPct: 45,
        spend: 0,
        revenue: 0,
      },
    ]);

    expect(upserts).toHaveLength(2);
    const botParams = upserts[0].params;
    expect(botParams[1]).toBe("bot-site");
    expect(botParams[5]).toBe(0); // interactiveVisitors blocked by hasHumanInput=false
    expect(botParams[7]).toBe(0); // scrollToOffer1Count not credited for unverified microEngaged

    const callParams = upserts[1].params;
    expect(callParams[1]).toBe("call-site");
    expect(callParams[5]).toBe(1); // interactiveVisitors counted exactly once across call_intent + exit engagement
    expect(callParams[7]).toBe(1); // verified micro_engaged credited
    expect(callParams[8]).toBe(1); // lpClicks counted exactly once (not double-counted)
  });
});
