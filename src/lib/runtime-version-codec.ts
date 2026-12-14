// runtime-version-codec.ts —— 运行时版本号 canonical 序列化 + 摘要 + 严格解析单一真源（B05）。
// runtime-versions.ts 与 runtime-delivery-versions.ts 曾是同一 canonical/digest 的两份拷贝；
// 版本 ID 持久化，序列化不能漂移——本模块锁定唯一实现，两个调用方只委托。
import type { ZodType } from "zod";
import { sha256HexText } from "./crypto-primitives";

/** 稳定 canonical JSON：对象键排序、数组保序、undefined/NaN 用 JSON.stringify 语义（同旧实现）。 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** 版本摘要：UTF-8 → SHA-256 → 小写 64 hex（与 crypto-primitives.sha256HexText 同实现）。 */
export async function runtimeVersionDigest(value: string): Promise<string> {
  return sha256HexText(value);
}

/** 严格解析：schema 不通过 → 调用 error()（调用方决定抛什么错/兜底）。 */
export function parseStrict<T>(schema: ZodType<T>, input: unknown, error: () => never): T {
  const parsed = schema.safeParse(input);
  return parsed.success ? parsed.data : error();
}
