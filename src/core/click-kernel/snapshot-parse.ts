import { FLOW_ACTION_TYPES, type FlowActionType } from "../../../shared/flow-schema";

export const CLICK_KERNEL_BUNDLE_VERSION = 1 as const;

export type ClickKernelRedirectType = "301" | "302" | "meta" | "js" | "remote" | "formsubmit" | "curl";
export type ClickKernelFlowRotation = "weighted" | "sequential" | "random";

export interface ClickKernelOffer {
  offerId: string;
  url: string;
  status: string;
  redirectType: ClickKernelRedirectType;
  capped: boolean;
}

export interface ClickKernelFlowRow {
  landingId: string | null;
  offerId: string | null;
  weight: number;
  position: number;
}

export interface ClickKernelFlow {
  flowId: string;
  isDefault: 0 | 1 | 2;
  state: string;
  position: number;
  weight: number;
  filters: string | null;
  offerId: string | null;
  landingId: string | null;
  directUrl: string | null;
  actionType: FlowActionType | null;
  actionPayload: string | null;
  collectClicks: boolean;
  rows: ClickKernelFlowRow[];
}

export interface ClickKernelBundle {
  v: typeof CLICK_KERNEL_BUNDLE_VERSION;
  campaignId: string;
  epoch: string;
  compiledAt: string;
  state: string;
  flowRotation: ClickKernelFlowRotation;
  defaultOfferId: string | null;
  defaultSourceId: string;
  offers: Record<string, ClickKernelOffer>;
  flows: ClickKernelFlow[];
}

export type SafeParseResult<T> = { success: true; data: T } | { success: false; error: Error };

