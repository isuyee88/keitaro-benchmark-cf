// modules/landings/routes.ts —— landings 域管理端子路由（#719 后端四层依赖：domain/routes）。
// ZIP 上传（F7 #20 + R2 优先）：有 LANDING_MEDIA(R2) 时将原始 ZIP 二进制存 R2、KV 仅保留轻元数据；
// 无 R2 绑定时回落至 LANDING_PAGE_CACHE(KV) 保持兼容。
// 由 src/routes/admin.ts 的 entityRoutes("landings") 在 name === "landings" 时装配挂载，
// 路径相对 /api/admin/landings；鉴权由 app.ts 的 requireAdmin(/api/admin/*) 覆盖。
import { Hono } from "hono";

import { unpackZip } from "../../lib/landing-site/zip";
import { replaceLandingSite } from "../../lib/landing-site/store";
import type { Env } from "../../types";
import { readKvText, writeKvText } from "../../infra/cache";
import { queryOne } from "../../infra/db";
import { deleteLandingMedia, listLandingMedia, uploadLandingMedia } from "../../infra/media/r2-media";

const MAX_ZIP_BYTES = 5 * 1024 * 1024; // 5 MiB 限制以控制上传与解压耗时。

interface ZipMetaRecord {
  name: string;
  size: number;
  uploadedAt: string;
  storage?: "r2" | "kv";
  data?: string; // 仅 KV 回落模式保留 base64
}

function toBase64(bytes: Uint8Array): string {
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

/**
 * 登记 landings 域专属子路由：ZIP 查询 / 上传。
 * 保持导出以便装配入口单独注册。
 */
export function registerLandingZipRoutes(r: Hono<{ Bindings: Env }>): void {
  const zipKey = (id: string) => `landing-zip:${id}`;
  const r2ZipKey = (id: string) => `landing-zips/${id}/archive.zip`;

  r.get("/:id/zip", async (c) => {
    const id = c.req.param("id");
    const raw = await readKvText(c.env.LANDING_PAGE_CACHE, zipKey(id));
    if (raw) {
      try {
        const rec = JSON.parse(raw) as ZipMetaRecord;
        return c.json({ ok: true, zip: { name: rec.name, size: rec.size, uploadedAt: rec.uploadedAt } });
      } catch {
        // 损坏元数据降级查 R2
      }
    }
    if (c.env.LANDING_MEDIA) {
      const head = await c.env.LANDING_MEDIA.head(r2ZipKey(id)).catch(() => null);
      if (head) {
        const meta = head.customMetadata ?? {};
        return c.json({
          ok: true,
          zip: {
            name: meta.name || "archive.zip",
            size: Number(meta.size) || head.size,
            uploadedAt: meta.uploadedAt || head.uploaded.toISOString(),
          },
        });
      }
    }
    return c.json({ ok: true, zip: null });
  });

  r.post("/:id/zip", async (c) => {
    const id = c.req.param("id");
    const exists = await queryOne(c.env.DB, "SELECT id FROM landings WHERE id = ? AND archived_at IS NULL", [id]);
    if (!exists) return c.json({ ok: false, status: 404, error: "not found" }, 404);

    let form: Record<string, unknown>;
    try {
      form = await c.req.parseBody();
    } catch {
      return c.json({ ok: false, status: 400, error: "multipart/form-data required" }, 400);
    }
    const file = form.file;
    if (!(file instanceof File)) {
      return c.json({ ok: false, status: 400, error: "file field is required" }, 400);
    }
    if (!/\.zip$/i.test(file.name)) {
      return c.json({ ok: false, status: 400, error: "only .zip archives are accepted" }, 400);
    }
    if (file.size === 0 || file.size > MAX_ZIP_BYTES) {
      return c.json({ ok: false, status: 400, error: `zip size must be 1..${MAX_ZIP_BYTES} bytes` }, 400);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    // ZIP 魔数：普通包 PK\x03\x04，空包 PK\x05\x06。
    const isZip =
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06));
    if (!isZip) {
      return c.json({ ok: false, status: 400, error: "file content is not a ZIP archive" }, 400);
    }

    const uploadedAt = new Date().toISOString();
    // 解包并按相对路径落站点树（优先 R2，无 R2 回落 KV）。路径穿越/单文件超限视为整包缺陷拒绝。
    const unpacked = await unpackZip(bytes, MAX_ZIP_BYTES);
    const defective = unpacked.skipped.filter((entry) => entry.reason === "unsafe_path" || entry.reason === "oversize");
    if (defective.length) {
      return c.json(
        {
          ok: false,
          status: 400,
          error: `zip contains unsafe or oversized entries: ${defective
            .map((entry) => `${entry.path}(${entry.reason})`)
            .slice(0, 5)
            .join(", ")}`,
        },
        400,
      );
    }
    await replaceLandingSite(c.env, id, unpacked.files);

    if (c.env.LANDING_MEDIA) {
      await c.env.LANDING_MEDIA.put(r2ZipKey(id), bytes, {
        httpMetadata: { contentType: "application/zip" },
        customMetadata: { name: file.name, size: String(file.size), uploadedAt },
      });
      const lightMeta: ZipMetaRecord = { name: file.name, size: file.size, uploadedAt, storage: "r2" };
      await writeKvText(c.env.LANDING_PAGE_CACHE, zipKey(id), JSON.stringify(lightMeta));
    } else {
      const envelope: ZipMetaRecord = {
        name: file.name,
        size: file.size,
        uploadedAt,
        storage: "kv",
        data: toBase64(bytes),
      };
      await writeKvText(c.env.LANDING_PAGE_CACHE, zipKey(id), JSON.stringify(envelope));
    }
    return c.json({ ok: true, zip: { name: file.name, size: file.size, uploadedAt } });
  });
}

/**
 * 登记 landings 域 R2 富媒体管理子路由（/api/admin/landings/media*）。
 */
export function registerLandingMediaRoutes(r: Hono<{ Bindings: Env }>): void {
  r.get("/media", async (c) => {
    const bucket = c.env.LANDING_MEDIA;
    if (!bucket) return c.json({ ok: true, items: [], configured: false });
    const limit = Number(c.req.query("limit") ?? "50");
    const items = await listLandingMedia(bucket, "landings/", Number.isFinite(limit) ? limit : 50);
    return c.json({ ok: true, items, configured: true });
  });

  r.post("/media", async (c) => {
    const bucket = c.env.LANDING_MEDIA;
    if (!bucket) return c.json({ ok: false, status: 503, error: "LANDING_MEDIA R2 bucket not configured" }, 503);

    let form: Record<string, unknown>;
    try {
      form = await c.req.parseBody();
    } catch {
      return c.json({ ok: false, status: 400, error: "multipart/form-data required" }, 400);
    }
    const file = form.file;
    if (!(file instanceof File)) {
      return c.json({ ok: false, status: 400, error: "file field is required" }, 400);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await uploadLandingMedia(bucket, bytes, file.type);
    if (!result.ok) {
      return c.json({ ok: false, status: result.status, error: result.error }, result.status);
    }
    return c.json({ ok: true, media: result.media }, 201);
  });

  r.delete("/media/:key{.+}", async (c) => {
    const bucket = c.env.LANDING_MEDIA;
    if (!bucket) return c.json({ ok: false, status: 503, error: "LANDING_MEDIA R2 bucket not configured" }, 503);
    const key = c.req.param("key");
    const deleted = await deleteLandingMedia(bucket, key);
    if (!deleted) return c.json({ ok: false, status: 400, error: "invalid media key" }, 400);
    return c.json({ ok: true, deleted: key });
  });
}
