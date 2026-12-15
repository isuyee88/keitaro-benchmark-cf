import { apiFetch } from "./api";

export type CapiPlatform = "facebook" | "tiktok" | "google";

export interface CapiPlatformView {
  enabled: boolean;
  sourceId: string;
  eventName: string;
  testEventCode: string;
  cursor?: string;
  cursorId?: string;
}

export interface CapiLogView {
  id: number;
  created_at: string;
  status: number | null;
  error: string | null;
  latency_ms: number | null;
  metadata: string | null;
}

export type CapiDraft = Record<CapiPlatform, CapiPlatformView>;

export interface CapiStatusResponse {
  ok: true;
  config: CapiDraft;
  tokens: Record<CapiPlatform, boolean>;
  logs: CapiLogView[];
}

export interface CapiStatusPayload {
  ok?: boolean;
  config?: Partial<Record<CapiPlatform, CapiPlatformView>>;
  tokens?: Partial<Record<CapiPlatform, boolean>>;
  logs?: CapiLogView[];
}

export interface CapiDispatchSummary {
  platform: CapiPlatform;
  conversions: number;
  delivered: boolean;
}

export interface CapiTestResponse {
  ok: true;
  status: number;
  eventId: string;
}

export interface CapiDispatchResponse {
  ok: true;
  summaries: CapiDispatchSummary[];
}

export function emptyCapiDraft(): CapiDraft {
  return {
    facebook: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    tiktok: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    google: { enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" },
  };
}

function normalizePlatformView(base: CapiPlatformView, value: CapiPlatformView | undefined): CapiPlatformView {
  return value ? { ...base, ...value } : base;
}

/** 草稿与已保存配置是否等价：只有白名单字段参与比较（cursor 等服务端游标不影响「未保存」判定）。 */
export function sameCapiPlatformView(a: CapiPlatformView, b: CapiPlatformView): boolean {
  return (
    a.enabled === b.enabled &&
    a.sourceId === b.sourceId &&
    a.eventName === b.eventName &&
    a.testEventCode === b.testEventCode
  );
}

function resolveToken(value: boolean | undefined, previous: boolean | undefined): boolean {
  return typeof value === "boolean" ? value : (previous ?? false);
}

/**
 * 归一化状态；PUT 响应不含 google token 与 logs，也不代表其他平台的终态，
 * 因此传入 previous + platform 时保留未返回字段与其他平台配置。
 */
export function normalizeCapiStatus(
  data: CapiStatusPayload,
  previous?: CapiStatusResponse,
  platform?: CapiPlatform,
): CapiStatusResponse {
  const defaults = emptyCapiDraft();
  const baseConfig = previous?.config ?? defaults;
  const resolveView = (target: CapiPlatform) => {
    if (platform && target !== platform) return baseConfig[target];
    return normalizePlatformView(baseConfig[target] ?? defaults[target], data.config?.[target]);
  };
  return {
    ok: true,
    config: {
      facebook: resolveView("facebook"),
      tiktok: resolveView("tiktok"),
      google: resolveView("google"),
    },
    tokens: {
      facebook: resolveToken(data.tokens?.facebook, previous?.tokens.facebook),
      tiktok: resolveToken(data.tokens?.tiktok, previous?.tokens.tiktok),
      google: resolveToken(data.tokens?.google, previous?.tokens.google),
    },
    logs: data.logs ?? previous?.logs ?? [],
  };
}

export async function fetchCapiStatus(signal?: AbortSignal): Promise<CapiStatusResponse> {
  const data = await apiFetch<CapiStatusPayload>("/api/admin/integrations/capi", { signal });
  return normalizeCapiStatus(data);
}

export function saveCapiPlatform(platform: CapiPlatform, draft: CapiPlatformView): Promise<CapiStatusPayload> {
  return apiFetch<CapiStatusPayload>("/api/admin/integrations/capi", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      platform,
      enabled: draft.enabled,
      sourceId: draft.sourceId,
      eventName: draft.eventName,
      testEventCode: draft.testEventCode,
    }),
  });
}

export function testCapiPlatform(platform: CapiPlatform): Promise<CapiTestResponse> {
  return apiFetch<CapiTestResponse>("/api/admin/integrations/capi/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ platform }),
  });
}

export function dispatchCapiPlatform(platform: CapiPlatform): Promise<CapiDispatchResponse> {
  return apiFetch<CapiDispatchResponse>("/api/admin/integrations/capi/dispatch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ platform }),
  });
}
