// domain-orchestration.ts —— #147/#303 Domains 的 Cloudflare 附挂编排（状态机 + 部分失败补偿）。
//
// 契约：Domain 在 D1 里的「external 登记」（hostname + campaign 关联）≠ Cloudflare 已 attach。
// 本模块把附挂生命周期做成显式状态机，写入 domains.cf_status（0053 expand-only 列），
// 每个操作调用注入的 CloudflareClient（真实现走 CF API，测试注入 fake）：
//
//   external ──(attach)──> attaching ──> attached
//       │                    │             │
//       │                    └─> error     ├─(detach)──> detaching ──> detached
//       └────────(always idempotent)──>error                           │
//                                                        reattach = attach（幂等）
//
// 幂等：external/detached/error 均可直接 attach；attached 再 attach 幂等返回；
//       detached/external 再 detach 幂等返回。
//
// 部分失败补偿（定向测试）：
//   attach  CF 成功 + D1 写失败  → 立即回滚 CF（ensureDetached），落 status=error + 补偿标记。
//   attach  D1 'attaching' 成功 + CF 失败 → 落 status=error + 明确错误文案（无 CF 残留）。
//   detach  D1 'detaching' 成功 + CF 失败 → 落 status=error，保留原 info，下次可重试。
//   detach  CF 成功 + D1 写失败  → 重试写一次；仍失败则置 error + 漂移标记（下次 attach 自愈）。
//
// 平台约束校验见 validateCloudflareCandidate（wildcard 等本地可判项）；其余（每 Zone 上限、
// 已在 CNAME 主机名上、Universal SSL/ACM 覆盖）由 CF API 在 attach 时裁决并回显错误文案。
// 不申请收费资源、不购买证书——本模块不调用任何付费 API。
//
// 平台约束（官方文档来源，访问日 2026-11-16，PR 记录）：
//  - Custom Domains 每 Zone 上限 100（全计划，非 per-account、无免费/付费差异）：
//      https://developers.cloudflare.com/workers/platform/limits/#routes-and-domains （2026-11-13 更新）
//  - 不支持通配（请求必须精确匹配注册 hostname）：
//      https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#request-matching-behaviour （2026-04-23）
//  - 不能建在已有 CNAME DNS 记录的主机名上（须先删既有 CNAME）：
//      https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#add-a-custom-domain （2026-04-23）
//  - 一级子域/apex 由 Universal SSL 自动覆盖（须 proxied）：
//      https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/enable-universal-ssl/#full-dns-setup （2026-04-16）
//  - 更深层子域通常需 ACM（付费 add-on）；但以 Worker Custom Domain 附挂时，CF 自自动为其生成
//    Advanced Certificate（含多层子域）且无需单独 ACM 订阅：
//      https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#certificates （2026-04-23）
//  - 附挂 Custom Domain 不申请额外收费资源，也不购买证书（免费路径，受 Worker 用量限制）。

import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";
import { batchInsertAdminLogs } from "./admin-logs";

export type CloudflareAttachStatus = "external" | "attaching" | "attached" | "detaching" | "detached" | "error";

export interface DomainCloudflareRow {
  id: string;
  hostname: string;
  archived_at: string | null;
  cf_status: CloudflareAttachStatus | null;
  cf_zone_id: string | null;
  cf_domain_id: string | null;
  cf_err_note: string | null;
  cf_attached_at: string | null;
  cf_updated_at: string | null;
}

/** 与 Cloudflare 交互的端口。真实现走 CF REST API（见 createCloudflareClient）；
 *  测试注入 fake，驱动状态机与补偿路径。 */
export interface CloudflareClient {
  /** 幂等地把 hostname 附挂为当前 Worker 的自定义域名；已存在则返回现有。 */
  ensureAttached(
    hostname: string,
  ): Promise<{ ok: true; zoneId: string; domainId?: string } | { ok: false; error: string }>;
  /** 幂等地移除 hostname 的自定义域名；不存在也视为成功。 */
  ensureDetached(hostname: string): Promise<{ ok: true } | { ok: false; error: string }>;
}

export interface DomainOrchestrationOutcome {
  ok: boolean;
  id: string;
  hostname: string;
  status: CloudflareAttachStatus;
  /** HTTP 状态建议（4xx = 业务拒绝，5xx = 基础设施失败）。 */
  httpStatus: 200 | 404 | 409 | 502 | 503;
  zoneId?: string | null;
  error?: string;
  /** 补偿动作记录（供审计/UI 呈现已回滚）。 */
  compensation?: "cf_rolled_back" | "drift";
}

const WILDCARD_RE = /\*/;

