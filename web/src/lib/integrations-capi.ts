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

export function normalizeCapiStatus(data: CapiStatusPayload): CapiStatusResponse {
  const defaults = emptyCapiDraft();
  return {
    ok: true,
    config: {
      facebook: normalizePlatformView(defaults.facebook, data.config?.facebook),
      tiktok: normalizePlatformView(defaults.tiktok, data.config?.tiktok),
      google: normalizePlatformView(defaults.google, data.config?.google),
    },
    tokens: {
      facebook: Boolean(data.tokens?.facebook),
      tiktok: Boolean(data.tokens?.tiktok),
      google: Boolean(data.tokens?.google),
    },
    logs: data.logs ?? [],
  };
}

export async function fetchCapiStatus(signal?: AbortSignal): Promise<CapiStatusResponse> {
  const data = await apiFetch<CapiStatusPayload>("/api/admin/integrations/capi", { signal });
  return normalizeCapiStatus(data);
}

export async function saveCapiPlatform(platform: CapiPlatform, draft: CapiPlatformView): Promise<CapiStatusResponse> {
  const data = await apiFetch<CapiStatusPayload>("/api/admin/integrations/capi", {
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
  return normalizeCapiStatus(data);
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
