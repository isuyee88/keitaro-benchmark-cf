const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireUuid(value, label) {
  if (typeof value !== "string" || !UUID.test(value)) throw new Error(`Invalid ${label} UUID`);
  return value;
}

export function activeDeployment(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new Error("Missing Cloudflare deployment snapshot");
  }
  const id = requireUuid(snapshot.id, "deployment id");
  if (!Array.isArray(snapshot.versions) || snapshot.versions.length === 0) {
    throw new Error("Deployment has no version assignments");
  }

  for (const version of snapshot.versions) {
    if (
      !version ||
      typeof version !== "object" ||
      !Number.isFinite(version.percentage) ||
      version.percentage < 0 ||
      version.percentage > 100
    ) {
      throw new Error("Deployment contains an invalid version assignment");
    }
    requireUuid(version.version_id, "version id");
  }
  const active = snapshot.versions.filter((version) => version.percentage > 0);
  if (active.length !== 1 || active[0].percentage !== 100) {
    throw new Error("Deployment must have one active version at 100%; split deployments are unsupported");
  }
  const versionId = requireUuid(active[0].version_id, "active version id");

  return {
    id,
    versions: [{ version_id: versionId, percentage: 100 }],
    ...(typeof snapshot.created_on === "string" ? { created_on: snapshot.created_on } : {}),
  };
}

export function deployEventFromJsonl(text, { workerName, tag } = {}) {
  if (typeof workerName !== "string" || !workerName.trim() || typeof tag !== "string" || !tag.trim()) {
    throw new Error("Worker name and version tag are required");
  }
  if (typeof text !== "string" || !text.trim()) throw new Error("Wrangler deploy event output is empty");

  let deployment;
  for (const line of text.split(/\r?\n/).filter((item) => item.trim())) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error("Wrangler deploy output contains invalid JSON");
    }
    if (
      event?.type !== "deploy" ||
      event.worker_name !== workerName ||
      event.worker_tag !== tag ||
      typeof event.version_id !== "string" ||
      !UUID.test(event.version_id)
    ) {
      continue;
    }

    deployment = {
      worker_name: workerName,
      worker_tag: tag,
      version_id: event.version_id,
      ...(typeof event.timestamp === "string" ? { timestamp: event.timestamp } : {}),
      ...(Array.isArray(event.targets) && event.targets.every((target) => typeof target === "string")
        ? { targets: [...event.targets] }
        : {}),
    };
  }
  if (!deployment) throw new Error("No matching Wrangler deploy event found");
  return deployment;
}

export function healthyRelease(body, target) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const databaseVersion = body.db;
  const baseHealthy =
    body.status === "ok" &&
    body.environment === "prod" &&
    typeof databaseVersion === "string" &&
    databaseVersion.trim().length > 0 &&
    databaseVersion.trim() !== "unreachable" &&
    databaseVersion.trim() !== "missing-schema-version";
  if (!baseHealthy) return false;
  if (target === undefined || target === null) return true;
  if (!target || typeof target !== "object" || Array.isArray(target)) return false;

  const { versionId, versionTag } = target;
  if (versionId === undefined && versionTag === undefined) return false;
  if (typeof versionId !== "string" || !UUID.test(versionId) || typeof versionTag !== "string" || !versionTag.trim()) {
    return false;
  }
  return body.cloudflareVersion?.id === versionId && body.cloudflareVersion?.tag === versionTag;
}

/** A nonzero Wrangler exit does not prove that the deployment never became active. */
export function failedDeploymentRecovery(previousSnapshot, currentSnapshot, version, releaseTag) {
  const previous = activeDeployment(previousSnapshot);
  if (typeof releaseTag !== "string" || !/^gh-[0-9a-f]{40}$/i.test(releaseTag)) {
    throw new Error("Recovery requires a complete commit SHA version tag");
  }
  const currentId = currentSnapshot?.id;
  const currentVersions = Array.isArray(currentSnapshot?.versions)
    ? currentSnapshot.versions
        .filter(
          (item) =>
            item &&
            UUID.test(item.version_id) &&
            Number.isFinite(item.percentage) &&
            item.percentage >= 0 &&
            item.percentage <= 100,
        )
        .map((item) => ({ version_id: item.version_id, percentage: item.percentage }))
    : [];
  const evidence = {
    previous_deployment_id: previous.id,
    previous_version_id: previous.versions[0].version_id,
    current_deployment_id: typeof currentId === "string" && UUID.test(currentId) ? currentId : null,
    current_versions: currentVersions,
  };
  let current;
  try {
    current = activeDeployment(currentSnapshot);
  } catch {
    return {
      ...evidence,
      action: "manual",
      reason: "Active deployment is unavailable, invalid, or split; no automatic rollback",
    };
  }
  const currentVersionId = current.versions[0].version_id;
  const activeEvidence = { ...evidence, current_version_id: currentVersionId };
  if (currentVersionId === previous.versions[0].version_id) {
    return { ...activeEvidence, action: "none", reason: "Previous version remains active; no rollback required" };
  }
  if (version?.id !== currentVersionId || version?.annotations?.["workers/tag"] !== releaseTag) {
    return {
      ...activeEvidence,
      action: "manual",
      reason: "Active version is not confirmed as this release; no automatic rollback",
    };
  }
  return {
    ...activeEvidence,
    current_version_tag: releaseTag,
    action: "rollback",
    reason: "This release became active despite the failed deploy command",
    rollback_version_id: previous.versions[0].version_id,
  };
}
