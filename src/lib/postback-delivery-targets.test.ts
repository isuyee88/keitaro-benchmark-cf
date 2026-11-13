import { afterEach, describe, expect, it, vi } from "vitest";
import { sendPostbackRequests } from "./postback-outbound";
import { drainPostbackOutbox } from "./postback-outbox";
import { writeConversion } from "./conversions";
import { createTestD1 } from "./testing/sqlite-d1";

const blockedTargets = [
  "http://127.0.0.1/private",
  "http://169.254.169.254/latest/meta-data",
  "http://[::1]/private",
  "http://0x7f000001/private",
  "https://user:secret@partner.example/postback",
  "https://partner.example:8443/postback",
  "http://service.internal/postback",
  "ftp://partner.example/postback",
  "not a URL",
];

afterEach(() => vi.unstubAllGlobals());

describe("outbound delivery revalidates stored and retried destinations", () => {
  it.each(blockedTargets)("blocks %s before fetch or in-request retries", async (url) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await sendPostbackRequests([{ url, method: "GET" }], 100, 2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject([{ error: "invalid_outbound_url", attempts: 0 }]);
  });

  it.each(["source_id", "campaign_id", undefined] as const)(
    "marks unsafe historical %s tasks failed and also blocks explicit retries",
    async (entityType) => {
      const db = await createTestD1();
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);
      try {
        await writeConversion(
          db,
          { conversionId: "legacy-target", clickId: "legacy-click", status: "sale" },
          blockedTargets.map((url) => ({
            url,
            method: "GET" as const,
            entityType,
            entityId: entityType ? "1" : undefined,
          })),
        );
        const result = await drainPostbackOutbox(db);
        expect(result).toMatchObject({
          attempted: blockedTargets.length,
          delivered: 0,
          failed: blockedTargets.length,
          deferred: 0,
        });
        expect(fetchMock).not.toHaveBeenCalled();
        const stored = (
          await db.prepare("SELECT state,last_error,lease_token,lease_expires_at FROM postback_outbox").all()
        ).results;
        expect(stored).toHaveLength(blockedTargets.length);
        for (const row of stored)
          expect(row).toEqual({
            state: "failed",
            last_error: "invalid_outbound_url",
            lease_token: null,
            lease_expires_at: null,
          });
        expect(await drainPostbackOutbox(db)).toMatchObject({ attempted: 0 });
        // A manual retry keeps the old URL; the delivery boundary must still enforce the policy.
        db.exec("UPDATE postback_outbox SET state='pending', attempts=0, available_at='2000-01-01T00:00:00Z'");
        expect(await drainPostbackOutbox(db)).toMatchObject({
          delivered: 0,
          failed: blockedTargets.length,
          deferred: 0,
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(await db.prepare("SELECT COUNT(*) AS n FROM conversions").first()).toEqual({ n: 1 });
      } finally {
        db.close();
      }
    },
  );

  it("still delivers a valid target and refuses to follow a redirect to a private destination", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } }));
    vi.stubGlobal("fetch", fetchMock);
    const request = {
      url: "https://partner.example/postback",
      method: "POST" as const,
      body: "payout=0",
      idempotencyKey: "stable-id",
    };
    expect(await sendPostbackRequests([request], 100, 2)).toMatchObject([{ status: 302, attempts: 1 }]);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      request.url,
      expect.objectContaining({
        method: "POST",
        body: "payout=0",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": "stable-id" },
      }),
    );
  });
});
