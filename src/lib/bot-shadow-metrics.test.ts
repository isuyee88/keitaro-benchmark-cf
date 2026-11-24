// bot-shadow-metrics.test.ts —— Task 6：标注 golden set 上的影子精度/召回门禁。
// 语料由 ops/scripts/dev/bot-lab/build-golden.mjs 从真实 AE 导出生成；
// 门禁是可证伪的：human 被 confirmed 必须为 0，script/headless/spoofed recall >= 0.8，
// confirmed precision >= 0.99。缺 human 样本时不制造占比，只记录 fixture.coverage 并保留
// 「human confirmed = 0」断言（R1：不足 100 条记录 coverage，不伪造样本）。
import { describe, expect, it } from "vitest";

import { evaluateBotEvidence, type BotEvidenceSettings, type BotEvidenceSource } from "./bot-evidence";

// @ts-expect-error Node-only test fixture read（tsconfig 仅 @cloudflare/workers-types，node:fs 不可静态解析）。
const { readFileSync } = await import("node:fs");

const NO_LIST: BotEvidenceSettings = {
  emptyUaAsBot: false,
  enableUserAgentList: false,
  extraSignatures: "",
  enableIpList: false,
  extraIpList: "",
  enableDatacenterAsnList: false,
  customAsnList: "",
  enableTrustedBotList: false,
  trustedAsnList: "",
  trustedIpList: "",
};

interface GoldenSource {
  ua: string;
  tlsClientCiphersSha1?: string;
  tls_lite?: string;
  httpProtocol?: string;
  acceptLanguageHeader?: string;
  clientAcceptEncoding?: string;
  clientQuicRtt?: number;
  clientTcpRtt?: number;
  secChUa?: string;
}

interface GoldenRow {
  clickId: string;
  source: GoldenSource;
  labelClass: "human" | "script_client" | "headless_browser";
  labelVerdict: "confirmed" | "unknown";
  spoofed?: boolean;
  sourceFile: string;
}

interface GoldenSet {
  version: number;
  coverage: {
    total: number;
    human: number;
    script_client: number;
    headless_browser: number;
    spoofed: number;
  };
  rows: GoldenRow[];
}

// 从 src/lib 向上两级到仓库根再进 ops/scripts/dev/bot-lab。
const fixture = JSON.parse(
  readFileSync(new URL("../../ops/scripts/dev/bot-lab/golden-set.json", import.meta.url), "utf8"),
) as GoldenSet;

/**
 * 语料 source 用 AE 原始字段名（tls_lite 蛇形 + acceptLanguageHeader 已映射），
 * 这里按生产 click.ts 的字段投影映射成 evaluateBotEvidence 的输入（tlsLite 驼形 + ip 占位）。
 * ip 不出现在语料（约束：无原始 IP）；NO_LIST 关闭了 ip/ASN 名单规则，ip 仅占位。
 */
function toBotEvidenceSource(source: GoldenSource): BotEvidenceSource {
  return {
    ip: "",
    ua: source.ua,
    tlsClientCiphersSha1: source.tlsClientCiphersSha1,
    tlsLite: source.tls_lite,
    httpProtocol: source.httpProtocol,
    acceptLanguageHeader: source.acceptLanguageHeader,
    clientAcceptEncoding: source.clientAcceptEncoding,
    clientQuicRtt: source.clientQuicRtt,
    clientTcpRtt: source.clientTcpRtt,
    secChUa: source.secChUa,
  };
}

const evaluations = fixture.rows.map((row) => ({
  row,
  result: evaluateBotEvidence(toBotEvidenceSource(row.source), NO_LIST),
}));

const humanRows = evaluations.filter((e) => e.row.labelClass === "human");
// script_client + headless_browser + spoofed（labelVerdict 一律 confirmed）。
const botRows = evaluations.filter((e) => e.row.labelVerdict === "confirmed");
const confirmedRows = evaluations.filter((e) => e.result.verdict === "confirmed");

describe("bot shadow metrics gate（golden set）", () => {
  it("fixture.coverage 存在且记录 human 样本数", () => {
    expect(typeof fixture.version, "fixture.version 缺失").toBe("number");
    expect(fixture.coverage, "fixture.coverage 缺失").toBeDefined();
    expect(typeof fixture.coverage.total, "fixture.coverage.total 缺失").toBe("number");
    expect(
      typeof fixture.coverage.human,
      `fixture.coverage.human 缺失或非数字（coverage=${JSON.stringify(fixture.coverage)}）`,
    ).toBe("number");
    expect(fixture.rows.length, "fixture.rows 与 coverage.total 不一致").toBe(fixture.coverage.total);
  });

  it("human 行被 confirmed 的数量必须为 0", () => {
    const confirmedHumans = humanRows.filter((e) => e.result.verdict === "confirmed");
    expect(
      confirmedHumans.length,
      `human confirmed = ${confirmedHumans.length}/${humanRows.length} ` +
        `(fixture.coverage.human=${fixture.coverage.human})；` +
        `误判 clickId: ${confirmedHumans.map((e) => e.row.clickId).join(", ") || "(无)"}`,
    ).toBe(0);
  });

  it("script/headless/spoofed recall >= 0.8", () => {
    expect(botRows.length, "语料中无任何 bot 行，recall 无意义").toBeGreaterThan(0);
    const recalled = botRows.filter((e) => e.result.verdict === "confirmed").length;
    const recall = recalled / botRows.length;
    expect(recall, `bot recall = ${recall.toFixed(4)}（${recalled}/${botRows.length}）低于 0.8`).toBeGreaterThanOrEqual(
      0.8,
    );
  });

  it("confirmed precision >= 0.99", () => {
    // confirmed 里真正是 bot（labelVerdict=confirmed）的比例；0 个 confirmed 时 precision 视为 1。
    const trueConfirmed = confirmedRows.filter((e) => e.row.labelVerdict === "confirmed").length;
    const precision = confirmedRows.length === 0 ? 1 : trueConfirmed / confirmedRows.length;
    expect(
      precision,
      `confirmed precision = ${precision.toFixed(4)}（${trueConfirmed}/${confirmedRows.length}）低于 0.99`,
    ).toBeGreaterThanOrEqual(0.99);
  });
});
