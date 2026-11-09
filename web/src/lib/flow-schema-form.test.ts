import { describe, expect, it } from "vitest";
import { flowSchemaFormMode, flowSchemaFormError, flowSchemaPayload } from "./flow-schema-form";

describe("Flow Schema form contract", () => {
  const rows = [{ offer_id: "o1", weight: 60, position: 0 }];
  const conflicting = Object.freeze({
    direct_url: "https://target.test",
    action_type: "show_text",
    action_payload: "text",
    offer_id: "fallback",
    landing_id: "lp",
    offer_selection: "after_click",
    schema_type: "preload",
  });

  it("requires an explicit choice for conflicting loaded or imported records", () => {
    expect(flowSchemaFormMode(conflicting, rows)).toBeNull();
    expect(flowSchemaFormError(null, conflicting)).toContain("Choose");
    expect(() => flowSchemaPayload(conflicting, rows, null)).toThrow("Choose");
    expect(conflicting.action_type).toBe("show_text");
  });

  it("clears inactive targets only in the submitted payload after a mode choice", () => {
    expect(flowSchemaPayload(conflicting, rows, "direct")).toEqual({
      direct_url: "https://target.test",
      action_type: null,
      action_payload: null,
      offer_id: null,
      landing_id: null,
      offer_selection: "after_click",
      rows: [],
    });
    expect(flowSchemaPayload(conflicting, rows, "action")).toEqual({
      direct_url: null,
      action_type: "show_text",
      action_payload: "text",
      offer_id: null,
      landing_id: null,
      offer_selection: "after_click",
      rows: [],
    });
    expect(flowSchemaPayload(conflicting, rows, "landings")).toEqual({
      direct_url: null,
      action_type: null,
      action_payload: null,
      offer_id: "fallback",
      landing_id: "lp",
      offer_selection: "after_click",
      rows,
    });
    expect(conflicting.schema_type).toBe("preload");
    expect(rows).toHaveLength(1);
  });

  it("rejects empty/unsafe Direct and unset Action while allowing empty landings legacy fallback", () => {
    expect(flowSchemaFormError("direct", {})).toContain("HTTPS");
    expect(flowSchemaFormError("direct", { direct_url: "https://" })).toContain("HTTPS");
    expect(
      flowSchemaFormError("direct", { direct_url: "https://tracker.test/c/loop" }, "https://tracker.test/flows/1"),
    ).toContain("another host");
    expect(flowSchemaFormError("action", { action_type: "unknown" })).toContain("Action");
    expect(flowSchemaFormError("landings", {})).toBe("");
    expect(flowSchemaFormMode({ schema_type: "preload" }, [])).toBe("landings");
    expect(flowSchemaPayload({}, [], "landings").offer_selection).toBe("before_click");
  });
});
