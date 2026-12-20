/**
 * src/core/click-kernel/snapshot.ts —— Phase 3 单键编译快照 Schema 与编译器（0 D1 耦合、0 zod）。
 */
import type { FlowConfig } from "../../lib/flow-config";
import {
  CLICK_KERNEL_BUNDLE_VERSION,
  safeParseClickKernelBundle,
  safeParseClickKernelFlow,
  safeParseClickKernelFlowRow,
  safeParseClickKernelOffer,
  type ClickKernelBundle,
  type ClickKernelFlow,
  type ClickKernelFlowRow,
  type ClickKernelOffer,
  type SafeParseResult,
} from "./snapshot-parse";

export {
  CLICK_KERNEL_BUNDLE_VERSION,
  type ClickKernelBundle,
  type ClickKernelFlow,
  type ClickKernelFlowRow,
  type ClickKernelOffer,
};

function makeSchema<T>(safeParse: (value: unknown) => SafeParseResult<T>) {
  return {
    safeParse,
    parse(value: unknown): T {
      const parsed = safeParse(value);
      if (!parsed.success) throw parsed.error;
      return parsed.data;
    },
  };
}

export const clickKernelOfferSchema = makeSchema(safeParseClickKernelOffer);
export const clickKernelFlowRowSchema = makeSchema(safeParseClickKernelFlowRow);
export const clickKernelFlowSchema = makeSchema(safeParseClickKernelFlow);
export const clickKernelBundleSchema = makeSchema(safeParseClickKernelBundle);

export interface CompileClickKernelInput {
  campaignId: string;
  epoch: string;
  state: string;
  flowRotation?: "weighted" | "sequential" | "random";
  defaultOfferId?: string | null;
  defaultSourceId?: string;
  flows: readonly FlowConfig[];
  offers: readonly {
    offerId: string;
    url: string;
    status: string;
    redirectType?: ClickKernelOffer["redirectType"];
    capped?: boolean;
  }[];
  nowIso?: string;
}

export function compileClickKernelBundle(input: CompileClickKernelInput): ClickKernelBundle {
  const offers: Record<string, ClickKernelOffer> = {};
  for (const offer of input.offers) {
    offers[offer.offerId] = {
      offerId: offer.offerId,
      url: offer.url,
      status: offer.status,
      redirectType: offer.redirectType ?? "302",
      capped: Boolean(offer.capped),
    };
  }
  const flows: ClickKernelFlow[] = input.flows.map((flow) => ({
    flowId: flow.flowId,
    isDefault: flow.isDefault,
    state: flow.state,
    position: flow.position,
    weight: flow.weight,
    filters: flow.filters,
    offerId: flow.offerId,
    landingId: flow.landingId,
    directUrl: flow.directUrl ?? null,
    actionType: flow.actionType ?? null,
    actionPayload: flow.actionPayload ?? null,
    collectClicks: flow.collectClicks !== false,
    rows: (flow.rows ?? []).map((row) => ({
      landingId: row.landingId,
      offerId: row.offerId,
      weight: row.weight,
      position: row.position,
    })),
  }));

  return clickKernelBundleSchema.parse({
    v: CLICK_KERNEL_BUNDLE_VERSION,
    campaignId: input.campaignId,
    epoch: input.epoch,
    compiledAt: input.nowIso ?? new Date().toISOString(),
    state: input.state,
    flowRotation: input.flowRotation ?? "weighted",
    defaultOfferId: input.defaultOfferId ?? null,
    defaultSourceId: input.defaultSourceId ?? "",
    offers,
    flows,
  });
}
