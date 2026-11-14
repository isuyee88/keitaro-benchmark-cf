import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  loadFlowRuntimeVersion,
  loadLandingRuntimeVersion,
  saveFlowRuntimeVersion,
  saveLandingRuntimeVersion,
} from "./runtime-versions";
import {
  loadFlowDeliveryVersion,
  loadLandingDeliveryVersion,
  saveFlowDeliveryVersion,
  saveLandingDeliveryVersion,
  type FlowDeliveryVersionInput,
  type LandingDeliveryVersionInput,
} from "./runtime-delivery-versions";

const html = '<!doctype html><h1>落地页</h1><a href="{offer}">Continue</a>';
const local = {
  v: 2,
  landingId: "3",
  delivery: { kind: "local", html, cta: { kind: "anchor_href", placeholder: "{offer}" } },
} satisfies LandingDeliveryVersionInput;
const redirect = {
  v: 2,
  landingId: "3",
  delivery: {
    kind: "redirect",
    url: "https://landing.example/path?keyword={keyword}&a=1#cta",
    redirectType: "302",
    cta: { kind: "external_query", parameter: "_cta" },
  },
} satisfies LandingDeliveryVersionInput;
const independent = {
  v: 2,
  mode: "independent",
  campaignId: "1",
  flowId: "2",
  schemaRevision: "revision-1",
  offerSelection: "before_click",
  landingPool: [{ landingId: "3", landingVersionId: "a".repeat(64), weight: 100, position: 0 }],
  offerPool: [{ offerId: "4", weight: 100, position: 0 }],
} satisfies FlowDeliveryVersionInput;
const paired = {
  v: 2,
  mode: "paired",
  campaignId: "1",
  flowId: "2",
  schemaRevision: "revision-1",
  offerSelection: "after_click",
  pairs: [
    { rowId: "row-1", landingId: "3", landingVersionId: "a".repeat(64), offerId: "4", weight: 100, position: 0 },
    { rowId: "row-2", landingId: "3", landingVersionId: "a".repeat(64), offerId: "5", weight: 50, position: 1 },
    { rowId: "row-3", landingId: "", landingVersionId: null, offerId: "6", weight: 0, position: 2 },
  ],
} satisfies FlowDeliveryVersionInput;
const invalidMessage = "Invalid runtime delivery version";

