import { describe, expect, it } from "vitest";
import * as detailsModule from "./log-details";
import { buildLogDetails, clickDetails, conversionDetails, type LogDetailField } from "./log-details";
import { CLICK_COLUMNS } from "./clicks";
import { CONVERSION_COLUMNS } from "./conversions";
import type { ClickRow } from "./clicks";
import type { ConversionRow } from "./conversions";

describe("authorized log details", () => {
  it.each([{ columns: CLICK_COLUMNS }, { columns: CONVERSION_COLUMNS }])(
    "groups every catalog field exactly once without changing its value or state",
    ({ columns }) => {
      const fields: LogDetailField[] = columns.map((column) => ({
        key: column.key,
        label: column.label,
        value: "0",
        state: "available",
      }));
      const group = (
        detailsModule as unknown as {
          groupLogDetails?: (
            fields: readonly LogDetailField[],
          ) => { key: string; label: string; fields: LogDetailField[] }[];
        }
      ).groupLogDetails;
      expect(group).toBeTypeOf("function");
      const before = JSON.stringify(fields);
      const groups = group!(fields);
      const flattened = groups.flatMap((section) => section.fields);
      expect(flattened).toHaveLength(fields.length);
      expect(new Set(flattened.map((field) => field.key)).size).toBe(fields.length);
      expect(flattened).toEqual(expect.arrayContaining(fields));
      expect(groups.map((section) => section.label)).toEqual([
        "IDs",
        "Data",
        "Device",
        "GEO",
        "Connection & IP",
        "Parameters",
        "Finance",
        "Calendar",
        "Metrics",
      ]);
      expect(JSON.stringify(fields)).toBe(before);
      const future = { key: "futureField", label: "Future", value: "Unavailable", state: "unavailable" as const };
      expect(group!([future])).toEqual([{ key: "other", label: "Other details", fields: [future] }]);
      expect(group!([])).toEqual([]);
    },
  );
  it("preserves a literal dash used as a custom conversion type", () => {
    const row: ConversionRow = {
      id: 1,
      conversionId: "cv-1",
      clickId: "c-1",
      campaignId: "camp-1",
      offerId: null,
      flowId: null,
      landingId: null,
      sourceId: null,
      createdAt: "2026-01-01T00:00:00Z",
      status: "approved",
      statusRaw: "—",
      conversionType: "—",
      revenue: 0,
      payout: 0,
      cost: 0,
      currency: "USD",
      isUnique: false,
      attributed: true,
    };
    expect(conversionDetails(row).find((field) => field.key === "status")).toMatchObject({
      value: "—",
      state: "available",
    });
  });
  it("preserves a literal dash captured as data instead of treating it as a placeholder", () => {
    const row = {
      clickId: "c-1",
      ts: "",
      campaignId: "—",
      subIds: ["—"],
      requestContext: { city: "—", secFetchMode: "—" },
      context: { userAgent: "—" },
      referrer: "—",
    } as unknown as ClickRow;
    const fields = clickDetails(row);
    for (const key of ["campaignId", "subId1", "city", "userAgent", "referrer", "secFetchMode"]) {
      expect(fields.find((field) => field.key === key)).toMatchObject({ value: "—", state: "available" });
    }
    expect(fields.find((field) => field.key === "subId2")?.state).toBe("empty");
    const fallback = clickDetails({
      ...row,
      subIds: undefined,
      context: { subIds: ["—"] },
      requestContext: { userAgent: "—", xRequestedWith: "—", keyword: "—", searchEngine: "—" },
    });
    for (const key of ["subId1", "userAgent", "keyword", "searchEngine"])
      expect(fallback.find((field) => field.key === key)).toMatchObject({ value: "—", state: "available" });
  });
  it("distinguishes values, absent values, uncollected fields and unavailable context", () => {
    const columns = [
      { key: "zero", label: "Zero", value: () => 0 },
      { key: "blank", label: "Blank", value: () => " " },
      { key: "dash", label: "Dash", value: () => "—" },
      { key: "nan", label: "NaN", value: () => NaN },
      { key: "future", label: "Future", missing: true, value: () => "ignored" },
      { key: "ip", label: "IP", value: () => "stale" },
    ];
    const fields = buildLogDetails(columns, {}, new Set(["ip"]));
    expect(fields.map((field) => field.value)).toEqual([
      "0",
      "No value",
      "No value",
      "No value",
      "Not collected",
      "Unavailable",
    ]);
    expect(fields.map((field) => field.state)).toEqual([
      "available",
      "empty",
      "empty",
      "empty",
      "not_collected",
      "unavailable",
    ]);
  });

  it("uses only the explicit column readers, never arbitrary request properties", () => {
    const row = {
      clickId: "c-1",
      ts: "2026-01-01 00:30:00",
      isBot: false,
      isUnique: false,
      requestContext: { ip: "203.0.113.10", authorization: "secret" },
      context: { rawCf: "raw-secret" },
    } as unknown as ClickRow;
    const result = clickDetails(row);
    expect(result.find((field) => field.key === "ip")?.value).toBe("203.0.113.10");
    expect(result.find((field) => field.key === "isBot")?.value).toBe("No");
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it.each(["captured", "pending", "expired", "not_linked", "unavailable", "legacy_unknown", undefined] as const)(
    "preserves financial and attribution data with context %s",
    (contextState) => {
      const row = {
        id: 1,
        offerId: null,
        flowId: null,
        landingId: null,
        sourceId: null,
        statusRaw: "sale",
        isUnique: false,
        attributed: true,
        conversionId: "cv-1",
        clickId: "c-1",
        campaignId: "camp-1",
        createdAt: "2026-01-01T00:30:00+08:00",
        contextState,
        contextCapturedAt: "2025-12-31T16:00:00Z",
        requestContext: { ip: "203.0.113.10", city: "—" },
        context: { userAgent: "—" },
        subIds: ["—"],
        clickDimensions: { isBot: false },
        conversionType: "sale",
        status: "approved",
        revenue: 0,
        payout: 0,
        cost: 0,
        currency: "EUR",
      } satisfies ConversionRow;
      const fields = conversionDetails(row);
      expect(fields.find((field) => field.key === "campaignId")?.value).toBe("#camp-1");
      expect(fields.find((field) => field.key === "revenue")?.value).toBe("€0.00");
      for (const key of ["city", "userAgent", "subId1"])
        expect(fields.find((field) => field.key === key)?.value).toBe(
          contextState === "captured" ? "—" : "Unavailable",
        );
      expect(fields.find((field) => field.key === "ip")?.state).toBe(
        contextState === "captured" ? "available" : "unavailable",
      );
      expect(fields.find((field) => field.key === "contextCapturedAt")?.state).toBe(
        contextState === "captured" ? "available" : "unavailable",
      );
    },
  );

  it("#281 privacy off: missing visitor fields are not_collected (privacy), not unavailable", () => {
    const row = {
      id: 1,
      statusRaw: "sale",
      contextState: "pending",
      contextStateReason: "privacy_disabled",
      contextCapturedAt: null,
      requestContext: { ip: "203.0.113.10", city: "—" },
      context: { userAgent: "—" },
      subIds: ["—"],
      clickDimensions: { isBot: false },
      conversionId: "cv-1",
      clickId: "c-1",
      campaignId: "camp-1",
      offerId: null,
      flowId: null,
      landingId: null,
      sourceId: null,
      createdAt: "2026-01-01T00:30:00+08:00",
      conversionType: "sale",
      status: "approved",
      attributed: true,
      isUnique: false,
      revenue: 0,
      payout: 0,
      cost: 0,
      currency: "EUR",
    } satisfies ConversionRow;
    const fields = conversionDetails(row);
    for (const key of ["city", "userAgent", "subId1", "ip"]) {
      expect(fields.find((field) => field.key === key)?.state).toBe("not_collected");
      expect(fields.find((field) => field.key === key)?.value).toBe("Collection disabled (privacy)");
    }
    // 事件自身事实仍是 available（不是访客上下文的伪影）。
    expect(fields.find((field) => field.key === "conversionId")?.value).toBe("cv-1");
  });
});
