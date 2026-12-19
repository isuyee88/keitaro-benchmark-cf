/**
 * @module routes/admin/domains
 * @description Domain-specific admin routes for Cloudflare inventory, attachment orchestration, and health checks.
 */
import type { Context, Hono } from "hono";
import type { Env } from "../../types";
import { queryAll, queryOne } from "../../infra/db";
import { checkDomain, writeDomainCheck } from "../../lib/domain-check";
import {
  attachDomain,
  createCloudflareClient,
  createCloudflareSecurityReader,
  detachDomain,
  listCloudflareAccountDomains,
  loadDomainForCf,
  type CloudflareClient,
} from "../../lib/domain-orchestration";
import { invalidateHostPolicyCache } from "../../lib/host-policy";

function clientFor(ctx: Context<{ Bindings: Env }>): CloudflareClient {
  return (ctx.env as unknown as { CF_CLIENT?: CloudflareClient }).CF_CLIENT ?? createCloudflareClient(ctx.env);
}

async function handleDomainCloudflare(c: Context<{ Bindings: Env }>) {
  const row = await loadDomainForCf(c.env.DB, c.req.param("id") ?? "");
  if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  return c.json({
    ok: true,
    hostname: row.hostname,
    cf_status: row.cf_status ?? "external",
    cf_zone_id: row.cf_zone_id,
    cf_domain_id: row.cf_domain_id,
    cf_err_note: row.cf_err_note,
    cf_attached_at: row.cf_attached_at,
    cf_updated_at: row.cf_updated_at,
  });
}

async function handleDomainAttach(c: Context<{ Bindings: Env }>) {
  const out = await attachDomain(c.env.DB, clientFor(c), c.req.param("id") ?? "");
  if (out.ok && out.hostname) await invalidateHostPolicyCache(c.env, out.hostname);
  return c.json(
    {
      ok: out.ok,
      id: out.id,
      hostname: out.hostname,
      cf_status: out.status,
      ...(out.error ? { error: out.error } : {}),
      ...(out.compensation ? { compensation: out.compensation } : {}),
      ...(out.zoneId ? { cf_zone_id: out.zoneId } : {}),
    },
    out.httpStatus,
  );
}

async function handleDomainDetach(c: Context<{ Bindings: Env }>) {
  const out = await detachDomain(c.env.DB, clientFor(c), c.req.param("id") ?? "");
  if (out.ok && out.hostname) await invalidateHostPolicyCache(c.env, out.hostname);
  return c.json(
    {
      ok: out.ok,
      id: out.id,
      hostname: out.hostname,
      cf_status: out.status,
      ...(out.error ? { error: out.error } : {}),
      ...(out.compensation ? { compensation: out.compensation } : {}),
    },
    out.httpStatus,
  );
}

async function handleDomainCheck(c: Context<{ Bindings: Env }>) {
  const id = c.req.param("id") ?? "";
  const row = await queryOne<{ id: string; hostname: string }>(
    c.env.DB,
    "SELECT id, hostname FROM domains WHERE id = ? AND archived_at IS NULL",
    [id],
  );
  if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const result = await checkDomain(row.hostname, undefined, createCloudflareSecurityReader(c.env));
  const write = await writeDomainCheck(c.env, row, result);
  if (!write.changes)
    return c.json(
      { ok: false, status: 409, error: "Domain changed or was archived during the check; run the check again." },
      409,
    );
  return c.json({ ok: true, ...result });
}

/**
 * Registers `GET /cloudflare-inventory` on the domains router.
 * Must be called before `GET /:id` so `"cloudflare-inventory"` is not matched as `:id`.
 *
 * @param r - Domains sub-router.
 */
export function registerDomainInventoryRoute(r: Hono<{ Bindings: Env }>): void {
  r.get("/cloudflare-inventory", async (c) => {
    c.header("Cache-Control", "no-store");
    const inv = await listCloudflareAccountDomains(c.env);
    if (!inv.ok) return c.json({ ok: false, status: 502, error: inv.error }, 502);
    const existing = await queryAll<{ id: number | string; hostname: string }>(
      c.env.DB,
      "SELECT id, hostname FROM domains WHERE archived_at IS NULL",
    );
    const existingMap = new Map(existing.map((row) => [String(row.hostname).trim().toLowerCase(), String(row.id)]));
    return c.json({
      ok: true,
      zones: inv.zones.map((z) => ({ ...z, registeredDomainId: existingMap.get(z.name) ?? null })),
      workerDomains: inv.workerDomains.map((d) => ({
        ...d,
        registeredDomainId: existingMap.get(d.hostname) ?? null,
      })),
    });
  });
}

/**
 * Registers domain orchestration and health-check routes (`/:id/cloudflare`, `/:id/attach`,
 * `/:id/detach`, `/:id/reattach`, `/:id/check`).
 *
 * @param r - Domains sub-router.
 */
export function registerDomainRoutes(r: Hono<{ Bindings: Env }>): void {
  r.get("/:id/cloudflare", handleDomainCloudflare);
  r.post("/:id/attach", handleDomainAttach);
  r.post("/:id/detach", handleDomainDetach);
  r.post("/:id/reattach", handleDomainAttach);
  r.post("/:id/check", handleDomainCheck);
}
