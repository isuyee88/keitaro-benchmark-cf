import { decodeOutboundSubIdToUuid } from "../../../src/lib/crockford-base32.ts";

/** Explicit retained test objects; no default production IDs and no automatic creation or teardown. */
export function parseSmokeFixture(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Smoke fixture required: set SMOKE_CLICK_FIXTURE_FILE to a JSON object.");
  const allowed = ["campaignId", "flowId", "offerId", "landingId", "expectedLocationOrigin"];
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new Error("Unknown smoke fixture field.");
  for (const key of ["campaignId", "flowId", "offerId"]) {
    if (typeof value[key] !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value[key]))
      throw new Error(`Smoke fixture ${key} must identify an existing test object.`);
  }
  if (
    value.landingId !== undefined &&
    (typeof value.landingId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.landingId))
  )
    throw new Error("Invalid smoke fixture landingId.");
  let origin;
  try {
    origin = new URL(value.expectedLocationOrigin);
  } catch {
    throw new Error("Invalid smoke fixture destination origin.");
  }
  if (
    !["http:", "https:"].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.href !== origin.origin + "/"
  )
    throw new Error("Smoke fixture destination must be a bare HTTP(S) origin without credentials.");
  return { ...value, expectedLocationOrigin: origin.origin };
}

function readCt3Payload(token) {
  if (typeof token !== "string" || token.length > 8192) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
  try {
    const signature = Buffer.from(parts[0], "base64url");
    const bytes = Buffer.from(parts[1], "base64url");
    if (
      signature.length !== 16 ||
      signature.toString("base64url") !== parts[0] ||
      bytes.toString("base64url") !== parts[1]
    )
      return null;
    // Observation from our same-origin Worker response only, not independent signature verification.
    // No local CLICK_TOKEN_SECRET is required or loaded by production verification.
    const payload = JSON.parse(bytes.toString("utf8"));
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      typeof payload.campaignId !== "string" ||
      typeof payload.flowId !== "string" ||
      typeof payload.offerId !== "string" ||
      typeof payload.landingId !== "string" ||
      typeof payload.clickId !== "string" ||
      typeof payload.issuedAt !== "string" ||
      !Number.isFinite(Date.parse(payload.issuedAt))
    )
      return null;
    return payload;
  } catch {
    return null;
  }
}

function hasSafeFlowTarget(flow, fixture) {
  if (
    flow?.id == null ||
    String(flow.id) !== fixture.flowId ||
    flow.campaign_id == null ||
    String(flow.campaign_id) !== fixture.campaignId ||
    flow.state !== "active" ||
    (flow.archived_at != null && flow.archived_at !== "") ||
    flow.landing_offer_mode !== "paired" ||
    (flow.offer_selection != null && flow.offer_selection !== "before_click") ||
    (flow.direct_url != null && flow.direct_url !== "") ||
    (flow.action_type != null && flow.action_type !== "") ||
    (flow.landing_id != null && flow.landing_id !== "") ||
    flow.offer_id == null ||
    String(flow.offer_id) !== fixture.offerId ||
    !Array.isArray(flow.schema_rows) ||
    !Array.isArray(flow.offer_pool) ||
    !Array.isArray(flow.landing_pool) ||
    flow.offer_pool.length !== 0 ||
    flow.landing_pool.length !== 0
  )
    return false;

  for (const row of flow.schema_rows) {
    const weight = Number(row?.weight);
    if (!Number.isFinite(weight) || weight < 0) return false;
    if (weight === 0) continue;
    if (
      (row.landing_id != null && row.landing_id !== "") ||
      (row.offer_id != null && row.offer_id !== "" && String(row.offer_id) !== fixture.offerId)
    )
      return false;
  }
  return true;
}

async function getAdminRow(request, path, adminToken) {
  try {
    const response = await request(path, { headers: { authorization: `Bearer ${adminToken}` } });
    if (response.status !== 200) return null;
    const body = await response.json().catch(() => null);
    return body?.ok === true && body.row && typeof body.row === "object" && !Array.isArray(body.row) ? body.row : null;
  } catch {
    return null;
  }
}

