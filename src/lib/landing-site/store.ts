/**
 * landing-site/store.ts —— 落地站点文件的 KV 存取。
 *
 * 存储取舍（#543 K2）：当前 Env 无 R2 binding，LANDING_PAGE_CACHE(KV) 单值上限 25 MiB。
 * 因此把解包的每个文件按「相对路径」单独存一条 KV（单文件 ≤5 MiB，base64 后 ~6.7 MiB，
 * 远低于 25 MiB，无需分片），再加一条 JSON 索引（路径→Content-Type），服务时按索引查询。
 * 覆盖式上传会先读旧索引、删除不再存在的旧文件键，保证「可覆盖、可切回」而不错留垃圾键。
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
}

export interface SiteIndex {
  v: 1;
  files: SiteFileMeta[];
  /** index.html 的规范路径；无 index.html 时为 null（根路径 404）。 */
  index: string | null;
  uploadedAt: string;
}

/** 单个站点最多接受的文件数（防 ZIP-bomb 式海量小文件占满 KV）。 */
const MAX_SITE_FILES = 2000;

const indexKey = (id: string) => `landing-site:${id}:index`;
const fileKey = (id: string, path: string) => `landing-site:${id}:file:${path}`;

/** 读站点索引；无索引/畸形返回 null。 */
export async function readLandingSiteIndex(env: Env, id: string): Promise<SiteIndex | null> {
  return readKvJson<SiteIndex>(env.LANDING_PAGE_CACHE, indexKey(id));
}

/** 读单个站点文件字节；缺失/畸形 base64 返回 null。 */
export async function readSiteFile(env: Env, id: string, path: string): Promise<Uint8Array | null> {
  const raw = await readKvText(env.LANDING_PAGE_CACHE, fileKey(id, path));
  if (!raw) return null;
  try {
    return fromBase64(raw);
  } catch {
    return null;
  }
}

/**
 * 覆盖式写入站点树（含索引），并清理旧索引中已不存在的文件键。
 * 返回新索引；传入空文件列表也会写一个空索引（等价清空该 landing 站点）。
 */
export async function replaceLandingSite(env: Env, id: string, files: UnpackedFile[]): Promise<SiteIndex> {
  const previous = await readLandingSiteIndex(env, id);
  const accepted = files.slice(0, MAX_SITE_FILES);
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
