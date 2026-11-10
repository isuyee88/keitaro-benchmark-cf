import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  loadFlowRuntimeVersion,
  loadLandingRuntimeVersion,
  saveFlowRuntimeVersion,
  saveLandingRuntimeVersion,
  type FlowRuntimeVersionInput,
} from "./runtime-versions";

// @ts-expect-error Node-only migration fixture; production code never imports fs.
const { readFileSync } = await import("node:fs");

const html = '<!doctype html><h1>原始 &amp; HTML</h1><a href="{offer}" class="cta">Go</a>';
const flow: FlowRuntimeVersionInput = {
  v: 1,
  campaignId: "1",
  flowId: "2",
  schemaRevision: "revision-1",
  offerSelection: "before_click",
  landingPool: [{ landingId: "3", landingVersionId: "a".repeat(64), weight: 100, position: 0 }],
  offerPool: [{ offerId: "4", weight: 100, position: 0 }],
};

async function versionOf(input: FlowRuntimeVersionInput) {
  function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object")
      return `{${Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
        .join(",")}}`;
    return JSON.stringify(value);
  }
  const flowVersionId = [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(input)))),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return { ...input, flowVersionId };
}

describe("immutable LP content and Flow schema versions", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    if (!DB.raw.prepare("SELECT name FROM sqlite_master WHERE name='runtime_flow_versions'").get())
      DB.exec(readFileSync("migrations/0042_runtime_versions.sql", "utf8"));
  });
  afterEach(() => DB?.close());

  it("stores exact original HTML under its UTF8 content hash and roundtrips only controlled CTA metadata", async () => {
    const version = await saveLandingRuntimeVersion(DB, { landingId: "3", html });
    expect(version).toMatchObject({ v: 1, landingId: "3", html, cta: { kind: "anchor_href", placeholder: "{offer}" } });
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html)))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    expect(version!.contentHash).toBe(hash);
    expect(await loadLandingRuntimeVersion(DB, "3", hash)).toEqual(version);
    expect(await loadLandingRuntimeVersion(DB, "99", hash)).toBeNull();
    expect(await saveLandingRuntimeVersion(DB, { landingId: "3", html })).toEqual(version);
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_landing_versions").get().n).toBe(1);
  });

  it("preserves older content and scopes the same content to its Landing identity", async () => {
    const original = await saveLandingRuntimeVersion(DB, { landingId: "3", html });
    const newer = await saveLandingRuntimeVersion(DB, { landingId: "3", html: `${html}\n` });
    const other = await saveLandingRuntimeVersion(DB, { landingId: "5", html });
    expect(original!.contentHash).not.toBe(newer!.contentHash);
    expect(other!.contentHash).toBe(original!.contentHash);
    expect(await loadLandingRuntimeVersion(DB, "3", original!.contentHash)).toEqual(original);
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_landing_versions").get().n).toBe(3);
  });

  it.each([
    "<h1>No CTA</h1>",
    "<script>const example = '<a href=\"{offer}\">';</script>",
    '<!-- <a href="{offer}"> -->',
    "<style>.example:after{content:'<a href=\"{offer}\">'}</style>",
    '<textarea><a href="{offer}"></textarea>',
    '<a title=\'href="{offer}"\' href="https://example.com">wrong attribute</a>',
    '<div href="{offer}">wrong element</div>',
    '<a href="https://example.com/{offer}">partial</a>',
    '<a href="https://example.com" href="{offer}">duplicate href</a>',
    '<a href="{offer}" href="https://example.com">ambiguous href</a>',
    "<!DOCTYPE html PUBLIC '<a href=\"{offer}\">'>",
    '<noscript><a href="{offer}"></noscript>',
    '<select><option><a href="{offer}"></option></select>',
    '<template><a href="{offer}">CTA</a></template>',
    '<frameset><a href="{offer}">CTA</a></frameset>',
    "",
    "plain text",
    "<!-- unterminated",
    '<script>unterminated <a href="{offer}">',
    '<script>text</script <a href="{offer}">',
    '<plaintext><a href="{offer}">',
    '<a href="{offer}',
    "<a href={offer}",
    "<!DOCTYPE html",
    "</unterminated",
  ])("does not treat non-CTA HTML as an independent Landing: %s", async (text) => {
    expect(await saveLandingRuntimeVersion(DB, { landingId: "3", html: text })).toBeNull();
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_landing_versions").get().n).toBe(0);
  });

  it.each([
    "<A HREF='{offer}'>upper</A>",
    '<a data-x=">" href="{offer}">quoted angle</a>',
    "<a\n href = {offer}>unquoted</a>",
    '<script src="x"></script><a href="{offer}">real</a>',
    '<div><span>text</span></div><a href="{offer}">real</a>',
    '<img src="x"><a href="{offer}">real</a>',
    'literal < 3 <a disabled =odd href="{offer}">real</a>',
    '<!DOCTYPE html><a href="{offer}">real</a>',
    '<template><a href="{offer}">inert</a></template><a href="{offer}">real</a>',
  ])("accepts explicit href placeholders without rewriting markup: %s", async (text) => {
    expect((await saveLandingRuntimeVersion(DB, { landingId: "3", html: text }))!.html).toBe(text);
  });

  it("CAS inserts a single schema snapshot, preserving one revision across idempotent re-publication", async () => {
    const input = structuredClone(flow);
    const version = await versionOf(flow);
    expect(await saveFlowRuntimeVersion(DB, input)).toEqual(version);
    expect(await saveFlowRuntimeVersion(DB, { ...input, offerPool: [...input.offerPool] })).toEqual(version);
    expect(input).toEqual(flow);
    expect(await loadFlowRuntimeVersion(DB, "2", version.flowVersionId)).toEqual(version);
    expect(await loadFlowRuntimeVersion(DB, "99", version.flowVersionId)).toBeNull();
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_flow_versions").get().n).toBe(1);
  });

  it("keeps old and new Landing content snapshots with the same Flow schema revision", async () => {
    const originalLanding = await saveLandingRuntimeVersion(DB, { landingId: "3", html });
    const updatedLanding = await saveLandingRuntimeVersion(DB, { landingId: "3", html: `${html}<p>updated</p>` });
    const originalInput = {
      ...flow,
      landingPool: [{ ...flow.landingPool[0], landingVersionId: originalLanding!.contentHash }],
    };
    const updatedInput = {
      ...flow,
      landingPool: [{ ...flow.landingPool[0], landingVersionId: updatedLanding!.contentHash }],
    };
    const original = await saveFlowRuntimeVersion(DB, originalInput);
    const updated = await saveFlowRuntimeVersion(DB, updatedInput);
    expect(original.schemaRevision).toBe(updated.schemaRevision);
    expect(original.flowVersionId).not.toBe(updated.flowVersionId);
    expect(await loadFlowRuntimeVersion(DB, "2", original.flowVersionId)).toEqual(original);
    expect(await loadFlowRuntimeVersion(DB, "2", updated.flowVersionId)).toEqual(updated);
    expect(await loadLandingRuntimeVersion(DB, "3", original.landingPool[0].landingVersionId)).toEqual(originalLanding);
    expect(await loadLandingRuntimeVersion(DB, "3", updated.landingPool[0].landingVersionId)).toEqual(updatedLanding);
  });

  it("coalesces concurrent identical writes and preserves separate content hashes", async () => {
    const outcomes = await Promise.all([
      saveFlowRuntimeVersion(DB, flow),
      saveFlowRuntimeVersion(DB, flow),
      saveFlowRuntimeVersion(DB, { ...flow, offerPool: [{ offerId: "6", weight: 100, position: 0 }] }),
    ]);
    expect(outcomes[0]).toEqual(outcomes[1]);
    expect(outcomes[0].flowVersionId).not.toBe(outcomes[2].flowVersionId);
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_flow_versions").get().n).toBe(2);
  });

  it("uses database constraints to prevent rewriting or deleting immutable historical payloads", async () => {
    await saveFlowRuntimeVersion(DB, flow);
    const landing = await saveLandingRuntimeVersion(DB, { landingId: "3", html });
    expect(() => DB.raw.exec("UPDATE runtime_flow_versions SET payload_json='{}'")).toThrow(
      "immutable runtime version",
    );
    expect(() => DB.raw.exec("UPDATE runtime_landing_versions SET html='changed'")).toThrow(
      "immutable runtime version",
    );
    expect(() => DB.raw.exec("DELETE FROM runtime_flow_versions")).toThrow("immutable runtime version");
    expect(() => DB.raw.exec("DELETE FROM runtime_landing_versions")).toThrow("immutable runtime version");
    expect(await loadLandingRuntimeVersion(DB, "3", landing!.contentHash)).toEqual(landing);
  });

  it("also rejects SQL REPLACE writers that would bypass ordinary UPDATE guards", async () => {
    const version = await saveFlowRuntimeVersion(DB, flow);
    const landing = await saveLandingRuntimeVersion(DB, { landingId: "3", html });
    expect(() =>
      DB.raw
        .prepare(
          "INSERT OR REPLACE INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json) VALUES (?,?,?,?)",
        )
        .run("2", version.flowVersionId, "revision-1", "{}"),
    ).toThrow("Runtime version conflict");
    expect(() =>
      DB.raw
        .prepare(
          "INSERT OR REPLACE INTO runtime_landing_versions(landing_id,content_hash,html,cta_json) VALUES (?,?,?,?)",
        )
        .run("3", landing!.contentHash, "changed", "{}"),
    ).toThrow("Runtime version conflict");
    expect(await loadFlowRuntimeVersion(DB, "2", version.flowVersionId)).toEqual(version);
    expect(await loadLandingRuntimeVersion(DB, "3", landing!.contentHash)).toEqual(landing);
  });

  it.each([
    { ...flow, name: "unversioned metadata" },
    { ...flow, state: "active" },
    { ...flow, runtimeRevision: "volatile" },
    { ...flow, offerPool: [{ offerId: "4", weight: -1, position: 0 }] },
    { ...flow, offerPool: [{ offerId: "4", weight: 0.5, position: 0 }] },
    { ...flow, landingPool: [{ ...flow.landingPool[0], landingVersionId: "not-a-hash" }] },
    { ...flow, landingPool: [flow.landingPool[0], flow.landingPool[0]] },
    { ...flow, offerPool: [flow.offerPool[0], flow.offerPool[0]] },
    { ...flow, flowId: "" },
    { ...flow, offerPool: Array.from({ length: 51 }, (_, i) => ({ offerId: String(i + 1), weight: 1, position: i })) },
  ])("refuses malformed or non-runtime snapshot data", async (input) => {
    await expect(saveFlowRuntimeVersion(DB, input as FlowRuntimeVersionInput)).rejects.toThrow(
      "Invalid runtime version",
    );
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_flow_versions").get().n).toBe(0);
  });

  it("supports explicit zero weights and empty pools as immutable drafts", async () => {
    const zero = { ...flow, offerPool: [{ offerId: "4", weight: 0, position: 0 }] };
    expect(await saveFlowRuntimeVersion(DB, zero)).toEqual(await versionOf(zero));
    const empty = { ...flow, schemaRevision: "empty", landingPool: [], offerPool: [] };
    expect(await saveFlowRuntimeVersion(DB, empty)).toEqual(await versionOf(empty));
  });

  it("validates every read key and fails closed on corrupt stored payloads", async () => {
    await expect(loadFlowRuntimeVersion(DB, "", "rev")).rejects.toThrow("Invalid runtime version");
    await expect(loadLandingRuntimeVersion(DB, "3", "bad-hash")).rejects.toThrow("Invalid runtime version");
    DB.raw
      .prepare(
        "INSERT INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json) VALUES (?,?,?,?)",
      )
      .run("2", "a".repeat(64), "corrupt", "{}");
    await expect(loadFlowRuntimeVersion(DB, "2", "a".repeat(64))).rejects.toThrow("Invalid runtime version");
  });

  it.each([
    { landingId: "", html },
    { landingId: "3", html: "汉".repeat(350_000) },
    { landingId: "3", html: null },
  ])("rejects invalid or byte-oversized Landing versions before writing", async (input) => {
    await expect(saveLandingRuntimeVersion(DB, input as { landingId: string; html: string })).rejects.toThrow(
      "Invalid runtime version",
    );
  });

  it("rejects corrupt existing Landing metadata, content/hash disagreement and CAS payload mismatches", async () => {
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html)))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const insert = DB.raw.prepare(
      "INSERT INTO runtime_landing_versions(landing_id,content_hash,html,cta_json) VALUES (?,?,?,?)",
    );
    insert.run("bad-json", hash, html, "{");
    insert.run("bad-meta", hash, html, '{"kind":"script"}');
    insert.run("bad-hash", "b".repeat(64), html, '{"kind":"anchor_href","placeholder":"{offer}"}');
    insert.run("3", hash, html, '{"kind":"script"}');
    await expect(loadLandingRuntimeVersion(DB, "bad-json", hash)).rejects.toThrow("Invalid runtime version");
    await expect(loadLandingRuntimeVersion(DB, "bad-meta", hash)).rejects.toThrow("Invalid runtime version");
    await expect(loadLandingRuntimeVersion(DB, "bad-hash", "b".repeat(64))).rejects.toThrow("Invalid runtime version");
    await expect(saveLandingRuntimeVersion(DB, { landingId: "3", html })).rejects.toThrow("Runtime version conflict");
  });

  it("rejects a valid-looking Flow payload stored under another identity or hash", async () => {
    const insert = DB.raw.prepare(
      "INSERT INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json) VALUES (?,?,?,?)",
    );
    insert.run("2", "a".repeat(64), "bad-json", "{");
    insert.run("2", "b".repeat(64), "other-revision", JSON.stringify(flow));
    insert.run("3", "c".repeat(64), "revision-1", JSON.stringify(flow));
    insert.run("2", "d".repeat(64), "revision-1", JSON.stringify(flow));
    for (const [flowId, version] of [
      ["2", "a".repeat(64)],
      ["2", "b".repeat(64)],
      ["3", "c".repeat(64)],
      ["2", "d".repeat(64)],
    ]) {
      await expect(loadFlowRuntimeVersion(DB, flowId, version)).rejects.toThrow("Invalid runtime version");
    }
  });

  it("does not hide D1 transport or write failures as an absent version", async () => {
    const broken = {
      prepare: vi.fn(() => {
        throw new Error("D1 unavailable");
      }),
    } as unknown as D1Database;
    await expect(saveFlowRuntimeVersion(broken, flow)).rejects.toThrow("D1 unavailable");
    await expect(loadFlowRuntimeVersion(broken, "2", "a".repeat(64))).rejects.toThrow("D1 unavailable");
    await expect(saveLandingRuntimeVersion(broken, { landingId: "3", html })).rejects.toThrow("D1 unavailable");
    await expect(loadLandingRuntimeVersion(broken, "3", "a".repeat(64))).rejects.toThrow("D1 unavailable");
  });
});
