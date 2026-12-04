// routes/exports.ts —— F7 #34 导出记录（/api/admin/exports）。
// GET  /            → 导出历史（created_at/id 倒序，limit/offset/q/snapshot_id）
// POST /            → 前端导出完成后记录一行（fileName/format/content）
// GET  /:id/download→ 以 text/csv 下载该导出内容（BOM + CRLF 由前端写入时统一）
// DELETE /:id       → 删除一条导出记录
// 鉴权：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复。
import { Hono } from "hono";

import { serializeEntityRows } from "../lib/entities";
import { executeBatch, executeSql, prepareStmt, queryOne } from "../infra/db";
import type { Env } from "../types";
import { EXPORT_MAX_CONTENT_BYTES } from "../../shared/export-limits";

export const exports = new Hono<{ Bindings: Env }>();

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 100;
// 单条导出内容上限 ~2 MB；超限拒绝写入，避免 D1 行膨胀。
const MAX_CONTENT_BYTES = EXPORT_MAX_CONTENT_BYTES;

interface ExportRow {
  id: string;
  file_name: string;
  format: string;
  size_bytes: number;
  content: string;
}

const MAX_FILE_NAME = 255;

function badName(n: unknown): boolean {
  if (typeof n !== "string") return true;
  const s = n.trim();
  return s.length === 0 || s.length > MAX_FILE_NAME || /[/\\]/.test(s);
}

exports.get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  const rawLimit = c.req.query("limit");
  const limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return c.json({ ok: false, status: 400, error: `bad ?limit=, 1..${MAX_LIMIT}` }, 400);
  }
  const offset = Number(c.req.query("offset") ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + limit))
    return c.json({ ok: false, status: 400, error: "offset must be a non-negative safe integer" }, 400);
  const rawSnapshot = c.req.query("snapshot_id");
  const requestedSnapshot = rawSnapshot === undefined ? undefined : Number(rawSnapshot);
  if (
    requestedSnapshot !== undefined &&
    (!rawSnapshot || !Number.isSafeInteger(requestedSnapshot) || requestedSnapshot < 0)
  )
    return c.json({ ok: false, status: 400, error: "snapshot_id must be a non-negative safe integer" }, 400);
  const rawSearch = c.req.query("q") ?? "";
  if (rawSearch.length > 200) return c.json({ ok: false, status: 400, error: "q must be at most 200 characters" }, 400);
  const search = rawSearch.trim();
  // An insertion ID bounds membership even for reports recorded with an old created_at.
  // Existing windows keep their bound when a row is removed; refresh starts a new window.
  const snapshotId =
    requestedSnapshot ??
    Number(
      (await queryOne<{ id: number }>(c.env.DB, "SELECT COALESCE(MAX(id), 0) AS id FROM exported_reports"))?.id ?? 0,
    );
  const where = "id <= ? AND instr(lower(file_name), lower(?)) > 0";
  // Read count and page in one transaction. Content stays on the separate download endpoint.
  const [count, page] = await executeBatch(c.env.DB, [
    prepareStmt(c.env.DB, `SELECT COUNT(*) AS total FROM exported_reports WHERE ${where}`, [snapshotId, search]),
    prepareStmt(
      c.env.DB,
      `SELECT id, file_name, format, size_bytes, created_at FROM exported_reports WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [snapshotId, search, limit, offset],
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
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }
  const { fileName, format, content } = (body ?? {}) as {
    fileName?: unknown;
    format?: unknown;
    content?: unknown;
  };
  if (badName(fileName))
    return c.json({ ok: false, status: 400, error: "fileName required (<=255 chars, no path)" }, 400);
  if (format !== "csv") return c.json({ ok: false, status: 400, error: "format must be 'csv'" }, 400);
  if (typeof content !== "string" || content.length === 0) {
    return c.json({ ok: false, status: 400, error: "content required" }, 400);
  }
  const bytes = new TextEncoder().encode(content).byteLength;
  if (bytes > MAX_CONTENT_BYTES) return c.json({ ok: false, status: 413, error: "export content too large" }, 413);

  // #60：id 由 INTEGER AUTOINCREMENT 生成，从 meta.last_row_id 读回并以字符串返回。
  const now = new Date().toISOString();
  const res = await executeSql(
    c.env.DB,
    "INSERT INTO exported_reports (file_name, format, size_bytes, content, created_at) VALUES (?, ?, ?, ?, ?)",
    [fileName, format, bytes, content, now],
  );
  const id = String(res.lastRowId ?? 0);
  return c.json({ ok: true, row: { id, file_name: fileName, format, size_bytes: bytes, created_at: now } }, 201);
});

exports.get("/:id/download", async (c) => {
  c.header("Cache-Control", "no-store");
  const row = await queryOne<ExportRow>(c.env.DB, "SELECT * FROM exported_reports WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);

  const enc = new TextEncoder();
  const bytes = enc.encode(row.content);
  const filename = encodeURIComponent(row.file_name).replace(/%20/g, " ");
  return c.body(bytes.buffer as ArrayBuffer, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Length": String(bytes.length),
    "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
  });
});

exports.delete("/:id", async (c) => {
  c.header("Cache-Control", "no-store");
  const res = await executeSql(c.env.DB, "DELETE FROM exported_reports WHERE id = ?", [c.req.param("id")]);
  if (res.changes === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  return c.json({ ok: true, deleted: true });
});