const REDIRECT_TYPES = new Set<string>(["301", "302", "meta", "js", "remote", "formsubmit", "curl"]);
const FLOW_ROTATIONS = new Set<string>(["weighted", "sequential", "random"]);
const ACTION_TYPES = new Set<string>(FLOW_ACTION_TYPES);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRange(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isFiniteNonNeg(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isIntNonNeg(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function fail(message: string): { success: false; error: Error } {
  return { success: false, error: new Error(message) };
}

export function safeParseClickKernelOffer(value: unknown): SafeParseResult<ClickKernelOffer> {
  if (!isPlainRecord(value)) return fail("clickKernelOffer must be an object");
  if (!isStringRange(value.offerId, 1, 128)) return fail("Invalid clickKernelOffer.offerId");
  if (!isStringRange(value.url, 1, 2048)) return fail("Invalid clickKernelOffer.url");
  if (!isStringRange(value.status, 1, 32)) return fail("Invalid clickKernelOffer.status");
  const redirectType = value.redirectType === undefined ? "302" : value.redirectType;
  if (typeof redirectType !== "string" || !REDIRECT_TYPES.has(redirectType)) {
    return fail("Invalid clickKernelOffer.redirectType");
  }
  const capped = value.capped === undefined ? false : value.capped;
  if (typeof capped !== "boolean") return fail("Invalid clickKernelOffer.capped");
  return {
    success: true,
    data: {
      offerId: value.offerId,
      url: value.url,
      status: value.status,
      redirectType: redirectType as ClickKernelRedirectType,
      capped,
    },
  };
}

export function safeParseClickKernelFlowRow(value: unknown): SafeParseResult<ClickKernelFlowRow> {
  if (!isPlainRecord(value)) return fail("clickKernelFlowRow must be an object");
  if (!isNullableString(value.landingId) || !isNullableString(value.offerId)) {
    return fail("Invalid clickKernelFlowRow ids");
  }
  if (!isFiniteNonNeg(value.weight) || !isIntNonNeg(value.position)) {
    return fail("Invalid clickKernelFlowRow weight/position");
  }
  return {
    success: true,
    data: {
      landingId: value.landingId,
      offerId: value.offerId,
      weight: value.weight,
      position: value.position,
    },
  };
}

function parseFlowRows(raw: unknown): SafeParseResult<ClickKernelFlowRow[]> {
  if (raw === undefined) return { success: true, data: [] };
  if (!Array.isArray(raw)) return fail("Invalid clickKernelFlow.rows");
  const rows: ClickKernelFlowRow[] = [];
  for (const item of raw) {
    const parsed = safeParseClickKernelFlowRow(item);
    if (!parsed.success) return parsed;
    rows.push(parsed.data);
  }
  return { success: true, data: rows };
}

function parseFlowNullableFields(value: Record<string, unknown>): SafeParseResult<{
  filters: string | null;
  offerId: string | null;
  landingId: string | null;
  directUrl: string | null;
  actionType: FlowActionType | null;
  actionPayload: string | null;
}> {
  if (
    !isNullableString(value.filters) ||
    !isNullableString(value.offerId) ||
    !isNullableString(value.landingId) ||
    !isNullableString(value.directUrl) ||
    !isNullableString(value.actionPayload)
  ) {
    return fail("Invalid clickKernelFlow nullable string field");
  }
  if (value.actionType !== null && (typeof value.actionType !== "string" || !ACTION_TYPES.has(value.actionType))) {
    return fail("Invalid clickKernelFlow.actionType");
  }
  return {
    success: true,
    data: {
      filters: value.filters,
      offerId: value.offerId,
      landingId: value.landingId,
      directUrl: value.directUrl,
      actionType: value.actionType as FlowActionType | null,
      actionPayload: value.actionPayload,
    },
  };
}

export function safeParseClickKernelFlow(value: unknown): SafeParseResult<ClickKernelFlow> {
  if (!isPlainRecord(value)) return fail("clickKernelFlow must be an object");
  if (!isStringRange(value.flowId, 1, 128) || !isStringRange(value.state, 1, 32)) {
    return fail("Invalid clickKernelFlow identity");
  }
  if (value.isDefault !== 0 && value.isDefault !== 1 && value.isDefault !== 2) {
    return fail("Invalid clickKernelFlow.isDefault");
  }
  if (!isIntNonNeg(value.position) || !isFiniteNonNeg(value.weight)) {
    return fail("Invalid clickKernelFlow weight/position");
  }
  const nullableFields = parseFlowNullableFields(value);
  if (!nullableFields.success) return nullableFields;
  const collectClicks = value.collectClicks === undefined ? true : value.collectClicks;
  if (typeof collectClicks !== "boolean") return fail("Invalid clickKernelFlow.collectClicks");
  const rows = parseFlowRows(value.rows);
  if (!rows.success) return rows;
  return {
    success: true,
    data: {
      flowId: value.flowId,
      isDefault: value.isDefault,
      state: value.state,
      position: value.position,
      weight: value.weight,
      ...nullableFields.data,
      collectClicks,
      rows: rows.data,
    },
  };
}

function parseOfferMap(raw: unknown): SafeParseResult<Record<string, ClickKernelOffer>> {
  if (!isPlainRecord(raw)) return fail("Invalid clickKernelBundle.offers");
  const offers: Record<string, ClickKernelOffer> = {};
  for (const [key, item] of Object.entries(raw)) {
    const parsed = safeParseClickKernelOffer(item);
    if (!parsed.success) return parsed;
    offers[key] = parsed.data;
  }
  return { success: true, data: offers };
}

function parseFlowList(raw: unknown): SafeParseResult<ClickKernelFlow[]> {
  if (!Array.isArray(raw)) return fail("Invalid clickKernelBundle.flows");
  const flows: ClickKernelFlow[] = [];
  for (const item of raw) {
    const parsed = safeParseClickKernelFlow(item);
    if (!parsed.success) return parsed;
    flows.push(parsed.data);
  }
  return { success: true, data: flows };
}

function parseBundleHeader(value: Record<string, unknown>): SafeParseResult<{
  v: typeof CLICK_KERNEL_BUNDLE_VERSION;
  campaignId: string;
  epoch: string;
  compiledAt: string;
  state: string;
}> {
  if (
    value.v !== CLICK_KERNEL_BUNDLE_VERSION ||
    !isStringRange(value.campaignId, 1, 128) ||
    !isStringRange(value.epoch, 1, 128) ||
    !isStringRange(value.compiledAt, 1, 64) ||
    !isStringRange(value.state, 1, 32)
  ) {
    return fail("Invalid clickKernelBundle header");
  }
  return {
    success: true,
    data: {
      v: CLICK_KERNEL_BUNDLE_VERSION,
      campaignId: value.campaignId,
      epoch: value.epoch,
      compiledAt: value.compiledAt,
      state: value.state,
    },
  };
}

export function safeParseClickKernelBundle(value: unknown): SafeParseResult<ClickKernelBundle> {
  if (!isPlainRecord(value)) return fail("Invalid clickKernelBundle");
  const header = parseBundleHeader(value);
  if (!header.success) return header;
  const flowRotation = value.flowRotation === undefined ? "weighted" : value.flowRotation;
  if (typeof flowRotation !== "string" || !FLOW_ROTATIONS.has(flowRotation)) {
    return fail("Invalid clickKernelBundle.flowRotation");
  }
  const defaultOfferId = value.defaultOfferId === undefined ? null : value.defaultOfferId;
  if (!isNullableString(defaultOfferId)) return fail("Invalid clickKernelBundle.defaultOfferId");
  const defaultSourceId = value.defaultSourceId === undefined ? "" : value.defaultSourceId;
  if (typeof defaultSourceId !== "string") return fail("Invalid clickKernelBundle.defaultSourceId");
  const offers = parseOfferMap(value.offers);
  if (!offers.success) return offers;
  const flows = parseFlowList(value.flows);
  if (!flows.success) return flows;
  return {
    success: true,
    data: {
      ...header.data,
      flowRotation: flowRotation as ClickKernelFlowRotation,
      defaultOfferId,
      defaultSourceId,
      offers: offers.data,
      flows: flows.data,
    },
  };
}
