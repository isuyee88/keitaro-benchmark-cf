// #881 Phase 3：管理端单接口边缘首屏预取（/api/admin/bootstrap），预热 currency/timezone 与 customMetrics，
// 若远端或 E2E 桩未提供该端点，静默回退原有独立请求，零破坏。
import { getToken } from "./auth";
import { queryClient } from "./query";
import { seedRuntimeDisplay } from "./runtime-display";
import { assetSrc, type BrandingMeta } from "./branding";
import type { RuntimeMetric } from "./custom-metrics";

export interface BootstrapPayload {
  ok: boolean;
  currency?: string;
  timezone?: string;
  moneyDecimals?: number;
  customMetrics?: RuntimeMetric[];
}

export interface EdgeFpBranding {
  logo?: BrandingMeta;
  favicon?: BrandingMeta;
}

export interface EdgeFpPayload {
  currency?: string;
  timezone?: string;
  moneyDecimals?: number;
  branding?: EdgeFpBranding;
}

let warmedToken: string | null = null;

function seedBranding(branding: EdgeFpBranding): void {
  const logo = branding.logo ?? null;
  const favicon = branding.favicon ?? null;
  // 与 useBranding 的 queryKey/shape 对齐（web/src/lib/branding.ts），避免首屏再发 /api/branding。
  queryClient.setQueryData(["branding"], { logo, favicon });
  // 同步维护首次渲染前的 favicon 图标（首帧即生效，无需等待 useBranding 副作用挂载）。
  if (favicon && typeof document !== "undefined") {
    const href = assetSrc(favicon);
    const selector = 'link[data-branding-favicon="1"]';
    const link = document.head.querySelector<HTMLLinkElement>(selector);
    if (link) link.href = href;
  }
}

/**
 * #979(S5) / #881 Phase 3：同步消费 Worker 边缘内联的公开展示配置，首帧即生效、零额外网络请求。
 * 优先读 `window.__DSH_INITIAL__`（含品牌元数据），缺失时回退旧 `__TC_BOOTSTRAP__` 元素。
 */
export function hydrateEdgeBootstrap(): boolean {
  if (typeof window === "undefined") return false;
  const edge = (window as { __DSH_INITIAL__?: EdgeFpPayload }).__DSH_INITIAL__;
  if (edge && (edge.currency || edge.timezone || edge.moneyDecimals !== undefined || edge.branding !== undefined)) {
    seedRuntimeDisplay({ currency: edge.currency, timezone: edge.timezone, moneyDecimals: edge.moneyDecimals });
    if (edge.branding) seedBranding(edge.branding);
    return true;
  }
  // 回退旧内联元素（仅时区/币种）。
  const el = document.getElementById("__TC_BOOTSTRAP__");
  if (!el?.textContent) return false;
  try {
    const parsed = JSON.parse(el.textContent) as { currency?: string; timezone?: string; moneyDecimals?: number };
    if (parsed && (parsed.currency || parsed.timezone || parsed.moneyDecimals !== undefined)) {
      seedRuntimeDisplay({ currency: parsed.currency, timezone: parsed.timezone, moneyDecimals: parsed.moneyDecimals });
      return true;
    }
  } catch {
    /* 忽略异常 JSON */
  }
  return false;
}

export async function warmAdminBootstrap(): Promise<void> {
  hydrateEdgeBootstrap();
  const token = getToken();
  if (!token || warmedToken === token) return;
  warmedToken = token;
  try {
    const res = await fetch("/api/admin/bootstrap", {
      cache: "no-store",
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const data = (await res.json()) as BootstrapPayload;
    if (!data?.ok) return;
    seedRuntimeDisplay({ currency: data.currency, timezone: data.timezone, moneyDecimals: data.moneyDecimals });
    if (Array.isArray(data.customMetrics)) {
      queryClient.setQueryData(["custom-metrics"], data.customMetrics);
    }
  } catch {
    // 预热失败不阻断既有独立查询回退
  }
}

export function resetBootstrapWarmup(): void {
  warmedToken = null;
}