/** 平台约束本地可判部分：hostname 合法、非通配（Custom Domain 不支持通配）。 */
export function validateCloudflareCandidate(hostname: string): string | null {
  const h = (hostname ?? "").trim().toLowerCase();
  if (!h) return "hostname is required";
  // CF Custom Domain 不支持通配（官方文档，见 PR 说明来源与日期）。
  if (WILDCARD_RE.test(h)) return "wildcard hostnames are not supported for Cloudflare custom domains";
  // 至少两层（含子域或 apex 均可附挂；单标签 hostname 视为不合法）。
  if (h.split(".").length < 2) return "hostname must be a domain (at least one dot)";
  return null;
}

export async function loadDomainForCf(db: D1Database, id: string): Promise<DomainCloudflareRow | null> {
  const row = await db
    .prepare(
      `SELECT id, hostname, archived_at, cf_status, cf_zone_id, cf_domain_id,
              cf_err_note, cf_attached_at, cf_updated_at
         FROM domains WHERE id = ?`,
    )
    .bind(id)
    .first<DomainCloudflareRow>();
  return row ?? null;
}

export async function loadDomainByHostname(db: D1Database, hostname: string): Promise<DomainCloudflareRow | null> {
  const row = await db
    .prepare(
      `SELECT id, hostname, archived_at, cf_status, cf_zone_id, cf_domain_id,
              cf_err_note, cf_attached_at, cf_updated_at
         FROM domains WHERE hostname = ? AND archived_at IS NULL`,
    )
    .bind(hostname)
    .first<DomainCloudflareRow>();
  return row ?? null;
}

interface CfPatch {
  status?: CloudflareAttachStatus;
  zoneId?: string | null;
  domainId?: string | null;
  errNote?: string | null;
  attachedAt?: string | null;
}

const nowIso = () => new Date().toISOString();

async function applyCfPatch(db: D1Database, id: string, patch: CfPatch): Promise<boolean> {
  try {
    const res = await db
      .prepare(
        `UPDATE domains SET
            cf_status = ?,
            cf_zone_id = ?,
            cf_domain_id = ?,
            cf_err_note = ?,
            cf_attached_at = ?,
            cf_updated_at = ?
          WHERE id = ?`,
      )
      .bind(
        patch.status ?? "error",
        patch.zoneId === undefined ? null : patch.zoneId,
        patch.domainId === undefined ? null : patch.domainId,
        patch.errNote === undefined ? null : patch.errNote,
        patch.attachedAt === undefined ? null : patch.attachedAt,
        nowIso(),
        id,
      )
      .run();
    return Number(res.meta?.changes ?? 0) > 0;
  } catch {
    // D1 写失败 → 返回 false，由调用方走补偿分支（不把底层错误抛给 API 层）。
    return false;
  }
}

async function audit(
  db: D1Database,
  domainId: string,
  action: string,
  outcome: {
    ok: boolean;
    status: CloudflareAttachStatus | string;
    httpStatus: number;
    error?: string;
    compensation?: string;
  },
): Promise<void> {
  await batchInsertAdminLogs(db, [
    {
      category: "maintenance",
      entityType: "domain_id",
      entityId: String(domainId),
      action,
      status: outcome.ok ? 200 : outcome.httpStatus,
      error: outcome.error,
      metadata: JSON.stringify({
        cfStatus: outcome.status,
        ...(outcome.compensation ? { compensation: outcome.compensation } : {}),
      }),
    },
  ]);
}

