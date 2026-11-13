import { describe, expect, it } from "vitest";

import { ENTITY_CONFIGS, fieldValue, rowToForm, type EntityName } from "./entities";

it("starts new Campaigns as inactive drafts without changing existing active Campaigns", () => {
  expect(rowToForm(ENTITY_CONFIGS.campaigns).state).toBe("inactive");
  expect(rowToForm(ENTITY_CONFIGS.campaigns, { id: "1", state: "active", created_at: "", updated_at: "" }).state).toBe(
    "active",
  );
});

describe("entity relation field contracts", () => {
  it.each<[EntityName, string, EntityName]>([
    ["campaigns", "domain_id", "domains"],
    ["campaigns", "default_source_id", "sources"],
    ["campaigns", "default_offer_id", "offers"],
    ["offers", "network_id", "networks"],
    ["offers", "alternative_offer_id", "offers"],
    ["landings", "campaign_id", "campaigns"],
    ["domains", "campaign_id", "campaigns"],
    ["domains", "default_campaign_id", "campaigns"],
    ["flows", "campaign_id", "campaigns"],
    ["flows", "offer_id", "offers"],
    ["flows", "landing_id", "landings"],
  ])("%s.%s selects a related %s object", (entity, key, refEntity) => {
    const field = ENTITY_CONFIGS[entity].fields.find((candidate) => candidate.key === key);

    expect(field).toMatchObject({ type: "entityRef", refEntity });
    expect(fieldValue(field!, "object-300")).toBe("object-300");
    expect(fieldValue(field!, "")).toBeNull();
  });

  it.each<EntityName>(["campaigns", "offers", "landings", "sources", "networks", "domains"])(
    "%s retains name-based Group references",
    (entity) => {
      const field = ENTITY_CONFIGS[entity].fields.find((candidate) => candidate.key === "group_name");

      expect(field).toMatchObject({ type: "group" });
      expect(fieldValue(field!, "Group 300")).toBe("Group 300");
    },
  );
});

describe("entity numeric field serialization", () => {
  it("preserves optional blanks as null and explicit zero as zero", () => {
    expect(
      fieldValue(
        ENTITY_CONFIGS.campaigns.fields.find((field) => field.key === "cookies_ttl")!,
        "",
      ),
    ).toBeNull();
    expect(
      fieldValue(
        ENTITY_CONFIGS.offers.fields.find((field) => field.key === "daily_cap")!,
        "",
      ),
    ).toBeNull();
    expect(
      fieldValue(
        ENTITY_CONFIGS.offers.fields.find((field) => field.key === "daily_cap")!,
        "0",
      ),
    ).toBe(0);
  });

  it("keeps declared numeric defaults when their inputs are blank", () => {
    const payout = ENTITY_CONFIGS.offers.fields.find((field) => field.key === "payout")!;
    const flowWeight = ENTITY_CONFIGS.flows.fields.find((field) => field.key === "weight")!;

    expect(fieldValue(payout, "")).toBe(0);
    expect(fieldValue(flowWeight, "")).toBe(100);
    expect(
      fieldValue(
        ENTITY_CONFIGS.flows.fields.find((field) => field.key === "position")!,
        "0",
      ),
    ).toBe(0);
  });
});
