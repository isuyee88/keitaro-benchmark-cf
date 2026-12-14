/**
 * src/core/click-kernel/snapshot.ts —— Phase 3 单键编译快照 Schema 与编译器（0 D1 耦合）。
 */
import { z } from "zod";
import { FLOW_ACTION_TYPES } from "../../../shared/flow-schema";
import type { FlowConfig } from "../../lib/flow-config";

export const CLICK_KERNEL_BUNDLE_VERSION = 1 as const;

export const clickKernelOfferSchema = z.object({
  offerId: z.string().min(1).max(128),
  url: z.string().min(1).max(2048),
  status: z.string().min(1).max(32),
  redirectType: z.enum(["301", "302", "meta", "js", "remote", "formsubmit", "curl"]).default("302"),
  capped: z.boolean().default(false),
});
export type ClickKernelOffer = z.infer<typeof clickKernelOfferSchema>;

export const clickKernelFlowRowSchema = z.object({
  landingId: z.string().nullable(),
  offerId: z.string().nullable(),
  weight: z.number().finite().min(0),
  position: z.number().int().min(0),
});
export type ClickKernelFlowRow = z.infer<typeof clickKernelFlowRowSchema>;

export const clickKernelFlowSchema = z.object({
  flowId: z.string().min(1).max(128),
  isDefault: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  state: z.string().min(1).max(32),
  position: z.number().int().min(0),
  weight: z.number().finite().min(0),
  filters: z.string().nullable(),
  offerId: z.string().nullable(),
  landingId: z.string().nullable(),
  directUrl: z.string().nullable(),
  actionType: z.enum(FLOW_ACTION_TYPES).nullable(),
  actionPayload: z.string().nullable(),
  collectClicks: z.boolean().default(true),
  rows: z.array(clickKernelFlowRowSchema).default([]),
});
export type ClickKernelFlow = z.infer<typeof clickKernelFlowSchema>;

export const clickKernelBundleSchema = z.object({
  v: z.literal(CLICK_KERNEL_BUNDLE_VERSION),
  campaignId: z.string().min(1).max(128),
  epoch: z.string().min(1).max(128),
  compiledAt: z.string().min(1).max(64),
  state: z.string().min(1).max(32),
  flowRotation: z.enum(["weighted", "sequential", "random"]).default("weighted"),
  defaultOfferId: z.string().nullable().default(null),
  defaultSourceId: z.string().default(""),
  offers: z.record(z.string(), clickKernelOfferSchema),
  flows: z.array(clickKernelFlowSchema),
});
export type ClickKernelBundle = z.infer<typeof clickKernelBundleSchema>;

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
