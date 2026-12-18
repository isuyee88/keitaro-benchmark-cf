// archive.ts（web）—— F7 #7 归档列表/恢复/永久删除客户端。
import { apiFetch } from "./api";
import type { EntityName, EntityRow } from "./entities";

export interface ArchivedRow extends EntityRow {
  archived_at: string;
}

export interface ArchiveState {
  entity: EntityName;
  /** null = Settings 读取/解析失败，本次未自动清理。 */
  retentionDays: number | null;
  purged: number;
  counts: Record<EntityName, number>;
  total: number;
  limit: number | null;
  offset: number;
  rows: ArchivedRow[];
}

export interface ListArchiveOptions {
  limit?: number;
  offset?: number;
  skipPurge?: boolean;
  signal?: AbortSignal;
}

export interface ArchiveCountsState {
  retentionDays: number | null;
  counts: Record<EntityName, number>;
}

export async function listArchive(entity: EntityName, options: ListArchiveOptions = {}): Promise<ArchiveState> {
  const qs = new URLSearchParams({ entity });
  if (options.limit !== undefined) qs.set("limit", String(options.limit));
  if (options.offset !== undefined) qs.set("offset", String(options.offset));
  if (options.skipPurge) qs.set("skip_purge", "1");
  const data = await apiFetch<ArchiveState & { ok: true }>(`/api/admin/archive?${qs.toString()}`, {
    signal: options.signal,
  });
  const rows = data.rows ?? [];
  const counts = data.counts ?? ({} as Record<EntityName, number>);
  return {
    entity: data.entity,
    retentionDays: data.retentionDays,
    purged: data.purged,
    counts,
    total: data.total ?? counts[data.entity] ?? rows.length,
    limit: data.limit ?? null,
    offset: data.offset ?? 0,
    rows,
  };
}

export async function fetchArchiveCounts(signal?: AbortSignal): Promise<ArchiveCountsState> {
  const data = await apiFetch<ArchiveCountsState & { ok: true }>("/api/admin/archive/counts", { signal });
  return {
    retentionDays: data.retentionDays ?? null,
    counts: data.counts ?? ({} as Record<EntityName, number>),
  };
}

export async function restoreArchived(entity: EntityName, id: string): Promise<ArchivedRow> {
  const data = await apiFetch<{ ok: true; row: ArchivedRow }>(
    `/api/admin/archive/${entity}/${encodeURIComponent(id)}/restore`,
    { method: "POST" },
  );
  return data.row;
}

export async function purgeArchived(entity: EntityName, id: string): Promise<void> {
  await apiFetch(`/api/admin/archive/${entity}/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function purgeAllArchive(): Promise<Record<string, number>> {
  const data = await apiFetch<{ ok: true; purged: Record<string, number> }>("/api/admin/archive", { method: "DELETE" });
  return data.purged;
}
