/**
 * @module src/index-admin
 * Worker B (control plane) entry point skeleton.
 * Smart Placement keeps admin APIs, reports, Cron, and queue consumers close to D1.
 * Durable Object classes and IpdbSnapshot remain strictly outside Worker B.
 */
import { app } from "./app";
import { scheduled } from "./cron";
import { handlePlacementTelemetryQueue } from "./lib/placement-telemetry";

export default {
  fetch: app.fetch,
  scheduled,
  queue: handlePlacementTelemetryQueue,
};
