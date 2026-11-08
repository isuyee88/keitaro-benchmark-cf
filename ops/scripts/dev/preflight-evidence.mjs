export const LOCAL_CHECKS = Object.freeze(["lint", "typecheck", "unit", "scripts"]);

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
  return Boolean(
    payload?.sha === head &&
    Array.isArray(payload.statuses) &&
    payload.statuses.find((status) => status.context === "local/preflight")?.state === "success",
  );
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
    if (matching.some((item) => item.status !== "COMPLETED")) return false;
    const check = matching.sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")))[0];
    return check?.status === "COMPLETED" && check.conclusion === "SUCCESS";
  });
}

export function baseIsIncluded(comparison, base) {
  return (
    /^[0-9a-f]{40}$/.test(base ?? "") &&
    comparison?.merge_base_commit?.sha === base &&
    ["ahead", "identical"].includes(comparison.status)
  );
}
