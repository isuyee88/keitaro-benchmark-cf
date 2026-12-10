// routes/settings.ts —— M6.4 设置读写（/api/admin/settings）。
// GET  /            → 全部设置（代码默认值 + D1 覆盖）
// PUT  /:key        → 保存一页设置（key ∈ SETTINGS_SCHEMAS 白名单），成功写审计
// GET  /audit       → #14 设置变更审计（操作者 + 前后值，新→旧）
// 鉴权：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复。
import { Hono } from "hono";

import type { Env } from "../types";
import { executeSql, queryAll, queryOne } from "../infra/db";
import {
  SETTINGS_KEYS,
  isSettingsKey,
  mergeStoredSettings,
  parseSettingsValue,
  effectiveArchiveRetentionDays,
  type SettingsKey,
  type BotSettings,
} from "../lib/settings";
import { importUaRules } from "../../shared/bot-ua";
import { refreshRuntimeSettings } from "../lib/runtime-settings";
import { listSettingsAudit, writeSettingsAudit, AUDIT_VIEW_LIMIT, toAuditView } from "../lib/settings-audit";
import { adminClaimsOf, bearerToken } from "../lib/auth";
import { verifyJwt } from "../lib/jwt";
import { canAccess, parsePermissions, type Role } from "../lib/users";
import { batchInsertAdminLogs } from "../lib/admin-logs";
import { bumpLiveConfigVersion } from "../lib/live-config-cache";
import { normalizeBotIpLists } from "./bot-ua-settings";
import { loadFxRates, upsertFxRates } from "../lib/fx-rates";
import { z } from "zod";

export const settings = new Hono<{ Bindings: Env }>();

async function botSettingsRevision(value: string | null): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `"${Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("")}"`;
}

async function readRows(env: Env): Promise<Array<{ key: string; value: string }>> {
  return queryAll<{ key: string; value: string }>(env.DB, "SELECT key, value FROM app_settings");
}

settings.get("/", async (c) => {
  // 响应含 POSTBACK_KEY（仅管理员或 settings:write 可见）；禁止任何中间层缓存。
  c.header("Cache-Control", "no-store");
  try {
    const rows = await readRows(c.env);
    const claims = adminClaimsOf(c);
    const role: Role = claims?.role ?? "administrator";
    const permissions = parsePermissions(JSON.stringify(claims?.permissions ?? {}));
    const canRevealKey = role === "administrator" || canAccess(role, permissions, "settings", "write");
    const rawKey = c.env.POSTBACK_KEY ?? "";
    const hasKey = rawKey.length > 0;
    if (!canRevealKey) {
      await batchInsertAdminLogs(c.env.DB, [
        {
          category: "settings",
          entityType: "settings",
          action: "postback_key_masked",
          method: "GET",
          url: "/api/admin/settings",
          status: 200,
          metadata: JSON.stringify({ actor: claims?.sub ?? "unknown", role }),
        },
      ]);
    }
    // GET is read-only. Cron and settings writes publish the runtime snapshot.
    return c.json({
      ok: true,
      keys: SETTINGS_KEYS,
      settings: mergeStoredSettings(rows),
      // #499 D08：只读 effective 元数据——Archive 打开时实际生效的逐字段保留值
      // （与 src/routes/archive.ts 共用解释 helper；显示默认/草稿≠运行值时可正确披露）。
      settingsEffective: {
        system: {
          archiveRetentionDays: effectiveArchiveRetentionDays(rows.find((row) => row.key === "system")?.value),
        },
      },
      botSettingsRevision: await botSettingsRevision(rows.find((row) => row.key === "bots")?.value ?? null),
      // #1192 F2：仅当 administrator 或持有 settings:write 时返回明文 key；只读账号返回掩码。
      postback: canRevealKey
        ? { path: "/api/postback", key: rawKey, hasKey, method: "POST" }
        : { path: "/api/postback", key: hasKey ? "••••" : "", hasKey, hint: hasKey ? "••••" : "", method: "POST" },
    });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "settings query failed" }, 502);
  }
});

settings.get("/audit", async (c) => {
  // 审计含操作者与设置全文；与 GET / 同策略禁止缓存。
  c.header("Cache-Control", "no-store");
  try {
    if (c.req.query("projection") === "view") {
      // #613：view 在 SQL 读取前封顶 25（不先读 200 再 slice）；非 view 契约保持原样。
      const requested = Number(c.req.query("limit"));
      const cappedViewLimit = String(
        Number.isInteger(requested) && requested > 0 ? Math.min(requested, AUDIT_VIEW_LIMIT) : AUDIT_VIEW_LIMIT,
      );
      const rows = await listSettingsAudit(c.env, cappedViewLimit);
      return c.json({
        ok: true,
        projection: "view",
        limit: AUDIT_VIEW_LIMIT,
        rows: rows.map(toAuditView),
      });
    }
    const rows = await listSettingsAudit(c.env, c.req.query("limit"));
    return c.json({ ok: true, rows });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "audit query failed" }, 502);
  }
});

const fxRateEntrySchema = z.object({
  baseCurrency: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, "baseCurrency must be ISO-4217"),
  quoteCurrency: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, "quoteCurrency must be ISO-4217"),
  rate: z.number().finite().positive().max(1e9),
  source: z.string().trim().min(1).max(32).optional(),
});

