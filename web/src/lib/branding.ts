// branding.ts（web）—— F7 #6 品牌资产读取 + 壳层/登录页接线。
// 管理端上传/清除在 branding-admin.ts（懒加载 chunk），避免把设置页代码带进首屏。
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "./api";

export type BrandingKind = "logo" | "favicon";

export interface BrandingMeta {
  kind: BrandingKind;
  url: string;
  mime: string;
  size: number;
  etag: string;
  updatedAt: string;
}

export interface BrandingState {
  logo: BrandingMeta | null;
  favicon: BrandingMeta | null;
}

const EMPTY: BrandingState = { logo: null, favicon: null };

/** ETag 已由服务端生成（带引号的 hex）；去掉引号做缓存串，避免 URL 里出现 %22。 */
export function assetSrc(meta: BrandingMeta): string {
  return `${meta.url}?v=${meta.etag.replace(/"/g, "")}`;
}

/** 读取公开品牌元数据；接口失败回退默认文本品牌，不阻断页面。同时维护 favicon。 */
export function useBranding(): BrandingState {
  const q = useQuery({
    queryKey: ["branding"],
    queryFn: async () => {
      try {
        const data = await apiFetch<BrandingState & { ok: true }>("/api/branding");
        return { logo: data.logo ?? null, favicon: data.favicon ?? null };
      } catch {
        return EMPTY;
      }
    },
    staleTime: 60_000,
  });
  const data = q.data ?? EMPTY;
  const href = data.favicon ? assetSrc(data.favicon) : null;
  useEffect(() => {
    const selector = 'link[data-branding-favicon="1"]';
    const existing = document.head.querySelector<HTMLLinkElement>(selector);
    if (!href) {
      existing?.remove();
      return;
    }
    const link = existing ?? document.createElement("link");
    if (!existing) {
      link.rel = "icon";
      link.dataset.brandingFavicon = "1";
      document.head.appendChild(link);
    }
    link.href = href;
  }, [href]);
  return data;
}
