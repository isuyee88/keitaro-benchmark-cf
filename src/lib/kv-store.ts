// src/lib/kv-store.ts —— 统一的 KV 安全读写工具（JSON 解析容错 + expirationTtl 平台下限守卫 + 失败不阻断）。
export const KV_MIN_EXPIRATION_TTL_SECONDS = 60;

export interface KvListResult {
  keys: Array<{ name: string }>;
  list_complete: boolean;
  cursor?: string;
}

export interface KvLike {
  get(key: string, options?: { cacheTtl?: number }): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list?(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<KvListResult>;
}

/** 面向二进制读写（ArrayBuffer）的 KV 最小子集，CF `KVNamespace` 原生兼容，不影响纯文本 `KvLike` mock。 */
export interface BinaryKvLike {
  get(key: string, options: { type: "arrayBuffer"; cacheTtl?: number }): Promise<ArrayBuffer | null>;
  put?(key: string, value: ArrayBuffer | ArrayBufferView, options?: { expirationTtl?: number }): Promise<void>;
}

export async function listKvKeys(
  kv: KvLike | undefined | null,
  options?: { prefix?: string; limit?: number; cursor?: string },
): Promise<KvListResult> {
  if (!kv || typeof kv.list !== "function") return { keys: [], list_complete: true };
  return kv.list(options);
}

export async function readKvTextStrict(kv: KvLike | undefined | null, key: string): Promise<string | null> {
  if (!kv || typeof kv.get !== "function") throw new Error(`KV unavailable for read: ${key}`);
  const raw = await kv.get(key);
  return typeof raw === "string" ? raw : null;
}

export async function writeKvTextStrict(
  kv: KvLike | undefined | null,
  key: string,
  value: string,
  expirationTtl?: number,
): Promise<void> {
  if (!kv || typeof kv.put !== "function") throw new Error(`KV unavailable for write: ${key}`);
  if (expirationTtl !== undefined) {
    const ttl = Math.max(KV_MIN_EXPIRATION_TTL_SECONDS, Math.ceil(expirationTtl));
    await kv.put(key, value, { expirationTtl: ttl });
  } else {
    await kv.put(key, value);
  }
}

export type KvTextStatusResult = { status: "hit"; value: string } | { status: "miss" } | { status: "error" };
export type KvBinaryStatusResult = { status: "hit"; value: ArrayBuffer } | { status: "miss" } | { status: "error" };

export async function readKvArrayBufferStatus(
  kv: BinaryKvLike | undefined | null,
  key: string,
  options?: { cacheTtl?: number },
): Promise<KvBinaryStatusResult> {
  if (!kv || typeof kv.get !== "function") return { status: "miss" };
  try {
    const raw = await kv.get(key, {
      type: "arrayBuffer",
      ...(options?.cacheTtl ? { cacheTtl: options.cacheTtl } : {}),
    });
    return raw instanceof ArrayBuffer ? { status: "hit", value: raw } : { status: "miss" };
  } catch {
    return { status: "error" };
  }
}

export async function writeKvArrayBuffer(
  kv: BinaryKvLike | undefined | null,
  key: string,
  value: ArrayBuffer,
  expirationTtl?: number,
): Promise<boolean> {
  if (!kv || typeof kv.put !== "function") return false;
  try {
    if (expirationTtl !== undefined) {
      const ttl = Math.max(KV_MIN_EXPIRATION_TTL_SECONDS, Math.ceil(expirationTtl));
      await kv.put(key, value, { expirationTtl: ttl });
    } else {
      await kv.put(key, value);
    }
    return true;
  } catch {
    return false;
  }
}

export async function readKvTextStatus(
  kv: KvLike | undefined | null,
  key: string,
  options?: { cacheTtl?: number },
): Promise<KvTextStatusResult> {
  if (!kv || typeof kv.get !== "function") return { status: "miss" };
  try {
    const raw = options ? await kv.get(key, options) : await kv.get(key);
    return typeof raw === "string" ? { status: "hit", value: raw } : { status: "miss" };
  } catch {
    return { status: "error" };
  }
}

export async function readKvText(
  kv: KvLike | undefined | null,
  key: string,
  options?: { cacheTtl?: number },
): Promise<string | null> {
  const res = await readKvTextStatus(kv, key, options);
  return res.status === "hit" ? res.value : null;
}

export async function readKvJson<T>(
  kv: KvLike | undefined | null,
  key: string,
  options?: { cacheTtl?: number },
): Promise<T | null> {
  const raw = await readKvText(kv, key, options);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeKvText(
  kv: KvLike | undefined | null,
  key: string,
  value: string,
  expirationTtl?: number,
): Promise<boolean> {
  if (!kv || typeof kv.put !== "function") return false;
  try {
    if (expirationTtl !== undefined) {
      const ttl = Math.max(KV_MIN_EXPIRATION_TTL_SECONDS, Math.ceil(expirationTtl));
      await kv.put(key, value, { expirationTtl: ttl });
    } else {
      await kv.put(key, value);
    }
    return true;
  } catch {
    return false;
  }
}

export async function writeKvJson(
  kv: KvLike | undefined | null,
  key: string,
  value: unknown,
  expirationTtl?: number,
): Promise<boolean> {
  return writeKvText(kv, key, JSON.stringify(value), expirationTtl);
}

export async function deleteKvKey(kv: KvLike | undefined | null, key: string): Promise<boolean> {
  if (!kv || typeof kv.delete !== "function") return false;
  try {
    await kv.delete(key);
    return true;
  } catch {
    return false;
  }
}
