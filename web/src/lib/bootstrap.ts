// #881 Phase 3：管理端单接口边缘首屏预取（/api/admin/bootstrap），预热 currency/timezone 与 customMetrics，
// 若远端或 E2E 桩未提供该端点，静默回退原有独立请求，零破坏。
import { getToken } from "./auth";
import { queryClient } from "./query";
import { seedRuntimeDisplay } from "./runtime-display";
import type { RuntimeMetric } from "./custom-metrics";

export interface BootstrapPayload {
  ok: boolean;
  currency?: string;
  timezone?: string;
  customMetrics?: RuntimeMetric[];
}

let warmedToken: string | null = null;

export async function warmAdminBootstrap(): Promise<void> {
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
    seedRuntimeDisplay({ currency: data.currency, timezone: data.timezone });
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
