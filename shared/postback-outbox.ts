/**
 * shared/postback-outbox.ts —— postback_outbox 状态与出站渠道唯一真相源（#1746 C1-9 / C2-5）。
 * Worker 出站队列（src/lib/postback-outbox.ts）与对账巡检（src/lib/reconciliation.ts）共用。
 */
export const OUTBOX_STATES = ["pending", "in_flight", "delivered", "failed", "dead"] as const;

export type OutboxState = (typeof OUTBOX_STATES)[number];

export const OUTBOX_CHANNELS = ["s2s", "fb_capi", "tiktok_events", "ga4_mp"] as const;

export type OutboxChannel = (typeof OUTBOX_CHANNELS)[number];
