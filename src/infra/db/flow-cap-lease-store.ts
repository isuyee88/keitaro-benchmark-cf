/**
 * D1 facade adapter for `flow_cap_leases` (#1780 DO-RM-3 Slice 4d).
 *
 * Uses `queryOne` and `executeSql` from `src/infra/db/index.ts` so callers never invoke
 * `.prepare()` directly. Strictly zero-`zod` and zero-DO.
 *
 * @module infra/db/flow-cap-lease-store
 */

import { executeSql, queryOne, type DbLike } from "./index";

export const FLOW_CAP_LEASE_READ_SQL =
  "SELECT leased_count, cap_limit, window_end_ms FROM flow_cap_leases WHERE bucket_key = ? LIMIT 1";

export const FLOW_CAP_LEASE_ACQUIRE_SQL = `INSERT INTO flow_cap_leases (bucket_key, leased_count, cap_limit, window_end_ms, updated_at_ms)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(bucket_key) DO UPDATE SET
  leased_count = flow_cap_leases.leased_count + excluded.leased_count,
  cap_limit = excluded.cap_limit,
  window_end_ms = excluded.window_end_ms,
  updated_at_ms = excluded.updated_at_ms
WHERE flow_cap_leases.leased_count + excluded.leased_count <= excluded.cap_limit`;

export const FLOW_CAP_LEASE_PURGE_EXPIRED_SQL = "DELETE FROM flow_cap_leases WHERE window_end_ms <= ?";

export interface FlowCapLeaseRow {
  leased_count: number;
  cap_limit: number;
  window_end_ms: number;
}

export interface FlowCapLeaseWriteParams {
  bucketKey: string;
  grant: number;
  capLimit: number;
  windowEndMs: number;
  nowMs: number;
}

export interface FlowCapLeaseD1Store {
  readLease: (bucketKey: string) => Promise<FlowCapLeaseRow | null>;
  tryIncrementLease: (params: FlowCapLeaseWriteParams) => Promise<number>;
  purgeExpiredLeases: (nowMs: number) => Promise<number>;
}

/**
 * Creates a `FlowCapLeaseD1Store` backed by the `src/infra/db/` facade.
 */
export function createFlowCapLeaseD1Store(db: DbLike): FlowCapLeaseD1Store {
  return {
    async readLease(bucketKey: string): Promise<FlowCapLeaseRow | null> {
      return queryOne<FlowCapLeaseRow>(db, FLOW_CAP_LEASE_READ_SQL, [bucketKey]);
    },
    async tryIncrementLease(params: FlowCapLeaseWriteParams): Promise<number> {
      const res = await executeSql(db, FLOW_CAP_LEASE_ACQUIRE_SQL, [
        params.bucketKey,
        params.grant,
        params.capLimit,
        params.windowEndMs,
        params.nowMs,
      ]);
      return res.changes;
    },
    async purgeExpiredLeases(nowMs: number): Promise<number> {
      const res = await executeSql(db, FLOW_CAP_LEASE_PURGE_EXPIRED_SQL, [nowMs]);
      return res.changes;
    },
  };
}
