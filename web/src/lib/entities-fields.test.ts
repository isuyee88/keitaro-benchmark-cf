import { describe, expect, it } from "vitest";

import { ENTITY_CONFIGS, fieldValue, rowToForm, type EntityName } from "./entities";

it("starts new Campaigns as inactive drafts without changing existing active Campaigns", () => {
  expect(rowToForm(ENTITY_CONFIGS.campaigns).state).toBe("inactive");
  expect(rowToForm(ENTITY_CONFIGS.campaigns, { id: "1", state: "active", created_at: "", updated_at: "" }).state).toBe(
    "active",
  );
});

describe("#330 readable entity enum labels preserve wire values", () => {
  const cases = [
    {
      entity: "offers" as const,
      key: "redirect_type",
      defaultValue: "302",
      options: [
        { value: "301", label: "HTTP 301 — Permanent redirect" },
        { value: "302", label: "HTTP 302 — Temporary redirect" },
        { value: "meta", label: "HTML meta refresh" },
        { value: "js", label: "JavaScript redirect" },
        { value: "remote", label: "REMOTE — resolve next URL from remote page" },
        { value: "formsubmit", label: "FormSubmit — auto-submitting POST form" },
        { value: "curl", label: "CURL — show page without redirect" },
      ],
    },
    {
      entity: "campaigns" as const,
      key: "flow_rotation",
      defaultValue: "weighted",
      options: [
        { value: "weighted", label: "Weight-based" },
        { value: "sequential", label: "Position-based (first match)" },
        { value: "random", label: "Random (equal weight)" },
      ],
    },
  ];

  it.each(cases)("shows readable options in the existing order for $entity / $key", ({ entity, key, options }) => {
    const field = ENTITY_CONFIGS[entity].fields.find((candidate) => candidate.key === key)!;

    expect(field.type).toBe("select");
    expect(field.options).toEqual(options);
  });

  it.each(cases)("keeps the existing new-object default for $entity / $key", ({ entity, key, defaultValue }) => {
    const config = ENTITY_CONFIGS[entity];
    const field = config.fields.find((candidate) => candidate.key === key)!;

    expect(field.defaultValue).toBe(defaultValue);
    expect(rowToForm(config)[key]).toBe(defaultValue);
    expect(fieldValue(field, rowToForm(config)[key])).toBe(defaultValue);
  });

  it.each(cases)(
    "round-trips stored values instead of display labels for $entity / $key",
    ({ entity, key, options }) => {
      const config = ENTITY_CONFIGS[entity];
      const field = config.fields.find((candidate) => candidate.key === key)!;

      for (const { value } of options) {
        const form = rowToForm(config, { id: "23", [key]: value });

        expect(form[key]).toBe(value);
        expect(fieldValue(field, form[key])).toBe(value);
      }
    },
  );

  it.each(cases)("does not replace an unknown stored $entity / $key with a guessed default", ({ entity, key }) => {
    const config = ENTITY_CONFIGS[entity];
    const field = config.fields.find((candidate) => candidate.key === key)!;
    const legacyValue = "legacy-unknown-mode";
    const form = rowToForm(config, { id: "23", [key]: legacyValue });

    expect(form[key]).toBe(legacyValue);
    expect(fieldValue(field, form[key])).toBe(legacyValue);
    expect(field.options?.some((option) => option.value === legacyValue)).toBe(false);
  });
});

