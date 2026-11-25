import { describe, expect, it } from "vitest";
import {
  filterRowEditorError,
  flowFiltersFormError,
  inboundAliasesFormError,
  readInboundAliasText,
} from "./flow-filter-form";
import { entityConfig, fieldValue, rowToForm, type EntityRow } from "./entities";

describe("#190 filter editor validation", () => {
  it("retains invalid raw input and rejects unknown, regex and provider-only rows", () => {
    expect(flowFiltersFormError("{broken")).toContain("invalid filter JSON");
    expect(flowFiltersFormError('{"keyword":["@regexp /vpn/"]}')).toContain("regular expressions");
    // B 阶段：proxy 已由 IP 信誉 provider 支持；仍缺 provider 的 operator 保持拒绝。
    expect(flowFiltersFormError('{"proxy":["true"]}')).toBe("");
    expect(flowFiltersFormError('{"operator":["foo"]}')).toContain("not available");
    expect(flowFiltersFormError('{"unknown_filter":["value"]}')).toContain("unknown filter");
    expect(flowFiltersFormError('{"version":2,"rows":[{"type":"ip","values":["bad-ip"]}]}')).toContain("rows.0");
    expect(flowFiltersFormError("")).toBe("");
    expect(flowFiltersFormError('{"keyword":["vpn"]}')).toBe("");
    expect(
      filterRowEditorError({ type: "country", values: ["US"], mode: "IS", match: "exact", valueMode: "OR" }),
    ).toBeNull();
  });

  it.each([1, "1"])("keeps bounded dormant Filters for Default type %s", (type) => {
    for (const value of ["{broken", '{"unknown_filter":["keep"]}', '{"keyword":["@regexp /vpn/"]}']) {
      expect(flowFiltersFormError(value, type)).toBe("");
      expect(flowFiltersFormError(value, 0)).not.toBe("");
      expect(flowFiltersFormError(value, 2)).not.toBe("");
    }
  });

  it.each([0, 1, 2, "1"])("checks raw Filters storage length before parsing or trimming for type %s", (type) => {
    expect(flowFiltersFormError(" ".repeat(32768), type)).toBe("");
    expect(flowFiltersFormError(" ".repeat(32769), type)).toMatch(/32768/);
    expect(flowFiltersFormError("{".repeat(32769), type)).toMatch(/32768/);
  });
});

describe("#190 inbound map form boundary", () => {
  it("parses empty and map text, deduplicates aliases and rejects invalid JSON/maps", () => {
    expect(readInboundAliasText("")).toEqual({ ok: true, aliases: {} });
    expect(readInboundAliasText('{"keyword":"kw,term,kw"}')).toEqual({
      ok: true,
      aliases: { keyword: ["kw", "term"] },
    });
    expect(readInboundAliasText("{")).toEqual({ ok: false, reason: "invalid_inbound_aliases" });
    expect(readInboundAliasText('{"unknown":["kw"]}').ok).toBe(false);
    expect(inboundAliasesFormError("{")).toContain("inbound");
    expect(inboundAliasesFormError('{"keyword":["kw"]}')).toBe("");
  });

  it("loads database text or API objects and writes a JSON map without altering outbound fields", () => {
    const config = entityConfig("campaigns");
    const field = config.fields.find((item) => item.key === "inbound_parameters")!;
    expect(field).toBeDefined();
    expect(fieldValue(field, '{"keyword":["kw"]}')).toEqual({ keyword: ["kw"] });
    expect(fieldValue(field, "")).toEqual({});
    expect(() => fieldValue(field, "{")).toThrow(/inbound/i);
    expect(
      rowToForm(config, { inbound_parameters: { keyword: ["kw"] } } as unknown as EntityRow).inbound_parameters,
    ).toBe('{"keyword":["kw"]}');
    expect(
      rowToForm(config, { inbound_parameters: '{"keyword":["kw"]}' } as unknown as EntityRow).inbound_parameters,
    ).toBe('{"keyword":["kw"]}');
  });
});
