export const LOCAL_CHECKS = Object.freeze(["lint", "typecheck", "unit", "scripts", "codex"]);

export function validReceipt(receipt, head, tree) {
  return Boolean(
    receipt?.version === 1 &&
    receipt.head === head &&
    receipt.tree === tree &&
    Array.isArray(receipt.checks) &&
    receipt.checks.length === LOCAL_CHECKS.length &&
    LOCAL_CHECKS.every((name) => receipt.checks.some((check) => check.name === name && check.status === 0)),
  );
}

export function localStatusPasses(payload, head) {
  const matching = Array.isArray(payload?.statuses)
    ? payload.statuses.filter((status) => status.context === "local/preflight")
    : [];
  return Boolean(payload?.sha === head && matching.length === 1 && matching[0].state === "success");
}

export function mergeGatePasses(pr, sha, localStatus, trees) {
  if (
    pr?.state !== "MERGED" ||
    pr.mergeCommit?.oid !== sha ||
    pr.baseRefName !== "main" ||
    !localStatusPasses(localStatus, pr.headRefOid) ||
    !Array.isArray(pr.statusCheckRollup) ||
    !/^[0-9a-f]{40}$/.test(trees?.head ?? "") ||
    trees.head !== trees.merge
  )
    return false;
  return ["verify", "drift", "preview-e2e"].every((name) => {
    const matching = pr.statusCheckRollup.filter((item) => item.name === name);
    // The REST adapter provides only the selected workflow run attempt. Ambiguity fails closed.
    return matching.length === 1 && matching[0].status === "COMPLETED" && matching[0].conclusion === "SUCCESS";
  });
}

export function baseIsIncluded(comparison, base) {
  return (
    /^[0-9a-f]{40}$/.test(base ?? "") &&
    comparison?.merge_base_commit?.sha === base &&
    ["ahead", "identical"].includes(comparison.status)
  );
}
