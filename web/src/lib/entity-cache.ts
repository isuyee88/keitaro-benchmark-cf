import type { QueryClient } from "@tanstack/react-query";
import type { EntityName } from "./entities";

/** Call only after a confirmed write; mutation responses may omit Flow schema children. */
export async function refreshEntityCache(client: QueryClient, name?: EntityName, ids: readonly string[] = []) {
  // Group renames cascade to object references; purge-all can affect any cached detail.
  const affectsAll = !name || (name === "groups" && ids.length > 0);
  if (affectsAll) client.removeQueries({ queryKey: ["entity"] });
  else {
    for (const id of ids) client.removeQueries({ queryKey: ["entity", name, id], exact: true });
  }
  await Promise.all([
    client.invalidateQueries({ queryKey: affectsAll ? ["entities"] : ["entities", name] }),
    client.invalidateQueries({ queryKey: ["archive"] }),
    ...(affectsAll || name === "campaigns" ? [client.invalidateQueries({ queryKey: ["dash", "campaigns"] })] : []),
  ]);
}
