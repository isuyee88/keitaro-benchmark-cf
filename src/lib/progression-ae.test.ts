import { describe, expect, it, vi } from "vitest";
import { encodeProgressionEvent, writeProgressionEvent } from "./progression-ae";
import { PROGRESSION_SCHEMA } from "../../shared/progression-contract";
import { toFlowConfig } from "./flow-config";

export const landingEvent = {
  schema: "progression.v1",
  kind: "landing_view",
  eventId: "63bbce50-868b-4a2b-b02f-a44b9ddedbd0",
  clickId: "8f531ca2-cb2a-49d1-a56b-b22e0c4032f5",
  campaignId: "1",
  flowId: "2",
  landingId: "3",
  actualOfferId: "",
  sourceId: "",
  occurredAt: "2026-11-10T00:00:00.000Z",
  flowSchemaRevision: "e7de8692-1367-4eeb-b6e8-0b718aefc5bf",
  selectionStage: "before",
  captureGeneration: "probe:63bbce50-868b-4a2b-b02f-a44b9ddedbd0",
  responseKind: "html",
  country: "US",
  device: "desktop",
  os: "Windows",
  browser: "Chrome",
  fromLanding: false,
} as const;

describe("progression.v1 isolated event encoding", () => {
  it.each(["e7de8692-1367-4eeb-b6e8-0b718aefc5bf", "legacy", undefined, null])(
    "preserves the published Flow snapshot revision %s without substituting the Flow ID",
    (schema_revision) => {
      const flow = toFlowConfig({ id: "2", schema_revision });
      const point = encodeProgressionEvent({ ...landingEvent, flowSchemaRevision: flow.schemaRevision });
      expect(point.blobs?.[9]).toBe(schema_revision ?? "legacy");
      expect(point.blobs?.[9]).not.toBe(flow.flowId);
    },
  );

  it("freezes the independent slots and never stores entry money or unique", () => {
    const event = Object.freeze({ ...landingEvent });
    const point = encodeProgressionEvent(event);
    expect(PROGRESSION_SCHEMA).toBe("progression.v1");
    expect(point).toEqual({
      indexes: ["1"],
      blobs: [
        "progression.v1",
        "landing_view",
        event.eventId,
        event.clickId,
        "2",
        "3",
        "",
        "",
        event.occurredAt,
        event.flowSchemaRevision,
        "before",
        event.captureGeneration,
        "html",
        "US",
        "desktop",
        "Windows",
        "Chrome",
      ],
      doubles: [1, 0],
    });
    expect(event).toEqual(landingEvent);
    expect(point.blobs).toHaveLength(17);
  });

  it.each(["http301", "http302", "meta", "js"])(
    "records actual %s outbound without changing entry identity",
    (responseKind) => {
      const point = encodeProgressionEvent({
        ...landingEvent,
        kind: "offer_visit",
        actualOfferId: "4",
        fromLanding: true,
        responseKind,
      });
      expect(point.blobs?.[3]).toBe(landingEvent.clickId);
      expect(point.blobs?.[6]).toBe("4");
      expect(point.doubles).toEqual([1, 1]);
    },
  );

  it("supports a direct Offer and true After context", () => {
    const point = encodeProgressionEvent({
      ...landingEvent,
      kind: "offer_visit",
      landingId: "",
      actualOfferId: "4",
      responseKind: "http302",
      selectionStage: "after",
    });
    expect(point.blobs?.[10]).toBe("after");
    expect(point.doubles).toEqual([1, 0]);
  });

  it("accepts maximum machine label bounds without truncating IDs", () => {
    const point = encodeProgressionEvent({
      ...landingEvent,
      campaignId: "9".repeat(20),
      captureGeneration: "g".repeat(128),
      os: "o".repeat(64),
      browser: "b".repeat(64),
    });
    expect(point.indexes?.[0]).toBe("9".repeat(20));
    expect(new TextEncoder().encode((point.blobs as string[]).join("")).byteLength).toBeLessThan(4096);
  });

  it.each([
    { schema: "progression.v2" },
    { kind: "cta" },
    { eventId: "not-uuid" },
    { clickId: "ct3.signed.token" },
    { campaignId: "" },
    { campaignId: "0" },
    { campaignId: "1".repeat(21) },
    { campaignId: "汉".repeat(40) },
    { flowId: "01" },
    { sourceId: "https://secret.invalid" },
    { flowSchemaRevision: "" },
    { flowSchemaRevision: undefined },
    { flowSchemaRevision: null },
    { flowSchemaRevision: 1 },
    { flowSchemaRevision: "1" },
    { flowSchemaRevision: "24600000000000000002" },
    { flowSchemaRevision: "Legacy" },
    { flowSchemaRevision: "legacy:2" },
    { flowSchemaRevision: "e7de8692-1367-4eeb-b6e8-0b718aefc5bg" },
    { flowSchemaRevision: "https://secret.invalid" },
    { captureGeneration: "g".repeat(129) },
    { captureGeneration: "person@example.com" },
    { occurredAt: "2026-11-10T00:00:00Z" },
    { occurredAt: "2026-02-30T00:00:00.000Z" },
    { selectionStage: "later" },
    { actualOfferId: "4" },
    { landingId: "" },
    { fromLanding: true },
    { responseKind: "http301" },
    { country: "usa" },
    { device: "fingerprint" },
    { os: "o".repeat(65) },
    { os: "Mozilla/5.0 (secret UA)" },
    { browser: "汉字" },
    { token: "secret" },
    { subId: "secret" },
    { cost: 10 },
    { revenue: 2 },
    { isUnique: true },
    { url: "https://secret.invalid" },
    { ip: "127.0.0.1" },
    { cookie: "ct=secret" },
    { kind: "offer_visit", actualOfferId: "", responseKind: "http302" },
    { kind: "offer_visit", actualOfferId: "4", responseKind: "html", fromLanding: true },
    { kind: "offer_visit", actualOfferId: "4", responseKind: "http302", fromLanding: false },
    { kind: "offer_visit", actualOfferId: "4", responseKind: "http302", landingId: "", fromLanding: true },
  ])("rejects malformed or private payload %j before writing", (change) => {
    const writeDataPoint = vi.fn();
    expect(() =>
      writeProgressionEvent({ writeDataPoint } as unknown as AnalyticsEngineDataset, { ...landingEvent, ...change }),
    ).toThrow("invalid progression event");
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("writes once to only the supplied isolated binding and propagates synchronous failure", () => {
    const writeDataPoint = vi.fn();
    expect(
      writeProgressionEvent({ writeDataPoint } as unknown as AnalyticsEngineDataset, landingEvent),
    ).toBeUndefined();
    expect(writeDataPoint).toHaveBeenCalledExactlyOnceWith(encodeProgressionEvent(landingEvent));
    writeDataPoint.mockImplementation(() => {
      throw new Error("binding failed");
    });
    expect(() => writeProgressionEvent({ writeDataPoint } as unknown as AnalyticsEngineDataset, landingEvent)).toThrow(
      "binding failed",
    );
    expect(writeDataPoint).toHaveBeenCalledTimes(2);
  });
});
