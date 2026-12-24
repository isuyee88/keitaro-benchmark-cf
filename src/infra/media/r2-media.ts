import type { R2Bucket } from "@cloudflare/workers-types";

export const MAX_LANDING_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MiB

export const ALLOWED_MEDIA_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);

export interface MediaUploadResult {
  key: string;
  url: string;
  contentType: string;
  size: number;
  etag: string;
}

export interface MediaListItem {
  key: string;
  url: string;
  size: number;
  uploadedAt: string;
  contentType: string;
}

/**
 * 基于文件头魔数校验图片真实格式（拒绝 SVG/HTML 等可执行内容伪装）：
 * - JPEG: FF D8 FF
 * - PNG: 89 50 4E 47 0D 0A 1A 0A
 * - GIF: GIF87a / GIF89a
 * - WEBP: RIFF....WEBP
 * - AVIF: ....ftypavif / ftypmif1
 */
function matchesBytes(bytes: Uint8Array, signature: number[]): boolean {
  return signature.every((b, idx) => bytes[idx] === b);
}

export function detectImageMimeFromMagicBytes(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (matchesBytes(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (matchesBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  const header6 = String.fromCharCode(...bytes.subarray(0, 6));
  if (header6 === "GIF87a" || header6 === "GIF89a") return "image/gif";
  const riff = String.fromCharCode(...bytes.subarray(0, 4));
  const webp = String.fromCharCode(...bytes.subarray(8, 12));
  if (riff === "RIFF" && webp === "WEBP") return "image/webp";
  const ftyp = String.fromCharCode(...bytes.subarray(4, 12));
  if (ftyp.startsWith("ftypavif") || ftyp.startsWith("ftypavis")) return "image/avif";
  return null;
}

export const PUBLIC_MEDIA_KEY_PREFIX = "landings/";

/**
 * 公开媒体 key 白名单校验：
 * `LANDING_MEDIA` 桶同时承载内部对象（`landing-sites/`、`landing-zips/`、`livecfg/`、`exports/`），
 * `/lp/media/:key` 仅允许读取 `landings/` 前缀下的公开图片资产，禁止越权读取桶内私有前缀。
 */
export function isValidMediaKey(key: string): boolean {
  if (!key || key.length > 200) return false;
  if (!key.startsWith(PUBLIC_MEDIA_KEY_PREFIX)) return false;
  if (key.includes("..") || key.startsWith("/") || key.endsWith("/")) return false;
  return /^landings\/[a-zA-Z0-9][a-zA-Z0-9/_.-]*$/.test(key);
}

function extForMime(mime: string): string {
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/avif":
      return "avif";
    default:
      return "bin";
  }
}

export async function uploadLandingMedia(
  bucket: R2Bucket,
  bytes: Uint8Array,
  declaredMime?: string,
  prefix = "landings",
): Promise<{ ok: true; media: MediaUploadResult } | { ok: false; status: 400; error: string }> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_LANDING_MEDIA_BYTES) {
    return {
      ok: false,
      status: 400,
      error: `media size must be 1..${MAX_LANDING_MEDIA_BYTES} bytes`,
    };
  }
  const detectedMime = detectImageMimeFromMagicBytes(bytes);
  if (!detectedMime || !ALLOWED_MEDIA_MIME.has(detectedMime)) {
    return {
      ok: false,
      status: 400,
      error: "unsupported or invalid image format (allowed: jpg, png, webp, gif, avif)",
    };
  }
  if (declaredMime && declaredMime.toLowerCase().includes("svg")) {
    return { ok: false, status: 400, error: "SVG uploads are blocked for security" };
  }

  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "") || "landings";
  const id = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
  const key = `${safePrefix}/${Date.now()}-${id}.${extForMime(detectedMime)}`;

  const obj = await bucket.put(key, bytes, {
    httpMetadata: {
      contentType: detectedMime,
      cacheControl: "public, max-age=31536000, immutable",
    },
  });

  return {
    ok: true,
    media: {
      key,
      url: `/lp/media/${key}`,
      contentType: detectedMime,
      size: bytes.byteLength,
      etag: obj?.etag ?? "",
    },
  };
}

export async function listLandingMedia(bucket: R2Bucket, prefix = "landings/", limit = 50): Promise<MediaListItem[]> {
  const listed = await bucket.list({ prefix, limit: Math.min(Math.max(limit, 1), 100) });
  return listed.objects.map((obj) => ({
    key: obj.key,
    url: `/lp/media/${obj.key}`,
    size: obj.size,
    uploadedAt: obj.uploaded.toISOString(),
    contentType: obj.httpMetadata?.contentType ?? "application/octet-stream",
  }));
}

export async function deleteLandingMedia(bucket: R2Bucket, key: string): Promise<boolean> {
  if (!isValidMediaKey(key)) return false;
  await bucket.delete(key);
  return true;
}
