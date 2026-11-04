// branding-admin.ts（web）—— 管理端品牌资产：限制、提前校验、上传/清除。
// 与 branding.ts 分开是为了不让管理端代码进主包（壳层只读 metadata）。
import { apiFetch } from "./api";
import type { BrandingKind, BrandingMeta, BrandingState } from "./branding";

export interface BrandingLimits {
  maxBytes: number;
  types: Record<BrandingKind, string[]>;
  urls: Record<BrandingKind, string>;
}

export interface BrandingAdminState {
  assets: BrandingState;
  limits: BrandingLimits;
}

/** 与 Worker 端 BRANDING_MAX_BYTES 保持一致（前端只做提前提示，服务端仍是真源）。 */
export const BRANDING_MAX_BYTES = 512 * 1024;

const EXTENSIONS: Record<BrandingKind, string[]> = {
  logo: [".png", ".svg"],
  favicon: [".png", ".svg", ".ico"],
};

export function fileError(kind: BrandingKind, file: File): string | null {
  if (file.size === 0) return "File is empty.";
  if (file.size > BRANDING_MAX_BYTES) return `File exceeds ${Math.floor(BRANDING_MAX_BYTES / 1024)} KB.`;
  const name = file.name.toLowerCase();
  if (!EXTENSIONS[kind].some((ext) => name.endsWith(ext))) {
    return `Use ${EXTENSIONS[kind].join(", ")} for the ${kind}.`;
  }
  return null;
}

export async function fetchBrandingAdmin(): Promise<BrandingAdminState> {
  return apiFetch<BrandingAdminState & { ok: true }>("/api/admin/branding");
}

export async function uploadBranding(kind: BrandingKind, file: File): Promise<BrandingMeta> {
  const data = await apiFetch<{ ok: true; asset: BrandingMeta }>(`/api/admin/branding/${kind}`, {
    method: "PUT",
    headers: { "content-type": file.type || "application/octet-stream" },
    body: file,
    timeoutMs: 60_000,
  });
  return data.asset;
}

export async function deleteBranding(kind: BrandingKind): Promise<void> {
  await apiFetch(`/api/admin/branding/${kind}`, { method: "DELETE" });
}
