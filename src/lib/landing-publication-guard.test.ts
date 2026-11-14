import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  saveLandingPublicationSnapshot,
  landingPublicationGuard,
  combineLandingPublicationGuards,
  publicationContextReference,
  MAX_PUBLICATION_MANIFEST_BYTES,
  PUBLICATION_MANIFEST_CHUNK_BYTES,
} from "./landing-publication-guard";

describe("immutable Landing publication CAS snapshots", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    db = await createTestD1();
    db.raw.exec("INSERT INTO landings(id,name,html) VALUES(1,'Legacy','')");
  });
  afterEach(() => db.close());
  const row = () => db.raw.prepare("SELECT id,type,html,url,redirect_type FROM landings WHERE id=1").get();

  it.each(["", "<p>Legacy arbitrary links</p>", '"'.repeat(1_048_576)])(
    "pins legacy raw HTML without JSON escaping or an executable CTA claim (%#)",
    async (html) => {
      db.raw.prepare("UPDATE landings SET html=? WHERE id=1").run(html);
      const reference = await saveLandingPublicationSnapshot(db, row());
      const duplicate = await saveLandingPublicationSnapshot(db, row());
      expect(duplicate).toEqual(reference);
      expect(db.raw.prepare("SELECT COUNT(*) n FROM landing_publication_guard_snapshots").get().n).toBe(1);
      const guard = combineLandingPublicationGuards([
        landingPublicationGuard([reference]),
        landingPublicationGuard([duplicate]),
      ]);
      expect(guard.references).toHaveLength(1);
      expect(guard.params).toHaveLength(1);
      expect(new TextEncoder().encode(String(guard.params[0])).length).toBeLessThan(256);
      expect(db.raw.prepare(`SELECT ${guard.sql} valid`).get(...guard.params).valid).toBe(1);
      expect(db.raw.prepare("SELECT COUNT(*) n FROM runtime_landing_versions").get().n).toBe(0);
      db.raw.prepare("UPDATE landings SET html=? WHERE id=1").run(html + "changed");
      expect(db.raw.prepare(`SELECT ${guard.sql} valid`).get(...guard.params).valid).toBe(0);
    },
  );

  it("forbids conflicting INSERT OR REPLACE, UPDATE and DELETE of a captured snapshot", async () => {
    const reference = await saveLandingPublicationSnapshot(db, row());
    if (reference.kind !== "landing") throw new Error("Expected Landing reference");
    const saved = db.raw.prepare("SELECT * FROM landing_publication_guard_snapshots").get();
    expect(() => db.raw.exec("UPDATE landing_publication_guard_snapshots SET html='changed'")).toThrow(/immutable/);
    expect(() => db.raw.exec("DELETE FROM landing_publication_guard_snapshots")).toThrow(/immutable/);
    expect(() =>
      db.raw
        .prepare(
          "INSERT OR REPLACE INTO landing_publication_guard_snapshots(landing_id,snapshot_hash,metadata_json,html) VALUES(?,?,?,?)",
        )
        .run(reference.id, reference.hash, saved.metadata_json, "changed"),
    ).toThrow(/snapshot conflict/);
    expect(db.raw.prepare("SELECT html FROM landing_publication_guard_snapshots").get().html).toBe("");
  });

  it("retains conflicting reads of the same Landing so merging cannot conceal a race", async () => {
    const before = await saveLandingPublicationSnapshot(db, row());
    db.raw.exec("UPDATE landings SET html='new raw bytes' WHERE id=1");
    const after = await saveLandingPublicationSnapshot(db, row());
    const guard = combineLandingPublicationGuards([
      landingPublicationGuard([before]),
      landingPublicationGuard([after]),
    ]);
    expect(guard.references).toHaveLength(2);
    expect(db.raw.prepare(`SELECT ${guard.sql} valid`).get(...guard.params).valid).toBe(0);
  });

  it("chunks large dependency graphs and rejects an excessive graph before it can reach D1", () => {
    const references = Array.from({ length: 3000 }, (_value, index) =>
      publicationContextReference("campaign", String(index), [index, "x".repeat(100), null]),
    );
    const guard = landingPublicationGuard(references);
    expect(guard.params.length).toBeGreaterThan(1);
    expect(guard.params.length).toBeLessThan(10);
    for (const parameter of guard.params)
      expect(new TextEncoder().encode(String(parameter)).length).toBeLessThanOrEqual(PUBLICATION_MANIFEST_CHUNK_BYTES);
    expect(() =>
      landingPublicationGuard([
        publicationContextReference("campaign", "large", ["x".repeat(PUBLICATION_MANIFEST_CHUNK_BYTES)]),
      ]),
    ).toThrow(/chunk boundary/);
    expect(() =>
      landingPublicationGuard(
        Array.from({ length: Math.ceil(MAX_PUBLICATION_MANIFEST_BYTES / 100) }, (_value, index) =>
          publicationContextReference("campaign", String(index), [index, "x".repeat(100), null]),
        ),
      ),
    ).toThrow(/manifest exceeds one MiB/);
  });
});
