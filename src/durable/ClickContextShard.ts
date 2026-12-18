import { DurableObject } from "cloudflare:workers";
import {
  CLICK_ATTRIBUTION_MAX_PER_SHARD,
  validateClickAttribution,
  type ClickAttributionCapture,
  type ClickAttributionLookup,
  type ClickAttributionV1,
} from "../../shared/click-attribution";
import { isClickIdIdentity } from "../../shared/click-id";
import {
  CLICK_CONTEXT_MAX_BYTES,
  CLICK_CONTEXT_MAX_RECORDS_PER_SHARD,
  CLICK_CONTEXT_TTL_MS,
  type ClickContext,
  type ClickContextCapture,
  type ClickContextLookup,
} from "../../shared/click-context";
import { contextHash } from "../lib/click-context-store";

const id = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const expiryKey = (value: ClickContext) => `expiry:${String(value.expiresAt).padStart(13, "0")}:${value.clickId}`;
const attrExpiryKey = (value: ClickAttributionV1) =>
  `aexpiry:${String(value.expiresAt).padStart(13, "0")}:${value.clickId}`;
const expiryTime = (key: string) => Number(key.split(":")[1]);
const isObject = (value: unknown): boolean => !!value && typeof value === "object" && !Array.isArray(value);
/**
 * Re-arm an idle alarm after the operator reenables cleanup. Context and attribution namespaces
 * share the shard's single alarm but occupy separate shards in practice; take the oldest index entry.
 */
async function rearmAlarm(txn: DurableObjectTransaction): Promise<void> {
  if ((await txn.getAlarm()) !== null) return;
  const oldest = [
    [...(await txn.list<string>({ prefix: "expiry:", limit: 1 })).keys()][0],
    [...(await txn.list<string>({ prefix: "aexpiry:", limit: 1 })).keys()][0],
  ]
    .filter((key): key is string => !!key)
    .map(expiryTime)
    .sort((a, b) => a - b)[0];
  if (oldest !== undefined) await txn.setAlarm(Math.max(Date.now() + 1000, oldest));
}
/** putContext 输入校验：形状/引用/容量/字节界全部通过才算有效。 */
function validClickContext(value: ClickContext): boolean {
  return !(
    !value ||
    value.schemaVersion !== 1 ||
    !id(value.clickId) ||
    !Array.isArray(value.campaignIds) ||
    value.campaignIds.length < 1 ||
    value.campaignIds.length > 16 ||
    !value.campaignIds.every(id) ||
    !Array.isArray(value.subIds) ||
    value.subIds.length !== 10 ||
    !value.subIds.every((v) => typeof v === "string") ||
    !isObject(value.network) ||
    !isObject(value.client) ||
    !isObject(value.dimensions) ||
    !["captured", "absent", "oversize", "serialization_failed"].includes(value.rawCfStatus) ||
    (value.rawCfStatus === "captured" ? !isObject(value.rawCf) : value.rawCf !== null) ||
    !Number.isFinite(Date.parse(value.capturedAt)) ||
    value.expiresAt !== Date.parse(value.capturedAt) + CLICK_CONTEXT_TTL_MS ||
    Date.parse(value.capturedAt) > Date.now() + 300_000 ||
    new TextEncoder().encode(JSON.stringify(value)).length > CLICK_CONTEXT_MAX_BYTES
  );
}

