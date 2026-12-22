/**
 * landing-site/store.ts —— 落地站点文件的 R2 优先存取（带 KV 兼容回落）。
 *
 * 存储策略：
 * - 当环境已绑定 `LANDING_MEDIA`（R2）时，优先以原始二进制字节写入 R2
 *   （`landing-sites/<id>/v/<version>/<path>` + `landing-sites/<id>/index.json`），
 *   彻底消除 base64 33% 体积膨胀与 KV 写入/读取额度消耗；
 *   版本号隔离确保覆盖上传原子切换，并在索引切换后异步清理旧版本对象及遗留 KV 键。
 * - 当未绑定 `LANDING_MEDIA`（如本地/纯 KV 单测环境）或读取尚未迁移的历史站点时，
 *   自动无缝回落至 `LANDING_PAGE_CACHE`（KV），保持完全向后兼容。
 */

import type { Env } from "../../types";
import { deleteKvKey, readKvJson, readKvText, writeKvJson, writeKvText } from "../../infra/cache";
import { fromBase64, toBase64 } from "../branding";
import type { UnpackedFile } from "./zip";

export interface SiteFileMeta {
  path: string;
  type: string;
  size: number;
  /** HTML 资源服务时做宏替换。 */
  isHtml: boolean;
  /** R2 对象 ETag（用于条件请求 304 与边缘缓存校验）。 */
  etag?: string;
}

export interface SiteIndex {
  v: 1;
  /** 存储后端："r2" 优先落 LANDING_MEDIA；省略或 "kv" 表示历史 KV 存储。 */
  storage?: "r2" | "kv";
  /** 每次上传生成的唯一版本号，用于 R2 版本前缀隔离与不可变边缘缓存键。 */
  version?: string;
  files: SiteFileMeta[];
  /** index.html 的规范路径；无 index.html 时为 null（根路径 404）。 */
  index: string | null;
  uploadedAt: string;
}

/** 单个站点最多接受的文件数（防 ZIP-bomb 式海量小文件）。 */
const MAX_SITE_FILES = 2000;
const R2_WRITE_BATCH_SIZE = 16;
const R2_DELETE_BATCH_SIZE = 500;

const indexKey = (id: string) => `landing-site:${id}:index`;
const fileKey = (id: string, path: string) => `landing-site:${id}:file:${path}`;
const r2IndexKey = (id: string) => `landing-sites/${id}/index.json`;
const r2FileKey = (id: string, version: string, path: string) => `landing-sites/${id}/v/${version}/${path}`;

function isValidSiteIndex(value: unknown): value is SiteIndex {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as SiteIndex).v === 1 &&
    Array.isArray((value as SiteIndex).files)
  );
}

/** 读站点索引（优先 R2，未命中回落 KV）；无索引/畸形返回 null。 */
export async function readLandingSiteIndex(env: Env, id: string): Promise<SiteIndex | null> {
  if (env.LANDING_MEDIA) {
    try {
      const obj = await env.LANDING_MEDIA.get(r2IndexKey(id));
      if (obj) {
        const parsed = await obj.json<unknown>();
        if (isValidSiteIndex(parsed)) return parsed;
      }
    } catch {
      // R2 读取异常时降级尝试 KV 索引
    }
  }
  return readKvJson<SiteIndex>(env.LANDING_PAGE_CACHE, indexKey(id));
}

/** 读单个站点文件字节（按索引后端路由 R2 或 KV）；缺失/畸形返回 null。 */
export async function readSiteFile(
  env: Env,
  id: string,
  path: string,
  knownIndex?: SiteIndex | null,
): Promise<Uint8Array | null> {
  const siteIndex =
    knownIndex !== undefined ? knownIndex : env.LANDING_MEDIA ? await readLandingSiteIndex(env, id) : null;
  if (siteIndex?.storage === "r2" && siteIndex.version && env.LANDING_MEDIA) {
    const obj = await env.LANDING_MEDIA.get(r2FileKey(id, siteIndex.version, path));
    if (!obj) return null;
    return new Uint8Array(await obj.arrayBuffer());
  }
  const raw = await readKvText(env.LANDING_PAGE_CACHE, fileKey(id, path));
  if (!raw) return null;
  try {
    return fromBase64(raw);
  } catch {
    return null;
  }
}

