// routes/exports.ts —— F7 #34 导出记录（/api/admin/exports）。
// GET  /            → 导出历史（created_at/id 倒序，limit/offset/q/snapshot_id）
// POST /            → 前端导出完成后记录一行（fileName/format/content）
// GET  /:id/download→ 以 text/csv 下载该导出内容（BOM + CRLF 由前端写入时统一）
// DELETE /:id       → 删除一条导出记录
// 鉴权：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复。
import { Hono } from "hono";
import { z } from "zod";

import { batchInsertAdminLogs } from "../lib/admin-logs";
import { adminClaimsOf } from "../lib/auth";
import { serializeEntityRows } from "../lib/entities";
import { executeBatch, executeSql, prepareStmt, queryOne } from "../infra/db";
import type { Env } from "../types";
import { EXPORT_MAX_CONTENT_BYTES } from "../../shared/export-limits";

export const exports = new Hono<{ Bindings: Env }>();

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 100;
// 单条导出内容上限 ~2 MB；超限拒绝写入，避免 D1 行膨胀。
const MAX_CONTENT_BYTES = EXPORT_MAX_CONTENT_BYTES;
const EXPORT_R2_POINTER_PREFIX = "__r2_export__:";
const EXPORT_R2_POINTER_RE =
  /^__r2_export__:(exports\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.csv)$/i;

function parseExportR2Key(content: string | null | undefined): string | null {
  if (!content) return null;
  const m = EXPORT_R2_POINTER_RE.exec(content);
  return m ? m[1] : null;
}

interface ExportRow {
  id: string;
  file_name: string;
  format: string;
  size_bytes: number;
  content: string;
  created_by: string | null;
}

/** #1746 E-7：非管理员 member 仅可访问本人创建的导出记录；administrator 与单管理员会话保持全量访问。 */
function canAccessExport(claims: ReturnType<typeof adminClaimsOf>, createdBy: string | null | undefined): boolean {
  if (!claims) return false;
  if (claims.role !== "member") return true;
  const actor = claims.sub?.trim() || "";
  const owner = createdBy?.trim() || "";
  return actor.length > 0 && owner.length > 0 && actor === owner;
}

const MAX_FILE_NAME = 255;

const postExportBodySchema = z
  .object({
    fileName: z.string().refine((n) => {
      const s = n.trim();
      return s.length > 0 && s.length <= MAX_FILE_NAME && !/[/\\]/.test(s);
    }, "fileName required (<=255 chars, no path)"),
    format: z.literal("csv", { error: "format must be 'csv'" }),
    content: z.string().min(1, "content required"),
  })
  .strict();

/** limit/offset 分页校验：limit [1,MAX]、offset 非负且和不超过安全整数。 */
function readExportPagination(
  query: (key: string) => string | undefined,
): { ok: true; limit: number; offset: number } | { ok: false; error: string } {
  const rawLimit = query("limit");
  const limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
    return { ok: false, error: `bad ?limit=, 1..${MAX_LIMIT}` };
  const offset = Number(query("offset") ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + limit))
    return { ok: false, error: "offset must be a non-negative safe integer" };
  return { ok: true, limit, offset };
}

/** snapshot_id：缺省 undefined；须为非负安全整数。 */
function readExportSnapshot(
  query: (key: string) => string | undefined,
): number | undefined | { ok: false; error: string } {
  const raw = query("snapshot_id");
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (raw === "" || !Number.isSafeInteger(parsed) || parsed < 0)
    return { ok: false, error: "snapshot_id must be a non-negative safe integer" };
  return parsed;
}

function parseExportListQuery(
  query: (key: string) => string | undefined,
):
  | { ok: true; limit: number; offset: number; requestedSnapshot?: number; search: string; createdBy?: string }
  | { ok: false; error: string } {
  const pagination = readExportPagination(query);
  if (!pagination.ok) return pagination;
  const requestedSnapshot = readExportSnapshot(query);
  if (typeof requestedSnapshot === "object") return requestedSnapshot;
  const rawSearch = query("q") ?? "";
  if (rawSearch.length > 200) return { ok: false, error: "q must be at most 200 characters" };
  const rawCreatedBy = query("created_by");
  if (rawCreatedBy !== undefined && rawCreatedBy.length > 128) {
    return { ok: false, error: "created_by must be at most 128 characters" };
  }
  const createdBy = rawCreatedBy?.trim() || undefined;
  return { ...pagination, requestedSnapshot, search: rawSearch.trim(), createdBy };
}