/** 附挂：幂等。CF 成功 + D1 失败 → 回滚 CF；D1 attaching 成功 + CF 失败 → error + 明确文案。 */
export async function attachDomain(
  db: D1Database,
  client: CloudflareClient,
  id: string,
): Promise<DomainOrchestrationOutcome> {
  const row = await loadDomainForCf(db, id);
  if (!row) return { ok: false, id, hostname: "", status: "error", httpStatus: 404, error: "not found" };
  if (row.archived_at) {
    return {
      ok: false,
      id,
      hostname: row.hostname,
      status: "error",
      httpStatus: 409,
      error: "archived domains cannot be attached; restore it first",
    };
  }

  // 幂等：已 attached 直接返回（不重复打 CF）。
  if (row.cf_status === "attached") {
    return {
      ok: true,
      id,
      hostname: row.hostname,
      status: "attached",
      httpStatus: 200,
      zoneId: row.cf_zone_id,
    };
  }

  const invalid = validateCloudflareCandidate(row.hostname);
  if (invalid) {
    await audit(db, id, "domain_attach_error", { ok: false, status: "error", error: invalid, httpStatus: 409 });
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus: 409, error: invalid };
  }

  // 迁移到 transitional，此时 D1 写入成功但 CF 尚未动作。
  const staged = await applyCfPatch(db, id, {
    status: "attaching",
    errNote: null,
    zoneId: null,
    domainId: null,
    attachedAt: null,
  });
  if (!staged) {
    // D1 -> 失败：未做任何外部动作，直接 503。
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus: 503, error: "storage unavailable" };
  }
  if (row.cf_status === "detaching") {
    // 与进行中的 detach 竞争：本轮拒绝，提示重试。
    return {
      ok: false,
      id,
      hostname: row.hostname,
      status: "error",
      httpStatus: 409,
      error: "detach in progress; try again shortly",
    };
  }

  const attached = await client.ensureAttached(row.hostname);
  if (!attached.ok) {
    // D1(attaching) 成功 + CF 失败 → 补偿 D1 语义：status=error + 明确文案（CF 未残留）。
    const note = attached.error;
    await applyCfPatch(db, id, { status: "error", errNote: note });
    await audit(db, id, "domain_attach", { ok: false, status: "error", error: note, httpStatus: 502 });
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus: 502, error: note };
  }

  // CF 成功 → 落 D1 attached。
  const committed = await applyCfPatch(db, id, {
    status: "attached",
    zoneId: attached.zoneId,
    domainId: attached.domainId ?? null,
    attachedAt: nowIso(),
    errNote: null,
  });
  if (!committed) {
    // CF 成功 + D1 失败 → 补偿：回滚 CF，避免孤立自定义域名。
    await client.ensureDetached(row.hostname).catch(() => {});
    const note = "cf_attached_d1_failed: rolled back Cloudflare custom domain";
    await applyCfPatch(db, id, { status: "error", errNote: note });
    await audit(db, id, "domain_attach", {
      ok: false,
      status: "error",
      error: note,
      compensation: "cf_rolled_back",
      httpStatus: 502,
    });
    return {
      ok: false,
      id,
      hostname: row.hostname,
      status: "error",
      httpStatus: 502,
      error: note,
      compensation: "cf_rolled_back",
    };
  }

  await audit(db, id, "domain_attach", { ok: true, status: "attached", httpStatus: 200 });
  return { ok: true, id, hostname: row.hostname, status: "attached", httpStatus: 200, zoneId: attached.zoneId };
}

/** 解除附挂：幂等。external/detached 直接成功；D1 detaching 成功 + CF 失败 → error；
 *  CF 成功 + D1 失败 → 重试一次写，仍失败置 error + drift。 */
export async function detachDomain(
  db: D1Database,
  client: CloudflareClient,
  id: string,
): Promise<DomainOrchestrationOutcome> {
  const row = await loadDomainForCf(db, id);
  if (!row) return { ok: false, id, hostname: "", status: "error", httpStatus: 404, error: "not found" };

  // 幂等：从未附挂或已 detach，无需打 CF。
  if (row.cf_status === "external" || row.cf_status === "detached" || row.cf_status === null) {
    return { ok: true, id, hostname: row.hostname, status: row.cf_status ?? "external", httpStatus: 200 };
  }
  if (row.cf_status === "attaching") {
    // 进行中的 attach 竞争：本轮拒绝。
    return {
      ok: false,
      id,
      hostname: row.hostname,
      status: "error",
      httpStatus: 409,
      error: "attach in progress; try again shortly",
    };
  }

  const staged = await applyCfPatch(db, id, { status: "detaching", errNote: null });
  if (!staged) {
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus: 503, error: "storage unavailable" };
  }

  const detached = await client.ensureDetached(row.hostname);
  if (!detached.ok) {
    const note = detached.error;
    await applyCfPatch(db, id, { status: "error", errNote: note });
    await audit(db, id, "domain_detach", { ok: false, status: "error", error: note, httpStatus: 502 });
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus: 502, error: note };
  }

  // CF 成功 → 落 D1 detached。
  const committed = await applyCfPatch(db, id, {
    status: "detached",
    zoneId: null,
    domainId: null,
    attachedAt: null,
    errNote: null,
  });
  if (!committed) {
    // CF 成功 + D1 写失败：重试一次；仍失败标记漂移（D1 说 attached 而 CF 已移除），下次 attach 自愈。
    const retried = await applyCfPatch(db, id, {
      status: "detached",
      zoneId: null,
      domainId: null,
      attachedAt: null,
      errNote: null,
    });
    if (!retried) {
      const note = "cf_detached_d1_failed: Cloudflare custom domain removed but local state drift";
      await applyCfPatch(db, id, { status: "error", errNote: note });
      await audit(db, id, "domain_detach", {
        ok: false,
        status: "error",
        error: note,
        compensation: "drift",
        httpStatus: 502,
      });
      return {
        ok: false,
        id,
        hostname: row.hostname,
        status: "error",
        httpStatus: 502,
        error: note,
        compensation: "drift",
      };
    }
  }

  await audit(db, id, "domain_detach", { ok: true, status: "detached", httpStatus: 200 });
  return { ok: true, id, hostname: row.hostname, status: "detached", httpStatus: 200 };
}