export async function verifyConfiguredClick({ base, fixture, adminToken, request }) {
  let config;
  try {
    config = parseSmokeFixture(fixture);
  } catch (error) {
    return { ok: false, detail: error.message };
  }
  if (!adminToken) return { ok: false, detail: "Smoke fixture requires authenticated server-side validation." };
  if (config.landingId)
    return { ok: false, detail: "Smoke fixture requires a direct Offer redirect without a Landing target." };
  const [offer, flow] = await Promise.all([
    getAdminRow(request, `/api/admin/offers/${encodeURIComponent(config.offerId)}`, adminToken),
    getAdminRow(request, `/api/admin/flows/${encodeURIComponent(config.flowId)}`, adminToken),
  ]);
  let offerOrigin;
  try {
    const offerUrl = new URL(offer?.url);
    if (
      !["http:", "https:"].includes(offerUrl.protocol) ||
      offerUrl.username ||
      offerUrl.password ||
      /\{(?:subid|click_id)\}/i.test(offer.url)
    )
      throw new Error("invalid offer url");
    offerOrigin = offerUrl.origin;
  } catch {
    return {
      ok: false,
      detail: "Smoke fixture prerequisite failed; the configured Offer URL is unavailable or unsupported.",
    };
  }
  if (
    offer?.id == null ||
    String(offer.id) !== config.offerId ||
    offer.status !== "active" ||
    (offer.archived_at != null && offer.archived_at !== "") ||
    offerOrigin !== config.expectedLocationOrigin ||
    !hasSafeFlowTarget(flow, config)
  )
    return {
      ok: false,
      detail:
        "Smoke fixture prerequisite failed; require an active Offer and active same-Campaign Flow with one deterministic Offer target.",
    };

  const { expectedLocationOrigin, ...input } = config;
  let issued;
  try {
    issued = await request("/api/admin/tracking-links", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
      body: JSON.stringify(input),
    });
  } catch {
    return { ok: false, detail: "Smoke fixture prerequisite failed; tracking link issuance unavailable." };
  }
  const link = await issued.json().catch(() => null);
  if (
    issued.status !== 200 ||
    link?.ok !== true ||
    link?.campaignId !== config.campaignId ||
    link?.offerId !== config.offerId ||
    link?.campaignState !== "active"
  )
    return {
      ok: false,
      detail: `Smoke fixture prerequisite failed (tracking-links HTTP ${issued.status}); verify active Campaign/Flow/Offer configuration.`,
    };
  let url;
  try {
    url = new URL(link.url);
  } catch {
    return { ok: false, detail: "Invalid server-issued smoke URL." };
  }
  if (
    url.origin !== new URL(base).origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/c\/[A-Za-z0-9_.-]+$/.test(url.pathname)
  )
    return { ok: false, detail: "Server-issued smoke URL must be a same-origin tracking path." };
  const issuedPayload = readCt3Payload(url.pathname.split("/").at(-1));
  if (
    !issuedPayload?.clickId ||
    issuedPayload.campaignId !== config.campaignId ||
    issuedPayload.flowId !== config.flowId ||
    issuedPayload.offerId !== config.offerId ||
    issuedPayload.landingId !== ""
  )
    return { ok: false, detail: "Smoke fixture prerequisite failed; issued tracking token target is invalid." };
  // A click writes AE/visitor state. Never retry an uncertain click and accidentally create a second sample.
  let clicked;
  try {
    clicked = await request(url.pathname, { redirect: "manual", headers: { "user-agent": "prod-verify" } }, 1);
  } catch {
    return { ok: false, detail: "Click response unavailable; outcome is uncertain and no retry was made." };
  }
  let destination;
  let subId;
  try {
    const location = clicked.headers.get("location");
    destination = new URL(location);
    const tokens = destination.searchParams.getAll("subid");
    if (tokens.length === 1) subId = tokens[0];
  } catch {
    /* failure below */
  }
  // The outbound subid is now a 26-char Crockford Base32 click reference: it carries no
  // campaign/offer/flow/landing fields, so only its shape and decoded click identity are checked.
  const decodedClickId = typeof subId === "string" ? decodeOutboundSubIdToUuid(subId) : null;
  const ok =
    clicked.status === 302 &&
    destination?.origin === expectedLocationOrigin &&
    !destination.username &&
    !destination.password &&
    typeof subId === "string" &&
    subId.length === 26 &&
    Boolean(decodedClickId) &&
    decodedClickId !== issuedPayload.clickId;
  return {
    ok,
    detail: `HTTP ${clicked.status}; configured destination and 26-char click reference ${ok ? "matched" : "not matched"} (no campaign/offer fields in the subid); single click, no redirect followed.`,
  };
}

export function summarizeVerification(results) {
  const passed = results.filter((result) => result.status === "pass").length;
  const failed = results.filter((result) => result.status === "fail").length;
  const skipped = results.filter((result) => result.status === "skip").length;
  return { status: failed ? "fail" : skipped ? "partial" : "pass", passed, failed, skipped };
}
