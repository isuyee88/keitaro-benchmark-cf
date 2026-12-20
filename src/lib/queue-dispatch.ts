/**
 * queue-dispatch.ts —— Cloudflare Queues 多队列统一分发入口（#1780 DO-RM-2a Slice 2.3b）。
 *
 * 按 batch.queue 路由：
 * - keitaro-postback-ingest / keitaro-postback-ingest-preview -> handlePostbackIngestQueue
 * - 其余队列（含既有 placement telemetry 队列）-> handlePlacementTelemetryQueue
 */
import { handlePostbackIngestQueue, type PostbackQueueConsumerDeps } from "../routes/postback/queue-consumer";
import { handlePlacementTelemetryQueue } from "./placement-telemetry";
import type { Env } from "../types";

export const POSTBACK_INGEST_QUEUE_NAMES = ["keitaro-postback-ingest", "keitaro-postback-ingest-preview"] as const;

const POSTBACK_INGEST_QUEUE_SET: ReadonlySet<string> = new Set(POSTBACK_INGEST_QUEUE_NAMES);

export function isPostbackIngestQueue(queueName: string): boolean {
  return POSTBACK_INGEST_QUEUE_SET.has(queueName);
}

const defaultPostbackPersistMessage: PostbackQueueConsumerDeps["persistMessage"] = async (_env, msg) => {
  console.warn(
    JSON.stringify({
      event: "postback_queue_persist_not_wired",
      messageId: msg.messageId,
      clickId: msg.clickId,
    }),
  );
  return { ok: false, retryable: true, error: "postback_queue_persist_not_wired" };
};

export interface QueueDispatchDeps {
  postback?: PostbackQueueConsumerDeps;
  handlePlacementTelemetry?: (batch: MessageBatch<unknown>, env: Env) => Promise<void>;
}

/**
 * 统一分发 Cloudflare Queue 批次；默认保持既有 placement telemetry 队列行为不变。
 */
export async function dispatchQueueBatch(
  batch: MessageBatch<unknown>,
  env: Env,
  deps: QueueDispatchDeps = {},
): Promise<void> {
  if (isPostbackIngestQueue(batch.queue)) {
    const postbackDeps: PostbackQueueConsumerDeps = deps.postback ?? {
      persistMessage: defaultPostbackPersistMessage,
    };
    await handlePostbackIngestQueue(batch, env, postbackDeps);
    return;
  }

  const telemetryHandler = deps.handlePlacementTelemetry ?? handlePlacementTelemetryQueue;
  await telemetryHandler(batch, env);
}
