import { describe, expect, it } from "vitest";
import { readInboundAliasText, inboundAliasesFormError, applySubIdPreset } from "./inbound-parameters-form";
import { ENTITY_CONFIGS, fieldValue, rowToForm } from "./entities";

describe("lightweight inbound mapping form contract", () => {
  it("parses blanks, objects and legacy comma-separated aliases immutably", () => {
    expect(readInboundAliasText(" ")).toEqual({ ok: true, aliases: {} });
    expect(readInboundAliasText('{"keyword":"kw, term,kw","sub_id_10":["last"],"sub_id_30":["gone"]}')).toEqual({
      ok: true,
      aliases: { keyword: ["kw", "term"], sub_id_10: ["last"] },
    });
  });
  it.each(["{bad", "[]", '"string"', '{"unknown":["kw"]}', '{"keyword":["__proto__"]}'])(
    "rejects malformed or unsafe mappings: %s",
    (raw) => {
      expect(readInboundAliasText(raw)).toEqual({ ok: false, reason: "invalid_inbound_aliases" });
      expect(inboundAliasesFormError(raw)).toContain("Invalid inbound parameter mappings");
    },
  );
  it("serializes the same validated map for generic Campaign and Source forms", () => {
    for (const name of ["campaigns", "sources"] as const) {
      const config = ENTITY_CONFIGS[name];
      const field = config.fields.find((item) => item.key === "inbound_parameters")!;
      expect(fieldValue(field, '{"keyword":["kw"]}')).toEqual({ keyword: ["kw"] });
      expect(() => fieldValue(field, '{"keyword":["bad name"]}')).toThrow("Invalid inbound parameter mappings");
      expect(
        rowToForm(config, { id: "1", created_at: "", updated_at: "", inbound_parameters: { keyword: ["kw"] } })
          .inbound_parameters,
      ).toBe('{"keyword":["kw"]}');
    }
    expect(inboundAliasesFormError('{"keyword":["kw"]}')).toBe("");
  });
});

describe("T1-T10 sub id preset", () => {
  it("maps empty sub id slots to t1..t10 without touching custom mappings", () => {
    const result = applySubIdPreset('{"sub_id_1":["zone"]}');
    expect(result.ok).toBe(true);
    const aliases = result.ok ? JSON.parse(result.value) : {};
    expect(aliases.sub_id_1).toEqual(["zone"]);
    expect(aliases.sub_id_10).toEqual(["t10"]);
    expect(result.ok && result.added).toBe(9);
  });

  it("fills every slot for an empty mapping", () => {
    const result = applySubIdPreset("");
    expect(result.ok).toBe(true);
    const aliases = result.ok ? JSON.parse(result.value) : {};
    for (let i = 1; i <= 10; i += 1) expect(aliases[`sub_id_${i}`]).toEqual([`t${i}`]);
    expect(result.ok && result.added).toBe(10);
  });

  it("rejects invalid stored JSON", () => {
    expect(applySubIdPreset("{")).toEqual({ ok: false, reason: "invalid_inbound_aliases" });
  });
});