async function deleteR2KeysInBatches(bucket: NonNullable<Env["LANDING_MEDIA"]>, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += R2_DELETE_BATCH_SIZE) {
    const batch = keys.slice(i, i + R2_DELETE_BATCH_SIZE);
    if (!batch.length) continue;
    await bucket.delete(batch).catch(() => undefined);
  }
}

async function replaceLandingSiteInR2(
  env: Env,
  bucket: NonNullable<Env["LANDING_MEDIA"]>,
  id: string,
  accepted: UnpackedFile[],
  previous: SiteIndex | null,
): Promise<SiteIndex> {
  const version = `${Date.now().toString(36)}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const metas: SiteFileMeta[] = [];

  for (let i = 0; i < accepted.length; i += R2_WRITE_BATCH_SIZE) {
    const batch = accepted.slice(i, i + R2_WRITE_BATCH_SIZE);
    const batchMetas = await Promise.all(
      batch.map(async (file) => {
        const isHtml = file.type.startsWith("text/html");
        const putRes = await bucket.put(r2FileKey(id, version, file.path), file.bytes, {
          httpMetadata: {
            contentType: file.type,
            cacheControl: isHtml ? "private, no-store" : "public, max-age=31536000, immutable",
          },
        });
        return {
          path: file.path,
          type: file.type,
          size: file.bytes.length,
          isHtml,
          ...(putRes?.etag ? { etag: putRes.etag } : {}),
        } satisfies SiteFileMeta;
      }),
    );
    metas.push(...batchMetas);
  }

  const indexFile = metas.find((meta) => meta.path === "index.html" || meta.path === "INDEX.html");
  const index: SiteIndex = {
    v: 1,
    storage: "r2",
    version,
    files: metas,
    index: indexFile?.path ?? null,
    uploadedAt: new Date().toISOString(),
  };

  await bucket.put(r2IndexKey(id), JSON.stringify(index), {
    httpMetadata: {
      contentType: "application/json; charset=utf-8",
      cacheControl: "private, no-store",
    },
  });

  if (previous?.storage === "r2" && previous.version && previous.version !== version) {
    const staleKeys = previous.files.map((meta) => r2FileKey(id, previous.version as string, meta.path));
    await deleteR2KeysInBatches(bucket, staleKeys);
  } else if (previous && previous.storage !== "r2") {
    // 站点从历史 KV 迁移到 R2 后，回收旧 KV 索引与文件键释放额度。
    for (const meta of previous.files) {
      await deleteKvKey(env.LANDING_PAGE_CACHE, fileKey(id, meta.path));
    }
    await deleteKvKey(env.LANDING_PAGE_CACHE, indexKey(id));
  }

  return index;
}

/**
 * 覆盖式写入站点树（含索引），并清理旧版本或旧 KV 键。
 * 优先使用 R2（`LANDING_MEDIA`），无 R2 绑定时回落至 KV（`LANDING_PAGE_CACHE`）。
 */
export async function replaceLandingSite(env: Env, id: string, files: UnpackedFile[]): Promise<SiteIndex> {
  const previous = await readLandingSiteIndex(env, id);
  const accepted = files.slice(0, MAX_SITE_FILES);
  if (env.LANDING_MEDIA) {
    return replaceLandingSiteInR2(env, env.LANDING_MEDIA, id, accepted, previous);
  }

  const metas: SiteFileMeta[] = [];
  for (const file of accepted) {
    await writeKvText(env.LANDING_PAGE_CACHE, fileKey(id, file.path), toBase64(file.bytes));
    metas.push({
      path: file.path,
      type: file.type,
      size: file.bytes.length,
      isHtml: file.type.startsWith("text/html"),
    });
  }
  const indexFile = metas.find((meta) => meta.path === "index.html" || meta.path === "INDEX.html");
  const index: SiteIndex = {
    v: 1,
    storage: "kv",
    files: metas,
    index: indexFile?.path ?? null,
    uploadedAt: new Date().toISOString(),
  };
  await writeKvJson(env.LANDING_PAGE_CACHE, indexKey(id), index);
  if (previous) {
    const kept = new Set(accepted.map((file) => file.path));
    for (const meta of previous.files) {
      if (!kept.has(meta.path)) await deleteKvKey(env.LANDING_PAGE_CACHE, fileKey(id, meta.path));
    }
  }
  return index;
}
