import { WorkerEntrypoint } from "cloudflare:workers";
import { loadLiveClickConfig } from "./lib/live-click-config";
import { usesWorkersConfigCache } from "./lib/live-config-cache";
import type { Env } from "./types";

export class CachedClickConfig extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const campaignId = /^\/__cached-click-config\/([1-9][0-9]*)$/.exec(url.pathname)?.[1];
    if (
      request.method !== "GET" ||
      !campaignId ||
      !usesWorkersConfigCache(this.env, campaignId) ||
      !url.searchParams.get("version") ||
      !url.searchParams.has("epoch")
    ) {
      return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
    }

    // On a new generation, fill from primary so replica lag cannot seed a stale snapshot.
    const config = await loadLiveClickConfig(this.env.DB, campaignId, "primary");
    return config
      ? Response.json(config, { headers: { "Cache-Control": "public, max-age=60" } })
      : new Response(null, {
          status: 404,
          headers: { "Cache-Control": "no-store", "X-Cached-Config-Result": "absent" },
        });
  }
}
