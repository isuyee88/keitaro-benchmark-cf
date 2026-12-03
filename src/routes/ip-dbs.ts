// routes/ip-dbs.ts —— Geo & IP DBs 管理 API（/api/admin/ip-dbs）。
// 统一守卫：src/app.ts 的 requireAdmin 已覆盖 /api/admin/*；本文件不再重复鉴权，no-store 兜底同中间件。
// GET  → 目录 + 归一化配置 + 每源抓取状态（无行回落 status:"never"）。
// POST /update → 手动更新：缺 ids 用配置里启用的 source，否则显式 ids；未知/超长 400，锁 409，无 KV 503，其它 502。
import { Hono } from "hono";
import type { Context } from "hono";

import type { Env } from "../types";
import { IP_DB_SOURCES } from "../../shared/ip-db-sources";
import { IpDbLockedError, isIpDbLocked, loadIpDbConfig, updateIpDbSources } from "../lib/ip-dbs";
import { readIpDbStates, type IpDbState } from "../lib/ip-db-state";
import { readIpIndexStatus, rebuildIpReputationIndex } from "../lib/ip-reputation-build";
import { noStore } from "../lib/cache";

function neverState(sourceId: string): IpDbState {
  return {
    sourceId,
    status: "never",
    lastAttemptAt: null,
    lastSuccessAt: null,
    etag: null,
    lastModified: null,
    bytes: null,
    records: null,
    sha256: null,
    httpStatus: null,
    error: null,
  };
}

async function readBody(c: Context<{ Bindings: Env }>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const ipDbs = new Hono<{ Bindings: Env }>();

ipDbs.get("/", async (c) => {
  noStore(c);
  try {
    const config = await loadIpDbConfig(c.env.DB);
    const states = await readIpDbStates(c.env.DB);
    const sources = IP_DB_SOURCES.map((src) => {
      const setting = config.sources[src.id];
      return {
        ...src,
        enabled: setting.enabled,
        cadence: setting.cadence,
        state: states.get(src.id) ?? neverState(src.id),
      };
    });
    const index = c.env.IP_DB_CACHE ? await readIpIndexStatus(c.env) : null;
    return c.json({ ok: true, config, sources, index });
  } catch {
    return c.json({ ok: false, status: 502, error: "failed to load ip dbs" }, 502);
  }
});

/** 手动重建 IP 信誉索引（派生数据）。抓取 run 持锁期间返回 409。 */
ipDbs.post("/index/rebuild", async (c) => {
  noStore(c);
  if (!c.env.IP_DB_CACHE) {
    return c.json({ ok: false, status: 503, error: "IP_DB_CACHE missing" }, 503);
  }
  try {
    if (await isIpDbLocked(c.env.DB)) {
      return c.json({ ok: false, status: 409, error: "update already running" }, 409);
    }
    const config = await loadIpDbConfig(c.env.DB);
    const result = await rebuildIpReputationIndex(c.env, config);
    return c.json({ ok: true, index: result });
  } catch {
    return c.json({ ok: false, status: 502, error: "index rebuild failed" }, 502);
  }
});

ipDbs.post("/update", async (c) => {
  noStore(c);
  if (!c.env.IP_DB_CACHE) {
    return c.json({ ok: false, status: 503, error: "IP_DB_CACHE missing" }, 503);
  }

  const body = await readBody(c);
  // body 必须可解析为对象；缺 body 或非对象的 JSON 都按 400 处理（ids 缺失走配置默认，见下）。
  let ids: string[];
  if (body === null) {
    return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
  }

  if (body.ids === undefined) {
    const config = await loadIpDbConfig(c.env.DB);
    ids = IP_DB_SOURCES.filter((src) => config.sources[src.id].enabled).map((src) => src.id);
  } else {
    if (!Array.isArray(body.ids)) {
      return c.json({ ok: false, status: 400, error: "ids must be an array of strings" }, 400);
    }
    if (body.ids.length > IP_DB_SOURCES.length) {
      return c.json({ ok: false, status: 400, error: `ids must be at most ${IP_DB_SOURCES.length} entries` }, 400);
    }
    for (const id of body.ids) {
      if (typeof id !== "string" || !IP_DB_SOURCES.some((src) => src.id === id)) {
        return c.json({ ok: false, status: 400, error: "unknown source id" }, 400);
      }
    }
    ids = [...new Set(body.ids as string[])];
  }

  try {
    const results = await updateIpDbSources(c.env, ids);
    return c.json({ ok: true, results });
  } catch (err) {
    if (err instanceof IpDbLockedError) {
      return c.json({ ok: false, status: 409, error: "update already running" }, 409);
    }
    return c.json({ ok: false, status: 502, error: "update failed" }, 502);
  }
});