const fxRatesPutSchema = z.object({
  rates: z.array(fxRateEntrySchema).min(1).max(200),
});

settings.get("/fx-rates", async (c) => {
  c.header("Cache-Control", "no-store");
  try {
    const { rows, rates } = await loadFxRates(c.env);
    return c.json({ ok: true, rows, rates });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "fx-rates query failed" }, 502);
  }
});

settings.put("/fx-rates", async (c) => {
  c.header("Cache-Control", "no-store");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }
  const parsed = fxRatesPutSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        ok: false,
        status: 400,
        error: "validation failed",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      400,
    );
  }
  try {
    const rows = await upsertFxRates(
      c.env.DB,
      parsed.data.rates,
      c.env.DOMAIN_CONFIG_CACHE,
      c.env.ENVIRONMENT || "production",
    );
    const { rates } = await loadFxRates(c.env);
    return c.json({ ok: true, rows, rates });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "fx-rates write failed" }, 502);
  }
});

settings.put("/:key", async (c) => {
  c.header("Cache-Control", "no-store");
  const key = c.req.param("key");
  if (!isSettingsKey(key)) {
    return c.json({ ok: false, status: 400, error: `unknown settings key: ${key}` }, 400);
  }
  const revision = key === "bots" ? c.req.header("if-match") : undefined;
  if (revision !== undefined && !/^"[0-9a-f]{64}"$/.test(revision))
    return c.json({ ok: false, status: 400, error: "A single Bot settings revision is required." }, 400);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }

  let value: Record<string, unknown>;
  try {
    value = parseSettingsValue(key as SettingsKey, body);
  } catch (e: any) {
    return c.json(
      {
        ok: false,
        status: 400,
        error: "validation failed",
        issues: (e?.issues ?? []).map((i: any) => ({ path: (i.path ?? []).join("."), message: i.message })),
      },
      400,
    );
  }

  try {
    // #14：审计的 before 取写入前的原始行（首存为 null，表示该页此前是代码默认值）。
    const prev = await queryOne<{ value: string }>(c.env.DB, "SELECT value FROM app_settings WHERE key = ?", [key]);
    if (revision !== undefined && revision !== (await botSettingsRevision(prev?.value ?? null)))
      return c.json({ ok: false, status: 412, error: "Bot settings changed. Reload before saving again." }, 412);

    // Older clients do not know the catalog field. An explicit [] still clears it.
    const preserveCatalog = key === "bots" && body && typeof body === "object" && !Object.hasOwn(body, "uaRules");
    if (preserveCatalog && prev) {
      const stored = mergeStoredSettings([{ key: "bots", value: prev.value }]).bots as BotSettings;
      const transferred = importUaRules(stored.uaRules, [], String(value.extraSignatures ?? ""));
      value = parseSettingsValue("bots", {
        ...value,
        uaRules: stored.uaRules,
        extraSignatures: transferred.extraSignatures,
      });
    }
    // #500：Bot IP 名单保存规范化（前端已先归一；后端权威持久化再归一一次，防止绕过前端直写）。
    // 仅归一 extraIpList / trustedIpList；runtime 读取不做归并（避免点击热路径额外 CPU）。
    if (key === "bots") value = normalizeBotIpLists(value);

    const saved = await executeSql(
      c.env.DB,
      `INSERT INTO app_settings (key, value)
       SELECT ?, ? WHERE ? = 0 OR (SELECT value FROM app_settings WHERE key = ?) IS ?
       ON CONFLICT(key) DO UPDATE SET value = excluded.value,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE ? = 0 OR app_settings.value = ?`,
      [
        key,
        JSON.stringify(value),
        preserveCatalog || revision !== undefined ? 1 : 0,
        key,
        prev?.value ?? null,
        preserveCatalog || revision !== undefined ? 1 : 0,
        prev?.value ?? null,
      ],
    );
    if (revision !== undefined && saved.changes === 0)
      return c.json({ ok: false, status: 412, error: "Bot settings changed. Reload before saving again." }, 412);
    if (preserveCatalog && saved.changes === 0)
      return c.json({ ok: false, status: 409, error: "Bot settings changed. Reload before saving again." }, 409);
    // 写穿运行时快照：下次点击立即读到新值；缓存写失败不阻断保存（loadRuntimeSettings 会降级默认值）。
    await refreshRuntimeSettings(c.env);
    // Global Bot settings are embedded in each routing snapshot. A new generation
    // retires those snapshots without purging unrelated cached assets.
    if (key === "bots") await bumpLiveConfigVersion(c.env);
    // 操作者来自 requireAdmin 已验过的同一枚 JWT；解不出 sub 时记 "unknown"（不伪造身份）。
    const claims = await verifyJwt(bearerToken(c.req.header("authorization")) ?? "", c.env.ADMIN_JWT_SECRET);
    await writeSettingsAudit(c.env, key as SettingsKey, claims?.sub || "unknown", prev?.value ?? null, value);
    return c.json({ ok: true, key, value });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "settings write failed" }, 502);
  }
});