function canonical(input: unknown): string {
  if (Array.isArray(input)) return `[${input.map(canonical).join(",")}]`;
  if (input !== null && typeof input === "object")
    return `{${Object.entries(input)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${JSON.stringify(key)}:${canonical(value)}`)
      .join(",")}}`;
  return JSON.stringify(input);
}
async function hash(input: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(input)));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("versioned Landing delivery and paired/independent Flow snapshots", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    DB?.close();
  });

  it("expands Landing configuration without changing historical local defaults", () => {
    DB.raw.exec("INSERT INTO landings(id,name,html) VALUES(1,'Existing','<p>legacy</p>')");
    expect(DB.raw.prepare("SELECT type,html,url,redirect_type FROM landings WHERE id=1").get()).toEqual({
      type: "local",
      html: "<p>legacy</p>",
      url: null,
      redirect_type: "302",
    });
  });

  it.each([local, redirect])(
    "roundtrips exact Landing delivery using its whole configuration hash: $delivery.kind",
    async (input) => {
      const original = structuredClone(input);
      const expected = { ...input, landingVersionId: await hash(input) };
      expect(await saveLandingDeliveryVersion(DB, input)).toEqual(expected);
      expect(await loadLandingDeliveryVersion(DB, input.landingId, expected.landingVersionId)).toEqual(expected);
      expect(
        await saveLandingDeliveryVersion(DB, { delivery: input.delivery, landingId: input.landingId, v: 2 }),
      ).toEqual(expected);
      expect(await loadLandingDeliveryVersion(DB, "99", expected.landingVersionId)).toBeNull();
      expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM runtime_landing_delivery_versions").get()).toEqual({ n: 1 });
      expect(input).toEqual(original);
    },
  );

  it.each(["302", "meta", "js", "double_meta", "without_referrer"] as const)(
    "stores the proven Redirect subtype %s",
    async (redirectType) => {
      const input = { ...redirect, delivery: { ...redirect.delivery, redirectType } };
      const result = await saveLandingDeliveryVersion(DB, input);
      expect(result.delivery).toEqual(input.delivery);
      expect(await loadLandingDeliveryVersion(DB, "3", result.landingVersionId)).toEqual(result);
    },
  );

  it("changes identity on every meaningful delivery field and preserves earlier snapshots", async () => {
    const inputs = [
      redirect,
      { ...redirect, landingId: "7" },
      { ...redirect, delivery: { ...redirect.delivery, url: "https://landing.example/other" } },
      { ...redirect, delivery: { ...redirect.delivery, redirectType: "js" as const } },
      local,
      { ...local, delivery: { ...local.delivery, html: `${html}\n` } },
    ];
    const versions = [];
    for (const input of inputs) versions.push(await saveLandingDeliveryVersion(DB, input));
    expect(new Set(versions.map((v) => v.landingVersionId)).size).toBe(inputs.length);
    expect(await loadLandingDeliveryVersion(DB, "3", versions[0].landingVersionId)).toEqual(versions[0]);
    expect(await loadLandingDeliveryVersion(DB, "3", versions[4].landingVersionId)).toEqual(versions[4]);
  });

  it.each([
    { ...local, v: 1 },
    { ...local, v: 3 },
    { ...local, landingId: "" },
    { ...local, landingId: "../3" },
    { ...local, extra: true },
    { ...local, delivery: { ...local.delivery, extra: true } },
    { ...local, delivery: { ...local.delivery, html: "<p>No CTA</p>" } },
    { ...local, delivery: { ...local.delivery, html: '<!-- <a href="{offer}"> -->' } },
    { ...local, delivery: { ...local.delivery, cta: { kind: "legacy_links" } } },
    { ...local, delivery: { ...local.delivery, cta: { kind: "anchor_href", placeholder: "{url}" } } },
    { ...redirect, delivery: { ...redirect.delivery, html } },
    { ...redirect, delivery: { ...redirect.delivery, redirectType: "301" } },
    { ...redirect, delivery: { ...redirect.delivery, cta: { kind: "external_query", parameter: "next" } } },
    { ...redirect, delivery: { ...redirect.delivery, cta: { kind: "anchor_href", placeholder: "{offer}" } } },
  ])("rejects ambiguous, uncontrolled or unsupported Landing input %#", async (input) => {
    await expect(saveLandingDeliveryVersion(DB, input)).rejects.toThrow(invalidMessage);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM runtime_landing_delivery_versions").get()).toEqual({ n: 0 });
  });

  it.each([
    "",
    "/relative",
    "//landing.example/",
    "javascript:alert(1)",
    "data:text/html,test",
    "ftp://landing.example/",
    "https://user:password@landing.example/",
    "https://user@landing.example/",
    " https://landing.example/",
    "https://landing.example/ ",
    "https://landing.example/\npath",
    "https://landing.example/\u0000",
    "https://landing.example/\u007f",
    "https://",
  ])("rejects unsafe URL syntax without silently normalizing it: %j", async (url) => {
    await expect(
      saveLandingDeliveryVersion(DB, { ...redirect, delivery: { ...redirect.delivery, url } }),
    ).rejects.toThrow(invalidMessage);
  });

  it("uses UTF8 bytes rather than JavaScript length for HTML and URL limits", async () => {
    const prefix = '<a href="{offer}">';
    const exact = `${prefix}${"a".repeat(1_048_576 - prefix.length - 4)}</a>`;
    expect(
      (await saveLandingDeliveryVersion(DB, { ...local, delivery: { ...local.delivery, html: exact } })).delivery,
    ).toMatchObject({ html: exact });
    await expect(
      saveLandingDeliveryVersion(DB, { ...local, delivery: { ...local.delivery, html: `${exact}a` } }),
    ).rejects.toThrow(invalidMessage);
    await expect(
      saveLandingDeliveryVersion(DB, {
        ...local,
        delivery: { ...local.delivery, html: `${prefix}${"界".repeat(350000)}</a>` },
      }),
    ).rejects.toThrow(invalidMessage);
    const urlPrefix = "https://landing.example/";
    const exactUrl = `${urlPrefix}${"a".repeat(8192 - urlPrefix.length)}`;
    expect(
      (await saveLandingDeliveryVersion(DB, { ...redirect, delivery: { ...redirect.delivery, url: exactUrl } }))
        .delivery,
    ).toMatchObject({ url: exactUrl });
    await expect(
      saveLandingDeliveryVersion(DB, { ...redirect, delivery: { ...redirect.delivery, url: `${exactUrl}a` } }),
    ).rejects.toThrow(invalidMessage);
    await expect(
      saveLandingDeliveryVersion(DB, {
        ...redirect,
        delivery: { ...redirect.delivery, url: `${urlPrefix}${"界".repeat(2800)}` },
      }),
    ).rejects.toThrow(invalidMessage);
  });

  it.each([independent, paired])("roundtrips strict $mode snapshots without flattening or mutation", async (input) => {
    const original = structuredClone(input);
    const result = await saveFlowDeliveryVersion(DB, input);
    expect(result).toEqual({ ...input, flowVersionId: await hash(input) });
    expect(await loadFlowDeliveryVersion(DB, input.flowId, result.flowVersionId)).toEqual(result);
    expect(await saveFlowDeliveryVersion(DB, input)).toEqual(result);
    expect(await loadFlowDeliveryVersion(DB, "99", result.flowVersionId)).toBeNull();
    expect(input).toEqual(original);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM runtime_flow_versions").get()).toEqual({ n: 1 });
  });

  it("keeps repeated paired targets in separate original rows and retains zero-weight or Offer-only rows", async () => {
    const pairs = [...paired.pairs, { ...paired.pairs[0], rowId: "row-4", weight: 10000, position: 7 }];
    const result = await saveFlowDeliveryVersion(DB, { ...paired, pairs });
    expect(result).toMatchObject({ pairs });
    expect("landingPool" in result).toBe(false);
    expect("offerPool" in result).toBe(false);
  });

  it("rejects conflicting versions for the same paired Landing before storing an ambiguous After group", async () => {
    const input = {
      ...paired,
      pairs: [paired.pairs[0], { ...paired.pairs[1], landingVersionId: "b".repeat(64) }],
    };
    await expect(saveFlowDeliveryVersion(DB, input)).rejects.toThrow(invalidMessage);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM runtime_flow_versions").get()).toEqual({ n: 0 });
  });

  it("rejects historical paired snapshots whose same Landing refers to multiple versions", async () => {
    const input = {
      ...paired,
      pairs: [paired.pairs[0], { ...paired.pairs[1], landingVersionId: "b".repeat(64) }],
    };
    const flowVersionId = await hash(input);
    DB.raw
      .prepare(
        "INSERT INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json) VALUES(?,?,?,?)",
      )
      .run("2", flowVersionId, input.schemaRevision, canonical(input));
    await expect(loadFlowDeliveryVersion(DB, "2", flowVersionId)).rejects.toThrow(invalidMessage);
  });

  it.each(["quotes", "nul", "multibyte"])(
    "preserves the full 1 MiB HTML limit within D1 row limits: %s",
    async (kind) => {
      const prefix = '<a href="{offer}">Continue</a>';
      const remaining = 1_048_576 - new TextEncoder().encode(prefix).length;
      const tail =
        kind === "quotes"
          ? '"'.repeat(remaining)
          : kind === "nul"
            ? "\u0000".repeat(remaining)
            : `${"界".repeat(Math.floor(remaining / 3))}${"a".repeat(remaining % 3)}`;
      const fullHtml = `${prefix}${tail}`;
      const input = { ...local, delivery: { ...local.delivery, html: fullHtml } };
      expect(new TextEncoder().encode(fullHtml).length).toBe(1_048_576);
      const result = await saveLandingDeliveryVersion(DB, input);
      const row = DB.raw
        .prepare("SELECT * FROM runtime_landing_delivery_versions WHERE landing_id=? AND delivery_version_id=?")
        .get("3", result.landingVersionId);
      const storedBytes = Object.values(row).reduce<number>(
        (sum, value) => sum + (typeof value === "string" ? new TextEncoder().encode(value).length : 0),
        0,
      );
      expect(storedBytes).toBeLessThan(2_000_000);
      expect(row.html === fullHtml).toBe(true);
      expect(JSON.parse(row.payload_json)).toEqual({
        v: 2,
        landingId: "3",
        delivery: { kind: "local", cta: local.delivery.cta },
      });
      const loaded = await loadLandingDeliveryVersion(DB, "3", result.landingVersionId);
      expect(loaded?.landingVersionId).toBe(await hash(input));
      expect(loaded?.delivery.kind).toBe("local");
      expect(loaded?.delivery.kind === "local" && loaded.delivery.html === fullHtml).toBe(true);
    },
  );

  it.each(["html", "metadata", "embedded_html", "missing_html", "redirect_html"])(
    "rejects split metadata/HTML corruption: %s",
    async (defect) => {
      const input = defect === "redirect_html" ? redirect : local;
      const version = await hash(input);
      const metadata =
        defect === "redirect_html"
          ? redirect
          : { v: 2, landingId: "3", delivery: { kind: "local", cta: local.delivery.cta } };
      const storedMetadata =
        defect === "metadata" ? { ...metadata, landingId: "4" } : defect === "embedded_html" ? local : metadata;
      const storedHtml = defect === "missing_html" ? null : defect === "html" ? `${html}changed` : html;
      DB.raw
        .prepare(
          "INSERT INTO runtime_landing_delivery_versions(landing_id,delivery_version_id,payload_json,html) VALUES(?,?,?,?)",
        )
        .run("3", version, canonical(storedMetadata), storedHtml);
      await expect(loadLandingDeliveryVersion(DB, "3", version)).rejects.toThrow(invalidMessage);
    },
  );

  it("protects the separate HTML column against conflicting same-hash REPLACE", async () => {
    const result = await saveLandingDeliveryVersion(DB, local);
    const row = DB.raw
      .prepare(
        "SELECT payload_json FROM runtime_landing_delivery_versions WHERE landing_id=? AND delivery_version_id=?",
      )
      .get("3", result.landingVersionId);
    expect(() =>
      DB.raw
        .prepare(
          "INSERT OR REPLACE INTO runtime_landing_delivery_versions(landing_id,delivery_version_id,payload_json,html) VALUES(?,?,?,?)",
        )
        .run("3", result.landingVersionId, row.payload_json, `${html}changed`),
    ).toThrow("Runtime delivery version conflict");
    expect(await loadLandingDeliveryVersion(DB, "3", result.landingVersionId)).toEqual(result);
  });

  it("hashes paired order, weights, position, identities, stage and immutable Landing reference", async () => {
    const variants = [
      paired,
      { ...paired, pairs: [...paired.pairs].reverse() },
      { ...paired, pairs: [{ ...paired.pairs[0], weight: 101 }, ...paired.pairs.slice(1)] },
      { ...paired, pairs: [{ ...paired.pairs[0], position: 3 }, ...paired.pairs.slice(1)] },
      { ...paired, pairs: [{ ...paired.pairs[0], rowId: "another-row" }, ...paired.pairs.slice(1)] },
      {
        ...paired,
        pairs: paired.pairs.map((pair) =>
          pair.landingId === "3" ? { ...pair, landingVersionId: "b".repeat(64) } : pair,
        ),
      },
      { ...paired, schemaRevision: "revision-2" },
      { ...paired, offerSelection: "before_click" as const },
    ];
    const hashes = [];
    for (const input of variants) hashes.push((await saveFlowDeliveryVersion(DB, input)).flowVersionId);
    expect(new Set(hashes).size).toBe(variants.length);
  });

  it.each([
    { ...paired, v: 1 },
    { ...paired, v: 3 },
    { ...paired, mode: "unknown" },
    { ...paired, offerSelection: "unknown" },
    { ...paired, campaignId: "" },
    { ...paired, flowId: "../2" },
    { ...paired, schemaRevision: "" },
    { ...paired, landingPool: [] },
    { ...paired, pairs: [{ ...paired.pairs[0], landingId: "", landingVersionId: "a".repeat(64) }] },
    { ...paired, pairs: [{ ...paired.pairs[0], landingVersionId: null }] },
    { ...paired, pairs: [{ ...paired.pairs[0], offerId: "" }] },
    { ...paired, pairs: [{ ...paired.pairs[0], rowId: "" }] },
    { ...paired, pairs: [paired.pairs[0], paired.pairs[0]] },
    { ...paired, pairs: [{ ...paired.pairs[0], weight: -1 }] },
    { ...paired, pairs: [{ ...paired.pairs[0], weight: 10001 }] },
    { ...paired, pairs: [{ ...paired.pairs[0], position: 0.5 }] },
    { ...paired, pairs: [{ ...paired.pairs[0], extra: true }] },
    { ...paired, pairs: Array.from({ length: 51 }, (_, i) => ({ ...paired.pairs[0], rowId: `row-${i}` })) },
    { ...independent, pairs: [] },
    { ...independent, landingPool: [independent.landingPool[0], independent.landingPool[0]] },
    { ...independent, offerPool: [independent.offerPool[0], independent.offerPool[0]] },
    { ...independent, offerPool: [{ ...independent.offerPool[0], offerId: "" }] },
    { ...independent, landingPool: [{ ...independent.landingPool[0], landingVersionId: "a" }] },
  ])("rejects mixed modes, invalid identities and invalid allocation configuration %#", async (input) => {
    await expect(saveFlowDeliveryVersion(DB, input)).rejects.toThrow(invalidMessage);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM runtime_flow_versions").get()).toEqual({ n: 0 });
  });

  it("allows configuration-only snapshots without claiming active eligibility", async () => {
    expect(await saveFlowDeliveryVersion(DB, { ...paired, pairs: [] })).toMatchObject({ pairs: [] });
    expect(await saveFlowDeliveryVersion(DB, { ...independent, landingPool: [], offerPool: [] })).toMatchObject({
      landingPool: [],
      offerPool: [],
    });
  });

  it("coexists with immutable v1 data and never interprets v1 as v2", async () => {
    const legacyLanding = await saveLandingRuntimeVersion(DB, { landingId: "3", html });
    const legacyFlow = await saveFlowRuntimeVersion(DB, {
      v: 1,
      campaignId: "1",
      flowId: "2",
      schemaRevision: "revision-1",
      offerSelection: "before_click",
      landingPool: [{ ...independent.landingPool[0], landingVersionId: legacyLanding!.contentHash }],
      offerPool: independent.offerPool,
    });
    const newerLanding = await saveLandingDeliveryVersion(DB, local);
    const newerFlow = await saveFlowDeliveryVersion(DB, independent);
    expect(await loadLandingRuntimeVersion(DB, "3", legacyLanding!.contentHash)).toEqual(legacyLanding);
    expect(await loadFlowRuntimeVersion(DB, "2", legacyFlow.flowVersionId)).toEqual(legacyFlow);
    expect(await loadLandingDeliveryVersion(DB, "3", legacyLanding!.contentHash)).toBeNull();
    await expect(loadFlowDeliveryVersion(DB, "2", legacyFlow.flowVersionId)).rejects.toThrow(invalidMessage);
    expect(await loadLandingDeliveryVersion(DB, "3", newerLanding.landingVersionId)).toEqual(newerLanding);
    expect(await loadFlowDeliveryVersion(DB, "2", newerFlow.flowVersionId)).toEqual(newerFlow);
  });

  it("protects Landing history against UPDATE, DELETE and conflicting REPLACE", async () => {
    const result = await saveLandingDeliveryVersion(DB, redirect);
    expect(() => DB.raw.exec("UPDATE runtime_landing_delivery_versions SET payload_json='{}'")).toThrow(
      "immutable runtime delivery version",
    );
    expect(() => DB.raw.exec("DELETE FROM runtime_landing_delivery_versions")).toThrow(
      "immutable runtime delivery version",
    );
    expect(() =>
      DB.raw
        .prepare(
          "INSERT OR REPLACE INTO runtime_landing_delivery_versions(landing_id,delivery_version_id,payload_json) VALUES(?,?,?)",
        )
        .run("3", result.landingVersionId, "{}"),
    ).toThrow("Runtime delivery version conflict");
    expect(await loadLandingDeliveryVersion(DB, "3", result.landingVersionId)).toEqual(result);
  });

  it("keeps existing Flow immutable constraints effective for v2", async () => {
    const result = await saveFlowDeliveryVersion(DB, paired);
    expect(() => DB.raw.exec("UPDATE runtime_flow_versions SET payload_json='{}'")).toThrow(
      "immutable runtime version",
    );
    expect(() => DB.raw.exec("DELETE FROM runtime_flow_versions")).toThrow("immutable runtime version");
    expect(() =>
      DB.raw
        .prepare(
          "INSERT OR REPLACE INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json) VALUES(?,?,?,?)",
        )
        .run("2", result.flowVersionId, "revision-1", "{}"),
    ).toThrow("Runtime version conflict");
    expect(await loadFlowDeliveryVersion(DB, "2", result.flowVersionId)).toEqual(result);
  });

  it.each(
    (["landing", "flow"] as const).flatMap((kind) =>
      ["identity", "hash", "noncanonical", "json", "schema", ...(kind === "flow" ? ["revision"] : [])].map(
        (defect) => ({ kind, defect }),
      ),
    ),
  )("validates $kind row integrity independently: $defect", async ({ kind, defect }) => {
    const input = kind === "landing" ? redirect : paired;
    const rowId = defect === "identity" ? "99" : kind === "landing" ? "3" : "2";
    const version = defect === "hash" ? "b".repeat(64) : await hash(input);
    const json =
      defect === "json"
        ? "{broken"
        : defect === "schema"
          ? canonical({ ...input, v: 3 })
          : defect === "noncanonical"
            ? JSON.stringify(input)
            : canonical(input);
    if (kind === "landing") {
      DB.raw
        .prepare(
          "INSERT INTO runtime_landing_delivery_versions(landing_id,delivery_version_id,payload_json) VALUES(?,?,?)",
        )
        .run(rowId, version, json);
      await expect(loadLandingDeliveryVersion(DB, rowId, version)).rejects.toThrow(invalidMessage);
    } else {
      DB.raw
        .prepare(
          "INSERT INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json) VALUES(?,?,?,?)",
        )
        .run(rowId, version, defect === "revision" ? "different" : "revision-1", json);
      await expect(loadFlowDeliveryVersion(DB, rowId, version)).rejects.toThrow(invalidMessage);
    }
  });

  it.each(["", "../1", "x".repeat(129)])("rejects invalid requested identities before querying: %j", async (id) => {
    await expect(loadLandingDeliveryVersion(DB, id, "a".repeat(64))).rejects.toThrow(invalidMessage);
    await expect(loadFlowDeliveryVersion(DB, id, "a".repeat(64))).rejects.toThrow(invalidMessage);
  });

  it.each(["", "a", "A".repeat(64)])("rejects invalid requested hashes before querying: %j", async (version) => {
    await expect(loadLandingDeliveryVersion(DB, "3", version)).rejects.toThrow(invalidMessage);
    await expect(loadFlowDeliveryVersion(DB, "2", version)).rejects.toThrow(invalidMessage);
  });

  it.each(["landing", "flow"])("rejects unsuccessful %s D1 batches even if a row is returned", async (kind) => {
    vi.spyOn(DB, "batch").mockResolvedValueOnce([
      { success: false, results: [] },
      { success: true, results: [{}] },
    ]);
    await expect(
      kind === "landing" ? saveLandingDeliveryVersion(DB, local) : saveFlowDeliveryVersion(DB, paired),
    ).rejects.toThrow("Runtime delivery storage unavailable");
  });

  it.each(["landing", "flow"])(
    "refuses to publish %s versions when their read-after-write row is missing",
    async (kind) => {
      vi.spyOn(DB, "batch").mockResolvedValueOnce([
        { success: true, results: [] },
        { success: true, results: [] },
      ]);
      await expect(
        kind === "landing" ? saveLandingDeliveryVersion(DB, local) : saveFlowDeliveryVersion(DB, paired),
      ).rejects.toThrow("Runtime delivery version conflict");
    },
  );
});
