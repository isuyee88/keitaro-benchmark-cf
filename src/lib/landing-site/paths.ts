/**
 * landing-site/paths.ts —— Landing ZIP 站点解包/服务的路径与内容类型白名单。
 *
 * #543 后端差距 K2：解包后每个文件按相对路径独立存 KV，再由 /lp/site/<landing>/<path>
 * 提供。这里的 normalizeSitePath 是唯一信任的路径规范化入口：上传解包与下载服务共用，
 * 保证任何「写入过的路径」必然能被安全地按原名读出，杜绝路径穿越/绝对路径/驱动盘符。
 *
 * 内容类型采用白名单（#543 验收：非白名单文件类型拒绝），与页面引用的资源保持一致。
 */

/** 允许服务/解包的文件扩展名 → Content-Type。键小写（经 toLowerCase 命中）。 */
export const SITE_CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

/** 站点内单个文件的最大未压缩字节数（与 ZIP 上传上限一致，保证 base64 后仍远低于 KV 25 MiB 单值上限）。 */
export const MAX_SITE_FILE_BYTES = 5 * 1024 * 1024;

/** 站点全量解压后的聚合未压缩字节预算（防多小条 zip-bomb 各自 < 单条上限、合计内存爆炸）。 */
export const MAX_SITE_TOTAL_BYTES = 25 * 1024 * 1024;

const EXT = /(\.[a-z0-9]+)$/i;

/** 按扩展名返回白名单 Content-Type；未命中返回 null（调用方据此拒绝）。 */
export function contentTypeFor(path: string): string | null {
  const match = EXT.exec(path);
  if (!match) return null;
  return SITE_CONTENT_TYPES[match[1].toLowerCase()] ?? null;
}

/** 是否为 HTML 资源（决定是否做宏替换）。 */
export function isHtml(contentType: string): boolean {
  return contentType.toLowerCase().startsWith("text/html");
}

/**
 * 规范化并校验站点相对路径。
 * 返回一个可安全用作 KV key 相对路径的字符串；任何穿越/绝对/危险形态一律返回 null。
 * 拒绝：空路径、长度>512、反斜杠（Windows 穿越）、以 / 开头（绝对路径）、控制字符、
 * 空段/`.`/`..` 段、含 `:`（盘符/URL scheme 混淆）或 `~` 的段。
 */
export function normalizeSitePath(raw: string): string | null {
  if (!raw || raw.length > 512) return null;
  if (raw.includes("\\") || raw.startsWith("/")) return null;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 32 || code === 127) return null;
  }
  const segments = raw.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") return null;
    if (seg.includes(":") || seg.includes("~")) return null;
  }
  return segments.join("/");
}
