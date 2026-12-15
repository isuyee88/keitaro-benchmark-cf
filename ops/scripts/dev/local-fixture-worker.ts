// Local Vite entry only. Production builds always use src/index.ts via wrangler.jsonc.
import worker, { UniqueShard, ClickContextShard, GlobalUniqueShard } from "../../../src/index";
import { bumpLiveConfigVersion, readLiveConfigVersion } from "../../../src/lib/live-config-cache";
import type { Env } from "../../../src/types";
export { UniqueShard, ClickContextShard, GlobalUniqueShard };

// No real external request can leave the offline application, including cron/helpers.
globalThis.fetch = async () => {
  throw new Error("Local fixture outbound request blocked");
};
type FixtureEnv = Env & { FIXTURE_IDENTITY: string };
export default {
  async fetch(request: Request, env: FixtureEnv, ctx: ExecutionContext) {
    if (env.ENVIRONMENT !== "local-fixture") return new Response("Fixture entry requires local mode", { status: 503 });
    const url = new URL(request.url);
    if (url.pathname === "/__fixture/identity") {
      const schema = await env.DB.prepare("SELECT value FROM app_meta WHERE key='schema_version'").first<{
        value: string;
      }>();
      return Response.json({
        ...JSON.parse(env.FIXTURE_IDENTITY),
        db: schema?.value,
        remoteBindings: false,
        environment: "local-fixture",
      });
    }
    // hermetic fixture 从未走过管理端 bump 路径 → KV `livecfg:v1:version` 缺失 →
    // readLiveConfigVersion 返回 null → 每次点击 bypass 到 D1 且不写任何缓存层，
    // 缓存命中率恒为 0（与生产稳态不符，perf gate 因此恒红）。
    // 这里显式播种一次版本 token，使门禁测的是生产等价稳态。仅 fixture 环境可用。
    if (url.pathname === "/__fixture/seed-livecfg-version" && request.method === "POST") {
      await bumpLiveConfigVersion(env, { caller: "dev_fixture", reason: "fixture_reset" });
      return Response.json({ ok: true, version: await readLiveConfigVersion(env) });
    }
    if (url.pathname === "/__fixture/outbound-check") {
      let outboundBlocked = false;
      try {
        await fetch("https://fixture-egress.invalid/");
      } catch (error) {
        outboundBlocked = error instanceof Error && error.message === "Local fixture outbound request blocked";
      }
      return Response.json({ outboundBlocked });
    }
    if (url.pathname === "/__fixture/d1-contract" && request.method === "POST") {
      const id = crypto.randomUUID();
      const session = env.DB.withSession("first-primary");
      await session.prepare("INSERT INTO local_fixture_probe(id,value) VALUES(?,?)").bind(id, "saved").run();
      const saved = await session
        .prepare("SELECT value FROM local_fixture_probe WHERE id=?")
        .bind(id)
        .first<{ value: string }>();
      let rejected = false;
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO local_fixture_probe(id,value) VALUES(?,?)").bind(
            id + "-rollback",
            "must-rollback",
          ),
          env.DB.prepare("INSERT INTO local_fixture_probe(id,value) VALUES(?,?)").bind(id, "duplicate"),
        ]);
      } catch {
        rejected = true;
      }
      const absent = await env.DB.prepare("SELECT id FROM local_fixture_probe WHERE id=?")
        .bind(id + "-rollback")
        .first();
      return Response.json({
        sessionReadAfterWrite: saved?.value === "saved",
        batchRollback: rejected && absent === null,
        cloudSessionConsistencyTested: false,
      });
    }
    if (["/__fixture/offer", "/__fixture/alternative", "/__fixture/receiver"].includes(url.pathname))
      return new Response("<!doctype html><title>Local fixture receiver</title>Local fixture destination", {
        headers: { "content-type": "text/html" },
      });
    return worker.fetch(request, env, ctx);
  },
};
