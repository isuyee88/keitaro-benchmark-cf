import type { QueryClient } from "@tanstack/react-query";
import type { EntityName } from "./entities";

/** Call only after a confirmed write; mutation responses may omit Flow schema children. */
export async function refreshEntityCache(client: QueryClient, name?: EntityName, ids: readonly string[] = []) {
  // Group renames cascade to object references; purge-all can affect any cached detail.
  const affectsAll = !name || (name === "groups" && ids.length > 0);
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
    for (const id of ids) discardDetail(["entity", name, id], true);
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
    ...(affectsAll || name === "campaigns" ? [client.invalidateQueries({ queryKey: ["dash", "campaigns"] })] : []),
  ]);
}
