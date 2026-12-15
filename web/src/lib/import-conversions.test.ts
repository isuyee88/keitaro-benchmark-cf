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
        ["k1", "10"],
        ["", "10"],
        ["k1", "10"],
        ["k2", ""],
      ],
      { clickId: 0, revenue: 1 },
    );
    expect(rows[0]).toMatchObject({ conversionId: "", clickId: "k1", revenue: "10" });
    expect(validateRows(rows)).toEqual([
      expect.objectContaining({ row: 2, field: "clickId" }),
      expect.objectContaining({ row: 3, message: "duplicate conversionId within file" }),
      expect.objectContaining({ row: 4, field: "revenue", message: "revenue is required" }),
    ]);
  });

  it("金额/币种/布尔校验", () => {
    const base = {
      conversionId: "c",
      clickId: "k",
      status: "",
      revenue: "10",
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
    // #346：负值合法（rejected 扣回对冲，Keitaro 口径）；非数字仍报错。
    expect(validateRows([{ ...base, cost: "bad" }])[0]).toMatchObject({ field: "cost" });
    expect(validateRows([{ ...base, cost: "-2" }])).toEqual([]);
    expect(validateRows([{ ...base, currency: "EURO" }])[0]).toMatchObject({ field: "currency" });
    expect(validateRows([{ ...base, isUnique: "maybe" }])[0]).toMatchObject({ field: "isUnique" });
    expect(validateRows([{ ...base, currency: "eur", isUnique: "yes" }])).toEqual([]);
  });

  it("长度上限", () => {
    const base = {
      conversionId: "c",
      clickId: "k",
      status: "",
      revenue: "10",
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
    expect(validateRows([{ ...base, conversionId: "x".repeat(129) }])).toEqual([]);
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

  it("保留本地错误并将筛选后服务端错误映射到原文件行号", async () => {
    const rows = toImportRows(
      Array.from({ length: 203 }, (_, i) => [`c${i + 1}`, `k${i + 1}`, "10"]),
      { conversionId: 0, clickId: 1, revenue: 2 },
    );
    rows[0] = { ...rows[0], clickId: "" };
    rows[201] = { ...rows[201], conversionId: rows[1].conversionId };
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { rows: chunk } = JSON.parse(String(init.body));
        call++;
        const errors =
          call === 2 ? [{ row: 1, conversionId: chunk[0].conversionId, message: "server-only validation" }] : [];
        return Response.json({
          ok: true,
          dryRun: true,
          total: chunk.length,
          valid: chunk.length - errors.length,
          inserted: 0,
          skipped: 0,
          failed: errors.length,
          errors,
        });
      }),
    );
    const progress = vi.fn();
    const result = await importAll(rows, true, progress);
    expect(result).toMatchObject({ total: 203, valid: 200, failed: 3 });
    expect(result.errors.map(({ row }) => row)).toEqual([1, 202, 203]);
    expect(errorsToCsv(result.errors)).toContain("203,c203,,server-only validation");
    expect(progress).toHaveBeenLastCalledWith(203, 203);
  });

  it("全部非法和空文件不发请求，但完成进度通知", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const progress = vi.fn();
    const rows = toImportRows([["", ""]], { conversionId: 0, clickId: 1 });
    expect(await importAll(rows, true, progress)).toMatchObject({ total: 1, valid: 0, failed: 1 });
    expect(progress).toHaveBeenLastCalledWith(1, 1);
    expect(await importAll([], true, progress)).toMatchObject({ total: 0, valid: 0, failed: 0 });
    expect(progress).toHaveBeenLastCalledWith(0, 0);
    expect(fetch).not.toHaveBeenCalled();
  });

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
      revenue: "10",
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
