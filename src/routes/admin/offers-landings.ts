/**
 * @module routes/admin/offers-landings
 * @description Offer-specific (capacity, probe, CSV import) and landing-specific (ZIP/media, simulate, references) routes.
 */
import type { Context, Hono } from "hono";
import type { Env } from "../../types";
import { queryAll, queryOne } from "../../infra/db";
import { ENTITIES } from "../../lib/entities";
import { handleOfferProbeOutcome, probeOfferLink } from "../../lib/offer-link-probe";
import { readOfferCapacity } from "../../lib/offer-capacity";
import { OFFER_IMPORT_MAX_ROWS, validateOfferImportRow } from "../../lib/offer-import";
import { registerLandingMediaRoutes, registerLandingZipRoutes } from "../../modules/landings/routes";
import { simulateLandingByAlias, type LandingAliasRow } from "../../lib/landing-alias";
import { createEntityObject } from "./entity-create-archive";
import { updateEntityObject } from "./entity-update";
import { readObject } from "./shared";

async function handleOfferCapacity(c: Context<{ Bindings: Env }>) {
  try {
    const capacity = await readOfferCapacity(c.env.DB, c.req.param("id") ?? "");
    return capacity ? c.json({ ok: true, capacity }) : c.json({ ok: false, status: 404, error: "not found" }, 404);
  } catch {
    return c.json({ ok: false, status: 503, error: "Offer capacity unavailable" }, 503);
  }
}

async function handleOfferProbe(c: Context<{ Bindings: Env }>) {
  const id = c.req.param("id") ?? "";
  const row = await queryOne<Record<string, unknown>>(
    c.env.DB,
    "SELECT id, name, url, on_dead_link, alternative_offer_id FROM offers WHERE id = ? AND archived_at IS NULL",
    [id],
  );
  if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const probe = await probeOfferLink(String(row.url));
  const outcome = await handleOfferProbeOutcome(
    c.env.DB,
    c.env.DOMAIN_CONFIG_CACHE,
    { FEISHU_WEBHOOK_URL: c.env.FEISHU_WEBHOOK_URL },
    {
      id: String(row.id),
      name: String(row.name),
      url: String(row.url),
      on_dead_link: typeof row.on_dead_link === "string" ? row.on_dead_link : null,
      alternative_offer_id: row.alternative_offer_id != null ? String(row.alternative_offer_id) : null,
    },
    probe,
  );
  return c.json({ ok: true, probe, outcome });
}

function mergeOfferUpdateBody(
  existing: Record<string, unknown>,
  provided: Record<string, unknown>,
): Record<string, unknown> {
  const base: Record<string, unknown> = {};
  for (const field of ENTITIES.offers.fields) if (field in existing) base[field] = existing[field];
  return { ...base, ...provided };
}

type ImportRowOutcome = "inserted" | "updated" | "skipped" | "valid_dry_run" | "failed";

async function upsertOfferImportRow(
  c: Context<{ Bindings: Env }>,
  existing: Record<string, unknown> | null,
  data: Record<string, unknown>,
): Promise<{ status: ImportRowOutcome; reason?: string }> {
  const action = existing ? "update" : "create";
  try {
    const response = existing
      ? await updateEntityObject(c, "offers", String(existing.id), data)
      : await createEntityObject(c, "offers", data);
    if (response.status >= 400) {
      const res = (await response.json().catch(() => ({}))) as { error?: string };
      return { status: "failed", reason: res.error ?? `${action} failed (${response.status})` };
    }
    return { status: existing ? "updated" : "inserted" };
  } catch {
    return { status: "failed", reason: `${action} failed` };
  }
}

async function processOfferImportRow(
  c: Context<{ Bindings: Env }>,
  rawRow: unknown,
  index: number,
  seenKeys: Set<string>,
  dryRun: boolean,
): Promise<{ status: ImportRowOutcome; reason?: string }> {
  const raw = rawRow !== null && typeof rawRow === "object" ? (rawRow as Record<string, unknown>) : {};
  const parsed = validateOfferImportRow(raw, index + 1);
  if ("error" in parsed) return { status: "failed", reason: parsed.error.message };
  const { rec } = parsed;
  const key = `${rec.name}\u0000${rec.networkId ?? ""}`;
  if (seenKeys.has(key)) return { status: "skipped", reason: "duplicate within file (skip)" };
  seenKeys.add(key);
  const provided: Record<string, unknown> = { name: rec.name, url: rec.url, status: rec.status };
  if (rec.networkId !== undefined) provided.network_id = rec.networkId;
  const networkValue = rec.networkId ?? null;
  const existing = await queryOne<Record<string, unknown>>(
    c.env.DB,
    `SELECT * FROM offers WHERE name = ? AND ${networkValue === null ? "network_id IS NULL" : "network_id = ?"} AND archived_at IS NULL LIMIT 1`,
    networkValue === null ? [rec.name] : [rec.name, networkValue],
  );
  const parsedSchema = ENTITIES.offers.schema.safeParse(existing ? mergeOfferUpdateBody(existing, provided) : provided);
  if (!parsedSchema.success) {
    return { status: "failed", reason: parsedSchema.error.issues.map((issue) => issue.message).join("; ") };
  }
  if (dryRun) return { status: "valid_dry_run" };
  return upsertOfferImportRow(c, existing, parsedSchema.data as Record<string, unknown>);
}