describe("#108 unconsumed type fields must disclose their delivery state", () => {
  it.each([
    {
      entity: "offers" as const,
      key: "offer_type",
      pattern: /redirect.*preload.*action|not active/i,
      reason: "offer_type has no runtime branch; only local semantics deliver today",
    },
    {
      entity: "landings" as const,
      key: "type",
      pattern: /local.*redirect.*preload.*action.*active/i,
      reason: "landing local/redirect/preload/action are all active for live delivery",
    },
  ])(
    "$entity.$key helpText accurately discloses active vs inactive types without stale issue IDs",
    ({ entity, key, pattern, reason }) => {
      const field = ENTITY_CONFIGS[entity].fields.find((candidate) => candidate.key === key)!;

      expect(field.helpText, reason).toMatch(pattern);
      expect(field.helpText).not.toMatch(/#\d+/);
    },
  );

  it("discloses that local, redirect, preload and action are all active for landing delivery", () => {
    const field = ENTITY_CONFIGS.landings.fields.find((candidate) => candidate.key === "type")!;

    expect(field.helpText).toMatch(/local.*redirect.*preload.*action/i);
    expect(field.helpText).not.toMatch(/not active/i);
    expect(field.helpText).not.toMatch(/#\d+/);
  });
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

describe("#325 entity checkbox defaults", () => {
  const checkboxes = Object.values(ENTITY_CONFIGS).flatMap((config) =>
    config.fields
      .filter((field) => field.type === "checkbox")
      .map((field) => ({ entity: config.name, key: field.key, config, field })),
  );

  it.each<[EntityName, string]>([
    ["flows", "collect_clicks"],
    ["domains", "crawlers"],
    ["domains", "https_only"],
  ])("initializes declared enabled %s.%s without a user toggle", (entity, key) => {
    const config = ENTITY_CONFIGS[entity];
    const field = config.fields.find((candidate) => candidate.key === key)!;

    expect(field).toMatchObject({ type: "checkbox", defaultValue: 1 });
    expect(rowToForm(config)[key]).toBe(1);
    expect(fieldValue(field, rowToForm(config)[key])).toBe(1);
  });

  it.each(checkboxes.filter(({ field }) => field.defaultValue === 0))(
    "keeps declared disabled $entity / $key off for a new object",
    ({ config, field, key }) => {
      expect(rowToForm(config)[key]).toBe(0);
      expect(fieldValue(field, rowToForm(config)[key])).toBe(0);
    },
  );

  it.each(checkboxes)("preserves explicit saved zero and one for $entity / $key", ({ config, field, key }) => {
    for (const value of [0, 1, "0", "1"]) {
      const form = rowToForm(config, { id: "23", [key]: value });

      expect(form[key]).toBe(Number(value));
      expect(fieldValue(field, form[key])).toBe(Number(value));
    }
  });

  it.each(checkboxes)("uses field defaults for nullish $entity / $key", ({ config, field, key }) => {
    for (const value of [undefined, null]) {
      const form = rowToForm(config, { id: "23", [key]: value });
      const expected = Number(field.defaultValue) === 1 ? 1 : 0;

      expect(form[key]).toBe(expected);
      expect(fieldValue(field, form[key])).toBe(expected);
    }
  });

  it.each([0, 1, "0", "1"])(
    "normalizes declared checkbox default %j without overriding saved values",
    (defaultValue) => {
      const config = {
        ...ENTITY_CONFIGS.domains,
        fields: [{ key: "toggle", label: "Toggle", type: "checkbox" as const, defaultValue }],
      };
      expect(rowToForm(config).toggle).toBe(Number(defaultValue));
      for (const value of [undefined, null])
        expect(rowToForm(config, { toggle: value }).toggle).toBe(Number(defaultValue));
      for (const value of [0, 1, "0", "1"]) expect(rowToForm(config, { toggle: value }).toggle).toBe(Number(value));
    },
  );

  it("leaves an undeclared checkbox default off for absent, undefined and null values", () => {
    const config = {
      ...ENTITY_CONFIGS.domains,
      fields: [{ key: "optional_toggle", label: "Optional toggle", type: "checkbox" as const }],
    };

    expect(rowToForm(config).optional_toggle).toBe(0);
    expect(rowToForm(config, { optional_toggle: undefined }).optional_toggle).toBe(0);
    expect(rowToForm(config, { optional_toggle: null }).optional_toggle).toBe(0);
  });
});