/** Separate namespace from UV. Each immutable record is private to this root click's allowed Campaigns. */
export class ClickContextShard extends DurableObject<{ CLICK_CONTEXT_CLEANUP_ENABLED?: string }> {
  async putContext(value: ClickContext): Promise<ClickContextCapture> {
    if (!validClickContext(value)) return { status: "invalid" };
    if (value.expiresAt <= Date.now()) return { status: "expired" };
    const { payloadHash, ...body } = value;
    if ((await contextHash(body)) !== payloadHash) return { status: "invalid" };
    return this.ctx.storage.transaction(async (txn) => {
      // Re-arm existing records after the operator reenables cleanup, even if this write will hit capacity.
      if (this.env.CLICK_CONTEXT_CLEANUP_ENABLED === "true") await rearmAlarm(txn);
      const key = "context:" + value.clickId;
      const previous = await txn.get<ClickContext>(key);
      if (previous) return { status: previous.payloadHash === value.payloadHash ? "captured" : "conflict" };
      const count = (await txn.get<number>("meta:count")) ?? 0;
      if (count >= CLICK_CONTEXT_MAX_RECORDS_PER_SHARD) return { status: "capacity" };
      await Promise.all([
        txn.put(key, value),
        txn.put(expiryKey(value), value.clickId),
        txn.put("meta:count", count + 1),
      ]);
      // The approved policy reclaims only this namespace's original records after seven days.
      if (this.env.CLICK_CONTEXT_CLEANUP_ENABLED === "true") {
        const alarm = await txn.getAlarm();
        if (alarm === null || alarm > value.expiresAt) await txn.setAlarm(value.expiresAt);
      }
      return { status: "captured" };
    });
  }
  async getContext(clickId: string, campaignId: string): Promise<ClickContextLookup> {
    if (!id(clickId) || !id(campaignId)) return { status: "not_linked" };
    const context = await this.ctx.storage.get<ClickContext>("context:" + clickId);
    if (!context) return { status: "pending" };
    if (!context.campaignIds.includes(campaignId)) return { status: "not_linked" };
    if (context.expiresAt <= Date.now()) return { status: "expired" };
    return { status: "captured", context };
  }
  /** Dedicated attribution namespace: only configuration ids, never entry privacy facts. */
  async putAttribution(record: ClickAttributionV1): Promise<ClickAttributionCapture> {
    const value = validateClickAttribution(record);
    if (!value) return "invalid";
    if (value.expiresAt <= Date.now()) return "expired";
    return this.ctx.storage.transaction(async (txn) => {
      // Re-arm existing records after the operator reenables cleanup, even if this write will hit capacity.
      if (this.env.CLICK_CONTEXT_CLEANUP_ENABLED === "true") await rearmAlarm(txn);
      const key = "attr:" + value.clickId;
      const stored = await txn.get(key);
      if (stored !== undefined) {
        const previous = validateClickAttribution(stored);
        if (!previous) return "invalid";
        // The CTA overwrite must not extend the window: keep the first click's capturedAt/expiresAt
        // and change only attribution fields. Counting and the expiry index stay untouched.
        await txn.put(key, { ...value, capturedAt: previous.capturedAt, expiresAt: previous.expiresAt });
        return "captured";
      }
      const count = (await txn.get<number>("meta:count")) ?? 0;
      if (count >= CLICK_ATTRIBUTION_MAX_PER_SHARD) return "capacity";
      await Promise.all([
        txn.put(key, value),
        txn.put(attrExpiryKey(value), value.clickId),
        txn.put("meta:count", count + 1),
      ]);
      if (this.env.CLICK_CONTEXT_CLEANUP_ENABLED === "true") {
        const alarm = await txn.getAlarm();
        if (alarm === null || alarm > value.expiresAt) await txn.setAlarm(value.expiresAt);
      }
      return "captured";
    });
  }
  async getAttribution(clickId: string): Promise<ClickAttributionLookup> {
    // #UnifiedClickId：归因键可为统一 ID（点分两段）或历史 UUID；其余形态不查、立即 pending。
    if (!isClickIdIdentity(clickId)) return { status: "pending" };
    const record = validateClickAttribution(await this.ctx.storage.get("attr:" + clickId));
    if (!record) return { status: "pending" };
    if (record.expiresAt <= Date.now()) return { status: "expired" };
    return { status: "captured", record };
  }
  async alarm(): Promise<void> {
    if (this.env.CLICK_CONTEXT_CLEANUP_ENABLED !== "true") return;
    const now = Date.now();
    await this.ctx.storage.transaction(async (txn) => {
      // Both indexes embed a 13-digit expiry timestamp; merge them oldest-first so one alarm
      // serves the context and attribution namespaces. Each branch deletes only its own record.
      const entries = [
        ...[...(await txn.list<string>({ prefix: "expiry:", limit: 65 }))].map(([key, clickId]) => ({
          key,
          target: "context:" + clickId,
        })),
        ...[...(await txn.list<string>({ prefix: "aexpiry:", limit: 65 }))].map(([key, clickId]) => ({
          key,
          target: "attr:" + clickId,
        })),
      ].sort((a, b) => expiryTime(a.key) - expiryTime(b.key));
      const expired = entries.filter((entry) => expiryTime(entry.key) <= now).slice(0, 64);
      if (expired.length) {
        await txn.delete(expired.flatMap((entry) => [entry.key, entry.target]));
        const count = (await txn.get<number>("meta:count")) ?? 0;
        await txn.put("meta:count", Math.max(0, count - expired.length));
      }
      const next = entries[expired.length];
      if (next) await txn.setAlarm(Math.max(now + 1000, expiryTime(next.key)));
      else await txn.deleteAlarm();
    });
  }
}
