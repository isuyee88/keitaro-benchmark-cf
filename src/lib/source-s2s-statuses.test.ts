import { describe, expect, it } from "vitest";
import { sourceSchema } from "./entities";
import { buildPostbackRequests, type SourceEntity } from "./postback-outbound";
import { importConversions } from "./import-conversions";
import { drainPostbackOutbox } from "./postback-outbox";
import { conversionTypesSchema } from "./settings";
import { createTestD1 } from "./testing/sqlite-d1";
import { vi } from "vitest";

const source = (s2s_statuses?: unknown) =>
  ({ id: "7", s2s_postback: "https://source.example/pb?status={status}", s2s_statuses }) as SourceEntity;
const conversion = { conversionId: "scope", clickId: "click", status: "sale" };

describe("Source S2S status scope", () => {
  it("defaults old Source payloads to all statuses without changing their URL", () => {
    expect(sourceSchema.parse({ name: "Source", s2s_postback: source().s2s_postback })).toMatchObject({
      s2s_postback: source().s2s_postback,
      s2s_statuses: null,
    });
  });

  it("retains a validated JSON status list", () => {
    expect(sourceSchema.parse({ name: "Source", s2s_statuses: '["sale","lead"]' })).toMatchObject({
      s2s_statuses: '["sale","lead"]',
    });
  });

  it.each(["{bad", "{}", "null", '"sale"', "[1]", '["confirmed"]', '["SALE"]', '["sale",null]', 1, {}])(
    "rejects invalid API scope %j instead of silently dropping the field",
    (s2s_statuses) => {
      expect(sourceSchema.safeParse({ name: "Source", s2s_statuses }).success).toBe(false);
    },
  );

  it.each([undefined, null, "", "[]"])("keeps legacy/all-status scope %j unrestricted", (scope) => {
    expect(buildPostbackRequests(conversion, null, source(scope))).toHaveLength(1);
  });

  it("sends a matching normalized status but skips an unrelated or absent one", () => {
    expect(buildPostbackRequests(conversion, null, source('["sale"]'))).toHaveLength(1);
    expect(buildPostbackRequests({ ...conversion, status: "SALE" }, null, source('["sale"]'))).toHaveLength(1);
    expect(buildPostbackRequests({ ...conversion, status: "lead" }, null, source('["sale"]'))).toEqual([]);
    expect(buildPostbackRequests({ ...conversion, status: undefined }, null, source('["sale"]'))).toEqual([]);
  });

  it.each(["{bad", "{}", "null", '"sale"', "[1]", '["confirmed"]', '["sale",null]', 1, {}])(
    "fails closed for a stored invalid scope %j",
    (scope) => expect(buildPostbackRequests(conversion, null, source(scope))).toEqual([]),
  );

  it("keeps Campaign precedence when its valid scope does not match", () => {
    expect(
      buildPostbackRequests(
        conversion,
        { id: "1", s2s_postbacks: '[{"name":"Campaign","value":"https://campaign.example/pb","statuses":["lead"]}]' },
        source(),
      ),
    ).toEqual([]);
  });

  it.each([null, "sale", {}, [1]])(
    "does not fall through a configured Campaign URL with invalid scope %j",
    (statuses) => {
      expect(
        buildPostbackRequests(
          conversion,
          {
            id: "1",
            s2s_postbacks: JSON.stringify([{ name: "Campaign", value: "https://campaign.example/pb", statuses }]),
          },
          source(),
        ),
      ).toEqual([]);
    },
  );

  it("the complete migration chain supplies a nullable status column and keeps old rows unrestricted", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO sources(id,name,s2s_postback) VALUES(7,'Old Source','https://source.example/pb')");
      expect(await db.prepare("SELECT s2s_statuses FROM sources WHERE id=7").first()).toEqual({ s2s_statuses: null });
    } finally {
      db.close();
    }
  });

  it("bulk import normalizes status before selecting Source tasks and retries the captured request snapshot", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      db.exec(
        "INSERT INTO sources(id,name,s2s_postback,s2s_statuses) VALUES(7,'Source','https://source.example/pb?status={status}','[\"sale\"]')",
      );
      const rows = [
        { conversionId: "allowed", clickId: "a", sourceId: "7", status: "approved", revenue: 5 },
        { conversionId: "filtered", clickId: "b", sourceId: "7", status: "lead", revenue: 5 },
      ];
      // Isolate Source scope behavior: the separate Conversion Type switch must allow these statuses.
      const enabledTypes = conversionTypesSchema.parse({}).items.map((type) => ({ ...type, sendPostback: true }));
      expect(await importConversions(db, rows, false, enabledTypes)).toMatchObject({
        inserted: 2,
        failed: 0,
      });
      expect(
        (await db.prepare("SELECT conversion_id,url,entity_type,entity_id FROM postback_outbox").all()).results,
      ).toEqual([
        {
          conversion_id: "allowed",
          url: "https://source.example/pb?status=sale",
          entity_type: "source_id",
          entity_id: "7",
        },
      ]);
      expect(await importConversions(db, rows, false, enabledTypes)).toMatchObject({
        skipped: 2,
      });
      db.exec("UPDATE sources SET s2s_postback='https://changed.example/pb',s2s_statuses='[\"lead\"]' WHERE id=7");
      expect(await drainPostbackOutbox(db, { conversionId: "allowed" })).toMatchObject({ attempted: 1, delivered: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe("https://source.example/pb?status=sale");
    } finally {
      vi.unstubAllGlobals();
      db.close();
    }
  });
});
