import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeProgressionEvent, writeProgressionEvent } from "./progression-ae";
import { enableProgressionCapture, readTrustedCapture, registerVerifiedCaptureDeployment } from "./progression-capture";
import { saveFlowDeliveryVersion, saveLandingDeliveryVersion } from "./runtime-delivery-versions";
import { createTestD1 } from "./testing/sqlite-d1";

const revision = "55555555-5555-4555-8555-555555555555";
const versionId = "11111111-1111-4111-8111-111111111111";
const deploymentId = "22222222-2222-4222-8222-222222222222";
const generation = "business:33333333-3333-4333-8333-333333333333";
const tag = `gh-${"a".repeat(40)}`;
const message = "verified Landing delivery v2 capture release";
const scope = { campaignId: "1", flowId: "2" };
const localHtml = '<a href="{offer}">Continue</a>';
const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const db of databases.splice(0)) db.close();
});

const landing = {
  schema: "progression.v1",
  kind: "landing_view",
  eventId: "63bbce50-868b-4a2b-b02f-a44b9ddedbd0",
  clickId: "8f531ca2-cb2a-49d1-a56b-b22e0c4032f5",
  campaignId: "1",
  flowId: "2",
  landingId: "3",
  actualOfferId: "",
  sourceId: "",
  occurredAt: "2026-11-14T00:00:00.000Z",
  flowSchemaRevision: revision,
  selectionStage: "before",
  captureGeneration: generation,
  responseKind: "html",
  country: "US",
  device: "desktop",
  os: "Windows",
  browser: "Chrome",
  fromLanding: false,
};

describe("Landing Redirect progression is a Landing observation, not an Offer visit", () => {
  it.each(["http302", "meta", "js"])("preserves physical %s responses and both selection stages", (responseKind) => {
    for (const selectionStage of ["before", "after"]) {
      const input = Object.freeze({ ...landing, responseKind, selectionStage });
      const point = encodeProgressionEvent(input);
      expect(point.blobs?.[1]).toBe("landing_view");
      expect(point.blobs?.[3]).toBe(landing.clickId);
      expect(point.blobs?.[5]).toBe("3");
      expect(point.blobs?.[6]).toBe("");
      expect(point.blobs?.[10]).toBe(selectionStage);
      expect(point.blobs?.[12]).toBe(responseKind);
      expect(point.doubles).toEqual([1, 0]);
      expect(input).toEqual({ ...landing, responseKind, selectionStage });
    }
  });

  it.each(["http302", "meta", "js"])(
    "rejects Offer attribution or from-Landing flags on %s Landing",
    (responseKind) => {
      const writeDataPoint = vi.fn();
      for (const change of [{ actualOfferId: "4" }, { fromLanding: true }, { landingId: "" }]) {
        expect(() =>
          writeProgressionEvent({ writeDataPoint } as never, { ...landing, responseKind, ...change }),
        ).toThrow("invalid progression event");
      }
      expect(writeDataPoint).not.toHaveBeenCalled();
    },
  );

  it.each(["http301", "double_meta", "without_referrer"])(
    "does not invent physical Landing response %s",
    (responseKind) => {
      expect(() => encodeProgressionEvent({ ...landing, responseKind })).toThrow("invalid progression event");
    },
  );
});

function proof() {
  return {
    deployment: { id: deploymentId, versions: [{ version_id: versionId, percentage: 100 }] },
    version: { id: versionId, annotations: { "workers/tag": tag, "workers/message": message } },
    expectedTag: tag,
    expectedMessage: message,
    health: { status: "ok", environment: "prod", db: "1.0", cloudflareVersion: { id: versionId, tag } },
  };
}

async function fixture(offerSelection: "before_click" | "after_click" = "before_click") {
  const DB = await createTestD1();
  databases.push(DB);
  DB.exec(`INSERT INTO campaigns(id,name,default_offer_id) VALUES(1,'Paired capture','4'),(9,'Other','4');
    INSERT INTO landings(id,name,html) VALUES(3,'Controlled Landing','${localHtml}');
    INSERT INTO offers(id,name,url) VALUES(4,'Offer','https://offer.example/');
    INSERT INTO flows(id,campaign_id,name,landing_offer_mode,schema_revision,offer_selection)
      VALUES(2,'1','Paired v2','paired','${revision}','${offerSelection}');
    INSERT INTO flow_schema_rows(id,flow_id,landing_id,offer_id,weight,position) VALUES(5,2,'3','4',100,0);
    INSERT INTO app_settings(key,value) VALUES('privacy','{"allowCollectingData":true}');`);
  const primary = { prepare: (sql: string) => DB.prepare(sql), batch: DB.batch };
  const env = {
    DB: { ...DB, withSession: vi.fn(() => primary) },
    ENVIRONMENT: "prod",
    CF_VERSION_METADATA: { id: versionId, tag, timestamp: "2026-11-14T00:00:00.000Z" },
  };
  expect(await registerVerifiedCaptureDeployment(env as never, proof())).toEqual({ ok: true });
  const landingVersion = await saveLandingDeliveryVersion(DB, {
    v: 2,
    landingId: "3",
    delivery: { kind: "local", html: localHtml, cta: { kind: "anchor_href", placeholder: "{offer}" } },
  });
  const input = {
    v: 2 as const,
    mode: "paired" as const,
    campaignId: "1",
    flowId: "2",
    schemaRevision: revision,
    offerSelection,
    pairs: [
      {
        rowId: "row:0",
        landingId: "3",
        landingVersionId: landingVersion.landingVersionId,
        offerId: "4",
        weight: 100,
        position: 0,
      },
    ],
  };
  return { DB, env, input };
}

