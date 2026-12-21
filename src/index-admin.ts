/**
 * @module src/index-admin
 * Worker B (control plane) entry point skeleton.
 * Smart Placement keeps admin APIs, reports, Cron, and queue consumers close to D1.
 * Durable Object classes and IpdbSnapshot remain strictly outside Worker B.
 */
import { app } from "./app";
import { scheduled } from "./cron";
import { dispatchQueueBatch } from "./lib/queue-dispatch";

export default {
  fetch: app.fetch,
  scheduled,
  queue: dispatchQueueBatch,
};
