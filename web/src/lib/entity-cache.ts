import type { QueryClient } from "@tanstack/react-query";
import type { EntityName } from "./entities";
import { queryKeys } from "./query-keys";

/** Call only after a confirmed write; mutation responses may omit Flow schema children. */
export async function refreshEntityCache(client: QueryClient, name?: EntityName, ids: readonly string[] = []) {
  // Group renames cascade to object references; purge-all can affect any cached detail.
  const affectsAll = !name || (name === "groups" && ids.length > 0);
  // #486：Flow 关联（attach/detach/创建/归档/编辑）确认成功后，Campaigns 列表随行返回的 Flow
  // 计数投影会变——随 flows 写入一并失效 ["entities","campaigns"] 前缀（覆盖 Mantine 与 Legacy 两种
  // 工作台列表键；affectsAll 时全局 ["entities"] 前缀已覆盖，无需重复）。
  const flowCountProjection = name === "flows";
  // Mounted editors must retain their snapshot until they leave: eviction can
  // otherwise request a just-archived record during the mutation rerender.
  const discardDetail = (queryKey: readonly string[], exact = false) => {
    // Retire pre-mutation reads first: a late response would otherwise clear invalidation.
    void client.cancelQueries({ queryKey, exact });
    void client.invalidateQueries({ queryKey, exact, refetchType: "none" });
    client.removeQueries({ queryKey, exact, type: "inactive" });
  };
  if (affectsAll) discardDetail(["entity"]);
  else {
    // 按 id 失效用前缀匹配（非 exact）：编辑器详情键带会话身份（["entity",name,id,identity]），
    // exact 三元素键匹配不到 → 60s 新鲜期内重开会读旧值（#209 Group 空值根因）。
    for (const id of ids) discardDetail(["entity", name, id]);
  }
  const optionCatalogs = !name
    ? [["mantine-sources"], ["mantine-groups"], ["mantine-network-options"]]
    : name === "sources"
      ? [["mantine-sources"]]
      : name === "groups"
        ? [["mantine-groups"]]
        : name === "networks"
          ? [["mantine-network-options"]]
          : [];
  const statKeys = affectsAll
    ? [["entity-stats"]]
    : [["entity-stats", name], ...(name === "offers" ? [["entity-stats", "networks"]] : [])];
  await Promise.all([
    client.invalidateQueries({ queryKey: affectsAll ? ["entities"] : ["entities", name] }),
    ...statKeys.map((queryKey) => client.invalidateQueries({ queryKey })),
    client.invalidateQueries({ queryKey: ["archive"] }),
    ...optionCatalogs.map((queryKey) => client.invalidateQueries({ queryKey })),
    ...(affectsAll || name === "campaigns"
      ? [client.invalidateQueries({ queryKey: queryKeys.dashboard.campaigns() })]
      : []),
    ...(affectsAll || name === "campaigns" || name === "sources" || name === "domains"
      ? [client.invalidateQueries({ queryKey: ["campaign"] })]
      : []),
    ...(flowCountProjection ? [client.invalidateQueries({ queryKey: ["entities", "campaigns"] })] : []),
  ]);
}

/** Read an entity detail through the same identity-aware key the editor uses. */
export function readEntityDetail<T>(
  client: QueryClient,
  name: EntityName,
  id: string,
  identity?: string,
): T | undefined {
  if (name === "offers" && !identity) {
    throw new Error("offers detail cache requires a session identity");
  }
  return client.getQueryData<T>(queryKeys.entities.detail(name, id, identity));
}

/**
 * Write one entity detail into the cache after a confirmed create/update.
 * Offers are permission-gated per session: an identity-less write would leak a
 * snapshot across accounts, so the caller must pass the current session identity.
 */
export function writeEntityDetail<T extends { id: string | number }>(
  client: QueryClient,
  name: EntityName,
  row: T,
  identity?: string,
): void {
  if (name === "offers" && !identity) {
    throw new Error("offers detail cache requires a session identity");
  }
  client.setQueryData(queryKeys.entities.detail(name, String(row.id), identity), row);
}
