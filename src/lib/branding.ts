// branding.ts —— Logo / Favicon 资产（F7 #6）。
// 选型：存 KV（LANDING_PAGE_CACHE 命名空间）而非 R2/D1。
// 依据：单租户最多 2 个 ≤512KB 的静态资源，读多写少；KV 读取无需新 binding/桶运维，
// 值以 JSON（mime + base64）保存，损坏或超限一律视为未配置（fail-open 到默认品牌）。
// 安全：按魔数识别类型（PNG/ICO/SVG），拒绝伪装成图片的 HTML；SVG 以 CSP sandbox + nosniff 提供。

export const BRANDING_KINDS = ["logo", "favicon"] as const;
export type BrandingKind = (typeof BRANDING_KINDS)[number];

export const BRANDING_MAX_BYTES = 512 * 1024;

export const BRANDING_TYPES: Record<BrandingKind, string[]> = {
  logo: ["image/png", "image/svg+xml"],
  favicon: ["image/png", "image/svg+xml", "image/x-icon"],
};

export interface BrandingAsset {
  kind: BrandingKind;
  mime: string;
  data: string; // base64
  size: number;
  etag: string;
  updatedAt: string;
}

export interface BrandingMeta {
  kind: BrandingKind;
  url: string;
  mime: string;
  size: number;
  etag: string;
  updatedAt: string;
}

export function isBrandingKind(v: string): v is BrandingKind {
  return (BRANDING_KINDS as readonly string[]).includes(v);
}

export function brandingKey(kind: BrandingKind): string {
  return `branding:${kind}`;
}

export function brandingUrl(kind: BrandingKind): string {
  return `/api/branding/${kind}`;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ICO_SIG = [0x00, 0x00, 0x01, 0x00];
const SVG_DOC = /^(?:\s+|<\?xml[\s\S]*?\?>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->)*<svg[\s>/]/i;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function startsWith(bytes: Uint8Array, sig: number[]): boolean {
  return bytes.length >= sig.length && sig.every((b, i) => bytes[i] === b);
}

/** 依据文件头识别 MIME；无法识别返回 null（不接受仅凭 Content-Type 的上传）。 */
export function detectMime(bytes: Uint8Array): string | null {
  if (startsWith(bytes, PNG_SIG)) return "image/png";
  if (startsWith(bytes, ICO_SIG)) return "image/x-icon";
  const head = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true })
    .decode(bytes.slice(0, 2048))
    .replace(/^\uFEFF/, "");
  // 必须是 SVG 文档本身（允许 BOM/空白/XML 声明/DOCTYPE/注释前缀）。
  // 不用“前 2KB 内出现 <svg”这种宽松匹配：HTML 里嵌 <svg> 也是合法 HTML，不能当图标收。
  if (SVG_DOC.test(head)) return "image/svg+xml";
  return null;
}

export interface AssetCheck {
  ok: boolean;
  mime?: string;
  size?: number;
  error?: string;
}

export function validateAsset(bytes: Uint8Array, kind: BrandingKind): AssetCheck {
  if (bytes.length === 0) return { ok: false, error: "file is empty" };
  if (bytes.length > BRANDING_MAX_BYTES) {
    return { ok: false, error: `file exceeds ${BRANDING_MAX_BYTES} bytes` };
  }
  const mime = detectMime(bytes);
  if (!mime) return { ok: false, error: "unsupported file type (use PNG, ICO or SVG)" };
  if (!BRANDING_TYPES[kind].includes(mime)) {
    return { ok: false, error: `${mime} is not allowed for ${kind}` };
  }
  return { ok: true, mime, size: bytes.length };
}

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(out);
}

export function fromBase64(data: string): Uint8Array {
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function etagOf(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return `"${Array.from(new Uint8Array(digest).slice(0, 16))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")}"`;
}

function base64DecodedSize(data: string): number {
  return (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
}

function hasValidKindAndMime(o: BrandingAsset): boolean {
  return Boolean(o) && isBrandingKind(o.kind) && typeof o.mime === "string" && BRANDING_TYPES[o.kind].includes(o.mime);
}

function hasValidData(o: BrandingAsset): boolean {
  return typeof o.data === "string" && Boolean(o.data) && BASE64.test(o.data) && base64DecodedSize(o.data) === o.size;
}

function hasValidMeta(o: BrandingAsset): boolean {
  return typeof o.etag === "string" && typeof o.size === "number" && o.size > 0 && o.size <= BRANDING_MAX_BYTES;
}

export function parseAsset(raw: string | null | undefined): BrandingAsset | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as BrandingAsset;
    if (!hasValidKindAndMime(o) || !hasValidData(o) || !hasValidMeta(o)) {
      return null;
    }
    return o;
  } catch {
    return null;
  }
}

/** Isolate 级品牌资产短 TTL 缓存（含 null 负缓存）：消除未上传 logo/favicon 时每次 SPA HTML 触发 2 次必 miss KV 读。 */
const BRANDING_MEMO_TTL_MS = 300_000;
const BRANDING_KV_CACHE_TTL_SECONDS = 300;
const brandingMemo = new WeakMap<object, Map<BrandingKind, { asset: BrandingAsset | null; expMs: number }>>();

function memoSet(kv: KVNamespace, kind: BrandingKind, asset: BrandingAsset | null): void {
  let bucket = brandingMemo.get(kv as object);
  if (!bucket) {
    bucket = new Map();
    brandingMemo.set(kv as object, bucket);
  }
  bucket.set(kind, { asset, expMs: Date.now() + BRANDING_MEMO_TTL_MS });
}

export function invalidateBrandingMemo(kv: KVNamespace | undefined, kind?: BrandingKind): void {
  if (!kv) return;
  const bucket = brandingMemo.get(kv as object);
  if (!bucket) return;
  if (kind) bucket.delete(kind);
  else bucket.clear();
}

export async function readAsset(kv: KVNamespace | undefined, kind: BrandingKind): Promise<BrandingAsset | null> {
  if (!kv) return null;
  const cached = brandingMemo.get(kv as object)?.get(kind);
  if (cached && cached.expMs > Date.now()) return cached.asset;
  try {
    const raw = await kv.get(brandingKey(kind), { cacheTtl: BRANDING_KV_CACHE_TTL_SECONDS });
    const asset = parseAsset(raw);
    memoSet(kv, kind, asset);
    return asset;
  } catch {
    return null;
  }
}

export async function writeAsset(
  kv: KVNamespace,
  kind: BrandingKind,
  mime: string,
  bytes: Uint8Array,
): Promise<BrandingAsset> {
  const asset: BrandingAsset = {
    kind,
    mime,
    data: toBase64(bytes),
    size: bytes.length,
    etag: await etagOf(bytes),
    updatedAt: new Date().toISOString(),
  };
  await kv.put(brandingKey(kind), JSON.stringify(asset));
  memoSet(kv, kind, asset);
  return asset;
}

export function toMeta(asset: BrandingAsset): BrandingMeta {
  return {
    kind: asset.kind,
    url: brandingUrl(asset.kind),
    mime: asset.mime,
    size: asset.size,
    etag: asset.etag,
    updatedAt: asset.updatedAt,
  };
}
