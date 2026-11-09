import { describe, expect, it } from "vitest";
import { exportFlowSchema, importFlowSchema } from "./flow-schema-transfer";

describe("Flow JSON version compatibility", () => {
  const landing_pool = [{ id: "child", flow_id: "source", landing_id: "l1", weight: 20, position: 2 }];
  const offer_pool = [{ id: "child2", flow_id: "source", offer_id: "o1", weight: 80, position: 0 }];
  const source = {
    id: "source",
    schema_revision: "source-revision",
    created_at: "old",
    name: "Draft",
    state: "inactive",
    landing_offer_mode: "independent",
    schema_rows: [],
    landing_pool,
    offer_pool,
  };
  it("exports version 2 with both pools and no server identity", () => {
    const output = exportFlowSchema(source);
    expect(output).toEqual({
      version: 2,
      entity: "flows",
      flow: {
        name: "Draft",
        state: "inactive",
        landing_offer_mode: "independent",
        schema_rows: [],
        landing_pool: [{ landing_id: "l1", weight: 20, position: 2 }],
        offer_pool: [{ offer_id: "o1", weight: 80, position: 0 }],
      },
    });
    expect(source.schema_revision).toBe("source-revision");
  });
  it("imports v2 pools, strips source identity and keeps the edited object's revision outside imported form", () => {
    const result = importFlowSchema({ version: 2, entity: "flows", flow: source });
    expect(result.form).toMatchObject({ name: "Draft", landing_offer_mode: "independent", state: "inactive" });
    expect(result.form).not.toHaveProperty("schema_revision");
    expect(result.form).not.toHaveProperty("id");
    expect(result.landingPool).toEqual([{ target: "l1", weight: 20, position: 2 }]);
    expect(result.offerPool).toEqual([{ target: "o1", weight: 80, position: 0 }]);
  });
  it("imports v1 rows as paired without splitting correlated targets", () => {
    const result = importFlowSchema({
      version: 1,
      entity: "flows",
      flow: { ...source, schema_rows: [{ landing_id: "l1", offer_id: "o1", weight: 100, position: 0 }] },
    });
    expect(result.form.landing_offer_mode).toBe("paired");
    expect(result.rows).toEqual([{ landing_id: "l1", offer_id: "o1", weight: 100, position: 0 }]);
    expect(result.landingPool).toEqual([]);
    expect(result.offerPool).toEqual([]);
  });
  it.each([
    { version: 3, entity: "flows", flow: source },
    { version: 2, entity: "flows", flow: { ...source, offer_pool: undefined } },
  ])("rejects unknown or incomplete config %j", (file) => {
    expect(() => importFlowSchema(file)).toThrow();
  });

  it("keeps omitted legacy rows distinct from explicit clearing and rejects incomplete v2 schemas", () => {
    expect(importFlowSchema({ version: 1, entity: "flows", flow: { name: "Rename only" } }).rows).toBeUndefined();
    expect(importFlowSchema({ version: 1, entity: "flows", flow: { schema_rows: [] } }).rows).toEqual([]);
    expect(() =>
      importFlowSchema({ version: 2, entity: "flows", flow: { ...source, schema_rows: undefined } }),
    ).toThrow("complete");
  });
});
