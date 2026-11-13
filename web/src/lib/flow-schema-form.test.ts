import { describe, expect, it } from "vitest";
import {
  flowAllocationChange,
  flowSchemaModeChange,
  flowSchemaFormMode,
  flowSchemaFormError,
  flowSchemaPayload,
} from "./flow-schema-form";

describe("Flow Schema form contract", () => {
  const rows = [{ offer_id: "o1", weight: 60, position: 0 }];

  it("submits the loaded edit revision independently of the schema revision", () => {
    const payload = flowSchemaPayload({}, [], "landings", {
      landingPool: [],
      offerPool: [],
      revision: "schema-1",
      runtimeRevision: "edit-2",
    });
    expect(payload).toMatchObject({ schema_revision: "schema-1", runtime_revision: "edit-2" });
    expect(flowSchemaPayload({}, [], "landings")).not.toHaveProperty("runtime_revision");
  });
  const conflicting = Object.freeze({
    direct_url: "https://target.test",
    action_type: "show_text",
    action_payload: "text",
    offer_id: "fallback",
    landing_id: "lp",
    offer_selection: "after_click",
    schema_type: "preload",
  });

  it("selecting Direct clears incompatible draft targets immediately", () => {
    const change = flowSchemaModeChange(conflicting, "direct");
    expect(change).toMatchObject({
      fields: {
        direct_url: "https://target.test",
        action_type: "",
        action_payload: "",
        offer_id: "",
        landing_id: "",
        landing_offer_mode: "paired",
        offer_selection: "before_click",
      },
      clearRows: true,
      clearPools: true,
    });
    expect(conflicting.offer_id).toBe("fallback");
  });

  it("selecting Action keeps its current payload and clears Direct and paired targets", () => {
    expect(flowSchemaModeChange(conflicting, "action")).toMatchObject({
      fields: {
        direct_url: "",
        action_type: "show_text",
        action_payload: "text",
        offer_id: "",
        landing_id: "",
      },
      clearRows: true,
      clearPools: true,
    });
  });

  it("selecting landings preserves only the chosen allocation's targets", () => {
    expect(flowSchemaModeChange(conflicting, "landings")).toMatchObject({
      fields: { direct_url: "", action_type: "", action_payload: "", offer_id: "fallback", landing_id: "lp" },
      clearRows: false,
      clearPools: true,
    });
    expect(flowSchemaModeChange({ ...conflicting, landing_offer_mode: "independent" }, "landings")).toMatchObject({
      fields: { direct_url: "", action_type: "", offer_id: "", landing_id: "", offer_selection: "after_click" },
      clearRows: true,
      clearPools: false,
    });
  });

  it.each(["paired", "independent"] as const)(
    "switching allocation to %s clears incompatible targets in an inactive draft",
    (mode) => {
      expect(flowAllocationChange(mode)).toEqual({
        landing_offer_mode: mode,
        state: "inactive",
        offer_id: "",
        landing_id: "",
        direct_url: "",
        action_type: "",
        action_payload: "",
        offer_selection: "before_click",
      });
    },
  );

  it("requires an explicit choice for conflicting loaded or imported records", () => {
    expect(flowSchemaFormMode(conflicting, rows)).toBeNull();
    expect(flowSchemaFormError(null, conflicting)).toContain("Choose");
    expect(() => flowSchemaPayload(conflicting, rows, null)).toThrow("Choose");
    expect(conflicting.action_type).toBe("show_text");
  });

  it.each([
    { direct_url: "https://target.test", offer_id: "o1" },
    { action_type: "show_text", landing_id: "l1" },
  ])("requires explicit repair before saving legacy hidden single targets: %j", (form) =>
    expect(flowSchemaFormMode(form, [])).toBeNull(),
  );

  it("requires repair for invalid independent or unknown modes without dropping targets", () => {
    expect(flowSchemaFormMode({ landing_offer_mode: "future-mode" }, [])).toBeNull();
    expect(flowSchemaFormMode({ landing_offer_mode: "independent", offer_id: "o1" }, [])).toBeNull();
    expect(flowSchemaFormMode({ landing_offer_mode: "independent" }, rows)).toBeNull();
    expect(flowSchemaFormMode({ landing_offer_mode: "paired", landing_pool: [{ landing_id: "l1" }] }, [])).toBeNull();
    expect(flowSchemaFormMode({ landing_offer_mode: "independent" }, [])).toBe("landings");
  });

  it("clears inactive targets only in the submitted payload after a mode choice", () => {
    expect(flowSchemaPayload(conflicting, rows, "direct")).toEqual({
      landing_offer_mode: "paired",
      landing_pool: [],
      offer_pool: [],
      direct_url: "https://target.test",
      action_type: null,
      action_payload: null,
      offer_id: null,
      landing_id: null,
      offer_selection: "after_click",
      rows: [],
    });
    expect(flowSchemaPayload(conflicting, rows, "action")).toEqual({
      landing_offer_mode: "paired",
      landing_pool: [],
      offer_pool: [],
      direct_url: null,
      action_type: "show_text",
      action_payload: "text",
      offer_id: null,
      landing_id: null,
      offer_selection: "after_click",
      rows: [],
    });
    expect(flowSchemaPayload(conflicting, rows, "landings")).toEqual({
      landing_offer_mode: "paired",
      landing_pool: [],
      offer_pool: [],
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

  it("saves inactive independent pools without converting old paired relationships", () => {
    const pools = {
      landingPool: [{ target: "l1", weight: 30, position: 2 }],
      offerPool: [
        { target: "o1", weight: 0, position: 1 },
        { target: "o2", weight: 70, position: 0 },
      ],
      revision: "current-revision",
    };
    const form = {
      ...conflicting,
      landing_offer_mode: "independent",
      state: "inactive",
      offer_selection: "before_click",
    };
    expect(flowSchemaPayload(form, rows, "landings", pools)).toMatchObject({
      landing_offer_mode: "independent",
      schema_revision: "current-revision",
      rows: [],
      direct_url: null,
      action_type: null,
      action_payload: null,
      offer_id: null,
      landing_id: null,
      landing_pool: [{ landing_id: "l1", weight: 30, position: 2 }],
      offer_pool: [
        { offer_id: "o1", weight: 0, position: 1 },
        { offer_id: "o2", weight: 70, position: 0 },
      ],
    });
    expect(flowSchemaFormError("landings", { ...form, state: "active" }, undefined, pools)).toBe("");
    expect(flowSchemaFormError("landings", { ...form, offer_selection: "after_click" }, undefined, pools)).toBe("");
    expect(flowSchemaPayload(form, rows, "direct", pools)).toMatchObject({
      landing_offer_mode: "paired",
      landing_pool: [],
      offer_pool: [],
    });
    expect(pools.landingPool).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  it("allows active independent After Click and blocks empty active targets", () => {
    const form = { landing_offer_mode: "independent", state: "active", offer_selection: "after_click" };
    const pools = { landingPool: [], offerPool: [{ target: "o1", weight: 100, position: 0 }] };
    expect(flowSchemaPayload(form, [], "landings", pools)).toMatchObject({ offer_selection: "after_click" });
    expect(flowSchemaFormError("landings", form, undefined, { ...pools, offerPool: [] })).toContain("Offer");
    expect(
      flowSchemaFormError("landings", form, undefined, {
        ...pools,
        landingPool: [{ target: "l1", weight: 0, position: 0 }],
      }),
    ).toContain("Landing");
  });

  it.each(
    [
      [{ target: "", weight: 100, position: 0 }],
      [{ target: "l1", weight: 1.5, position: 0 }],
      [{ target: "l1", weight: 10001, position: 0 }],
      [{ target: "l1", weight: 1, position: -1 }],
      [
        { target: "l1", weight: 1, position: 0 },
        { target: "l1", weight: 2, position: 1 },
      ],
      Array.from({ length: 51 }, (_, index) => ({ target: `l${index}`, weight: 1, position: index })),
    ].map((landingPool) => ({ landingPool })),
  )("rejects invalid independent pool %j", ({ landingPool }) => {
    expect(
      flowSchemaFormError("landings", { landing_offer_mode: "independent", state: "inactive" }, undefined, {
        landingPool,
        offerPool: [],
      }),
    ).not.toBe("");
  });
});
