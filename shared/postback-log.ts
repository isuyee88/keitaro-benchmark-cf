export const TASK_STATES = ["waiting", "retry_pending", "in_flight", "delivered", "failed"] as const;
export const ATTEMPT_STATES = ["succeeded", "failed"] as const;
export const ENTITY_TYPES = ["campaign_id", "source_id", "network_id"] as const;
export type S2SView = "queue" | "attempts";
export interface S2SLogRow {
  id: number;
  createdAt: string;
  entityType: string | null;
  entityId: string | null;
  method: string | null;
  destination: string;
  status: number | null;
  error: "timeout" | "network_error" | "http_error" | "delivery_error" | null;
  state: string;
  attempts: number | null;
  queueState: string | null;
  conversionId?: string;
  availableAt?: string;
  deliveredAt?: string | null;
  updatedAt?: string;
  latencyMs?: number | null;
}
export interface S2SLogPage {
  ok: true;
  rows: S2SLogRow[];
  nextCursor: number | null;
  summary: Record<string, number>;
}