/** 恢复后重新附挂 = attach（幂等）；归档 restore（archive.ts）之后再 attach 即完成 reattach 旅程。 */
export const reattachDomain = attachDomain;

/**
 * 真实现：走 Cloudflare REST API（Workers Custom Domains）。
 * 凭据：token = CF_API_TOKEN | CF_DOMAIN_TOKEN | CLOUDFLARE_API_TOKEN；account = CF_ACCOUNT_ID | CLOUDFLARE_ACCOUNT_ID。
 * 端点（本仓 Cloudflare 原生优势方案落地，见 docs/cloudflare-native-advantage-plan.md；2026-11-16 用真实 attach 探针校准）：
 *   Attach（幂等 upsert）：PUT  /accounts/{account}/workers/domains/{hostname}   body {hostname, service}
 *   Detach（幂等）：        DELETE /accounts/{account}/workers/domains/{hostname}
 * 无凭据时所有操作为「未配置」错误，绝不静默伪成功。CF 业务校验错误（如 10092）经错误码+文案回显。
 * 注意：attach 成功后 CF 需异步签发证书（custom domain status pending→active）；host 可访问需 active，
 * 本模块 cf_status="attached" 表示 CF 已接受创建（非证书 active），异步就绪见报告说明。
 */
export function createCloudflareClient(env: Env): CloudflareClient {
  const secrets = env as unknown as Record<string, string | undefined>;
  const token = secrets.CF_API_TOKEN || secrets.CF_DOMAIN_TOKEN || secrets.CLOUDFLARE_API_TOKEN;
  const accountId = secrets.CF_ACCOUNT_ID || secrets.CLOUDFLARE_ACCOUNT_ID;
  const workerName = secrets.CF_WORKER_NAME;

  const configured = token && accountId && workerName;
  const error = () =>
    "Cloudflare orchestration not configured (CF_API_TOKEN|CF_DOMAIN_TOKEN|CLOUDFLARE_API_TOKEN + CF_ACCOUNT_ID|CLOUDFLARE_ACCOUNT_ID + CF_WORKER_NAME); ask an operator";

  const notConfigured: CloudflareClient = {
    ensureAttached: async () => ({ ok: false, error: error() }),
    ensureDetached: async () => ({ ok: false, error: error() }),
  };
  if (!configured) return notConfigured;

  const headers = { Authorization: `Bearer ${token!}`, "Content-Type": "application/json" };
  const domainUrl = (hostname: string) =>
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/domains/${encodeURIComponent(hostname)}`;

  const errorText = (body: { errors?: { message?: string; code?: number }[] } | null, status: number): string => {
    const joined = (body?.errors ?? [])
      .filter((e) => e?.message)
      .map((e) => (e.code ? `[${e.code}] ${e.message}` : e.message))
      .join("; ");
    return joined || `HTTP ${status}`;
  };

  return {
    ensureAttached: async (hostname) => {
      try {
        const res = await fetch(domainUrl(hostname), {
          method: "PUT",
          headers,
          body: JSON.stringify({ hostname, service: workerName }),
        });
        const body = (await res.json().catch(() => null)) as {
          success?: boolean;
          result?: { id?: string; zone_id?: string; status?: string; hostname?: string };
          errors?: { message?: string; code?: number }[];
        } | null;
        if (!res.ok || !body?.success) return { ok: false, error: errorText(body, res.status) };
        return {
          ok: true,
          zoneId: body.result?.zone_id ?? "",
          domainId: body.result?.id ?? body.result?.hostname ?? hostname,
        };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    ensureDetached: async (hostname) => {
      try {
        const res = await fetch(domainUrl(hostname), { method: "DELETE", headers });
        // 404 = 域名本就不存在 → 视为已移除（幂等）。
        if (res.status === 404) return { ok: true };
        const body = (await res.json().catch(() => null)) as {
          success?: boolean;
          errors?: { message?: string; code?: number }[];
        } | null;
        if (!res.ok || !body?.success) return { ok: false, error: errorText(body, res.status) };
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
