// import-conversions.test.ts —— 前端映射/预校验/错误报告纯函数。
import { afterEach, describe, it, expect, vi } from "vitest";

import { autoMap, errorsToCsv, importAll, toImportRows, validateRows, type ImportInput } from "./import-conversions";

describe("import mapping", () => {
  it("表头大小写/下划线/空格不敏感自动映射", () => {
    expect(autoMap(["Conversion_ID", "click id", "Status", "Revenue", "Currency"])).toEqual({
      conversionId: 0,
      clickId: 1,
      status: 2,
      revenue: 3,
      currency: 4,
    });
  });

  it("未映射列留空，缺失必填行逐行报错", () => {
    const rows = toImportRows(
      [
        ["c1", "k1"],
        ["", "k2"],
        ["c1", "k3"],
      ],
      { conversionId: 0, clickId: 1 },
    );
    expect(rows[0]).toMatchObject({ conversionId: "c1", clickId: "k1", revenue: "" });
    expect(validateRows(rows)).toEqual([
      expect.objectContaining({ row: 2, field: "conversionId" }),
      expect.objectContaining({ row: 3, message: "duplicate conversionId within file" }),
    ]);
  });

  it("金额/币种/布尔校验", () => {
    const base = {
      conversionId: "c",
      clickId: "k",
      status: "",
      revenue: "",
      payout: "",
      cost: "",
      currency: "",
      campaignId: "",
      offerId: "",
      flowId: "",
      landingId: "",
      sourceId: "",
      isUnique: "",
    };
    expect(validateRows([{ ...base, cost: "-2" }])[0]).toMatchObject({ field: "cost" });
    expect(validateRows([{ ...base, currency: "EURO" }])[0]).toMatchObject({ field: "currency" });
    expect(validateRows([{ ...base, isUnique: "maybe" }])[0]).toMatchObject({ field: "isUnique" });
    expect(validateRows([{ ...base, currency: "eur", isUnique: "yes" }])).toEqual([]);
  });

  it("长度上限", () => {
    const base = {
      conversionId: "c",
      clickId: "k",
      status: "",
      revenue: "",
      payout: "",
      cost: "",
      currency: "",
      campaignId: "",
      offerId: "",
      flowId: "",
      landingId: "",
      sourceId: "",
      isUnique: "",
    };
    expect(validateRows([{ ...base, conversionId: "x".repeat(129) }])[0]).toMatchObject({ field: "conversionId" });
    expect(validateRows([{ ...base, clickId: "x".repeat(513) }])[0]).toMatchObject({ field: "clickId" });
  });

  it("错误报告 CSV 带表头并防公式注入", () => {
    const csv = errorsToCsv([{ row: 1, conversionId: "=cmd", field: "clickId", message: "missing" }]);
    expect(csv.split("\n")[0]).toBe("row,conversion_id,field,message");
    expect(csv.split("\n")[1]).toBe("1,'=cmd,clickId,missing");
  });
});

describe("importAll", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("按 200 行分片，错误行号还原为文件内全局行号", async () => {
    const sizes: number[] = [];
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { rows: ImportInput[] };
        sizes.push(body.rows.length);
        call++;
        const errors =
          call === 2 ? [{ row: 1, conversionId: body.rows[0].conversionId, field: "clickId", message: "bad" }] : [];
        return new Response(
          JSON.stringify({
            ok: true,
            dryRun: true,
            total: body.rows.length,
            valid: body.rows.length - errors.length,
            inserted: 0,
            skipped: 0,
            failed: errors.length,
            errors,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const rows = Array.from({ length: 401 }, (_, i) => ({
      conversionId: `c${i}`,
      clickId: `k${i}`,
      status: "",
      revenue: "",
      payout: "",
      cost: "",
      currency: "",
      campaignId: "",
      offerId: "",
      flowId: "",
      landingId: "",
      sourceId: "",
      isUnique: "",
    })) as ImportInput[];

    const res = await importAll(rows, true);
    expect(sizes).toEqual([200, 200, 1]);
    expect(res).toMatchObject({ total: 401, valid: 400, failed: 1 });
    expect(res.errors).toEqual([expect.objectContaining({ row: 201, conversionId: "c200" })]);
  });
});
