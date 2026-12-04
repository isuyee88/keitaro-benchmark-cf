/**
 * 参数别名输入归一化契约（防功能降级护栏）。
 *
 * 生产事故背景：用户在系统设置里把 source 别名写成 `source, utm_source，sid`
 * （中文输入法的全角逗号），写入端 aliasSchema 不做 token 校验，读取端 parseInboundAliases
 * 用 ASCII 逗号切分 → 得到 `utm_source，sid` 这个非法 token → **整份映射**被判无效 →
 * 17 个槽位的全局别名全部静默失效。
 *
 * 契约：
 *   1. 全角分隔符/全角字符（NFKC 可折叠）一律归一化后照常解析——存量数据无需用户重新输入。
 *   2. 中文顿号 `、`、分号、换行同样作为分隔符。
 *   3. 真正非法的 token（模板花括号、含 `&` 等）仍然整份拒绝——不静默吞掉校验。
 */
import { describe, expect, it } from "vitest";

import { parseInboundAliases } from "../../shared/inbound-parameters";

describe("inbound alias separator normalization", () => {
  it("parses a full-width comma as a separator (production incident case)", () => {
    const result = parseInboundAliases({
      keyword: "keyword, utm_term, utm_kwd",
      source: "source, utm_source，sid", // 全角逗号 U+FF0C
      external_id: "eid",
      sub_id_1: "t1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.aliases.source).toEqual(["source", "utm_source", "sid"]);
    expect(result.aliases.keyword).toEqual(["keyword", "utm_term", "utm_kwd"]);
    expect(result.aliases.external_id).toEqual(["eid"]);
    expect(result.aliases.sub_id_1).toEqual(["t1"]);
  });

  it("normalizes full-width letters and digits via NFKC", () => {
    const result = parseInboundAliases({ sub_id_2: "ｔ２, sub２" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.aliases.sub_id_2).toEqual(["t2", "sub2"]);
  });

  it("accepts the ideographic comma 、 and semicolons as separators", () => {
    const result = parseInboundAliases({ keyword: "kw、term;kwd" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.aliases.keyword).toEqual(["kw", "term", "kwd"]);
  });

  it("still trims and dedupes (existing contract)", () => {
    const raw = { keyword: " kw, term, kw " };
    expect(parseInboundAliases(raw)).toEqual({ ok: true, aliases: { keyword: ["kw", "term"] } });
    expect(raw.keyword).toBe(" kw, term, kw ");
  });

  it("still rejects genuinely invalid tokens (no silent swallowing)", () => {
    expect(parseInboundAliases({ keyword: "{keyword}" }).ok).toBe(false);
    expect(parseInboundAliases({ keyword: ["bad&name"] }).ok).toBe(false);
  });

  it("still drops removed sub-id slots and keeps the rest", () => {
    const result = parseInboundAliases({ sub_id_10: ["aff10"], sub_id_30: ["removed"] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.aliases).toEqual({ sub_id_10: ["aff10"] });
  });
});
