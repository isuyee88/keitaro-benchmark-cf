# Short Outbound Sub ID Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the 526-character ct3 outbound `subid` with a fixed 26-character alphanumeric click reference (≤32), and resolve conversions back to the click UUID through a server-side attribution record.

**Architecture:** `subid = CrockfordBase32(UUID bytes)`; the click UUID remains the internal key. At outbound URL construction, write a 7-day attribution record keyed by `clickId` into a dedicated `click-attr:v1` Durable Object shard namespace; on postback, decode the subid, read the record, and fill the conversion. Old ct3 tokens remain accepted during the 7-day transition.

**Tech Stack:** TypeScript, Hono, Cloudflare Workers, Durable Objects (SQLite), Vitest, Miniflare.

**Spec:** `docs/superpowers/specs/2026-11-25-short-outbound-subid-design.md`

## Global Constraints

- Outbound `subid` is fixed **26 characters**, lowercase/uppercase-insensitive Crockford Base32, hard ceiling **32**.
- Do **not** change campaign/offer/flow/landing/source ID generation or formats; they remain SQLite integer autoincrement values.
- Do **not** add D1 tables or wrangler DO bindings/migrations.
- Do **not** add runtime dependencies.
- Keep ct3 for internal/API capability tokens (`entryToken`, Click API `info.token`, landing CTA tokens); only the outbound URL `subid` changes.
- Attribution records are written even when `privacy.allowCollectingData` is false; they contain only campaign/offer/flow/landing/source, never IP/UA/fingerprint.
- `OUTBOUND_SUBID_MODE=ct3` is the only rollback switch; a full code rollback must not be used while short subids are in flight.
- Default mode when unset is `short`.
- Write files as UTF-8 without BOM.
- Implement in a separate worktree/branch, not the current `feat/geo-ip-dbs` checkout.

## Review Focus

1. **Alliance lowercases or uppercases the subid** → decoder must still recover the exact UUID.
2. **Alliance truncates the value below 26 characters** → postback must return 422, never misattribute.
3. **Attribution DO write fails** → click still redirects with a ≤32 subid; postback returns 422; click logs `attribution_capture_failed`.
4. **CTA continuation selects a different final offer** → the later attribution write must overwrite the earlier record.
5. **Old ct3 subids are still in flight** → postback must keep accepting and verifying them for 7 days.

---

## File Structure

**Create**
- `src/lib/crockford-base32.ts` — pure encode/decode for UUID ↔ 26-char subid.
- `src/lib/crockford-base32.test.ts`
- `shared/click-attribution.ts` — attribution record type, constants, builder/validator.
- `src/lib/click-attribution-workerd.test.ts` — real workerd DO tests for put/get/cleanup/capacity.
- `src/lib/outbound-subid.ts` — `emitOutboundSubId` (mode switch + encode + persistence).
- `src/lib/outbound-subid.test.ts`
- `ops/scripts/dev/short-subid-stage.mjs` — local-remote stage check.

**Modify**
- `src/durable/ClickContextShard.ts` — `putAttribution` / `getAttribution`, attr cleanup.
- `src/lib/click-context-store.ts` — `attributionShardName`, `putClickAttribution`, `getClickAttribution`.
- `src/types.ts` — optional `OUTBOUND_SUBID_MODE`.
- `src/routes/click.ts` — direct URL and legacy offer outbound paths.
- `src/lib/independent-runtime.ts` — `prepareRuntimeOfferResponse` outbound path.
- `src/routes/postback.ts` — short-token resolution and attribution read.
- Existing route tests listed in Tasks 4-6.
- `qa/landing-receiver/src/contract.ts` + tests.
- `ops/scripts/dev/prod-smoke.mjs`, `ops/scripts/dev/prod-verify.mjs`.
- `docs/parity/network-offer-contract.md`, `docs/click-context-contract.md`, `docs/cloudflare-integration-plan-2026-11-22.md`.
- `web/src/pages/EntityEditor.tsx` (one copy line).

---

### Task 1: Crockford Base32 codec

**Files:**
- Create: `src/lib/crockford-base32.ts`
- Test: `src/lib/crockford-base32.test.ts`

