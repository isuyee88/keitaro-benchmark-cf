import { describe, expect, it, vi } from "vitest";
import { writeClickDataPoint, type ClickAnalyticsRow } from "./ae";
import { createClickEventSink, createClickFactEventV1, DirectAeClickSink } from "./click-event-sink";

const sampleRow: ClickAnalyticsRow = {
  campaignId: "42",
  clickId: "clk-12345678",
  offerId: "101",
  flowId: "75",
  landingId: "",
  sourceId: "7",
  subId: "sub-a",
  country: "US",
  device: "desktop",
  os: "Windows",
  browser: "Chrome",
  isBot: "0",
  referrer: "https://ref.example/",
  ts: "2026-12-25T00:00:00.000Z",
  isUnique: 1,
  ipScore: 15,
  blocked: 0,
  cost: 0.05,
  revenue: 0,
  context: { sub_id_1: "alpha" },
  requestContext: { ip_class: "residential" },
};

describe("click-event-sink", () => {
  it("DirectAeClickSink emits bit-for-bit identical AE data points as writeClickDataPoint", () => {
    const directWrite = vi.fn();
    const sinkWrite = vi.fn();
    const directAe = { writeDataPoint: directWrite } as unknown as AnalyticsEngineDataset;
    const sinkAe = { writeDataPoint: sinkWrite } as unknown as AnalyticsEngineDataset;

    writeClickDataPoint(directAe, sampleRow);

    const sink = createClickEventSink({ CLICK_AE: sinkAe });
    expect(sink).toBeInstanceOf(DirectAeClickSink);
    expect(sink.mode).toBe("direct_ae");

    const event = createClickFactEventV1(sampleRow, 1798156800000);
    expect(event).toEqual({
      v: 1,
      emittedAt: 1798156800000,
      campaignId: "42",
      clickId: "clk-12345678",
      row: sampleRow,
    });
    sink.emit(event);

    expect(sinkWrite).toHaveBeenCalledTimes(1);
    expect(sinkWrite.mock.calls[0]).toEqual(directWrite.mock.calls[0]);
  });

  it("is a safe no-op when CLICK_AE is unbound", () => {
    const sink = createClickEventSink({ CLICK_AE: undefined });
    expect(() => sink.emit(createClickFactEventV1(sampleRow))).not.toThrow();
  });
});
