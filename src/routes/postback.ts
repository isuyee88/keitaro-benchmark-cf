/**
 * Thin barrel and Hono router mount for the `/api/postback` conversion ingestion endpoint.
 *
 * @module routes/postback
 */

import { Hono } from "hono";

import type { Env } from "../types";
import {
  ATTRIBUTION_LOOKUP_RECOVERY_MS,
  ATTRIBUTION_LOOKUP_RETRY_INTERVAL_MS,
  readAttributionWithRecovery,
} from "./postback/attribution";
import { handlePostback } from "./postback/handler";

/** Hono router handling inbound conversion postbacks on `/api/postback`. */
export const postback = new Hono<{ Bindings: Env }>();

postback.on(["GET", "POST", "HEAD"], "/", handlePostback);
postback.on(["GET", "POST", "HEAD"], "/*", handlePostback);
postback.options("*", (c) => c.body(null, 200));

export { ATTRIBUTION_LOOKUP_RECOVERY_MS, ATTRIBUTION_LOOKUP_RETRY_INTERVAL_MS, readAttributionWithRecovery };
