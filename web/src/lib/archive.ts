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
  rows: ArchivedRow[];
}

export async function listArchive(entity: EntityName): Promise<ArchiveState> {
  const data = await apiFetch<ArchiveState & { ok: true }>(`/api/admin/archive?entity=${entity}`);
  return {
    entity: data.entity,
    retentionDays: data.retentionDays,
    purged: data.purged,
    counts: data.counts ?? ({} as Record<EntityName, number>),
    rows: data.rows ?? [],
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