**Interfaces:**
- Produces:
  - `encodeCrockfordBase32(bytes: Uint8Array): string`
  - `decodeCrockfordBase32(value: string): Uint8Array | null`
  - `encodeUuidToOutboundSubId(clickId: string): string`
  - `decodeOutboundSubIdToUuid(value: string): string | null`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import {
  decodeOutboundSubIdToUuid,
  encodeUuidToOutboundSubId,
} from "./crockford-base32";

describe("Crockford Base32 outbound subid", () => {
  it("encodes the approved vector to 26 characters", () => {
    expect(encodeUuidToOutboundSubId("019a3f2c-7d1e-7abc-8def-0123456789ab")).toBe(
      "01K8ZJRZ8YFAY8VVR14D2PF2DB",
    );
  });

  it("round-trips 1000 random UUIDs and always returns 26 chars", () => {
    for (let i = 0; i < 1000; i += 1) {
      const uuid = crypto.randomUUID();
      const encoded = encodeUuidToOutboundSubId(uuid);
      expect(encoded).toHaveLength(26);
      expect(encoded.length).toBeLessThanOrEqual(32);
      expect(decodeOutboundSubIdToUuid(encoded)).toBe(uuid);
    }
  });

  it("decodes case-folded and ambiguous Crockford input", () => {
    const encoded = "01K8ZJRZ8YFAY8VVR14D2PF2DB";
    expect(decodeOutboundSubIdToUuid(encoded.toLowerCase())).toBe(
      "019a3f2c-7d1e-7abc-8def-0123456789ab",
    );
    expect(decodeOutboundSubIdToUuid(encoded.replace(/0/g, "O").replace(/1/g, "I"))).toBe(
      "019a3f2c-7d1e-7abc-8def-0123456789ab",
    );
  });

  it("rejects wrong length, U, separators, and first char above 7", () => {
    for (const value of [
      "0".repeat(25),
      "0".repeat(27),
      "U".repeat(26),
      "0".repeat(25) + "-",
      "8" + "0".repeat(25),
    ]) {
      expect(decodeOutboundSubIdToUuid(value)).toBeNull();
    }
  });

  it("rejects non-UUID click ids instead of silently encoding them", () => {
    expect(() => encodeUuidToOutboundSubId("click-123")).toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/crockford-base32.test.ts`
Expected: FAIL with module/export not found.

- [ ] **Step 3: Implement the codec**

Alphabet: `0123456789ABCDEFGHJKMNPQRSTVWXYZ`. Encoding prepends two `0` bits to the 16 UUID bytes (130 bits) and emits 26 five-bit characters. Decoding normalizes `O→0`, `I/L→1`, uppercases, validates `^[0-9A-HJKMNP-TV-Z]{26}$`, rejects a first character index above `7`, then takes the low 128 bits and formats the UUID.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/crockford-base32.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/crockford-base32.ts src/lib/crockford-base32.test.ts
git commit -m "feat(subid): add Crockford Base32 click reference codec"
```

---

### Task 2: Attribution record and Durable Object storage

**Files:**
- Create: `shared/click-attribution.ts`
- Create: `shared/click-attribution.test.ts`
- Create: `src/lib/click-attribution-workerd.test.ts`
- Modify: `src/durable/ClickContextShard.ts`
- Modify: `src/lib/click-context-store.ts`

**Interfaces:**
- Produces:
  - `ClickAttributionV1` = `{ v: 1; clickId; campaignId; offerId; flowId; landingId; sourceId; capturedAt; expiresAt }`
  - `buildClickAttribution(input: ClickAttributionInput): ClickAttributionV1`
  - `validateClickAttribution(value: unknown): ClickAttributionV1 | null` (validates an existing record without recomputing time fields; used by the DO)
  - `attributionShardName(clickId: string): Promise<string>` → `click-attr:v1:<4 hex>`
  - `putClickAttribution(env, record): Promise<ClickAttributionCapture | "unavailable">` (the DO returns four statuses; the store wrapper adds `unavailable` on timeout/throw)
  - `getClickAttribution(env, clickId): Promise<ClickAttributionLookup | { status: "unavailable" }>`
  - DO methods `putAttribution(record)` / `getAttribution(clickId)`
- Constants: `CLICK_ATTRIBUTION_TTL_MS = 7 * 86400_000`, `CLICK_ATTRIBUTION_MAX_PER_SHARD = 4096`.

- [ ] **Step 1: Write the failing unit test for the builder**

Create `shared/click-attribution.test.ts` with:

```ts
it("builds a seven-day record with normalized empty slots", () => {
  const record = buildClickAttribution({
    clickId: "019a3f2c-7d1e-7abc-8def-0123456789ab",
    campaignId: "12",
    offerId: "34",
    capturedAt: "2026-11-25T00:00:00.000Z",
  });
  expect(record).toMatchObject({
    v: 1,
    campaignId: "12",
    offerId: "34",
    flowId: "",
    landingId: "",
    sourceId: "",
  });
  expect(record.expiresAt - Date.parse(record.capturedAt)).toBe(CLICK_ATTRIBUTION_TTL_MS);
});

it("rejects oversized or control-character decoration fields", () => {
  expect(() =>
    buildClickAttribution({
      clickId: "x",
      campaignId: "1",
      sourceId: "bad\u0000value",
    }),
  ).toThrow();
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run shared/click-attribution.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `shared/click-attribution.ts`**

Validate every ID as `string` with length ≤128 and no `[\u0000-\u001f\u007f]`; `clickId` must match the UUID regex. Empty strings are allowed for offer/flow/landing/source. `capturedAt` defaults to `new Date().toISOString()`; `expiresAt = Date.parse(capturedAt) + CLICK_ATTRIBUTION_TTL_MS`. Reject records whose JSON exceeds 2048 bytes.

`validateClickAttribution(value)` applies the same field checks, requires `v === 1` and `expiresAt === Date.parse(capturedAt) + CLICK_ATTRIBUTION_TTL_MS`, and returns the typed record or `null`. `buildClickAttribution` constructs the object and then returns `validateClickAttribution(candidate)!`.

- [ ] **Step 4: Write the failing workerd DO test**

Create `src/lib/click-attribution-workerd.test.ts` by mirroring the Miniflare harness in `src/lib/click-context-workerd.test.ts`, with a fetch handler that calls `putAttribution`/`getAttribution` (and an `inspect` method exposing keys, alarm, and `meta:count`). Cover:

```ts
it("captures and reads an attribution record", ...);
it("overwrites the same clickId with the final offer and preserves the first capturedAt/expiresAt", ...);
it("returns expired after the seven-day TTL", ...);
it("returns capacity when meta:count is already at 4096", ...); // expose a test-only seedCount RPC; do not write 4096 records
it("alarm deletes only attr: keys and decrements meta:count", ...);
```

- [ ] **Step 5: Run it to verify it fails**

Run: `npx vitest run src/lib/click-attribution-workerd.test.ts`
Expected: FAIL because `putAttribution`/`getAttribution` do not exist.

- [ ] **Step 6: Implement DO methods and cleanup**

In `ClickContextShard`:
- `putAttribution(record)`: validate with `validateClickAttribution(record)`, reject expired, use storage key `attr:<clickId>`, expiry index `aexpiry:<13-digit>:<clickId>`, cap `meta:count` at `CLICK_ATTRIBUTION_MAX_PER_SHARD`, set alarm when cleanup is enabled. On overwrite, keep the existing `capturedAt`/`expiresAt` (the CTA write must not extend the window), update only attribution fields, and do **not** increment `meta:count` or write a second expiry entry.
- `getAttribution(clickId)`: read `attr:<clickId>`; return `pending` when absent, `expired` when `expiresAt <= Date.now()`, else `captured`.
- `alarm()`: list both `expiry:` and `aexpiry:`; delete `context:` for the former and `attr:` for the latter; decrement `meta:count` by the number of deleted entries. Keep existing context behavior intact.

- [ ] **Step 7: Implement store wrappers**

In `src/lib/click-context-store.ts` add `attributionShardName` (uses `contextHash(clickId)` `.slice(0, 4)`), `putClickAttribution` (150 ms bound), and `getClickAttribution` (1000 ms bound), mapping thrown/timeout to `{ status: "unavailable" }`.

- [ ] **Step 8: Run both test files**

Run: `npx vitest run shared/click-attribution.test.ts src/lib/click-attribution-workerd.test.ts src/lib/click-context-workerd.test.ts`
Expected: PASS, including the existing context cleanup regression test.

- [ ] **Step 9: Commit**

```bash
git add shared/click-attribution.ts shared/click-attribution.test.ts src/durable/ClickContextShard.ts src/lib/click-context-store.ts src/lib/click-attribution-workerd.test.ts
git commit -m "feat(subid): store click attribution in dedicated DO shards"
```

---

### Task 3: Outbound subid emitter and mode switch

**Files:**
- Create: `src/lib/outbound-subid.ts`
- Test: `src/lib/outbound-subid.test.ts`
- Modify: `src/types.ts` (add `OUTBOUND_SUBID_MODE?: string`)

**Interfaces:**
- Consumes: `encodeUuidToOutboundSubId`, `buildClickAttribution`, `putClickAttribution`.
- Produces: `emitOutboundSubId(env: Env, attribution: OutboundAttribution, legacyToken: string): Promise<string>`
  with `OutboundAttribution = { clickId; campaignId; offerId; flowId; landingId; sourceId }`.

- [ ] **Step 1: Write the failing test**

Build the fake env as `{ CLICK_CONTEXT_DO: { idFromName: () => "shard", get: () => ({ putAttribution }) } }`, with an optional `OUTBOUND_SUBID_MODE`.

```ts
it("returns a 26-char subid and persists the attribution record", async () => {
  const put = vi.fn().mockResolvedValue("captured");
  const value = await emitOutboundSubId(envWith({ putAttribution: put }), {
    clickId: "019a3f2c-7d1e-7abc-8def-0123456789ab",
    campaignId: "12", offerId: "34", flowId: "5", landingId: "", sourceId: "fb-ads",
  }, "ct3-token");
  expect(value).toHaveLength(26);
  expect(decodeOutboundSubIdToUuid(value)).toBe("019a3f2c-7d1e-7abc-8def-0123456789ab");
  expect(put).toHaveBeenCalledWith(expect.objectContaining({ offerId: "34", sourceId: "fb-ads" }));
});

it("returns the legacy token and skips the write when mode is ct3", async () => {
  const put = vi.fn();
  expect(await emitOutboundSubId(envWith({ putAttribution: put }, "ct3"), attr, "legacy")).toBe("legacy");
  expect(put).not.toHaveBeenCalled();
});

it("still returns the short subid when the write fails", async () => {
  const put = vi.fn().mockResolvedValue("capacity");
  const value = await emitOutboundSubId(envWith({ putAttribution: put }), attr, "legacy");
  expect(value).toHaveLength(26);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run src/lib/outbound-subid.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `emitOutboundSubId`**

`OUTBOUND_SUBID_MODE === "ct3"` → return `legacyToken` before any write. Otherwise encode `clickId`, call `putClickAttribution` with `buildClickAttribution(attribution)`, and on any non-`captured` result `console.warn({ event: "attribution_capture_failed", status })`. Always return the 26-char value.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/outbound-subid.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/outbound-subid.ts src/lib/outbound-subid.test.ts src/types.ts
git commit -m "feat(subid): emit short outbound subids with attribution persistence"
```

---

### Task 4: Wire the legacy click.ts outbound paths

**Files:**
- Modify: `src/routes/click.ts` (direct URL branch ~`:1450-1506`, legacy offer branch ~`:1651-1704`)
- Test: `src/routes/click.test.ts`, `src/routes/click-integrated.test.ts`, `src/routes/click-delivery.test.ts`, `src/routes/click-transfer.test.ts`, `src/routes/click-transfer-accounting.test.ts`, `src/routes/click-transfer-cta-endtoend.test.ts`, `src/routes/click-visitor.test.ts`, `src/routes/offer-redirect.test.ts`, `src/routes/source-s2s-statuses.test.ts`

**Interfaces:**
- Consumes: `emitOutboundSubId`.
- Produces: both branches keep `directToken` / `clickToken` for `reportDecision` and API output, but pass `outboundSubId` to `campaignOutboundParams`, `networkOfferOutboundParams`, and `buildOfferRedirectUrl`.

- [ ] **Step 1: Update one failing route assertion first**

In `src/routes/click-integrated.test.ts`, change the outbound assertion to decode the subid and compare it to `info.sub_id`:

```ts
expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(body.info.sub_id);
expect(await ct3.verify(body.info.token, runtimeSecret, "")).toMatchObject({ offerId: "4" });
```

Run: `npx vitest run src/routes/click-integrated.test.ts`
Expected: FAIL because the outbound subid is still the ct3 token.

- [ ] **Step 2: Implement the direct URL branch**

After `directToken` is signed, emit:

```ts
const outboundSubId = await emitOutboundSubId(env, {
  clickId, campaignId: payload.campaignId, offerId: "", flowId: selectedFlow.flowId, landingId: "", sourceId,
}, directToken);
```

Use `outboundSubId` in `campaignOutboundParams(...)` and `buildOfferRedirectUrl(schemaTarget.directUrl, outboundSubId, "subid", outboundParams)`. Keep `reportDecision.token: directToken`.

- [ ] **Step 3: Implement the legacy offer branch**

After `clickToken` is signed, emit the same shape with the final `offerId`, `resolvedFlowId`, and `resolvedLandingId`; pass `outboundSubId` to `campaignOutboundParams`, `networkOfferOutboundParams`, and `buildOfferRedirectUrl`. Keep `reportDecision.token: clickToken`.

- [ ] **Step 4: Update the remaining ct3-on-subid assertions**

For each listed test, replace `ct3.verify(target.searchParams.get("subid")!, ...)` used to prove attribution with `decodeOutboundSubIdToUuid(...)`, and assert the attribution fields through the mocked DO’s `putAttribution` call or through the Click API `info.sub_id`. Keep ct3 verification only for `info.token` / CTA capability values. In `source-s2s-statuses.test.ts`, post the short subid back **unchanged** as `clickId`; Task 6’s postback resolves it.

Fixtures whose `clickId` is not a UUID (for example `"click-123"`) must be changed to `crypto.randomUUID()` when they reach an outbound path; the encoder intentionally throws on non-UUIDs.

Add one route case with `privacy.allowCollectingData=false` and assert `putAttribution` was still called with the final offer/flow/landing/source (privacy-independent attribution persistence).

- [ ] **Step 5: Run the affected tests**

Run: `npx vitest run src/routes/click-integrated.test.ts src/routes/click.test.ts src/routes/click-delivery.test.ts src/routes/click-transfer.test.ts src/routes/click-transfer-accounting.test.ts src/routes/click-transfer-cta-endtoend.test.ts src/routes/click-visitor.test.ts src/routes/offer-redirect.test.ts src/routes/source-s2s-statuses.test.ts src/routes/tracking-links.test.ts src/routes/network-offer-runtime.test.ts`
Expected: Task-4-owned paths pass. The tests that exercise Task 5’s delivery path and Task 6’s postback stay red until those tasks land; record them as deferred, not as Task 4 defects.

- [ ] **Step 6: Commit**

```bash
git add src/routes/click.ts src/routes/*.test.ts
git commit -m "feat(subid): use short click references in click.ts outbound paths"
```

---

### Task 5: Wire the v2 delivery / CTA outbound path

**Files:**
- Modify: `src/lib/independent-runtime.ts` (`prepareRuntimeOfferResponse`, ~`:237-297`)
- Test: `src/lib/independent-runtime.test.ts`, `src/lib/landing-delivery-runtime.test.ts`, `src/routes/cta.test.ts`, `src/routes/cta-delivery.test.ts`

**Interfaces:**
- Consumes: `emitOutboundSubId`.
- Produces: `entryToken` stays in `IndependentRuntimeResult`; the URL uses `outboundSubId`.

- [ ] **Step 1: Update the failing assertion**

In `src/lib/independent-runtime.test.ts:429`, replace `expect(target.searchParams.get("subid")).toBe(result.entryToken)` with:

```ts
expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(clickIdUsedInTest);
```

Run: `npx vitest run src/lib/independent-runtime.test.ts`
Expected: FAIL because the URL still carries `entryToken`.

- [ ] **Step 2: Emit and use the short subid**

In `prepareRuntimeOfferResponse`, after `entryToken` is signed:

```ts
const outboundSubId = await emitOutboundSubId(env, {
  clickId: root.clickId,
  campaignId: version.campaignId,
  offerId: actual.offerId,
  flowId: version.flowId,
  landingId,
  sourceId: root.sourceId || "",
}, entryToken);
```

Use `outboundSubId` in `outbound(current, version, outboundSubId, macros)`, in `networkOfferOutboundParams(..., outboundSubId, ...)`, and as the token argument to `buildOfferRedirectUrl`. Leave `entryToken` in the returned object unchanged.

- [ ] **Step 3: Update CTA/delivery assertions**

In `landing-delivery-runtime.test.ts`, `cta.test.ts`, and `cta-delivery.test.ts`, replace ct3 payload assertions on the outbound `subid` with decoded-UUID assertions; keep ct3 assertions on `_cta` capability tokens and `info.token`.

- [ ] **Step 4: Run the affected tests**

Run: `npx vitest run src/lib/independent-runtime.test.ts src/lib/landing-delivery-runtime.test.ts src/routes/cta.test.ts src/routes/cta-delivery.test.ts src/routes/click-integrated.test.ts src/routes/click-delivery.test.ts src/routes/click-visitor.test.ts src/routes/click-transfer-cta-endtoend.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/independent-runtime.ts src/lib/independent-runtime.test.ts src/lib/landing-delivery-runtime.test.ts src/routes/cta.test.ts src/routes/cta-delivery.test.ts
git commit -m "feat(subid): use short click references in v2 delivery and CTA paths"
```

---

### Task 6: Postback short-token resolution

**Files:**
- Modify: `src/routes/postback.ts` (clickId validation ~`:164-218`)
- Test: `src/routes/postback.test.ts`, `src/routes/source-s2s-statuses.test.ts`

**Interfaces:**
- Consumes: `decodeOutboundSubIdToUuid`, `getClickAttribution`.
- Produces: `rec.clickId` is always the decoded UUID; attribution fields come from the record or matching body fields.

- [ ] **Step 1: Write the failing success test**

Add to `src/routes/postback.test.ts`:

```ts
it("attributes a short subid through the stored record", async () => {
  const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";
  const subid = encodeUuidToOutboundSubId(clickId);
  mockAttribution(clickId, { campaignId: "12", offerId: "34", flowId: "5", landingId: "", sourceId: "fb-ads" });
  const res = await post({ clickId: subid, conversionId: "c1", status: "sale", payout: 10 });
  expect(res.status).toBe(200);
  expect(res.json.meta.clickId).toBe(clickId);
});
```

Run: `npx vitest run src/routes/postback.test.ts`
Expected: FAIL with 422 because the short value is not a ct3 token.

- [ ] **Step 2: Implement resolution order**

At the clickId validation point:
1. `const shortClickId = decodeOutboundSubIdToUuid(body.clickId);`
2. If non-null: `const lookup = await getClickAttribution(env, shortClickId);`
   - `unavailable` → 503 `{ error: "attribution storage unavailable" }`.
   - not `captured` → 422 `{ error: "invalid_click_token_or_outside_attribution_window" }`.
   - `captured`: reject when `Date.now() - Date.parse(record.capturedAt) > windowMs`; otherwise build the same `clickPayload` shape from the record (`attributionLocked: true`).
3. Otherwise run the existing ct3 verify path unchanged.

- [ ] **Step 3: Add failure-mode tests**

Cover a truncated short value (`"0".repeat(25)`, 422), expired (422), unavailable (503), body/record attribution conflict (400), and legacy ct3 success (200). Reuse the existing ct3 fixture in `postback.test.ts`.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/routes/postback.test.ts src/routes/source-s2s-statuses.test.ts src/routes/network-offer-runtime.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/routes/postback.ts src/routes/postback.test.ts src/routes/source-s2s-statuses.test.ts
git commit -m "feat(subid): resolve conversions from short click references"
```

---

### Task 7: QA scripts, docs, UI copy, full verification

**Files:**
- Create: `ops/scripts/dev/short-subid-stage.mjs` (follow the fixture/env pattern in `ops/scripts/dev/geo-ip-dbs-stage.mjs`)
- Modify: `qa/landing-receiver/src/contract.ts`, `qa/landing-receiver/test/receiver.test.ts`
- Modify: `ops/scripts/dev/prod-smoke.mjs`, `ops/scripts/dev/prod-verify.mjs`
- Modify: `docs/parity/network-offer-contract.md`, `docs/click-context-contract.md`, `docs/cloudflare-integration-plan-2026-11-22.md`
- Modify: `web/src/pages/EntityEditor.tsx:2257`
- Modify: `e2e/landing-navigation-workerd.spec.ts:335`
- Modify: `wrangler.jsonc` (declare `OUTBOUND_SUBID_MODE: "short"` in `vars`)

- [ ] **Step 1: Update the QA receiver**

`parseOffer` accepts either the existing ct3 shape or a 26-char Crockford value. For the short form, return `{ clickId }` only and do not fabricate campaign/offer/flow/source; if the receiver needs offer facts for its own assertions, read them from the offer URL, not the subid. Update tests to assert the short form is accepted and that the ct3 legacy form still works.

- [ ] **Step 2: Update prod smoke/verify**

Replace `readCt3Payload(subid)` with `decodeOutboundSubIdToUuid(subid)`. Assert the value is 26 chars, decodes to a UUID, and differs from the issued placeholder clickId. Remove assertions that the outbound subid carries campaign/flow/offer fields; keep destination/status checks. Update the detail text so it does not claim field-level verification.

- [ ] **Step 3: Update docs and UI copy**

- `network-offer-contract.md`: `{subid}` / `{click_id}` now expand to the 26-char click reference; `{subid:_}` is identity for short values; ct3 remains for CTA capability tokens.
- `click-context-contract.md`: document `click-attr:v1` shards, `attr:<clickId>`, 7-day TTL, 4096/shard cap, privacy-independent write.
- `cloudflare-integration-plan-2026-11-22.md` §5/§11 D1: mark the sid-outbound idea superseded by the 26-char click-reference encoding.
- `EntityEditor.tsx:2257`: change “签名归因凭据” to “点击 ID”.
- `wrangler.jsonc`: add `OUTBOUND_SUBID_MODE: "short"` to `vars` so the rollback switch is explicit and survives config deploys.

- [ ] **Step 4: Run the full local gate**

Run: `npm run lint`
Expected: exit 0.

Run: `npm run typecheck`
Expected: exit 0.

Run: `npm run test`
Expected: exit 0.

- [ ] **Step 5: Run the local-remote business check**

Create `ops/scripts/dev/short-subid-stage.mjs` following `geo-ip-dbs-stage.mjs` for env/fixture handling. It must, against the loopback base:
1. Issue one click for the fixture campaign.
2. Assert the outbound `subid` matches `/^[0-9A-HJKMNP-TV-Z]{26}$/i`.
3. Decode it with `decodeOutboundSubIdToUuid` and record the UUID.
4. POST `/api/postback` with that subid, a fresh `tid`, `status=sale`, and the fixture key.
5. Assert HTTP 200 and `meta.clickId === decoded UUID`; then read the conversion/click log and assert campaign/offer/flow/landing/source match the click.

Run: `node ops/scripts/dev/stage-verify.mjs --base http://127.0.0.1:8810 --check ops/scripts/dev/short-subid-stage.mjs`
Expected: exit 0 with a stage receipt. Record the command, output, and exit code in the delivery notes.

- [ ] **Step 6: Commit**

```bash
git add qa/landing-receiver ops/scripts/dev/prod-smoke.mjs ops/scripts/dev/prod-verify.mjs ops/scripts/dev/short-subid-stage.mjs docs web/src/pages/EntityEditor.tsx e2e/landing-navigation-workerd.spec.ts
git commit -m "chore(subid): align QA, smoke, docs and UI with short subids"
```

---

## Post-delivery fix #572

生产上线后发现 `putClickAttribution` 的 150ms `await` 上限低于冷分片 DO 延迟，所有归因写入被截断且记录丢失，短串回传全部 422。修复：

- `emitOutboundSubId` 仅在响应路径完成分片定位；写入改为 `executionCtx.waitUntil` + **5s** 上限（`acquireClickAttributionStub` / `writeClickAttribution`）。
- `click.ts`（Direct URL / legacy offer）、`independent-runtime.ts`、`landing-delivery-runtime.ts`、`cta.ts` 均下传 `defer`。
- 回传 `date` 兼容紧凑 `YYYYMMDD`；缺省仍由 SQL `COALESCE(?, now)` 使用收到时间。
- 回归：慢 DO stub 下响应不被拖慢；紧凑日期解析；缺省日期落收到时间。

## Execution Handoff

- Create the worktree first via `superpowers:using-git-worktrees`; do not implement in `feat/geo-ip-dbs`.
- Run tasks in order; each task ends with its own commit.
- Do not deploy. The release gate (`node ops/run.mjs deploy prod --yes`) is a separate, user-authorized step after independent review.
- If a task’s existing-test update reveals a code path not listed here, stop and add it to the plan before proceeding.