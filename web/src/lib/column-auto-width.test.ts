import { describe, expect, it } from "vitest";
import { AUTO_MAX_CELL_PX, estimateAutoColumnWidth } from "./column-auto-width";

describe("estimateAutoColumnWidth", () => {
  it("keeps short numeric / ID / IP columns compact instead of stretching them", () => {
    const rows = [
      { cost: "$0.01", ip: "112.201.44.8", flowId: "42", workerMs: "8 ms" },
      { cost: "$1.25", ip: "180.191.9.10", flowId: "105", workerMs: "14 ms" },
    ];
    expect(estimateAutoColumnWidth("cost", "Cost", rows, (r) => r.cost)).toBeLessThanOrEqual(88);
    expect(estimateAutoColumnWidth("workerMs", "Worker ms", rows, (r) => r.workerMs)).toBeLessThanOrEqual(108);
    expect(estimateAutoColumnWidth("ip", "IP", rows, (r) => r.ip)).toBeLessThanOrEqual(142);
    expect(estimateAutoColumnWidth("flowId", "Flow", rows, (r) => r.flowId)).toBeLessThanOrEqual(120);
  });

  it("caps very long URL / User-Agent columns at AUTO_MAX_CELL_PX (~40 chars)", () => {
    const longUrl =
      "https://example.com/very/long/path/with/many/query/params?utm_source=propeller&subid=abcdef1234567890";
    const rows = [{ userAgent: longUrl, inboundUrl: longUrl }];
    expect(estimateAutoColumnWidth("userAgent", "User agent", rows, (r) => r.userAgent)).toBe(AUTO_MAX_CELL_PX);
    expect(estimateAutoColumnWidth("inboundUrl", "Inbound URL", rows, (r) => r.inboundUrl)).toBe(AUTO_MAX_CELL_PX);
  });
});
