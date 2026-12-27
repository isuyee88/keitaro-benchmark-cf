import { describe, expect, it } from "vitest";
import { resolveCampaignIdByAlias } from "./campaign-alias";

function makeFakeDb(
  rows: Array<{ id: number; alias: string; state: string; domain_id?: string | null; hostname?: string | null }>,
) {
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      return {
        bind(...params: unknown[]) {
          args = params;
          return this;
        },
        async first() {
          const aliasArg = String(args[0] ?? "").toLowerCase();
          if (sql.includes("JOIN domains")) {
            const hostArg = String(args[1] ?? "").toLowerCase();
            const hit = rows.find(
              (r) =>
                r.state === "active" &&
                r.alias.trim().toLowerCase() === aliasArg &&
                (r.hostname ?? "").trim().toLowerCase() === hostArg,
            );
            return hit ? { id: hit.id } : null;
          }
          if (sql.includes("domain_id IS NULL")) {
            const hit = rows.find(
              (r) => r.state === "active" && !r.domain_id && r.alias.trim().toLowerCase() === aliasArg,
            );
            return hit ? { id: hit.id } : null;
          }
          const hit = rows.find((r) => r.state === "active" && r.alias.trim().toLowerCase() === aliasArg);
          return hit ? { id: hit.id } : null;
        },
      };
    },
  } as unknown as D1Database;
}

describe("src/lib/campaign-alias", () => {
  it("resolves host-bound campaign alias first, then unbound, then any active when fallback enabled", async () => {
    const db = makeFakeDb([
      { id: 10, alias: "Roborock-US", state: "active", domain_id: "1", hostname: "go.brand.com" },
      { id: 20, alias: "roborock-us", state: "active", domain_id: null },
      { id: 30, alias: "only-bound", state: "active", domain_id: "2", hostname: "other.com" },
    ]);

    expect(await resolveCampaignIdByAlias(db, "roborock-us", "go.brand.com")).toBe("10");
    expect(await resolveCampaignIdByAlias(db, "ROBOROCK-US", "p.isuyee.com")).toBe("20");
    expect(await resolveCampaignIdByAlias(db, "only-bound", "p.isuyee.com")).toBeNull();
    expect(await resolveCampaignIdByAlias(db, "only-bound", "p.isuyee.com", { allowAnyDomainFallback: true })).toBe(
      "30",
    );
  });

  it("ignores ct3 signed tokens and invalid aliases", async () => {
    const db = makeFakeDb([{ id: 1, alias: "ct3.fake", state: "active" }]);
    expect(await resolveCampaignIdByAlias(db, "ct3.fake", "p.isuyee.com")).toBeNull();
    expect(await resolveCampaignIdByAlias(db, "bad/alias", "p.isuyee.com")).toBeNull();
  });
});