async function handleOfferImport(c: Context<{ Bindings: Env }>) {
  const body = await readObject(c);
  if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
  const rawRows = body.rows;
  if (!Array.isArray(rawRows) || rawRows.length === 0)
    return c.json({ ok: false, status: 400, error: "rows must be a non-empty array" }, 400);
  if (rawRows.length > OFFER_IMPORT_MAX_ROWS)
    return c.json({ ok: false, status: 400, error: `too many rows, max ${OFFER_IMPORT_MAX_ROWS} per request` }, 400);
  const dryRun = body.dryRun === true;
  let valid = 0;
  let inserted = 0;
  let updated = 0;
  const skipped: Array<{ index: number; reason: string }> = [];
  const failed: Array<{ index: number; reason: string }> = [];
  const seenKeys = new Set<string>();
  for (let index = 0; index < rawRows.length; index += 1) {
    const out = await processOfferImportRow(c, rawRows[index], index, seenKeys, dryRun);
    if (out.status === "skipped") skipped.push({ index, reason: out.reason ?? "skipped" });
    else if (out.status === "failed") failed.push({ index, reason: out.reason ?? "failed" });
    else {
      valid += 1;
      if (out.status === "inserted") inserted += 1;
      else if (out.status === "updated") updated += 1;
    }
  }
  return c.json({ ok: true, total: rawRows.length, valid, inserted, updated, skipped, failed, dryRun });
}

/**
 * Registers offer-specific routes (`/:id/capacity`, `/:id/probe`, `/import`).
 *
 * @param r - Offers sub-router.
 */
export function registerOfferRoutes(r: Hono<{ Bindings: Env }>): void {
  r.get("/:id/capacity", handleOfferCapacity);
  r.post("/:id/probe", handleOfferProbe);
  r.post("/import", handleOfferImport);
}

/**
 * Registers landing-specific routes (ZIP upload, media routes, `/:id/simulate`, `/:id/references`).
 *
 * @param r - Landings sub-router.
 */
export function registerLandingRoutes(r: Hono<{ Bindings: Env }>): void {
  registerLandingZipRoutes(r);
  registerLandingMediaRoutes(r);

  r.post("/:id/simulate", async (c) => {
    if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
    const id = c.req.param("id") ?? "";
    const row = await queryOne<LandingAliasRow>(
      c.env.DB,
      "SELECT id, campaign_id, name, type, html, url, redirect_type, action_type, action_payload, domain_id, alias, routing_rules, state FROM landings WHERE id = ? AND archived_at IS NULL",
      [id],
    );
    if (!row) return c.json({ ok: false, status: 404, error: "Landing not found" }, 404);
    const body = (await readObject(c)) ?? {};
    const country = typeof body.country === "string" ? body.country.trim().toUpperCase() : "US";
    const ua = typeof body.ua === "string" && body.ua.trim() ? body.ua.trim() : "Mozilla/5.0";
    const sub1 = typeof body.subId1 === "string" ? body.subId1.trim() : "";
    const url = new URL(`https://sim.invalid/${row.alias || "preview"}`);
    if (sub1) url.searchParams.set("sub_id_1", sub1);
    const req = new Request(url.toString(), { headers: { "user-agent": ua, "cf-ipcountry": country } });
    return c.json({ ok: true, simulation: simulateLandingByAlias(row, req) });
  });

  r.get("/:id/references", async (c) => {
    if (!c.env.DB) return c.json({ ok: false, status: 503, error: "database unavailable" }, 503);
    const id = c.req.param("id") ?? "";
    const rows = await queryAll<{
      flow_id: number;
      flow_name: string;
      campaign_id: number | null;
      campaign_name: string | null;
    }>(
      c.env.DB,
      `SELECT DISTINCT f.id AS flow_id, f.name AS flow_name, c.id AS campaign_id, c.name AS campaign_name
         FROM flows f
         LEFT JOIN campaign_flows cf ON cf.flow_id = f.id
         LEFT JOIN campaigns c ON c.id = COALESCE(cf.campaign_id, CAST(f.campaign_id AS INTEGER)) AND c.archived_at IS NULL
        WHERE f.archived_at IS NULL
          AND (
            CAST(f.landing_id AS TEXT) = ?
            OR EXISTS (SELECT 1 FROM flow_landing_pool flp WHERE flp.flow_id = f.id AND CAST(flp.landing_id AS TEXT) = ?)
            OR EXISTS (SELECT 1 FROM flow_schema_rows fsr WHERE fsr.flow_id = f.id AND CAST(fsr.landing_id AS TEXT) = ?)
          )
        ORDER BY f.id DESC LIMIT 50`,
      [id, id, id],
    );
    return c.json({ ok: true, references: rows });
  });
}
