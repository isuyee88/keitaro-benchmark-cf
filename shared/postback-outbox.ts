/**
 * shared/postback-outbox.ts —— postback_outbox.state 数据库状态枚举唯一真相源。
 * Worker 出站队列（src/lib/postback-outbox.ts）与对账巡检（src/lib/reconciliation.ts）共用。
 */
export const OUTBOX_STATES = ["pending", "in_flight", "delivered", "failed", "dead"] as const;

export type OutboxState = (typeof OUTBOX_STATES)[number];
