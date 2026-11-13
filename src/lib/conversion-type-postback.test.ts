import { describe, expect, it } from "vitest";
import { sourcePostbackEnabled } from "./conversion-type-postback";
import { conversionTypesSchema } from "./settings";

describe("Conversion Type Source postback policy", () => {
  const defaults = conversionTypesSchema.parse({}).items;

  it.each(["sale", "APPROVED", "purchase-confirmed", undefined, ""])(
    "applies the stored sale type switch to %j",
    (status) => expect(sourcePostbackEnabled(status, defaults)).toBe(false),
  );

  it("allows an explicitly enabled type and keeps unconfigured legacy types compatible", () => {
    const enabled = defaults.map((type) => ({ ...type, sendPostback: type.id === "sale" }));
    expect(sourcePostbackEnabled("sale", enabled)).toBe(true);
    expect(sourcePostbackEnabled("unmapped-event", enabled)).toBe(true);
    expect(sourcePostbackEnabled("sale", [])).toBe(true);
  });

  it("matches custom configured ids and their aliases rather than the custom fallback bucket", () => {
    const custom = conversionTypesSchema.parse({
      items: [
        { id: "confirmed", name: "Confirmed", values: ["partner-ok"], sendPostback: false },
        { id: "other", name: "Other", values: ["partner-other"], sendPostback: true },
      ],
    }).items;
    expect(sourcePostbackEnabled("confirmed", custom)).toBe(false);
    expect(sourcePostbackEnabled("PARTNER-OK", custom)).toBe(false);
    expect(sourcePostbackEnabled("partner-other", custom)).toBe(true);
    expect(sourcePostbackEnabled("unmapped-event", custom)).toBe(true);
  });
});