exports.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const q = parseExportListQuery((key) => c.req.query(key));
  if (!q.ok) return c.json({ ok: false, status: 400, error: q.error }, 400);
  const claims = adminClaimsOf(c);
  const { limit, offset, requestedSnapshot, search } = q;
  const createdBy = claims?.role === "member" ? claims.sub?.trim() || "__none__" : q.createdBy;
  const snapshotId =
    requestedSnapshot ??
    Number(
      (await queryOne<{ id: number }>(c.env.DB, "SELECT COALESCE(MAX(id), 0) AS id FROM exported_reports"))?.id ?? 0,
    );
  const where = createdBy
    ? "id <= ? AND instr(lower(file_name), lower(?)) > 0 AND created_by = ?"
    : "id <= ? AND instr(lower(file_name), lower(?)) > 0";
  const filterParams: (string | number)[] = createdBy ? [snapshotId, search, createdBy] : [snapshotId, search];
  // Read count and page in one transaction. Content stays on the separate download endpoint.
  const [count, page] = await executeBatch(c.env.DB, [
    prepareStmt(c.env.DB, `SELECT COUNT(*) AS total FROM exported_reports WHERE ${where}`, filterParams),
    prepareStmt(
      c.env.DB,
      `SELECT id, file_name, format, size_bytes, created_by, created_at FROM exported_reports WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...filterParams, limit, offset],
    ),
  ]);
  const total = Number((count.results[0] as { total: number } | undefined)?.total ?? 0);
  const rows = serializeEntityRows(page.results as Record<string, unknown>[]);
  return c.json({
    ok: true,
    limit,
    offset,
    total,
    has_more: offset + rows.length < total,
    snapshot_id: snapshotId,
    rows,
  });
});

exports.post("/", async (c) => {
  c.header("Cache-Control", "no-store");
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }
  const parsed = postExportBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "invalid export payload" }, 400);
  }
  const { fileName, format, content } = parsed.data;
  const encoded = new TextEncoder().encode(content);
  const bytes = encoded.byteLength;
  if (bytes > MAX_CONTENT_BYTES) return c.json({ ok: false, status: 413, error: "export content too large" }, 413);

  // #1746 E-7：已绑定 R2 时将 CSV 正文落私有 `exports/<uuid>.csv`（不入公开 `/lp/media/` 前缀），
  // D1 仅存轻量指针，避免高达 1.9MB 文本行膨胀；无 R2 绑定时透明回退 D1 原文。
  let storedContent = content;
  let uploadedR2Key: string | null = null;
  if (c.env.LANDING_MEDIA) {
    const r2Key = `exports/${crypto.randomUUID()}.csv`;
    await c.env.LANDING_MEDIA.put(r2Key, encoded, {
      httpMetadata: { contentType: "text/csv; charset=utf-8" },
    });
    uploadedR2Key = r2Key;
    storedContent = `${EXPORT_R2_POINTER_PREFIX}${r2Key}`;
  }

  // #60：id 由 INTEGER AUTOINCREMENT 生成，从 meta.last_row_id 读回并以字符串返回。
  // #1198 F9：记录发起导出的管理员主体（JWT sub）用于审计与按人过滤。
  const now = new Date().toISOString();
  const createdBy = adminClaimsOf(c)?.sub?.trim() || "";
  let res: { lastRowId?: number | null };
  try {
    res = await executeSql(
      c.env.DB,
      "INSERT INTO exported_reports (file_name, format, size_bytes, content, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [fileName, format, bytes, storedContent, createdBy, now],
    );
  } catch (error) {
    if (uploadedR2Key) await c.env.LANDING_MEDIA?.delete(uploadedR2Key).catch(() => {});
    throw error;
  }
  const id = String(res.lastRowId ?? 0);
  await batchInsertAdminLogs(c.env.DB, [
    {
      category: "audit",
      entityType: "exported_report",
      entityId: id,
      action: "export_created",
      metadata: JSON.stringify({ actor: createdBy || "unknown", fileName, sizeBytes: bytes }),
    },
  ]);
  return c.json(
    { ok: true, row: { id, file_name: fileName, format, size_bytes: bytes, created_by: createdBy, created_at: now } },
    201,
  );
});

exports.get("/:id/download", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = c.req.param("id");
  const row = await queryOne<ExportRow>(
    c.env.DB,
    "SELECT id, file_name, format, size_bytes, content, created_by FROM exported_reports WHERE id = ?",
    [id],
  );
  if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  if (!canAccessExport(adminClaimsOf(c), row.created_by)) {
    return c.json({ ok: false, status: 403, error: "forbidden" }, 403);
  }

  const actor = adminClaimsOf(c)?.sub?.trim() || "unknown";
  const filename = encodeURIComponent(row.file_name).replace(/%20/g, " ");
  const r2Key = parseExportR2Key(row.content);
  if (r2Key) {
    const obj = await c.env.LANDING_MEDIA?.get(r2Key);
    if (!obj) return c.json({ ok: false, status: 404, error: "export payload not found" }, 404);
    const sizeBytes = obj.size ?? row.size_bytes;
    await batchInsertAdminLogs(c.env.DB, [
      {
        category: "audit",
        entityType: "exported_report",
        entityId: String(row.id),
        action: "export_downloaded",
        metadata: JSON.stringify({ actor, fileName: row.file_name, sizeBytes }),
      },
    ]);
    return new Response(obj.body as BodyInit, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Length": String(sizeBytes),
        "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
      },
    });
  }

  const enc = new TextEncoder();
  const bytes = enc.encode(row.content);
  await batchInsertAdminLogs(c.env.DB, [
    {
      category: "audit",
      entityType: "exported_report",
      entityId: String(row.id),
      action: "export_downloaded",
      metadata: JSON.stringify({ actor, fileName: row.file_name, sizeBytes: bytes.length }),
    },
  ]);
  return c.body(bytes.buffer as ArrayBuffer, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Length": String(bytes.length),
    "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
  });
});

exports.delete("/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const id = c.req.param("id");
  const row = await queryOne<{ id: string; created_by: string | null; content: string | null }>(
    c.env.DB,
    "SELECT id, created_by, content FROM exported_reports WHERE id = ?",
    [id],
  );
  if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  if (!canAccessExport(adminClaimsOf(c), row.created_by)) {
    return c.json({ ok: false, status: 403, error: "forbidden" }, 403);
  }
  const res = await executeSql(c.env.DB, "DELETE FROM exported_reports WHERE id = ?", [id]);
  if (res.changes === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  const r2Key = parseExportR2Key(row.content);
  if (r2Key) await c.env.LANDING_MEDIA?.delete(r2Key).catch(() => {});
  const actor = adminClaimsOf(c)?.sub?.trim() || "unknown";
  await batchInsertAdminLogs(c.env.DB, [
    {
      category: "audit",
      entityType: "exported_report",
      entityId: id,
      action: "export_deleted",
      metadata: JSON.stringify({ actor }),
    },
  ]);
  return c.json({ ok: true, deleted: true });
});
