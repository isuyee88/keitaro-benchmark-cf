/**
 * Worker A (Data Plane) slim entrypoint (`keitaro-benchmark-cf`, #1899 Stage 2).
 *
 * Hosts ONLY the high-frequency click/LP/CTA/postback router (`clickApp`), Durable Object classes
 * (`UniqueShard`, `ClickContextShard`, `GlobalUniqueShard`), and `IpdbSnapshot` Workers Caching
 * entrypoint. Cron (`scheduled`) and Queue (`queue`) consumers live strictly in Worker B
 * (`src/index-admin.ts`).
 *
 * @module src/index-click
 */

import { clickApp } from "./app-click";
import { UniqueShard } from "./durable/UniqueShard";
import { ClickContextShard } from "./durable/ClickContextShard";
import { GlobalUniqueShard } from "./durable/GlobalUniqueShard";
import { IpdbSnapshot } from "./entrypoints/ipdb-snapshot";

export default {
  fetch: clickApp.fetch,
};

export { UniqueShard, ClickContextShard, GlobalUniqueShard, IpdbSnapshot };
