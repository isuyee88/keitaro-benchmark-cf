/**
 * @module routes/admin
 * @description Single mounted admin entity router composing sub-routers under `/api/admin/<entity>` behind `app.ts` `requireAdmin`.
 */
import { Hono } from "hono";
import type { Env } from "../types";
import { ENTITIES, type EntityDef, type EntityName } from "../lib/entities";
import { LandingDeliveryPublisherRequiredError } from "../lib/runtime-publication";
import { registerNetworkRoutes } from "../modules/networks/routes";
import { registerSourceConnectorRoutes } from "../modules/sources/connector/routes";
import { registerCampaignRoutes } from "./admin/campaigns";
import { registerDomainInventoryRoute, registerDomainRoutes } from "./admin/domains";
import { registerEntityBulkRoutes } from "./admin/entity-bulk";
import { archiveEntityObject, createEntityObject } from "./admin/entity-create-archive";
import { registerEntityListRoutes } from "./admin/entity-list";
import { updateEntityObject } from "./admin/entity-update";
import { registerFlowMonitoringRoutes } from "./admin/flows-monitoring";
import { registerLandingRoutes, registerOfferRoutes } from "./admin/offers-landings";
import { readObject } from "./admin/shared";

/**
 * Creates the Hono sub-router for a single managed entity mounted by `src/app.ts` at `/api/admin/<entity>`.
 *
 * @param name - Registered entity name.
 * @returns Configured Hono router with CRUD, bulk, and entity-specific endpoints.
 */
export function entityRoutes(name: EntityName): Hono<{ Bindings: Env }> {
  const def: EntityDef = ENTITIES[name];
  const r = new Hono<{ Bindings: Env }>();
  r.onError((error, c) => {
    if (error instanceof LandingDeliveryPublisherRequiredError)
      return c.json({ ok: false, status: 409, code: error.code, error: error.message }, 409);
    throw error;
  });

  if (name === "domains") registerDomainInventoryRoute(r);
  registerEntityListRoutes(r, name, def);
  registerEntityBulkRoutes(r, name, def);

  if (name === "offers") registerOfferRoutes(r);
  if (name === "landings") registerLandingRoutes(r);
  if (name === "domains") registerDomainRoutes(r);
  if (name === "flows") registerFlowMonitoringRoutes(r);
  if (name === "campaigns") registerCampaignRoutes(r);
  if (name === "networks") registerNetworkRoutes(r);
  if (name === "sources") registerSourceConnectorRoutes(r);

  r.post("/", async (c) => {
    const body = await readObject(c);
    if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
    return createEntityObject(c, name, body);
  });
  r.put("/:id", async (c) => {
    const body = await readObject(c);
    if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
    return updateEntityObject(c, name, c.req.param("id"), body);
  });
  r.delete("/:id", async (c) => {
    return archiveEntityObject(c, name, c.req.param("id"));
  });

  return r;
}
