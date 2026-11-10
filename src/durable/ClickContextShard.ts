import { DurableObject } from "cloudflare:workers";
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
const isObject = (value: unknown): boolean => !!value && typeof value === "object" && !Array.isArray(value);
/** Separate namespace from UV. Each immutable record is private to this root click's allowed Campaigns. */
export class ClickContextShard extends DurableObject<{ CLICK_CONTEXT_CLEANUP_ENABLED?: string }> {
  async putContext(value: ClickContext): Promise<ClickContextCapture> {
    if (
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
    )
      return { status: "invalid" };
    if (value.expiresAt <= Date.now()) return { status: "expired" };
    const { payloadHash, ...body } = value;
    if ((await contextHash(body)) !== payloadHash) return { status: "invalid" };
    return this.ctx.storage.transaction(async (txn) => {
      // Re-arm existing records after the operator reenables cleanup, even if this write will hit capacity.
      if (this.env.CLICK_CONTEXT_CLEANUP_ENABLED === "true" && (await txn.getAlarm()) === null) {
        const oldest = [...(await txn.list<string>({ prefix: "expiry:", limit: 1 })).keys()][0];
        if (oldest) await txn.setAlarm(Math.max(Date.now() + 1000, Number(oldest.split(":")[1])));
      }
      const key = "context:" + value.clickId;
      const previous = await txn.get<ClickContext>(key);
      if (previous) return { status: previous.payloadHash === value.payloadHash ? "captured" : "conflict" };
      const count = (await txn.get<number>("meta:count")) ?? 0;
      if (count >= CLICK_CONTEXT_MAX_RECORDS_PER_SHARD) return { status: "capacity" };
      await txn.put(key, value);
      await txn.put(expiryKey(value), value.clickId);
      await txn.put("meta:count", count + 1);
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
  async alarm(): Promise<void> {
    if (this.env.CLICK_CONTEXT_CLEANUP_ENABLED !== "true") return;
    const now = Date.now();
    await this.ctx.storage.transaction(async (txn) => {
      const entries = [...(await txn.list<string>({ prefix: "expiry:", limit: 65 }))];
      const expired = entries.filter(([key]) => Number(key.split(":")[1]) <= now).slice(0, 64);
      if (expired.length) {
        await txn.delete(expired.flatMap(([key, clickId]) => [key, "context:" + clickId]));
        const count = (await txn.get<number>("meta:count")) ?? 0;
        await txn.put("meta:count", Math.max(0, count - expired.length));
      }
      const next = entries[expired.length];
      if (next) await txn.setAlarm(Math.max(now + 1000, Number(next[0].split(":")[1])));
      else await txn.deleteAlarm();
    });
  }
}
