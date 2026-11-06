// routes/exports.ts —— F7 #34 导出记录（/api/admin/exports）。
// GET  /            → 导出记录列表（最新在前，limit 1..200）
// POST /            → 前端导出完成后记录一行（fileName/format/content）
// GET  /:id/download→ 以 text/csv 下载该导出内容（BOM + CRLF 由前端写入时统一）
// DELETE /:id       → 删除一条导出记录
// 鉴权：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复。
import { Hono } from "hono";

import { serializeEntityRows } from "../lib/entities";
import type { Env } from "../types";

export const exports = new Hono<{ Bindings: Env }>();

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 100;
// 单条导出内容上限 ~2 MB；超限拒绝写入，避免 D1 行膨胀。
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;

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
  // 列表不返回 content（大字段省带宽）；下载走单独端点。
  const res = await c.env.DB.prepare(
    "SELECT id, file_name, format, size_bytes, created_at FROM exported_reports ORDER BY created_at DESC, id DESC LIMIT ?",
  )
    .bind(limit)
    .all();
  return c.json({ ok: true, limit, rows: serializeEntityRows((res.results ?? []) as Record<string, unknown>[]) });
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
  const res = await c.env.DB.prepare(
    "INSERT INTO exported_reports (file_name, format, size_bytes, content, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(fileName, format, bytes, content, now)
    .run();
  const id = String(res.meta?.last_row_id ?? 0);
  return c.json({ ok: true, row: { id, file_name: fileName, format, size_bytes: bytes, created_at: now } }, 201);
});

exports.get("/:id/download", async (c) => {
  c.header("Cache-Control", "no-store");
  const row = await c.env.DB.prepare("SELECT * FROM exported_reports WHERE id = ?")
    .bind(c.req.param("id"))
    .first<ExportRow>();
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
  const res = await c.env.DB.prepare("DELETE FROM exported_reports WHERE id = ?").bind(c.req.param("id")).run();
  if (Number(res.meta?.changes ?? 0) === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);
  return c.json({ ok: true, deleted: true });
});
