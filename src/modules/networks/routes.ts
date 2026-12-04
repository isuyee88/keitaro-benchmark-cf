// modules/networks/routes.ts —— networks 域管理端子路由（#719 后端四层依赖：domain/routes）。
// 由 src/routes/admin.ts 的 entityRoutes("networks") 在 name === "networks" 时装配挂载，
// 路径相对 /api/admin/networks；鉴权由 app.ts 的 requireAdmin(/api/admin/*) 覆盖。
import { Hono } from "hono";

import type { Env } from "../../types";
import { generateNetworkPostbackKey } from "../../lib/network-postback-key";
import { isUniqueError } from "../shared/db-util";
import { registerConnectorRoutes } from "./connector/routes";

/**
 * 登记 networks 域专属子路由：每 Network 回传密钥管理（#666 A2）。
 * 行为与迁移前 admin.ts 内联块逐字节一致；保持导出以便装配入口单独注册。
 */
export function registerNetworkRoutes(r: Hono<{ Bindings: Env }>): void {
  // #666 A2：生成/轮换每 Network 回传密钥。库内只存 SHA-256 摘要，明文仅在本次响应返回一次。
  r.post("/:id/postback-key", async (c) => {
    const id = c.req.param("id");
    const generated = await generateNetworkPostbackKey();
    let changes: number;
    try {
      const res = await c.env.DB.prepare(
        "UPDATE networks SET postback_key_hash = ?, postback_key_prefix = ?, postback_key_rotated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL",
      )
        .bind(generated.hash, generated.prefix, id)
        .run();
      changes = Number(res.meta?.changes ?? 0);
    } catch (e) {
      if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
      throw e;
    }
    if (changes === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, key: generated.key, prefix: generated.prefix });
  });
  // 吊销：清空摘要后旧密钥立即失效（下一次回传即 401）。
  r.delete("/:id/postback-key", async (c) => {
    const res = await c.env.DB.prepare(
      "UPDATE networks SET postback_key_hash = NULL, postback_key_prefix = NULL, postback_key_rotated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL",
    )
      .bind(c.req.param("id"))
      .run();
    if (Number(res.meta?.changes ?? 0) === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true });
  });

  // 深度拓展（联盟 API 集成 P1）：connector 配置 + offer/转化同步。见 connector/routes.ts。
  registerConnectorRoutes(r);
}
