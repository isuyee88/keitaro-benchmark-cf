/**
 * Inbound postback audit logging and HTTP 200 compatibility / 5xx error response helpers.
 *
 * @module routes/postback/responses
 */

import type { Context } from "hono";

import { writeAuditLogs, type AdminLogEntry } from "../../lib/admin-logs";
import { sanitizeLoggedUrl } from "../../lib/outbound-url";
import type { Env } from "../../types";
import type { PostbackEntityRef, PostbackResponders } from "./types";

/** Creates request-scoped audit log and response helpers for `/api/postback`. */
export function createPostbackResponders(
  c: Context<{ Bindings: Env }>,
  method: string,
  requestUrl: URL,
  sourceIp: string,
): PostbackResponders {
  const redactedUrl = sanitizeLoggedUrl(requestUrl);

  const recordInboundLog = async (
    entry: Omit<AdminLogEntry, "category" | "method" | "url"> & { metadataObj?: Record<string, unknown> },
  ): Promise<void> => {
    const { metadataObj, ...rest } = entry;
    await writeAuditLogs(c, [
      {
        ...rest,
        category: "postback",
        method,
        url: redactedUrl,
        metadata: JSON.stringify({
          direction: "inbound",
          source_ip: sourceIp,
          ...(metadataObj ?? {}),
        }),
      },
    ]);
  };

  const rejectWith200 = async (
    logicalStatus: number,
    error: string,
    message: string,
    extraMeta?: Record<string, unknown>,
    entity?: PostbackEntityRef,
  ): Promise<Response> => {
    await recordInboundLog({
      action: "inbound_rejected",
      status: logicalStatus,
      error,
      entityType: entity?.entityType,
      entityId: entity?.entityId,
      metadataObj: {
        http_status: 200,
        logical_status: logicalStatus,
        recorded: false,
        retryable: false,
        message,
        ...(extraMeta ?? {}),
      },
    });
    return c.json({ ok: false, status: 200, error, message }, 200);
  };

  const failServer = async (
    httpStatus: 502 | 503,
    error: string,
    extraMeta?: Record<string, unknown>,
    entity?: PostbackEntityRef,
  ): Promise<Response> => {
    await recordInboundLog({
      action: "inbound_error",
      status: httpStatus,
      error,
      entityType: entity?.entityType,
      entityId: entity?.entityId,
      metadataObj: {
        http_status: httpStatus,
        logical_status: httpStatus,
        recorded: false,
        retryable: true,
        ...(extraMeta ?? {}),
      },
    });
    return c.json({ ok: false, status: httpStatus, error }, httpStatus);
  };

  return { recordInboundLog, rejectWith200, failServer };
}