function seedEpoch(DB: Awaited<ReturnType<typeof createTestD1>>) {
  DB.raw
    .prepare(
      `INSERT INTO progression_capture_epochs(generation,resource_role,campaign_id,flow_id,deployment_id)
    VALUES(?,'production','1','2',?)`,
    )
    .run(generation, deploymentId);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function digest(value: string): Promise<string> {
  const result = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(result)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("paired capture needs an authenticated current v2 publication", () => {
  it.each(["before_click", "after_click"] as const)("admits a current v2 paired %s publication", async (selection) => {
    const { DB, env, input } = await fixture(selection);
    await saveFlowDeliveryVersion(DB, input);
    expect(await enableProgressionCapture(env as never, scope)).toEqual({ ok: true });
    expect(await readTrustedCapture(env as never, { ...scope, schemaRevision: revision })).toMatchObject({
      evidence: `deployment:${deploymentId}`,
    });
  });

  it("recognizes an already admitted current paired v2 epoch without widening legacy paired eligibility", async () => {
    const { DB, env, input } = await fixture();
    await saveFlowDeliveryVersion(DB, input);
    seedEpoch(DB);
    expect(await readTrustedCapture(env as never, scope)).toMatchObject({ generation });
  });

  it("rejects a valid Flow hash referencing a forged Landing hash even when current HTML matches", async () => {
    const { DB, env, input } = await fixture();
    const forgedId = "0".repeat(64);
    const metadata = canonical({
      v: 2,
      landingId: "3",
      delivery: { kind: "local", cta: { kind: "anchor_href", placeholder: "{offer}" } },
    });
    DB.raw
      .prepare(
        "INSERT INTO runtime_landing_delivery_versions(landing_id,delivery_version_id,payload_json,html) VALUES(?,?,?,?)",
      )
      .run("3", forgedId, metadata, localHtml);
    await saveFlowDeliveryVersion(DB, {
      ...input,
      pairs: input.pairs.map((pair) => ({ ...pair, landingVersionId: forgedId })),
    });
    expect(await enableProgressionCapture(env as never, scope)).toEqual({ ok: false, code: "capture_unavailable" });
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs").get().n).toBe(0);
    seedEpoch(DB);
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
  });

  it("shares one trusted-read deadline across primary lookup and publication authentication", async () => {
    const { DB, env, input } = await fixture();
    await saveFlowDeliveryVersion(DB, input);
    seedEpoch(DB);
    const prepare = DB.prepare;
    const stalledPublication = vi.fn(() => new Promise(() => {}));
    vi.spyOn(DB, "prepare").mockImplementation((sql: unknown) => {
      if (typeof sql !== "string") throw new Error("Expected SQL text");
      if (sql.startsWith("SELECT flow_id,flow_version_id"))
        return { bind: () => ({ first: stalledPublication }) } as never;
      if (sql.includes("FROM progression_capture_epochs e JOIN"))
        return {
          bind: (...bindings: unknown[]) => ({
            first: async () => {
              await new Promise((resolve) => setTimeout(resolve, 700));
              return prepare(sql)
                .bind(...bindings)
                .first();
            },
          }),
        } as never;
      return prepare(sql);
    });
    vi.useFakeTimers();
    try {
      const read = readTrustedCapture(env as never, scope);
      await vi.advanceTimersByTimeAsync(999);
      expect(stalledPublication).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2);
      expect(await read).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not return capture revoked while authenticating a paired publication", async () => {
    const { DB, env, input } = await fixture();
    await saveFlowDeliveryVersion(DB, input);
    seedEpoch(DB);
    const prepare = DB.prepare;
    let changed = false;
    vi.spyOn(DB, "prepare").mockImplementation((sql: unknown) => {
      if (typeof sql !== "string") throw new Error("Expected SQL text");
      if (!changed && sql.startsWith("SELECT flow_id,flow_version_id")) {
        changed = true;
        DB.exec("UPDATE flow_schema_rows SET weight=99 WHERE id=5");
      }
      return prepare(sql);
    });
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
    expect(changed).toBe(true);
    expect(DB.raw.prepare("SELECT disabled_at FROM progression_capture_epochs").get().disabled_at).not.toBeNull();
  });

  it.each([
    "missing",
    "legacy",
    "unknown",
    "string_version",
    "wrong_mode",
    "wrong_campaign",
    "wrong_flow",
    "wrong_revision",
    "wrong_hash",
  ])("rejects %s history at both enable and trusted-read boundaries", async (defect) => {
    const { DB, env, input } = await fixture();
    if (defect !== "missing") {
      const payload =
        defect === "legacy"
          ? { ...input, v: 1 }
          : defect === "unknown"
            ? { ...input, v: 3 }
            : defect === "string_version"
              ? { ...input, v: "2" }
              : defect === "wrong_mode"
                ? {
                    v: 2,
                    campaignId: "1",
                    flowId: "2",
                    schemaRevision: revision,
                    offerSelection: input.offerSelection,
                    mode: "independent",
                    landingPool: [
                      { landingId: "3", landingVersionId: input.pairs[0].landingVersionId, weight: 100, position: 0 },
                    ],
                    offerPool: [{ offerId: "4", weight: 100, position: 0 }],
                  }
                : defect === "wrong_campaign"
                  ? { ...input, campaignId: "9" }
                  : defect === "wrong_flow"
                    ? { ...input, flowId: "9" }
                    : defect === "wrong_revision"
                      ? { ...input, schemaRevision: deploymentId }
                      : input;
      const json = canonical(payload);
      const versionHash = defect === "wrong_hash" ? "a".repeat(64) : await digest(json);
      DB.raw
        .prepare(
          "INSERT INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json) VALUES(?,?,?,?)",
        )
        .run("2", versionHash, payload.schemaRevision, json);
    }
    expect(await enableProgressionCapture(env as never, scope)).toEqual({ ok: false, code: "capture_unavailable" });
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs").get().n).toBe(0);
    seedEpoch(DB);
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
  });

  it.each([
    "UPDATE flow_schema_rows SET weight=99 WHERE id=5",
    "UPDATE flow_schema_rows SET offer_id='99' WHERE id=5",
    "UPDATE landings SET html='<p>changed</p>' WHERE id=3",
    "UPDATE landings SET type='redirect',url='https://landing.example/' WHERE id=3",
  ])("rejects history that no longer matches the current routing graph: %s", async (sql) => {
    const { DB, env, input } = await fixture();
    await saveFlowDeliveryVersion(DB, input);
    DB.exec(sql);
    expect(await enableProgressionCapture(env as never, scope)).toMatchObject({ ok: false });
    seedEpoch(DB);
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
  });

  it("rechecks exact current publication in the enabling INSERT after preflight validation", async () => {
    const { DB, env, input } = await fixture();
    await saveFlowDeliveryVersion(DB, input);
    const prepare = DB.prepare;
    let changed = false;
    vi.spyOn(DB, "prepare").mockImplementation((sql: unknown) => {
      if (typeof sql !== "string") throw new Error("Expected SQL text");
      if (!changed && /INSERT INTO progression_capture_epochs/i.test(sql)) {
        changed = true;
        DB.exec("UPDATE flow_schema_rows SET weight=99 WHERE id=5");
      }
      return prepare(sql);
    });
    expect(await enableProgressionCapture(env as never, scope)).toMatchObject({ ok: false });
    expect(changed).toBe(true);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs").get().n).toBe(0);
  });

  it.each([
    [
      "UPDATE flows SET landing_offer_mode='independent' WHERE id=2",
      "UPDATE flows SET landing_offer_mode='paired' WHERE id=2",
    ],
    ["UPDATE flow_schema_rows SET weight=99 WHERE id=5", "UPDATE flow_schema_rows SET weight=100 WHERE id=5"],
    ["UPDATE landings SET html='<p>changed</p>' WHERE id=3", `UPDATE landings SET html='${localHtml}' WHERE id=3`],
  ])("permanently closes coverage when publication eligibility changes: %s", async (change, restore) => {
    const { DB, env, input } = await fixture();
    await saveFlowDeliveryVersion(DB, input);
    seedEpoch(DB);
    DB.exec(change);
    expect(DB.raw.prepare("SELECT disabled_at FROM progression_capture_epochs").get().disabled_at).not.toBeNull();
    DB.exec(restore);
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
    expect(await enableProgressionCapture(env as never, scope)).toEqual({ ok: true });
    expect((await readTrustedCapture(env as never, scope))?.generation).not.toBe(generation);
  });
});
