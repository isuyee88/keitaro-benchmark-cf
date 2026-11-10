import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  loadFlowRuntimeVersion,
  loadLandingRuntimeVersion,
  saveFlowRuntimeVersion,
  saveLandingRuntimeVersion,
  type FlowRuntimeVersion,
} from "./runtime-versions";

// @ts-expect-error Node-only migration fixture; production code never imports fs.
const { readFileSync } = await import("node:fs");

const html = '<!doctype html><h1>原始 &amp; HTML</h1><a href="{offer}" class="cta">Go</a>';
const flow: FlowRuntimeVersion = {
  v: 1,
  campaignId: "1",
  flowId: "2",
  schemaRevision: "revision-1",
  offerSelection: "before_click",
  landingPool: [{ landingId: "3", landingVersionId: "a".repeat(64), weight: 100, position: 0 }],
  offerPool: [{ offerId: "4", weight: 100, position: 0 }],
};

describe("immutable LP content and Flow schema versions", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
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
  ])("accepts explicit href placeholders without rewriting markup: %s", async (text) => {
    expect((await saveLandingRuntimeVersion(DB, { landingId: "3", html: text }))!.html).toBe(text);
  });

  it("CAS inserts a single schema snapshot, preserving one revision across idempotent re-publication", async () => {
    const input = structuredClone(flow);
    expect(await saveFlowRuntimeVersion(DB, input)).toEqual(flow);
    expect(await saveFlowRuntimeVersion(DB, { ...input, offerPool: [...input.offerPool] })).toEqual(flow);
    expect(input).toEqual(flow);
    expect(await loadFlowRuntimeVersion(DB, "2", "revision-1")).toEqual(flow);
    expect(await loadFlowRuntimeVersion(DB, "99", "revision-1")).toBeNull();
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_flow_versions").get().n).toBe(1);
  });

  it("refuses same Flow/revision with different semantics instead of overwriting existing capabilities", async () => {
    await saveFlowRuntimeVersion(DB, flow);
    await expect(saveFlowRuntimeVersion(DB, { ...flow, offerSelection: "after_click" })).rejects.toThrow(
      "Runtime version conflict",
    );
    expect(await loadFlowRuntimeVersion(DB, "2", "revision-1")).toEqual(flow);
    const changed = { ...flow, schemaRevision: "revision-2", offerSelection: "after_click" as const };
    expect(await saveFlowRuntimeVersion(DB, changed)).toEqual(changed);
    expect(await saveFlowRuntimeVersion(DB, { ...flow, flowId: "5" })).toEqual({ ...flow, flowId: "5" });
  });

  it("keeps the first concurrent writer and rejects its conflicting rival", async () => {
    const outcomes = await Promise.allSettled([
      saveFlowRuntimeVersion(DB, flow),
      saveFlowRuntimeVersion(DB, { ...flow, offerPool: [{ offerId: "6", weight: 100, position: 0 }] }),
    ]);
    expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((r) => r.status === "rejected")).toHaveLength(1);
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
    await expect(saveFlowRuntimeVersion(DB, input as FlowRuntimeVersion)).rejects.toThrow("Invalid runtime version");
    expect(DB.raw.prepare("SELECT COUNT(*) n FROM runtime_flow_versions").get().n).toBe(0);
  });

  it("supports explicit zero weights and empty pools as immutable drafts", async () => {
    const zero = { ...flow, offerPool: [{ offerId: "4", weight: 0, position: 0 }] };
    expect(await saveFlowRuntimeVersion(DB, zero)).toEqual(zero);
    const empty = { ...flow, schemaRevision: "empty", landingPool: [], offerPool: [] };
    expect(await saveFlowRuntimeVersion(DB, empty)).toEqual(empty);
  });

  it("validates every read key and fails closed on corrupt stored payloads", async () => {
    await expect(loadFlowRuntimeVersion(DB, "", "rev")).rejects.toThrow("Invalid runtime version");
    await expect(loadLandingRuntimeVersion(DB, "3", "bad-hash")).rejects.toThrow("Invalid runtime version");
    DB.raw
      .prepare("INSERT INTO runtime_flow_versions(flow_id,schema_revision,content_hash,payload_json) VALUES (?,?,?,?)")
      .run("2", "corrupt", "a".repeat(64), "{}");
    await expect(loadFlowRuntimeVersion(DB, "2", "corrupt")).rejects.toThrow("Invalid runtime version");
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
      "INSERT INTO runtime_flow_versions(flow_id,schema_revision,content_hash,payload_json) VALUES (?,?,?,?)",
    );
    insert.run("2", "bad-json", "a".repeat(64), "{");
    insert.run("2", "other-revision", "a".repeat(64), JSON.stringify(flow));
    insert.run("3", "revision-1", "a".repeat(64), JSON.stringify(flow));
    insert.run("2", "revision-1", "a".repeat(64), JSON.stringify(flow));
    for (const [flowId, revision] of [
      ["2", "bad-json"],
      ["2", "other-revision"],
      ["3", "revision-1"],
      ["2", "revision-1"],
    ]) {
      await expect(loadFlowRuntimeVersion(DB, flowId, revision)).rejects.toThrow("Invalid runtime version");
    }
  });

  it("does not hide D1 transport or write failures as an absent version", async () => {
    const broken = {
      prepare: vi.fn(() => {
        throw new Error("D1 unavailable");
      }),
    } as unknown as D1Database;
    await expect(saveFlowRuntimeVersion(broken, flow)).rejects.toThrow("D1 unavailable");
    await expect(loadFlowRuntimeVersion(broken, "2", "rev")).rejects.toThrow("D1 unavailable");
    await expect(saveLandingRuntimeVersion(broken, { landingId: "3", html })).rejects.toThrow("D1 unavailable");
    await expect(loadLandingRuntimeVersion(broken, "3", "a".repeat(64))).rejects.toThrow("D1 unavailable");
  });
});
