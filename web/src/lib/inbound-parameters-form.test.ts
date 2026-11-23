import { describe, expect, it } from "vitest";
import { readInboundAliasText, inboundAliasesFormError } from "./inbound-parameters-form";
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
